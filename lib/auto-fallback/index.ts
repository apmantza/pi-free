/**
 * Auto-fallback entry point.
 *
 * Wires the classifier + blacklist + selector + notifier + commands into
 * Pi's event bus. Subscribes to:
 *
 *   - `after_provider_response` — refresh `fallbackState` with the latest
 *     HTTP status per key. Used by the abort heuristic (Q23 = B).
 *   - `message_end` — observe the latest assistant result without striking.
 *   - `agent_before_settle` — after Pi exhausts retries and compaction,
 *     switch once per recoverable failure and optionally request a native
 *     continuation on the new model.
 *   - `agent_settled` — clean-run recovery; on legacy hosts that lack the
 *     actionable boundary, also handle failures and replay the last prompt.
 *   - `model_select` — clear the pre-fallback marker if the user has
 *     manually picked another model (so we don't try to "restore" over
 *     their explicit choice). Our own switches and restores leave it alone.
 *
 * Per Q2, every callback early-returns when the global free-only toggle
 * is OFF. Per Q25 = C, the blacklist is preserved across toggle changes
 * so toggling back on immediately benefits from the existing state.
 *
 * A fallback selects the session's active model via `pi.setModel()`;
 * the failed response stays in the transcript.
 */
// @ts-nocheck


import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getProviderRegistry } from "../registry.ts";
import { fallbackState } from "../fallback-state.ts";
import { recordAction } from "../action-log.ts";
import { createLogger, withRunId } from "../logger.ts";
import { isStaleContextError, safeNotify } from "../stale-ctx.ts";
import { createBlacklist, type Blacklist } from "./blacklist.ts";
import { getAutoFallbackConfig } from "./config.ts";
import {
	modelKey,
	rankFallbackCandidates,
	type FallbackCandidate,
	type FallbackScope,
} from "./selection.ts";
import { createNotifier, type Notifier } from "./notify.ts";
import {
	buildAutoContinueContent,
	classifySettledFailure,
	matchesScope,
} from "./settled-decision.ts";
import {
	createStallWatchdog,
	DEFAULT_STALL_TIMEOUT_MS,
} from "./stall-watchdog.ts";
import { registerAutoFallbackCommands, type HistoryEntry } from "./commands.ts";

const _logger = createLogger("auto-fallback");

/** Exposed for `/pi-free-health`. */
interface AutoFallbackStatus {
	enabled: boolean;
	exhausted: boolean;
	blacklistSize: number;
	switchCount: number;
	lastSwitchAt: number | null;
	lastSwitchReason: string | null;
}

/** Max entries kept in the in-memory switch history (Q27 = C). */
const MAX_HISTORY = 50;

/**
 * Loose type for the Model objects pi-coding-agent exposes through
 * `modelRegistry.getAll()`. We only read `provider` + `id` from them.
 */
interface ModelIdentity {
	provider: string;
	id: string;
}

/**
 * Loose type for the registry exposed on `ExtensionContext.modelRegistry`.
 * The official typing is overloaded; we only need two methods.
 */
interface ModelRegistryLike {
	getAll?: () => ModelIdentity[];
	/**
	 * Provider-level auth check. NOTE: this resolves truthy for a provider
	 * whose auth resolves keyless (llm7 per AGENTS.md), so it answers "would
	 * setModel succeed" but NOT "is a credential configured". Prefer
	 * {@link hasConfiguredAuth} when present.
	 */
	getProviderAuth?(provider: string): Promise<unknown>;
	/**
	 * Synchronous "does this provider have a real configured credential"
	 * check (runtime key, stored credential, or env). False for
	 * anonymous-catalog providers with no configured key — the correct
	 * signal for skipping chat-doomed candidates.
	 */
	hasConfiguredAuth?(model: ModelIdentity): boolean;
}

export interface AutoFallbackHandle {
	register(pi: ExtensionAPI): void;
	getStatus(): AutoFallbackStatus;
}

