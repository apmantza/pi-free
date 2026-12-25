/**
 * Pi-Free Providers Index
 *
 * Provides free model filtering for ALL providers (built-in + extension)
 * plus unique free/paid providers not covered by pi's built-in providers.
 *
 * The unique provider list is defined in `UNIQUE_PROVIDERS` below; see
 * `README.md` for the full provider catalog.
 */

// MUST be the first import: its module body captures the startup timing
// origin (performance.now()) at module scope, and ES modules evaluate
// imports depth-first in declaration order — so the clock starts before any
// provider module below executes. Do not reorder above/below casually.
import {
	beginSessionStart,
	beginStartup,
	endPhase,
	finalizeStartup,
	formatStartupSummary,
	logStartupSummary,
	startPhase,
	timeProvider,
} from "./lib/startup-timing.ts";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import type {
	ExtensionAPI,
	ExtensionContext,
	ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import { PROVIDER_OPENROUTER } from "./constants.ts";
import {
	applyHidden,
	isProviderHidden,
	saveGlobalFreeOnly,
	setProviderHidden,
} from "./config.ts";
import { setupBuiltInProviderToggles } from "./lib/built-in-toggle.ts";
import {
	applyOpenRouterView,
	isOpenRouterFreeModel,
	type OpenRouterCatalogSource,
	setupOpenRouterFreeView,
} from "./lib/openrouter-free-view.ts";
import { recordAction } from "./lib/action-log.ts";
import { createLogger, flushLogsSync, withRunId } from "./lib/logger.ts";
import {
	processQuotaResponse,
	formatQuotaStatus,
} from "./lib/quota-monitor.ts";
import { fallbackState } from "./lib/fallback-state.ts";
import { createAutoFallback } from "./lib/auto-fallback/index.ts";
import { registerAutoFallbackStatusGetter } from "./lib/auto-fallback-status.ts";
import { formatHealthReport, formatPiAiResolutionLines } from "./lib/health.ts";
import { logWireSignature } from "./lib/wire-signature.ts";
import {
	startModelCall,
	recordModelCall,
	getAllTelemetry,
	getProviderErrorCounts,
	getTelemetryPath,
	clearTelemetry,
	flushTelemetry,
	recordPiAiDiagnostics,
} from "./lib/telemetry.ts";
import { buildUsageReport, formatSessionRequests } from "./lib/usage-report.ts";
import { describePiAiResolution } from "./lib/pi-ai-loader.ts";
import {
	applyFilterToProvider,
	applyGlobalFilter,
	getGlobalFreeOnly,
	getProviderRegistry,
	isFreeModel,
	registerWithGlobalToggle,
} from "./lib/registry.ts";
import { setupOpenCodeFreeGateTools } from "./lib/glob-tool.ts";
import { setupOpenCodeReadiness } from "./lib/opencode-readiness.ts";
import { saveOrNotify } from "./lib/save-or-notify.ts";
import {
	isStaleContextError,
	type NotifyCtxLike,
	safeNotify,
} from "./lib/stale-ctx.ts";
// Import unique provider extensions (only providers NOT built into pi)
import cline from "./providers/cline/cline.ts";
import kilo from "./providers/kilo/kilo.ts";
import llm7 from "./providers/llm7/llm7.ts";
import deepinfra from "./providers/deepinfra/deepinfra.ts";
import fastrouter from "./providers/fastrouter/fastrouter.ts";
import requesty from "./providers/requesty/requesty.ts";
import stepfun from "./providers/stepfun/stepfun.ts";
import gmi from "./providers/gmi/gmi.ts";
import agnes from "./providers/agnes/agnes.ts";
import sambanova from "./providers/sambanova/sambanova.ts";
import novita from "./providers/novita/novita.ts";
import venice from "./providers/venice/venice.ts";
import infron from "./providers/infron/infron.ts";
import merge from "./providers/merge/merge.ts";
import commandcode from "./providers/commandcode/commandcode.ts";
import routeway from "./providers/routeway/routeway.ts";
import opengateway from "./providers/opengateway/opengateway.ts";
import tokenRouter from "./providers/tokenrouter/tokenrouter.ts";
import ollama from "./providers/ollama/ollama.ts";
import zenmux from "./providers/zenmux/zenmux.ts";
import bai from "./providers/bai/bai.ts";
import anyapi from "./providers/anyapi/anyapi.ts";
import orcarouter from "./providers/orcarouter/orcarouter.ts";
import xkiro from "./providers/xkiro/xkiro.ts";
import inferx from "./providers/inferx/inferx.ts";
import amdTokenlab from "./providers/amd-tokenlab/amd-tokenlab.ts";
import trustedrouter from "./providers/trustedrouter/trustedrouter.ts";

/**
 * Single source of truth for unique provider extensions (providers NOT
 * built into pi). Each entry is an async function that registers its
 * provider with pi. Add a new provider by:
 *   1. Adding the import above
 *   2. Adding an entry to this array
 *   3. Adding the provider constant + getter to constants.ts and config.ts
 */
const UNIQUE_PROVIDERS: ReadonlyArray<(pi: ExtensionAPI) => Promise<void>> = [
	kilo,
	ollama,
	cline,
	zenmux,
	llm7,
	deepinfra,
	sambanova,
	novita,
	venice,
	infron,
	merge,
	commandcode,
	fastrouter,
	requesty,
	stepfun,
	gmi,
	agnes,
	routeway,
	opengateway,
	tokenRouter,
	anyapi,
	bai,
	orcarouter,
	xkiro,
	inferx,
	amdTokenlab,
	trustedrouter,
];

const _logger = createLogger("pi-free");

// =============================================================================
// Initialization Guard
// =============================================================================

/**
 * ExtensionAPI identity that global event handlers were last registered for.
 *
 * A reload creates a NEW runner (fresh ExtensionAPI) while this module's state
 * can survive — the same host behavior lib/built-in-toggle.ts and
 * lib/native-provider.ts key their guards on. The new runner must receive the
 * handlers again or it would run with no /toggle-free, /free-providers, quota
 * monitoring, or telemetry at all. Guarding on identity keeps same-runner
 * re-entry (which would otherwise accumulate duplicate pi.on() handlers —
 * pi.on() is additive with no unsubscribe API) from double-registering.
 */
let handlersRegisteredFor: ExtensionAPI | undefined;

// =============================================================================
// Global Commands
// =============================================================================

function setupGlobalCommands(pi: ExtensionAPI) {
	// Runs one /toggle-free after the other: each flips the mode the previous
	// one left, which it only has once that one saved and applied it (#756).
	let lastGlobalToggle: Promise<void> = Promise.resolve();

	// /toggle-free - Global free-only mode toggle
	pi.registerCommand("toggle-free", {
		description: "Toggle global free-only mode for all providers",
		handler: async (_args, ctx) => {
			// One run tag for the whole fan-out; the action ring keeps the
			// user-pasteable summary (file log carries the per-provider trace).
			withRunId(() => {
				lastGlobalToggle = lastGlobalToggle
					.then(() => runGlobalToggle(ctx))
					.catch((error) => {
						_logger.error("/toggle-free failed", {
							error: error instanceof Error ? error.message : String(error),
						});
					});
			});
		},
	});

	// /toggle-free body, extracted so the whole fan-out shares one run tag.
	async function runGlobalToggle(
		ctx: NotifyCtxLike & { modelRegistry: OpenRouterCatalogSource },
	): Promise<void> {
		const current = getGlobalFreeOnly();
		const next = !current;
		// Save first (this also clears the per-provider choices, #510): views
		// resolve those choices from disk, so switching without a save would
		// apply half the toggle.
		const done = await saveOrNotify(ctx, "Free-only mode", () =>
			saveGlobalFreeOnly(next),
		);
		if (!done) return;
		applyGlobalFilter(next);
		// Pi's built-in OpenRouter is not in the provider registry (it is
		// Pi's provider, not a pi-free one); switch its filter-only view too.
		// This body runs detached (`void`) after the flag is saved: a throw
		// here must not skip the toast and recordAction or go unhandled.
		try {
			applyOpenRouterView(pi, ctx.modelRegistry);
		} catch (error) {
			const detail = {
				error: error instanceof Error ? error.message : String(error),
			};
			if (isStaleContextError(error)) {
				// #509: the session was replaced while the config write waited.
				// The saved view applies from the next session start or toggle;
				// the replacement session may already show the previous one.
				_logger.info(
					"session changed during /toggle-free; OpenRouter view left to the next session",
					detail,
				);
			} else {
				_logger.warn("/toggle-free: OpenRouter view not switched", detail);
				safeNotify(
					ctx,
					"openrouter: could not switch its free view; Pi's provider is unchanged (see ~/.pi/free.log)",
					"warning",
				);
			}
		}

		const registry = getProviderRegistry();
		const providerCount = registry.size;

		if (next) {
			const totalFree = [...registry].reduce(
				(sum, [id, e]) => sum + applyHidden(e.stored.free, id).length,
				0,
			);
			safeNotify(
				ctx,
				`Free-only mode: ON (${totalFree} free models across ${providerCount} providers)`,
				"info",
			);
		} else {
			const totalAll = [...registry].reduce(
				(sum, [id, e]) =>
					sum +
					applyHidden(
						e.stored.all.length > 0 ? e.stored.all : e.stored.free,
						id,
					).length,
				0,
			);
			safeNotify(
				ctx,
				`Free-only mode: OFF (all ${totalAll} models visible across ${providerCount} providers)`,
				"info",
			);
		}
		recordAction(
			"toggle",
			`global free-only ${current ? "ON→OFF" : "OFF→ON"} (${providerCount} providers)`,
		);
	}

	// /hide-provider <id> — hide every model of one provider (#572).
	// The models stay configured; they vanish from the picker until
	// /show-provider restores them. One shared store with per-model
	// hidden_models, so both share the cross-process config lock.
	pi.registerCommand("hide-provider", {
		description: "Hide all models of a provider (usage: /hide-provider <id>)",
		handler: async (args, ctx) => {
			await setProviderVisibility(args, true, ctx);
		},
	});

	// /show-provider <id> — reveal a provider hidden by /hide-provider.
	pi.registerCommand("show-provider", {
		description: "Show all models of a provider (usage: /show-provider <id>)",
		handler: async (args, ctx) => {
			await setProviderVisibility(args, false, ctx);
		},
	});

	async function setProviderVisibility(
		args: string,
		hidden: boolean,
		ctx: NotifyCtxLike,
	): Promise<void> {
		const providerId = args.trim().split(/\s+/u)[0] ?? "";
		if (!providerId) {
			ctx.ui.notify(
				`Usage: /${hidden ? "hide" : "show"}-provider <provider-id>`,
				"warning",
			);
			return;
		}
		const entry = getProviderRegistry().get(providerId);
		if (!entry) {
			ctx.ui.notify(`Unknown provider: ${providerId}`, "warning");
			return;
		}
		if (isProviderHidden(providerId) === hidden) {
			ctx.ui.notify(
				`${providerId} is already ${hidden ? "hidden" : "visible"}`,
				"info",
			);
			return;
		}
		const done = await saveOrNotify(ctx, `${providerId} visibility`, () =>
			setProviderHidden(providerId, hidden),
		);
		if (!done) return;
		// Re-apply this provider's view so the change is live: native providers
		// re-run filterModels (which calls applyHidden) on invalidate. Only this
		// one: on Oh My Pi each re-applied provider can cost a catalog request.
		applyFilterToProvider(providerId, entry);
		ctx.ui.notify(
			`${providerId}: ${hidden ? "hidden from the model picker" : "visible again"}`,
			"info",
		);
		recordAction(
			"toggle",
			`provider ${providerId} ${hidden ? "hidden" : "shown"}`,
		);
	}

	// /free-providers - Show free model counts by provider
	pi.registerCommand("free-providers", {
		description: "Show free/paid model counts for all pi-free providers",
		handler: async (_args, ctx) => {
			const lines = ["📊 Pi-Free Providers:", ""];
			const registry = getProviderRegistry();

			// Freemium providers - all models share a free tier quota
			const freemiumProviders = new Set(["sambanova", "ollama-cloud"]);
			// Trial credit providers - one-time credits, otherwise paid
			const trialCreditProviders = new Set(["deepinfra"]);

			for (const [id, entry] of registry) {
				const free = applyHidden(entry.stored.free, id).length;
				const all = applyHidden(entry.stored.all, id).length || free;
				const indicator = entry.hasKey ? "🔑" : "🆓";
				const paid = all - free;

				if (freemiumProviders.has(id)) {
					// Freemium: all models share a free tier (e.g., 1,000 reqs/month)
					lines.push(`${indicator} ${id}: ${all} models (freemium)`);
				} else if (trialCreditProviders.has(id)) {
					// Trial credit: one-time credits, otherwise paid
					lines.push(`${indicator} ${id}: ${all} models ($5 trial credit)`);
				} else if (paid === 0 && free > 0) {
					// All models are actually free
					lines.push(`${indicator} ${id}: ${free} free models`);
				} else {
					// Mix of free and paid
					lines.push(
						`${indicator} ${id}: ${free} free / ${paid} paid (${all} total)`,
					);
				}
			}

			if (registry.size === 0) {
				lines.push("(No providers registered yet)");
			}

			ctx.ui.notify(lines.join("\n"), "info");
		},
	});

	// /free-usage — Requests and tokens per provider
	pi.registerCommand("free-usage", {
		description:
			"Show requests and tokens used per pi-free provider (session, 24 hours, 30 days)",
		handler: async (_args, ctx) => {
			ctx.ui.notify(await buildUsageReport(ctx), "info");
		},
	});

	// /telemetry — Show model telemetry data
	pi.registerCommand("free-telemetry", {
		description:
			"Show real-world performance data for free models (tokens/s, latency, success rate)",
		handler: async (_args, ctx) => {
			const allTelemetry = getAllTelemetry();
			const entries = Object.entries(allTelemetry);

			if (entries.length === 0) {
				ctx.ui.notify(
					"No telemetry data yet. Use some free models first!",
					"info",
				);
				return;
			}

			// Sort by total calls descending
			entries.sort((a, b) => b[1].totalCalls - a[1].totalCalls);

			const lines = ["📊 Model Telemetry:", ""];
			lines.push(
				"Model".padEnd(40) +
					" " +
					"Calls".padEnd(6) +
					" " +
					"OK%".padEnd(6) +
					" " +
					"Lat".padEnd(7) +
					" " +
					"tok/s".padEnd(7) +
					" " +
					"Cost",
			);
			lines.push(`─`.repeat(75));

			for (const [key, t] of entries.slice(0, 20)) {
				const name = key.length > 38 ? key.slice(0, 35) + "..." : key;
				const calls = String(t.totalCalls).padStart(5);
				const ok = `${t.successRate}%`.padStart(5);
				const lat =
					t.avgLatencyMs > 0
						? `${t.avgLatencyMs}ms`.padStart(6)
						: "—".padStart(6);
				const tps =
					t.avgTokensPerSecond > 0
						? `${t.avgTokensPerSecond}`.padStart(6)
						: "—".padStart(6);
				const cost =
					t.totalCost > 0
						? `$${t.totalCost.toFixed(4)}`.padStart(8)
						: "free".padStart(8);
				lines.push(`${name.padEnd(40)} ${calls} ${ok} ${lat} ${tps} ${cost}`);
			}

			lines.push("", `File: ${getTelemetryPath()}`);

			// M2 (#437): aggregate auth-failure counts (401/403) per provider from
			// recorded telemetry — status classes only, never error bodies.
			const authFailures = getProviderErrorCounts();
			const authLines: string[] = [];
			for (const [provider, counts] of authFailures) {
				const total =
					counts["401"] + counts["403"] + counts["429"] + counts["5xx"];
				if (total === 0) continue;
				authLines.push(
					`  ${provider}: 401×${counts["401"]}, 403×${counts["403"]}, 429×${counts["429"]}, 5xx×${counts["5xx"]}`,
				);
			}
			if (authLines.length > 0) {
				lines.push("", "Failures by class:", ...authLines);
			}

			// pi-ai resolution (#585): the install-layout diagnosis that a stack
			// trace alone never carried (#581/#510/#448). Live probe, same
			// formatter as /pi-free-health so the two cannot drift.
			lines.push("", ...formatPiAiResolutionLines(describePiAiResolution()));

			ctx.ui.notify(lines.join("\n"), "info");
		},
	});

	// /clear-free-telemetry — Clear all telemetry data
	pi.registerCommand("clear-free-telemetry", {
		description: "Clear all model telemetry data",
		handler: async (_args, ctx) => {
			if (await clearTelemetry()) {
				ctx.ui.notify("Telemetry data cleared", "info");
				return;
			}
			ctx.ui.notify(
				`Telemetry cleared for this session, but ${getTelemetryPath()} could not be updated. pi-free tries again after the next model call.`,
				"warning",
			);
		},
	});
	// /pi-free-health — Show a credential-free diagnostic report and log path
	pi.registerCommand("pi-free-health", {
		description:
			"Show pi-free health, startup issues, and the diagnostic log path",
		handler: async (_args, ctx) => {
			ctx.ui.notify(formatHealthReport(), "info");
			// Refreshing the durable record here means a user who pastes health
			// output has also written the resolution state to the telemetry file,
			// where it survives the process. Detached: the report must not wait
			// on disk I/O.
			recordPiAiDiagnostics(describePiAiResolution()).catch((error) => {
				_logger.debug("pi-ai diagnostics recording failed", {
					error: String(error),
				});
			});
		},
	});

	// /free-startup — Show the last startup timing breakdown
	pi.registerCommand("free-startup", {
		description:
			"Show pi-free startup timing (total, slowest providers, cache/network, failures)",
		handler: async (_args, ctx) => {
			ctx.ui.notify(formatStartupSummary(), "info");
		},
	});
}

// =============================================================================
// Quota Monitoring
// =============================================================================

function setupQuotaMonitoring(pi: ExtensionAPI) {
	// Capture rate-limit headers from every provider response
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(pi as any).on(
		"after_provider_response",
		(event: { status: number; headers: Record<string, string> }, ctx: any) => {
			try {
				const providerId = ctx.model?.provider;
				if (!providerId) return;

				processQuotaResponse(providerId, event.status, event.headers);

				// Mirror the status into fallback-state so the abort
				// heuristic (Q23 = B) can read it. We deliberately do not
				// read response bodies — header names + status only
				// (AGENTS.md convention 17, wire-signature).
				const modelId = ctx.model?.id;
				if (modelId) {
					fallbackState.recordResponse(providerId, modelId, event.status);
				}

				// Update status bar with quota for the active provider
				const status = formatQuotaStatus(providerId);
				if (status) {
					ctx.ui.setStatus("quota", status);
				}
			} catch (err) {
				// Quota monitoring is best-effort — never break the agent flow
				_logger.warn("quota monitoring failed", {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		},
	);

	// Clear quota status when switching away from a provider
	pi.on("model_select", (_event, ctx) => {
		try {
			const providerId = ctx.model?.provider;
			if (!providerId) {
				ctx.ui.setStatus("quota", undefined);
				return;
			}
			// Show cached quota on provider switch (if still fresh)
			const status = formatQuotaStatus(providerId);
			ctx.ui.setStatus("quota", status);
		} catch (err) {
			_logger.warn("quota status update failed", {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	});
}

// =============================================================================
// Model Telemetry
// =============================================================================

/**
 * The free view's verdict on a selected model. Judged against the provider's
 * catalog: alone, a model whose provider publishes no prices looks like $0.
 * Pi lists some paid plans at $0, so a provider pi-free has no free view for
 * is never free.
 */
function isShownAsFree(model: Model<Api>): boolean {
	if (model.provider === PROVIDER_OPENROUTER) {
		return isOpenRouterFreeModel(model);
	}
	const entry = getProviderRegistry().get(model.provider);
	if (!entry) return false;
	return isFreeModel(model as unknown as ProviderModelConfig, entry.stored.all);
}

function setupUsageStatus(pi: ExtensionAPI) {
	let failureLogged = false;
	const show = (_event: unknown, ctx: ExtensionContext) => {
		try {
			ctx.ui.setStatus(
				"free-usage",
				formatSessionRequests(ctx, ctx.model?.provider),
			);
		} catch (err) {
			// The count is best-effort — never break the agent flow. Logged once:
			// a host without a footer would fail on every turn.
			if (failureLogged) return;
			failureLogged = true;
			_logger.warn("usage status update failed", {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	};
	pi.on("session_start", show);
	pi.on("model_select", show);
	pi.on("turn_end", show);
}

function setupTelemetry(pi: ExtensionAPI) {
	// Tracks the most recent call id per provider/model so turn_end can
	// pair with the correct startModelCall. Calls are serialized per model
	// in practice, so the last id is the correct one.
	const pendingCallIds = new Map<string, string>();

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(pi as any).on("before_agent_start", (_event: any, ctx: any) => {
		if (!ctx.model) return;

		// M3 (#437): wire-signature debug log — the request contract pi-free
		// hands pi-ai at agent start. REDACTION RULE: header NAMES only, never
		// values — an Authorization/apiKey/token value in this line would leak
		// credentials into the shared ~/.pi/free.log. Debug-only so normal runs
		// don't spam the log.
		logWireSignature(ctx.model, (providerId) =>
			ctx.modelRegistry?.getProvider?.(providerId),
		);
	});

	// Pair per provider request, not per agent start (#729): one agent run can
	// span many assistant turns, so a call id minted at `before_agent_start`
	// was consumed by the first turn and every later turn recorded an unpaired
	// row (latencyMs 0, spurious success:false). `before_provider_request`
	// fires once per request, including retries, so the last id before
	// `turn_end` is the attempt that actually produced the message.
	pi.on("before_provider_request", (_event, ctx) => {
		if (!ctx.model) return;
		if (!isShownAsFree(ctx.model)) return;
		const provider = ctx.model.provider;
		const model = ctx.model.id;
		if (!provider || !model) return;
		try {
			const callId = startModelCall(provider, model);
			pendingCallIds.set(`${provider}/${model}`, callId);
		} catch (err) {
			// Telemetry is best-effort — never break the agent flow
			_logger.warn("telemetry startModelCall failed", {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	});

	pi.on("session_shutdown", async () => {
		try {
			await flushTelemetry();
		} catch (err) {
			_logger.warn("telemetry flush at session end failed", {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	});

	// Record telemetry when a turn completes
	pi.on("turn_end", async (event, ctx) => {
		if (!ctx.model) return;
		if (!isShownAsFree(ctx.model)) return;

		const msg = (
			event as {
				message?: {
					role?: string;
					model?: string;
					usage?: {
						input?: number;
						output?: number;
						totalTokens?: number;
						cost?: { total?: number };
					};
					stopReason?: string;
					errorMessage?: string;
				};
			}
		).message;

		if (msg?.role !== "assistant") return;

		const provider = ctx.model?.provider;
		const model = msg.model || ctx.model?.id;
		if (!provider || !model) return;

		const callKey = `${provider}/${model}`;
		const callId = pendingCallIds.get(callKey);
		pendingCallIds.delete(callKey);

		const usage = msg.usage;
		const inputTokens = usage?.input ?? 0;
		const outputTokens = usage?.output ?? 0;
		const totalTokens = usage?.totalTokens ?? inputTokens + outputTokens;
		const cost = usage?.cost?.total ?? 0;
		const isError = msg.stopReason === "error" || !!msg.errorMessage;

		try {
			await recordModelCall(
				callId,
				provider,
				model,
				{ input: inputTokens, output: outputTokens, totalTokens },
				cost,
				{
					success: !isError,
					stopReason: msg.stopReason,
					errorMessage: msg.errorMessage,
				},
			);
		} catch (err) {
			// Telemetry is best-effort — never break the agent flow
			_logger.warn("telemetry recordModelCall failed", {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	});
}

// =============================================================================
// Auto-Fallback
// =============================================================================

// Module-scope handle so `/pi-free-health` can read its status without
// re-constructing the pipeline. Reset on each piFreeEntry() so a reload
// gets fresh state (and fresh event registrations).
let autoFallback: ReturnType<typeof createAutoFallback> | undefined;

/**
 * The factory is intentionally not invoked until after the global handlers
 * are registered — auto-fallback's event subscribers must use the SAME
 * `pi` instance that the runner owns, otherwise the ExtensionAPI's
 * additive `pi.on()` semantics leak duplicate handlers.
 */
function setupAutoFallback(pi: ExtensionAPI): void {
	autoFallback = createAutoFallback();
	autoFallback.register(pi);
	// Health reads the handle through the registration module (not a
	// direct import of this file) to keep the dependency direction
	// index -> health one-way.
	registerAutoFallbackStatusGetter(() => autoFallback);
}

// =============================================================================
// Main Entry Point
// =============================================================================

export default async function piFreeEntry(pi: ExtensionAPI) {
	// Begin timing this startup run (best-effort, negligible overhead).
	beginStartup();

	const globalFreeOnly = getGlobalFreeOnly();
	_logger.info(`[pi-free] Initializing (global free-only: ${globalFreeOnly})`);

	// Guard: register global event handlers once per runner (ExtensionAPI).
	// On extension reload the module scope is preserved but a new runner calls
	// this function, so it must receive fresh registrations; same-runner
	// re-entry would accumulate duplicate handlers for quota monitoring and
	// telemetry. Commands and provider registrations are idempotent (the
	// runtime replaces them), but pi.on() is additive with no unsubscribe API,
	// so we skip the registration block when this runner already has them.
	startPhase("global-handlers");
	const registerHandlers = handlersRegisteredFor !== pi;
	if (!registerHandlers) {
		_logger.info(
			"[pi-free] Skipping global handler registration (already registered for this runner)",
		);
	} else {
		handlersRegisteredFor = pi;

		// Start a fresh observability window before any provider session_start
		// handlers run. The handler is synchronous and never blocks Pi.
		pi.on("session_start", () => {
			beginSessionStart();
			// pi-ai resolution diagnostics (#585): record what this install
			// resolved, once per session, so a mid-session install change shows up.
			// Measured at ~0.3ms of filesystem probes and no pi-ai import; the
			// write itself is detached, keeping the handler synchronous.
			recordPiAiDiagnostics(describePiAiResolution()).catch((error) => {
				_logger.debug("pi-ai diagnostics recording failed", {
					error: String(error),
				});
			});
		});

		// Setup global commands first
		setupGlobalCommands(pi);

		// Setup quota monitoring (passive, no extra API calls)
		setupQuotaMonitoring(pi);

		// Show how many requests this session sent to the provider in use
		setupUsageStatus(pi);

		// Setup model telemetry (tracks real-world performance)
		setupTelemetry(pi);

		// Start the OpenCode relay, or warn, when a free OpenCode model is selected.
		setupOpenCodeReadiness(pi);

		// /toggle-openrouter: filter-only free view over Pi's built-in OpenRouter.
		setupOpenRouterFreeView(pi);

		// Expose Pi's file finder as `glob`, and present the OpenCode Zen
		// free-tier gate tool names on opencode-free turns only (issue #544).
		setupOpenCodeFreeGateTools(pi);
	}
	endPhase("global-handlers");

	// Time each provider setup individually so slow providers are visible in
	// the startup summary. Native providers register network-free Provider
	// objects here; Pi owns their model-store refresh lifecycle. timeProvider
	// rethrows, so Promise.allSettled keeps its exact never-throws semantics.
	startPhase("providers");
	const providerSetups = UNIQUE_PROVIDERS.map((setup) => {
		const name = (setup.name || "provider").replace(/Provider$/, "");
		return timeProvider(name, () => setup(pi));
	});

	await Promise.allSettled(providerSetups);
	// Let provider-specific recovery (Infron's timed continuation) propose
	// work before generic fallback inspects the same actionable boundary.
	if (registerHandlers) setupAutoFallback(pi);
	endPhase("providers");

	// Setup toggles for pi's built-in providers (e.g., OpenCode)
	startPhase("built-in-toggles");
	setupBuiltInProviderToggles(pi);
	endPhase("built-in-toggles");

	// Finalize timing and emit the observability summary (best-effort).
	finalizeStartup();
	logStartupSummary();
	// Pi's main.js calls process.exit(0) right after startup, which would
	// drop the logger's buffered async writes; flush everything logged so far
	// to disk synchronously so the startup summary line survives (best-effort).
	flushLogsSync();

	const registry = getProviderRegistry();
	_logger.info(`[pi-free] Loaded with ${registry.size} providers`);
}

// Re-export registry helpers so consumers don't need deep imports
export {
	applyGlobalFilter,
	getGlobalFreeOnly,
	getProviderRegistry,
	isFreeModel,
	registerWithGlobalToggle,
};