export function createAutoFallback(): AutoFallbackHandle {
	// Fresh state on each createAutoFallback() call (extension reload).
	// The limits resolve live, like scope, restore mode and the stall timeout.
	const blacklist: Blacklist = createBlacklist({
		get ttlMs() {
			return getAutoFallbackConfig().blacklistTtlMs;
		},
		get maxStrikes() {
			return getAutoFallbackConfig().blacklistMaxStrikes;
		},
	});
	const history: HistoryEntry[] = [];
	/**
	 * The user's own pick, kept across chained fallbacks. Armed by the first
	 * switch; cleared only by a genuine user pick or by a restore finishing.
	 */
	let preFallbackModel: { provider: string; modelId: string } | null = null;
	/**
	 * Outstanding recovery-restore flight, if any (generation tag, #576).
	 * At most one: a second dispatch while one is in flight is skipped.
	 * The landing reconciles against this ticket — including a user pick
	 * recorded mid-flight — instead of trusting ambient state.
	 */
	let activeRestore: {
		target: { provider: string; modelId: string };
		userPick: { provider: string; modelId: string } | null;
	} | null = null;
	/**
	 * Target of our own in-flight setModel, matched by VALUE in
	 * model_select (Pi emits model_select for programmatic switches too).
	 * Never windowed: set immediately before the call, consumed on match.
	 */
	let ownSwitchTarget: { provider: string; modelId: string } | null = null;
	let lastSeenCtx: ExtensionContext | undefined;
	let pi: ExtensionAPI | undefined;

	/**
	 * Stream idle watchdog (#728). A provider stream that emits nothing for the
	 * configured window is aborted here and recorded as a stall, so the settled
	 * decision can treat it as a recoverable provider failure instead of
	 * misreading the bare `aborted` as a user cancel. Armed only while a
	 * provider request is streaming, so tool execution is never watched.
	 */
	const stallWatchdog = createStallWatchdog({
		timeoutMs: DEFAULT_STALL_TIMEOUT_MS,
		onStall: () => {
			const ctx = lastSeenCtx;
			if (!ctx) return;
			_logger.info(
				"auto-fallback: provider stream idle; aborting the run as a stall (#728)",
			);
			try {
				ctx.abort();
			} catch (error) {
				_logger.warn("auto-fallback: stall abort failed", {
					error: error instanceof Error ? error.message : String(error),
				});
			}
		},
	});

	/**
	 * The most recent ASSISTANT message observed on `message_end`, kept
	 * until the actionable failure boundary or terminal recovery consumes
	 * it. Internal retries can replace it but never count as strikes.
	 */
	let lastAssistantMessage: AssistantMessageLike | null = null;
	let deferredSwitch: {
		failure: AssistantMessageLike;
		modelKey: string;
	} | null = null;

	/** Minimal assistant-message shape the settled-time logic needs. */
	interface AssistantMessageLike {
		role?: string;
		provider?: string;
		model?: string;
		stopReason?: string;
		errorMessage?: string;
		timestamp?: number;
	}

	// Only the legacy path needs the prompt payload. Native continuation
	// already has the original request, images and tool results in context.
	interface CapturedPrompt {
		text: string;
		images?: unknown[];
	}
	let lastUserPrompt: CapturedPrompt | null = null;
	let autoContinueBudget = 0;
	let budgetInitialized = false;

	// Built lazily on first event (we need a fresh ctx per event, and the
	// notifier config is resolved when the first switch happens so live
	// /toggle-auto-fallback changes apply).
	let notifier: Notifier | undefined;

	function getNotifier(): Notifier {
		if (notifier) return notifier;
		const cfg = getAutoFallbackConfig();
		notifier = createNotifier(() => lastSeenCtx, { level: cfg.notifyLevel });
		return notifier;
	}

	function isAutoFallbackLive(): boolean {
		const current = getAutoFallbackConfig();
		return current.enabled;
	}

	function recordHistory(entry: HistoryEntry): void {
		history.push(entry);
		if (history.length > MAX_HISTORY) {
			history.splice(0, history.length - MAX_HISTORY);
		}
	}

	function candidatesFor(
		failingProvider: string,
		scopeOverride?: FallbackScope,
	): FallbackCandidate[] {
		const cfg = getAutoFallbackConfig();
		const scope: FallbackScope = scopeOverride ?? cfg.scope;
		const registry = getProviderRegistry();
		const out: FallbackCandidate[] = [];
		for (const [providerId, entry] of registry) {
			if (
				!matchesScope(
					providerId,
					scope,
					failingProvider,
					cfg.whitelistProviders,
				)
			) {
				continue;
			}
			for (const m of entry.stored.free) {
				out.push({
					provider: providerId,
					modelId: m.id,
					name: m.name,
					ciScore: null,
				});
			}
		}
		return out;
	}

	async function performSwitch(
		ctx: ExtensionContext,
		failureReason: string,
	): Promise<{ switched: boolean; reason: string }> {
		if (!pi) return { switched: false, reason: "pi-not-registered" };
		const current = ctx.model;
		if (!current) return { switched: false, reason: "no-current-model" };
		const provider = current.provider;
		const modelId = current.id;
		if (!provider || !modelId) {
			return { switched: false, reason: "no-current-model-identity" };
		}

		// NO strike here — the failure handler already recorded the ONE
		// strike for this failure against the assistant message's own
		// provider/model (the correct key even if the user manually
		// switched models mid-run). Striking again here double-counted
		// (instant hard-ban at default max=3) and could blame ctx.model —
		// an innocent bystander when the user moved on before the settle.

		const cfg = getAutoFallbackConfig();
		// Rank candidates by CI score. Prefer the configured scope
		// (provider/whitelist); if that yields nothing and the scope is
		// provider, fall through to a GLOBAL pool so a provider-wide outage
		// still triggers a switch to *any* other free model instead of
		// silently doing nothing.
		const ranked = rankFallbackCandidates(provider, modelId, {
			scope: cfg.scope,
			whitelist: cfg.whitelistProviders,
			blacklist,
			getCandidates: () => candidatesFor(provider, cfg.scope),
		});
		if (ranked.length === 0 && cfg.scope === "provider") {
			ranked.push(
				...rankFallbackCandidates(provider, modelId, {
					scope: "global",
					whitelist: cfg.whitelistProviders,
					blacklist,
					getCandidates: () => candidatesFor(provider, "global"),
				}),
			);
		}

		if (ranked.length === 0) {
			const exhausted = noCandidatesAvailable();
			// Best-effort: the session may have been replaced while the
			// candidate auth checks above were awaiting (#509).
			safeNotify(
				ctx,
				exhausted
					? `Auto-fallback: no other free model available (provider ${provider} exhausted) — staying on ${provider}/${modelId}.`
					: `Auto-fallback: no alternative free model for ${provider}/${modelId}.`,
				"warning",
			);
			return { switched: false, reason: "no-candidate" };
		}

		const registry = ctx.modelRegistry as ModelRegistryLike | undefined;
		const allModels = registry?.getAll?.() ?? [];
		// Try each candidate in CI-score order. Skip providers that have no
		// usable auth — pi.setModel() rejects those with "No API key", so we
		// must not waste a switch attempt (and the resulting warning) on a
		// provider the user hasn't configured.
		let tried = 0;
		for (const cand of ranked) {
			const newModel = allModels.find(
				(m) => m.provider === cand.provider && m.id === cand.modelId,
			);
			if (!newModel) {
				blacklist.recordFailure(
					modelKey(cand.provider, cand.modelId),
					"not-in-catalog",
				);
				continue;
			}
			// Provider auth resolution can reject (no usable credential); treat
			// a throw the same as "no auth" and skip the candidate.
			let hasAuth = true;
			if (registry?.hasConfiguredAuth) {
				// Preferred: strict "configured credential" check. Anonymous
				// public-catalog providers (truthy keyless auth) fail this,
				// which is the point — switching to an unconfigured provider
				// just produces a 401 on the next turn.
				hasAuth = registry.hasConfiguredAuth(newModel);
			} else if (registry?.getProviderAuth) {
				// Degrade gracefully on registries without hasConfiguredAuth:
				// the provider-level check (may pass anonymous catalogs).
				try {
					hasAuth = !!(await registry.getProviderAuth(cand.provider));
				} catch {
					hasAuth = false;
				}
			}
			if (!hasAuth) {
				// Provider has no usable auth (e.g. needs an API key). Skip it
				// and remember not to retry it this session window.
				blacklist.recordFailure(
					modelKey(cand.provider, cand.modelId),
					"no-auth",
				);
				tried++;
				continue;
			}
			// Tag our own switch so model_select can tell it apart from an
			// explicit user pick (Pi emits model_select for both, #576).
			ownSwitchTarget = { provider: cand.provider, modelId: cand.modelId };
			// Remember the user's original pick so we can (optionally) restore
			// it later. Arm before the call: a user pick landing while Pi awaits
			// model_select handlers must clear the marker, not be overwritten by
			// it. If Pi rejects the switch the marker names the current model,
			// which restores nothing.
			preFallbackModel ??= { provider, modelId };
			const ok = await safeSetModel(newModel);
			if (
				ownSwitchTarget &&
				ownSwitchTarget.provider === cand.provider &&
				ownSwitchTarget.modelId === cand.modelId
			) {
				ownSwitchTarget = null;
			}
			if (!ok) {
				blacklist.recordFailure(
					modelKey(cand.provider, cand.modelId),
					"setModel-rejected",
				);
				tried++;
				continue;
			}

			recordHistory({
				at: Date.now(),
				fromKey: modelKey(provider, modelId),
				toKey: modelKey(cand.provider, cand.modelId),
				reason: failureReason,
				recovered: false,
			});
			getNotifier().recordSwitch({
				fromKey: modelKey(provider, modelId),
				toKey: modelKey(cand.provider, cand.modelId),
				reason: failureReason,
				at: Date.now(),
			});
			_logger.info(
				`auto-fallback: switched ${modelKey(provider, modelId)} → ${modelKey(cand.provider, cand.modelId)} (reason=${failureReason})`,
			);
			recordAction(
				"fallback",
				`${modelKey(provider, modelId)} → ${modelKey(cand.provider, cand.modelId)} (${failureReason})`,
			);

			return { switched: true, reason: failureReason };
		}

		// We had candidates but none were switchable (all lacked auth or
		// rejected the switch).
		// Best-effort: the session may have been replaced during the switch
		// attempts above (#509).
		safeNotify(
			ctx,
			`Auto-fallback: no switchable free model available (tried ${tried} candidate${tried === 1 ? "" : "s"}; the rest need an API key or rejected the switch).`,
			"warning",
		);
		return { switched: false, reason: "no-switchable-candidate" };
	}

	function maybeRestorePreFallback(ctx: ExtensionContext): void {
		const cfg = getAutoFallbackConfig();
		if (cfg.restoreMode === "manual") return;
		if (!preFallbackModel) return;
		if (!ctx.model) return;
		if (
			ctx.model.provider === preFallbackModel.provider &&
			ctx.model.id === preFallbackModel.modelId
		) {
			preFallbackModel = null;
			return;
		}
		const allModels =
			(ctx.modelRegistry as ModelRegistryLike | undefined)?.getAll?.() ?? [];
		const restoreModel = allModels.find(
			(m) =>
				m.provider === preFallbackModel?.provider &&
				m.id === preFallbackModel?.modelId,
		);
		if (!restoreModel) {
			preFallbackModel = null;
			return;
		}
		// Single outstanding flight: a second dispatch while one is in
		// flight would double-switch to the same target. Skip; the next
		// clean settle re-dispatches if still needed (#576).
		if (activeRestore) {
			_logger.debug(
				"auto-fallback: restore already in flight; skipping duplicate",
			);
			return;
		}
		const target = {
			provider: preFallbackModel.provider,
			modelId: preFallbackModel.modelId,
		};
		const flight = {
			target,
			userPick: null as { provider: string; modelId: string } | null,
		};
		activeRestore = flight;
		void safeSetModel(restoreModel).then((ok) => {
			// Orphaned by session start: a newer cycle owns reconciliation;
			// the next clean settle re-dispatches if still needed.
			if (activeRestore !== flight) return;
			activeRestore = null;
			// Never clear a newer episode's marker: only the ticket's own
			// target may be retired here (#576).
			if (
				preFallbackModel &&
				preFallbackModel.provider === target.provider &&
				preFallbackModel.modelId === target.modelId
			) {
				preFallbackModel = null;
			}
			if (!ok) {
				_logger.debug("auto-fallback: restore setModel failed", {
					model: modelKey(target.provider, target.modelId),
				});
				return;
			}
			const pick = flight.userPick;
			if (!pick) {
				_logger.info(
					`auto-fallback: restored ${target.provider}/${target.modelId} after recovery`,
				);
				return;
			}
			// The user explicitly moved during our flight. A pick that
			// failed since is stale intent — stay where the machinery put
			// us. Otherwise honor it: setModel to the current model is a
			// Pi-side no-op, so this is safe however the race resolved.
			if (blacklist.isBlacklisted(modelKey(pick.provider, pick.modelId))) {
				_logger.debug(
					"auto-fallback: user pick failed since; keeping current model",
					{
						model: modelKey(pick.provider, pick.modelId),
					},
				);
				return;
			}
			const pickModel = allModels.find(
				(m) => m.provider === pick.provider && m.id === pick.modelId,
			);
			if (!pickModel) {
				_logger.warn(
					"auto-fallback: user pick no longer in catalog; keeping current model",
					{
						model: modelKey(pick.provider, pick.modelId),
					},
				);
				return;
			}
			void safeSetModel(pickModel).then((repaired) => {
				if (!repaired) {
					_logger.warn("auto-fallback: failed to restore user selection", {
						model: modelKey(pick.provider, pick.modelId),
					});
					return;
				}
				_logger.info(
					`auto-fallback: restored user-selected ${pick.provider}/${pick.modelId} over a stale auto-restore`,
				);
				recordAction(
					"fallback",
					`${target.provider}/${target.modelId} → ${pick.provider}/${pick.modelId} (repair-user-pick)`,
				);
				getNotifier().recordSwitch({
					fromKey: modelKey(target.provider, target.modelId),
					toKey: modelKey(pick.provider, pick.modelId),
					reason: "repair-user-pick",
					at: Date.now(),
				});
			});
		});
	}

	function noCandidatesAvailable(): boolean {
		const cfg = getAutoFallbackConfig();
		const registry = getProviderRegistry();
		const failingProvider = lastSeenCtx?.model?.provider;
		let hasAny = false;
		for (const [providerId, entry] of registry) {
			if (
				!matchesScope(
					providerId,
					cfg.scope,
					failingProvider,
					cfg.whitelistProviders,
				)
			) {
				continue;
			}
			for (const m of entry.stored.free) {
				const key = modelKey(providerId, m.id);
				if (!blacklist.isBlacklisted(key)) {
					hasAny = true;
					break;
				}
			}
			if (hasAny) break;
		}
		return !hasAny;
	}

	async function safeSetModel(model: unknown): Promise<boolean> {
		if (!pi) return false;
		try {
			return await pi.setModel(
				model as Parameters<ExtensionAPI["setModel"]>[0],
			);
		} catch (err) {
			const name = err instanceof Error ? err.name : String(err);
			if (name === "AbortError") return false;
			// A stale pi/ctx just means the session moved on mid-switch
			// (#509) — not a provider failure worth warning about.
			if (isStaleContextError(err)) {
				_logger.info("auto-fallback: setModel skipped, session changed", {
					error: err instanceof Error ? err.message : String(err),
				});
				return false;
			}
			_logger.warn("auto-fallback: setModel threw", {
				error: err instanceof Error ? err.message : String(err),
			});
			return false;
		}
	}

	/**
	 * Re-issue the captured user prompt on the now-active model. Called from
	 * `agent_settled` on legacy hosts after a successful fallback switch.
	 * Disable `expandPromptTemplates` to avoid expanding the prompt twice.
	 */
	function safeSendUserMessage(content: string | unknown[]): void {
		if (!pi) return;
		// SAFETY: pi's runtime instance exposes `sendUserMessage` (the TUI
		// prompt path) but the extension-facing `ExtensionAPI` type omits it,
		// so the access is duck-typed and feature-detected via `typeof` —
		// the invariant is that we only call it when the property exists,
		// and we never send non-prompt content.
		const sender = (
			pi as unknown as {
				sendUserMessage?: (
					content: unknown,
					options?: { expandPromptTemplates?: boolean },
				) => Promise<unknown> | void;
			}
		).sendUserMessage;
		if (typeof sender !== "function") return;
		try {
			void sender(content, { expandPromptTemplates: false });
		} catch (err) {
			// A stale pi just means the session moved on before the replay
			// could dispatch (#509) — not worth warning about.
			if (isStaleContextError(err)) {
				_logger.info("auto-fallback: auto-continue skipped, session changed", {
					error: err instanceof Error ? err.message : String(err),
				});
				return;
			}
			_logger.warn("auto-fallback: sendUserMessage threw", {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	async function switchAfterFailure(
		ctx: ExtensionContext,
		lastAssistant: AssistantMessageLike | null,
		stalled = false,
	): Promise<boolean> {
		if (!lastAssistant || !isAutoFallbackLive() || !ctx.model) return false;
		const failure = classifySettledFailure(
			lastAssistant,
			ctx.model.provider,
			ctx.model.id,
			(provider, modelId) => fallbackState.getLastStatus(provider, modelId),
			{ stalled },
		);
		if (!failure) return false;
		blacklist.recordFailure(failure.key, failure.reason);
		return (await performSwitch(ctx, failure.reason)).switched;
	}

	function takeContinuationBudget(): boolean {
		const cfg = getAutoFallbackConfig();
		if (!budgetInitialized) {
			autoContinueBudget = cfg.autoContinueMax;
			budgetInitialized = true;
		}
		if (!cfg.enabled || !cfg.autoContinue || autoContinueBudget <= 0)
			return false;
		autoContinueBudget--;
		_logger.info(
			`auto-fallback: requesting auto-continuation (budget remaining: ${autoContinueBudget})`,
		);
		return true;
	}

	async function atFallbackBoundary<T>(
		work: () => Promise<T>,
	): Promise<T | undefined> {
		try {
			return await withRunId(work);
		} catch (error) {
			// A replaced/reloaded session invalidates this decision (#509).
			if (!isStaleContextError(error)) throw error;
			_logger.info(
				"auto-fallback: session changed mid-settle; dropping fallback work",
				{
					error: error instanceof Error ? error.message : String(error),
				},
			);
			return undefined;
		}
	}

	return {
		register(extensionPi: ExtensionAPI) {
			pi = extensionPi;

			registerAutoFallbackCommands(extensionPi, {
				blacklist,
				getHistory: () => history.slice(),
				isEnabled: isAutoFallbackLive,
				isExhausted: () => blacklist.size() > 0 && noCandidatesAvailable(),
			});

			extensionPi.on("session_start", () => {
				lastUserPrompt = null;
				lastAssistantMessage = null;
				deferredSwitch = null;
				budgetInitialized = false;
				// A newer cycle owns reconciliation from here; an orphaned
				// landing reconciles nothing (#576).
				activeRestore = null;
				ownSwitchTarget = null;
			});

			extensionPi.on("agent_start", (_event, ctx) => {
				lastSeenCtx = ctx;
				// A new run starts clean: a previous trip belongs to the old run.
				stallWatchdog.reset();
				// Queued work started another run, superseding the old failure.
				deferredSwitch = null;
			});

			// Watch only the provider stream (#728): arm before the request,
			// restart on every delta, disarm when the message ends. Tool
			// execution is never watched, so a slow tool cannot be mistaken
			// for a stalled stream.
			extensionPi.on("before_provider_request", (_event, ctx) => {
				lastSeenCtx = ctx;
				if (!isAutoFallbackLive()) return;
				stallWatchdog.arm(getAutoFallbackConfig().stallTimeoutMs);
			});

			extensionPi.on("message_update", () => {
				stallWatchdog.touch();
			});

			// Capture the user's most recent prompt so we can replay it on
			// the new model after an auto-fallback switch (see safeSendUserMessage).
			extensionPi.on("before_agent_start", (event, ctx) => {
				lastSeenCtx = ctx;
				// A new run supersedes a legacy replay still awaiting a switch.
				lastUserPrompt = null;
				const e = event as { prompt?: string; images?: unknown[] };
				if (e && typeof e.prompt === "string") {
					// CapturedPrompt stays Pi-compatible (no undefined
					// members): omit images instead of assigning undefined.
					lastUserPrompt = { text: e.prompt };
					if (e.images !== undefined) lastUserPrompt.images = e.images;
				}
			});

			extensionPi.on("after_provider_response", (event, ctx) => {
				lastSeenCtx = ctx;
				if (!isAutoFallbackLive()) return;
				const provider = ctx.model?.provider;
				const modelId = ctx.model?.id;
				if (!provider || !modelId) return;
				// Observation only. Pi can emit several attempts before one
				// fallback decision; only that decision can record a strike.
				fallbackState.recordResponse(provider, modelId, event.status);
			});

			// message_end is an observation point only: it records the run's
			// latest assistant message for the settled-time decisions, and
			// records NO strikes. (Striking here would (a) multi-count one
			// failure together with the settled-time strike and (b) burn
			// strikes on user-initiated aborts — Esc on a slow stream —
			// violating convention #15: aborts are expected, not failures.)
			extensionPi.on("message_end", (event, ctx) => {
				lastSeenCtx = ctx;
				stallWatchdog.disarm();
				if (!isAutoFallbackLive()) return;
				const msg = (
					event as {
						message?: AssistantMessageLike;
					}
				).message;
				if (!msg || msg.role !== "assistant") return;
				lastAssistantMessage = msg;
			});

			// Pi registers arbitrary event names; older hosts simply never emit
			// this hook. Consume failures here before awaiting anything so the
			// subsequent notification only sees a deliberately deferred switch.
			extensionPi.on("agent_before_settle", (event, ctx) =>
				atFallbackBoundary(async () => {
					lastSeenCtx = ctx;
					const lastAssistant = lastAssistantMessage;
					// Pi skips this hook if Escape requested a run abort before
					// settlement. Here, "aborted" describes the assistant message,
					// not the run's cancellation state.
					if (
						lastAssistant?.stopReason !== "error" &&
						lastAssistant?.stopReason !== "aborted"
					)
						return;
					lastAssistantMessage = null;
					if (event.outcome === "completed" || event.continue) return;
					if (
						event.context.pendingMessages.length > 0 ||
						ctx.hasPendingMessages()
					) {
						// Pending context may flush without requesting a turn. In
						// that case switch at settlement, but never replay there.
						const model = ctx.model;
						if (model)
							deferredSwitch = {
								failure: lastAssistant,
								modelKey: modelKey(model.provider, model.id),
							};
						return;
					}
					// Pi awaits model_select handlers and offers no cancellable
					// setModel. Let Pi suppress continuation on abort; racing the
					// switch could let an outstanding selection land after abort.
					if (!(await switchAfterFailure(ctx, lastAssistant))) return;
					if (ctx.hasPendingMessages()) return;
					if (event.context.canContinue) {
						return takeContinuationBudget() ? { continue: true } : undefined;
					}

					// Like Pi's own retries, omit the final failed assistant
					// response from model context, but keep it in raw history.
					// Pi commits drafts even on abort, so never append a prompt.
					const tail = event.context.llmMessages.at(-1);
					const parent = event.context.llmMessages.at(-2);
					if (
						tail?.role !== "assistant" ||
						tail.stopReason !== lastAssistant.stopReason ||
						tail.provider !== lastAssistant.provider ||
						tail.model !== lastAssistant.model ||
						tail.timestamp !== lastAssistant.timestamp ||
						(parent?.role !== "user" && parent?.role !== "toolResult")
					)
						return;
					const failureEntry = event.context.contextEntries.find(
						({ messages }) => messages.includes(tail),
					);
					if (
						failureEntry?.sourceEntry.type !== "message" ||
						!takeContinuationBudget()
					)
						return;
					return {
						entries: [
							...event.entries,
							{
								type: "context_edit" as const,
								targetId: failureEntry.sourceEntry.id,
								replacement: null,
							},
						],
						continue: true,
					};
				}),
			);

			extensionPi.on("agent_settled", (event, ctx) =>
				atFallbackBoundary(async () => {
					lastSeenCtx = ctx;
					const lastAssistant = lastAssistantMessage;
					lastAssistantMessage = null;
					const deferred = deferredSwitch;
					deferredSwitch = null;
					// Read the trip before resetting: it identifies THIS run.
					const stalled = stallWatchdog.tripped();
					stallWatchdog.reset();
					// The watchdog's own abort is a provider failure, not a cancel
					// (#728). Pi skips agent_before_settle for aborted runs, so a
					// stall can only be handled here.
					if (event.aborted && !stalled) return;
					if (!isAutoFallbackLive() || !ctx.model) return;
					if (deferred) {
						if (
							deferred.modelKey === modelKey(ctx.model.provider, ctx.model.id)
						) {
							await switchAfterFailure(ctx, deferred.failure);
						}
						return;
					}
					if (
						lastAssistant != null &&
						lastAssistant.stopReason !== "error" &&
						lastAssistant.stopReason !== "aborted"
					) {
						autoContinueBudget = getAutoFallbackConfig().autoContinueMax;
						budgetInitialized = true;
						const key = modelKey(ctx.model.provider, ctx.model.id);
						const entry = [...history].reverse().find((h) => h.toKey === key);
						if (entry && !entry.recovered) {
							entry.recovered = true;
							// The failed model, not the landing model, has strikes.
							blacklist.clear(entry.fromKey);
							getNotifier().clearStatus();
							maybeRestorePreFallback(ctx);
						}
						return;
					}

					// Legacy host or stall abort: no actionable boundary consumed
					// this failure.
					const prompt = lastUserPrompt;
					if (!(await switchAfterFailure(ctx, lastAssistant, stalled))) return;
					const content = buildAutoContinueContent(prompt);
					if (
						prompt === lastUserPrompt &&
						content &&
						takeContinuationBudget()
					) {
						safeSendUserMessage(content);
					}
				}),
			);

			extensionPi.on("model_select", (_event, ctx) => {
				lastSeenCtx = ctx;
				// A later selection supersedes the failure even if its model key matches.
				deferredSwitch = null;
				if (!ctx.model) return;
				const picked = { provider: ctx.model.provider, modelId: ctx.model.id };
				const isPicked = (
					model: { provider: string; modelId: string } | null | undefined,
				) =>
					model?.provider === picked.provider &&
					model.modelId === picked.modelId;
				if (isPicked(ownSwitchTarget)) {
					// Our own switch landing: consume the tag. The marker keeps
					// naming the user's pick across chained fallbacks.
					ownSwitchTarget = null;
					return;
				}
				// Our own restore landing: its continuation owns the marker,
				// which may already belong to a newer episode (#576).
				if (isPicked(activeRestore?.target)) return;
				// Genuine user pick. During a restore flight, reconcile at
				// landing instead of losing the race (#576).
				if (activeRestore) activeRestore.userPick = picked;
				if (!isPicked(preFallbackModel)) preFallbackModel = null;
			});
		},

		getStatus(): AutoFallbackStatus {
			const cfg = getAutoFallbackConfig();
			const last = history.at(-1) ?? null;
			return {
				enabled: cfg.enabled,
				exhausted: blacklist.size() > 0 && noCandidatesAvailable(),
				blacklistSize: blacklist.size(),
				switchCount: history.length,
				lastSwitchAt: last?.at ?? null,
				lastSwitchReason: last?.reason ?? null,
			};
		},
	};
}
