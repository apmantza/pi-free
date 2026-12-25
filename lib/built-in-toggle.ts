/**
 * Built-in Provider Toggle Support
 *
 * Captures Pi's built-in `opencode` catalog after session start and
 * re-registers it as pi-free's own `opencode-free` provider, with free/paid
 * toggling via the global registry.
 *
 * Pi's other native providers (`openrouter`, `opencode-go`) are not
 * overridden: Pi serves them directly.
 *
 * Usage: /toggle-opencode-free
 */

import type {
	Api,
	Model,
	RefreshModelsContext,
} from "@earendil-works/pi-ai/compat";
import type {
	ExtensionAPI,
	ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import { PROVIDER_OPENCODE_FREE } from "../constants.ts";
import {
	applyHidden,
	getOpencodeApiKey,
	toggleModelViewOverride,
} from "../config.ts";
import { isChatModel, isChatModelConfig } from "./types.ts";
import { recordAction } from "./action-log.ts";
import { createLogger, withRunId } from "./logger.ts";
import { saveOrNotify } from "./save-or-notify.ts";
import { isStaleContextError, type NotifyCtxLike } from "./stale-ctx.ts";
import {
	getProviderRegistry,
	isFreeModel,
	registerWithGlobalToggle,
	resolveModelView,
} from "./registry.ts";
import {
	trackDetachedSessionStart,
	wrapSessionStartHandler,
} from "./session-start-metrics.ts";
import {
	recordNativeAbort,
	recordNativeEmptyRetain,
	recordNativeRefreshOk,
	recordNetworkFetch,
} from "./startup-timing.ts";
import { createToggleState } from "./toggle-state.ts";
import {
	OPENCODE_DYNAMIC_API,
	applyOpenCodeProtocolDefaults,
	createOpenCodeHeaders,
	createOpenCodeSessionTracker,
	createOpenCodeStreamSimple,
	fetchOpenCodeCatalog,
	getOpenCodeModelBaseUrl,
	ensureOpenCodeApiProviderRegistered,
	resolveOpenCodeModelApi,
} from "../providers/opencode-session.ts";
import {
	loadSyncCacheEntry,
	persistSyncCacheEntry,
} from "./opencode-catalog-cache.ts";

const _logger = createLogger("built-in-toggle");

// OpenCode requires per-request ids; see createOpenCodeStreamSimple().
// Keep the tracker lazy because Pi owns the built-in catalog and this module
// only needs the custom stream when a filtered catalog is re-registered.
let _opencodeSession: ReturnType<typeof createOpenCodeSessionTracker> | null =
	null;
function getOpenCodeSession() {
	if (!_opencodeSession) _opencodeSession = createOpenCodeSessionTracker();
	return _opencodeSession;
}

// =============================================================================
// Configuration
// =============================================================================

interface BuiltInToggleConfig {
	id: string;
	/**
	 * Provider id whose stored models are captured (defaults to {@link id}).
	 * `opencode-free` captures Pi's built-in `opencode` catalog (Pi registers
	 * a provider with that id, which also owns the stored models) and
	 * re-registers them under the distinct id so OUR stream wrapper is used.
	 */
	captureFrom?: string;
	/**
	 * Config key the toggle state persists under; defaults to
	 * `{id}_show_paid`. The OpenCode tiers register under dashed ids
	 * (`opencode-free`) but persist under snake_case keys, so they must
	 * pass this explicitly. (Only used by toggle-state's internal persist;
	 * the toggle command records explicit choices in model_view_overrides.)
	 */
	showPaidConfigKey?: string;
	baseUrl: string;
	api: Api;
	/** Fetch the public catalog after the initial built-in capture. */
	refreshEndpoint?: boolean;
}

const BUILT_IN_TOGGLE_PROVIDERS: BuiltInToggleConfig[] = [
	{
		// Named opencode-free (NOT "opencode"): pi registers a built-in
		// "opencode" provider that stamps requests with its own attribution
		// identity (x-opencode-client: pi + UUID session), which OpenCode's
		// backend treats as a third-party client and rate-limits. A distinct
		// id makes OUR provider (with the CLI-faithful header wrapper) the only
		// one with this id, so pi dispatches through our streamSimple and the
		// free tier gets the real opencode identity.
		id: "opencode-free",
		captureFrom: "opencode",
		showPaidConfigKey: "opencode_free_show_paid",
		baseUrl: "https://opencode.ai/inference/v1",
		api: OPENCODE_DYNAMIC_API,
		refreshEndpoint: true,
	},
	// Pi's native `opencode-go` and `openrouter` providers are deliberately
	// absent: pi-free does not override providers Pi ships itself. Pi's
	// own refresh and credentials serve them unchanged.
];

// =============================================================================
// State
// =============================================================================

interface CurrentModelRegistry {
	// Kept structural because Pi exposes overloaded registerProvider signatures.
	registerProvider: unknown;
	getAll?: () => Model<Api>[];
	getAvailable: () => Model<Api>[];
	getApiKeyForProvider?: (providerId: string) => Promise<string | undefined>;
}

interface BuiltInProviderState {
	stored: { free: ProviderModelConfig[]; all: ProviderModelConfig[] };
	reRegister: (models: ProviderModelConfig[]) => void;
	setModelRegistry: (registry: CurrentModelRegistry) => void;
	updateModels: (allModels: ProviderModelConfig[]) => void;
	toggleState: ReturnType<typeof createToggleState<ProviderModelConfig>>;
}

const providerStates = new Map<string, BuiltInProviderState>();

/**
 * Session pieces needed to re-select the session's saved model once the
 * captured catalog is registered. See maybeRestoreSavedModel().
 */
interface SavedModelSnapshot {
	modelRegistry: CurrentModelRegistry;
	sessionManager?:
		| {
				buildSessionContext?: () => {
					model: { provider: string; modelId: string } | null;
				};
				getEntries?: () => unknown[];
		  }
		| undefined;
	model?: { provider: string; id: string } | undefined;
}

interface PendingCapture {
	/** The detached capture task. */
	task: Promise<void>;
	/**
	 * Latest session snapshot seen by ANY session_start event for this
	 * provider. Duplicate events update this cell so the in-flight capture
	 * registers into the CURRENT session's registry, not the one that
	 * happened to start the capture.
	 */
	snapshot: SavedModelSnapshot;
}

/**
 * In-flight first captures keyed by provider id. Pi can fire session_start
 * more than once per resume; without this guard the duplicate events would
 * race two captures (and two re-registrations) for the same provider.
 */
const pendingCaptures = new Map<string, PendingCapture>();
/** One detached endpoint refresh per provider; duplicate session events reuse it. */
const pendingEndpointRefreshes = new Map<string, Promise<void>>();
/**
 * One in-flight live-catalog fetch per provider, shared by the detached
 * endpoint refresh and Pi-driven `refreshModels` (arch lifecycle review).
 *
 * Without this, every session_start issues two fetches per tier: the
 * detached `scheduleEndpointRefresh` fires immediately, then Pi's global
 * refresh nudge calls our `refreshModels`, which fetched the same endpoint
 * again. Both paths now join the same promise, so the common case costs
 * one request per tier per session; a lone manual refresh still fetches.
 */
const pendingCatalogFetches = new Map<string, Promise<ProviderModelConfig[]>>();

/**
 * Fetch the live catalog, joining an in-flight fetch for the same provider
 * when one exists. Deliberately takes no external signal: the work is
 * shared, so one consumer's abort must not cancel the other's request.
 * Sockets stay bounded by each fetcher's internal DEFAULT_FETCH_TIMEOUT_MS;
 * callers enforce abort semantics with pre/post checks that discard the
 * result instead of cancelling shared work.
 */
function fetchSharedCatalog(
	config: BuiltInToggleConfig,
	fallbackModels: ProviderModelConfig[],
): Promise<ProviderModelConfig[]> {
	const inFlight = pendingCatalogFetches.get(config.id);
	if (inFlight) return inFlight;
	const tracked = fetchRefreshedOpenCodeModels(config, fallbackModels).finally(
		() => {
			if (pendingCatalogFetches.get(config.id) === tracked) {
				pendingCatalogFetches.delete(config.id);
			}
		},
	);
	pendingCatalogFetches.set(config.id, tracked);
	return tracked;
}
let commandsRegisteredFor: ExtensionAPI | undefined;
let sessionStartRegisteredFor: ExtensionAPI | undefined;

// =============================================================================
// Setup
// =============================================================================

function trySyncCacheRegistration(
	pi: ExtensionAPI,
	config: BuiltInToggleConfig,
): void {
	if (providerStates.has(config.id)) {
		return;
	}
	const cached = loadSyncCacheEntry(config.id);
	if (!cached) {
		return;
	}
	// Chat-only catalog: Pi 1.x lists image/classifier models that must
	// never be registered as chat (#604). Also heals pre-fix polluted
	// disk caches on the next load without waiting for a re-capture.
	const cachedChat = cached.allModels.filter(isChatModelConfig);
	if (cachedChat.length === 0) {
		return;
	}
	try {
		const state = createProviderState(pi, config, {
			// Re-stamp session headers; cached entries carry a previous run's ids.
			allModels: cachedChat.map((m) => ({
				...m,
				// Same cast as modelToProviderConfig: Pi-owned type forbids undefined.
				headers: createOpenCodeHeaders(
					getOpenCodeSession(),
					m.headers,
				) as Record<string, string>,
			})),
			baseUrl: cached.baseUrl ?? config.baseUrl,
			api: cached.api ?? config.api,
			// Registry keys are unavailable pre-session; the async capture resolves them.
			apiKey: getOpencodeApiKey(),
			source: "cache-sync",
			modelRegistry: undefined,
		});
		state.toggleState.applyCurrent(state.reRegister);
	} catch (error) {
		_logger.warn(
			`[built-in-toggle] ${config.id}: sync cache registration failed; async capture will cover it`,
			{
				error: error instanceof Error ? error.message : String(error),
			},
		);
	}
}

export function setupBuiltInProviderToggles(pi: ExtensionAPI): void {
	const activeConfigs = BUILT_IN_TOGGLE_PROVIDERS.filter(
		(config) =>
			!getProviderRegistry().has(config.id) || providerStates.has(config.id),
	);

	if (activeConfigs.length === 0) {
		_logger.info(
			"[built-in-toggle] opencode-free already registered; skipping capture",
		);
		return;
	}

	// Load-time registrations flush before model resolution, so opencode ids
	// resolve at spawn (fresh sessions, subagents, --list-models). A cache miss
	// is a no-op; the async capture persists the cache for the next process.
	for (const config of activeConfigs) {
		trySyncCacheRegistration(pi, config);
	}

	// Register commands once per ExtensionAPI instance. A reload creates a new
	// runner even though this module's state can survive, so the new runner must
	// receive the commands again.
	if (commandsRegisteredFor !== pi) {
		for (const config of activeConfigs) {
			registerToggleCommand(pi, config);
		}
		commandsRegisteredFor = pi;
	}

	// Capture built-in models on session start and apply initial filter. Avoid
	// duplicate handlers when the entry point is invoked twice for one runner.
	if (sessionStartRegisteredFor === pi) return;
	// A reload creates a new runner; pending captures belong to the previous
	// runner's session and must not block or shadow the new runner's captures.
	if (sessionStartRegisteredFor !== undefined) pendingCaptures.clear();
	sessionStartRegisteredFor = pi;
	pi.on(
		"session_start",
		wrapSessionStartHandler("built-in-toggle", async (_event, ctx) => {
			for (const config of activeConfigs) {
				const existing = providerStates.get(config.id);
				if (existing) {
					// ModelRegistry is session-scoped. Replace the registry and reapply
					// the selected view to the new session's provider catalog.
					existing.setModelRegistry(ctx.modelRegistry);
					existing.toggleState.applyCurrent(existing.reRegister);
					// Detach the restore like the first capture below: setModel appends
					// a model_change entry and must not delay the session_start tick.
					// maybeRestoreSavedModel contains its own errors; tracking keeps
					// the restore visible to /free-startup.
					trackDetachedSessionStart(
						`built-in-toggle-restore-${config.id}`,
						maybeRestoreSavedModel(pi, config, snapshotFromCtx(ctx)),
					);
					scheduleEndpointRefresh(config, existing);
					continue;
				}

				// Detach the first capture: resolving OAuth/API credentials and
				// waiting on Pi's catalog can take seconds and used to block
				// session start. Until it completes the provider shows Pi's
				// unfiltered built-in catalog; /toggle-{provider} retries capture
				// on demand, and duplicate session_start events reuse the
				// in-flight task instead of racing a second capture.
				const pending = pendingCaptures.get(config.id);
				if (pending) {
					// Hand the fresh session snapshot to the in-flight capture so it
					// registers into the CURRENT session, not the one that started it.
					pending.snapshot = snapshotFromCtx(ctx);
					continue;
				}
				const entry: PendingCapture = {
					task: Promise.resolve(),
					snapshot: snapshotFromCtx(ctx),
				};
				entry.task = (async () => {
					try {
						const state = await tryCaptureProvider(pi, config, ctx);
						if (!state) return;

						// Register into the latest registry seen by any session_start
						// event while this capture was in flight.
						state.setModelRegistry(entry.snapshot.modelRegistry);
						const applied = state.toggleState.applyCurrent(state.reRegister);
						_logger.info(
							`[built-in-toggle] ${config.id}: applied ${applied.mode} mode with ${applied.models.length} models`,
						);
						// Schedule the endpoint refresh BEFORE the restore: the initial
						// captured catalog can be a partial upstream list, and the
						// restore's not-found retry waits for this refresh to land.
						scheduleEndpointRefresh(config, state);
						await maybeRestoreSavedModel(pi, config, entry.snapshot);
					} catch (error) {
						// The session may have been replaced/reloaded while the
						// capture was awaiting credentials (#509). That work belongs
						// to the dead session: drop it quietly (a live session's
						// session_start starts a fresh capture) instead of rejecting,
						// which trackDetachedSessionStart would report as
						// "detached failed". Real errors still reject.
						if (!isStaleContextError(error)) throw error;
						_logger.info(
							`[built-in-toggle] ${config.id}: session changed during capture; dropping detached capture`,
							{
								error: error instanceof Error ? error.message : String(error),
							},
						);
						return;
					} finally {
						pendingCaptures.delete(config.id);
					}
				})();
				pendingCaptures.set(config.id, entry);
				trackDetachedSessionStart(
					`built-in-toggle-capture-${config.id}`,
					entry.task,
					// session-start-metrics already logs the detached failure; no
					// second warning here.
					() => {},
				);
			}
		}),
	);
}

// =============================================================================
// Model capture (called on session start or by toggle when state is missing)
// =============================================================================

function snapshotFromCtx(ctx: {
	modelRegistry: CurrentModelRegistry;
	sessionManager?: unknown;
	model?: SavedModelSnapshot["model"];
}): SavedModelSnapshot {
	return {
		modelRegistry: ctx.modelRegistry,
		sessionManager: ctx.sessionManager as SavedModelSnapshot["sessionManager"],
		model: ctx.model,
	};
}

/**
 * Wall-clock ms at module load. Session entries stamped at or after this
 * moment were written during the current run — the marker that separates
 * Pi's startup restore-fallback from a deliberate model switch made in a
 * previous run.
 */
const RUN_STARTED_AT = Date.now();
/** Clock-skew allowance for timestamp comparisons against RUN_STARTED_AT. */
const CLOCK_SKEW_MS = 5_000;

interface ModelChangeEntry {
	provider: string;
	modelId: string;
	timestamp?: string | undefined;
}

function readModelChanges(
	session: SavedModelSnapshot["sessionManager"],
): ModelChangeEntry[] | undefined {
	const entries = session?.getEntries?.();
	if (!Array.isArray(entries)) return undefined;
	const changes: ModelChangeEntry[] = [];
	for (const entry of entries) {
		const candidate = entry as {
			type?: unknown;
			provider?: unknown;
			modelId?: unknown;
			timestamp?: unknown;
		};
		if (
			candidate?.type === "model_change" &&
			typeof candidate.provider === "string" &&
			typeof candidate.modelId === "string"
		) {
			changes.push({
				provider: candidate.provider,
				modelId: candidate.modelId,
				timestamp:
					typeof candidate.timestamp === "string"
						? candidate.timestamp
						: undefined,
			});
		}
	}
	return changes;
}

/**
 * Resolve the model choice to restore for a built-in-toggle provider.
 *
 * Pi's startup/switch fallback ("Could not restore model … Using …")
 * APPENDS a `model_change` entry for the fallback model, so by the time
 * the captured catalog registers, `buildSessionContext().model` reports
 * the fallback — not the session's persisted choice — and a naive read
 * would silently skip the restore. The raw entry trail disambiguates, but
 * only if every during-run entry is treated as Pi speaking: the fallback
 * append lands AFTER the user's persisted trail, so "trailing change
 * names another provider, look back" restores over a deliberate
 * departure whenever Pi's append is newest (verified live: a pre-run
 * trail ending in another provider still restored the older choice).
 * Walk back past all during-run entries instead: the last PRE-RUN entry
 * is the user's persisted choice — restore it iff it names this
 * provider, and honor a departure to another provider by doing nothing.
 * Undated entries cannot be proven pre-run and count as a departure.
 */
function resolveSavedModelChoice(
	providerId: string,
	session: SavedModelSnapshot["sessionManager"],
	contextModel: { provider: string; modelId: string } | null | undefined,
): { provider: string; modelId: string } | undefined {
	if (contextModel?.provider === providerId) return contextModel;
	const changes = readModelChanges(session);
	if (!changes || changes.length === 0) return undefined;
	for (let i = changes.length - 1; i >= 0; i--) {
		// Loop bounds prove defined.
		const change = changes[i]!;
		const at = change.timestamp ? Date.parse(change.timestamp) : Number.NaN;
		if (Number.isNaN(at) || at < RUN_STARTED_AT - CLOCK_SKEW_MS) {
			// Last user choice (or undatable): restore iff ours, else
			// honor the departure to another provider.
			return change.provider === providerId ? change : undefined;
		}
		// During-run entry: Pi's fallback artifact — skip.
	}
	return undefined;
}

/**
 * Deferred saved-model restore. Pi resolves a resumed session's model BEFORE
 * extension provider registrations take effect (createAgentSession restores
 * from the session file; queued registerProvider calls only flush when the
 * runner binds afterwards), so a session saved with a built-in-toggle provider
 * (e.g. opencode-free/…) always falls back with a "Could not restore model"
 * warning even though the capture registers that exact model moments later.
 * Once the catalog view is applied, switch back to the saved model — but only
 * while it is still the session's persisted choice: setModel appends a
 * model_change entry, so a fresh buildSessionContext() read also tells us if
 * the user deliberately picked another model in the meantime.
 */
async function maybeRestoreSavedModel(
	pi: ExtensionAPI,
	config: BuiltInToggleConfig,
	snapshot: SavedModelSnapshot,
): Promise<void> {
	// One run tag for resolve + retry + setModel.
	await withRunId(() => restoreSavedModelInner(pi, config, snapshot));
}

async function restoreSavedModelInner(
	pi: ExtensionAPI,
	config: BuiltInToggleConfig,
	snapshot: SavedModelSnapshot,
): Promise<void> {
	try {
		const contextModel =
			snapshot.sessionManager?.buildSessionContext?.().model ?? null;
		const saved = resolveSavedModelChoice(
			config.id,
			snapshot.sessionManager,
			contextModel,
		);
		if (!saved || saved.provider !== config.id) {
			// Debug, not warn: a fresh session (or a deliberate previous-run
			// switch) lands here on every resume.
			_logger.debug(
				`[built-in-toggle] ${config.id}: no saved model to restore`,
				{
					contextProvider: contextModel?.provider,
					contextModelId: contextModel?.modelId,
				},
			);
			return;
		}
		if (
			snapshot.model?.provider === saved.provider &&
			snapshot.model.id === saved.modelId
		) {
			return;
		}
		const catalog =
			snapshot.modelRegistry.getAll?.() ??
			snapshot.modelRegistry.getAvailable();
		let model = catalog.find(
			(m: Model<Api>) => m.provider === config.id && m.id === saved.modelId,
		);
		if (!model) {
			// The initial capture can serve a partial upstream list while the
			// detached endpoint refresh is still fetching the complete one
			// (observed: saved model absent from a 61-model capture, present in
			// the 64-model refresh two seconds later). Wait for that refresh
			// once and retry the lookup before giving up.
			const refresh = pendingEndpointRefreshes.get(config.id);
			if (refresh) {
				try {
					await refresh;
				} catch {
					// Refresh failures are logged by the refresh task itself.
				}
				const refreshedCatalog =
					snapshot.modelRegistry.getAll?.() ??
					snapshot.modelRegistry.getAvailable();
				model = refreshedCatalog.find(
					(m: Model<Api>) => m.provider === config.id && m.id === saved.modelId,
				);
				if (model) {
					// The choice may have moved while joining the refresh (a
					// user switch in that window must win). Re-resolve from
					// a fresh context read; anything but the same saved pick
					// stands the restore down (#602).
					const fresh = resolveSavedModelChoice(
						config.id,
						snapshot.sessionManager,
						snapshot.sessionManager?.buildSessionContext?.()?.model ?? null,
					);
					if (
						!fresh ||
						fresh.provider !== saved.provider ||
						fresh.modelId !== saved.modelId
					) {
						_logger.info(
							`[built-in-toggle] ${config.id}: saved choice changed during refresh; keeping current model`,
						);
						recordAction(
							"restore",
							`${config.id}: saved choice changed during refresh; keeping current`,
						);
						return;
					}
				}
			}
		}
		if (!model) {
			// Warn: the persisted choice exists in the session but the captured
			// catalog no longer contains it (upstream rotation, capture failure,
			// or a filtered-out view). This explains a lingering "Could not
			// restore model" warning that the deferred restore could not fix.
			_logger.warn(
				`[built-in-toggle] ${config.id}: saved model ${saved.modelId} not in the registered catalog; keeping Pi's fallback`,
			);
			recordAction(
				"restore",
				`${config.id}: saved ${saved.modelId} not in catalog; keeping fallback`,
			);
			return;
		}
		const restored = await pi.setModel(model);
		if (restored) {
			_logger.info(
				`[built-in-toggle] ${config.id}: restored saved model ${saved.modelId} after late registration`,
			);
			recordAction("restore", `${config.id}: restored ${saved.modelId}`);
		} else {
			_logger.warn(
				`[built-in-toggle] ${config.id}: saved model ${saved.modelId} registered but setModel was rejected (auth?)`,
			);
			recordAction(
				"restore",
				`${config.id}: saved ${saved.modelId} registered but setModel rejected`,
			);
		}
	} catch (error) {
		// A stale pi/ctx just means the session moved on before the restore
		// could run (#509) — routine, not a warning.
		if (isStaleContextError(error)) {
			_logger.info(
				`[built-in-toggle] ${config.id}: session changed before saved-model restore; skipping`,
				{
					error: error instanceof Error ? error.message : String(error),
				},
			);
			recordAction("restore", `${config.id}: session changed; restore skipped`);
			return;
		}
		_logger.warn(
			`[built-in-toggle] ${config.id}: saved-model restore failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

async function tryCaptureProvider(
	pi: ExtensionAPI,
	config: BuiltInToggleConfig,
	ctx: { modelRegistry: CurrentModelRegistry },
): Promise<BuiltInProviderState | undefined> {
	// Capture the complete catalog, not only getAvailable(). getAvailable() is
	// auth-filtered and therefore hides Pi's built-in OpenCode models before a
	// credential is configured, which made /toggle-opencode report "not loaded".
	const catalog =
		ctx.modelRegistry.getAll?.() ?? ctx.modelRegistry.getAvailable();
	const providerModels = catalog.filter(
		(m: Model<Api>) =>
			m.provider === (config.captureFrom ?? config.id) && isChatModel(m),
	);
	if (providerModels.length === 0) return undefined;

	const allModels = providerModels.map((m: Model<Api>) =>
		modelToProviderConfig(m),
	);
	// Real guard (not an assertion): the length check above doesn't
	// narrow [0] for the compiler.
	const [first] = providerModels;
	if (!first) return undefined;

	return createProviderState(pi, config, {
		allModels,
		baseUrl: first.baseUrl,
		api: first.api,
		apiKey: await resolveApiKey(config.id, ctx.modelRegistry),
		source: "captured",
		modelRegistry: ctx.modelRegistry,
	});
}

function createProviderState(
	pi: ExtensionAPI,
	config: BuiltInToggleConfig,
	options: {
		allModels: ProviderModelConfig[];
		baseUrl: string;
		api: Api;
		apiKey?: string | undefined;
		source: "captured" | "cache-sync";
		modelRegistry: CurrentModelRegistry | undefined;
	},
): BuiltInProviderState {
	const { allModels, baseUrl, api, apiKey, source } = options;
	let currentModelRegistry = options.modelRegistry;
	let stateForRefresh: BuiltInProviderState | undefined;
	const freeModels = allModels.filter((m: ProviderModelConfig) =>
		isFreeModel({ ...m, provider: config.id }, allModels),
	);

	// Keep wire APIs in the catalog/cache, but publish one dispatch API so
	// Pi calls our provider wrapper for every OpenCode model (#635). This is
	// also where hidden models leave: Pi has no view filter for this provider.
	const currentModels = (
		models = stateForRefresh?.toggleState.getCurrentModels() ?? allModels,
	): ProviderModelConfig[] =>
		applyHidden(models, config.id).map((model) => ({
			...model,
			api: OPENCODE_DYNAMIC_API,
		}));

	// No return-type annotation: Babel 8 (Stryker's instrumenter parser)
	// rejects typed arrows in ternary position (UnexpectedTypeAnnotation).
	// tsc still checks the inferred return at the assignment below.
	const refreshModels = config.refreshEndpoint
		? async (context: RefreshModelsContext) => {
				if (!context.allowNetwork) {
					return currentModels();
				}
				// Check cancellation BEFORE any network I/O: Pi aborts superseded
				// refreshes (convention 15), and a pre-aborted refresh must not
				// issue a request. `signal` is optional — some Pi hosts invoke
				// refreshModels without one.
				if (context.signal?.aborted) {
					recordNativeAbort(config.id);
					return currentModels();
				}
				let refreshed: ProviderModelConfig[];
				try {
					// Join the shared in-flight fetch when the detached endpoint
					// refresh (or another refreshModels call) already started one;
					// otherwise this call starts it. No signal is passed: shared
					// work must not be cancellable by one consumer (see
					// fetchSharedCatalog); abort semantics stay in the pre/post
					// checks around this await.
					refreshed = await fetchSharedCatalog(
						config,
						stateForRefresh?.stored.all ?? allModels,
					);
				} catch (error) {
					// Convention 15: Pi aborts a superseded refresh, so an abort is
					// cancellation rather than a provider failure — retain silently.
					if (context.signal?.aborted) {
						recordNativeAbort(config.id);
						return currentModels();
					}
					// Retain the previous catalog instead of rethrowing. A thrown
					// fetch error is what makes Pi warn "Could not refresh
					// <provider>; showing cached models" — and cached models are
					// exactly what we keep, matching every native provider's
					// retain-on-failure path (lib/native-provider.ts). A transient
					// stall (observed: the 10s fetch timeout during a network blip)
					// therefore stays a log line, not a user-visible warning (#504).
					// Recorded in startup-timing so /free-health stays aware of
					// the stale catalog (nativeRefreshFlags/emptyCatalogFlags read
					// these counters); only the Pi warning is suppressed.
					recordNetworkFetch(config.id, undefined, false);
					_logger.warn(
						`[built-in-toggle] ${config.id}: catalog refresh failed; retaining ${currentModels().length} cached models`,
						{
							error: error instanceof Error ? error.message : String(error),
							stack: error instanceof Error ? error.stack : undefined,
						},
					);
					return currentModels();
				}
				// Poisoning guard: an empty live response must not wipe the catalog.
				// Reachable: fetchOpenCodeCatalog returns [] on empty (it only
				// throws on malformed payloads).
				if (refreshed.length === 0) {
					recordNativeEmptyRetain(config.id);
					_logger.warn(
						`[built-in-toggle] ${config.id}: catalog refresh returned no models; retaining ${currentModels().length} cached models`,
					);
					return currentModels();
				}
				if (context.signal?.aborted || !stateForRefresh) {
					if (context.signal?.aborted) recordNativeAbort(config.id);
					return currentModels();
				}
				stateForRefresh.updateModels(refreshed);
				recordNativeRefreshOk(config.id, refreshed.length);
				return currentModels();
			}
		: undefined;

	const reRegister = (models: ProviderModelConfig[]) => {
		// Ensure the opencode-dynamic API is registered in compat's global
		// registry so fallback code paths (compat streamSimple) can resolve it.
		ensureOpenCodeApiProviderRegistered(
			getOpenCodeSession(),
			(model) =>
				getProviderRegistry()
					.get(model.provider)
					?.stored.all.find((entry) => entry.id === model.id)?.api,
		);
		const providerConfig = {
			baseUrl,
			...(apiKey === undefined ? {} : { apiKey }),
			api: OPENCODE_DYNAMIC_API,
			streamSimple: createOpenCodeStreamSimple(getOpenCodeSession(), {
				anonymous: config.id === PROVIDER_OPENCODE_FREE,
				getModelApi: (id) => stored.all.find((model) => model.id === id)?.api,
			}),
			models: currentModels(models),
		};
		if (refreshModels) {
			Object.assign(providerConfig, { refreshModels });
		}

		// Event/command contexts expose the current session registry. Using it
		// avoids calling the stale ExtensionAPI captured before a session switch.
		// Keep the pi fallback for the initial load and older test/runtime shims.
		if (typeof currentModelRegistry?.registerProvider === "function") {
			(
				currentModelRegistry.registerProvider as (
					providerId: string,
					config: unknown,
				) => void
			).call(currentModelRegistry, config.id, providerConfig);
		} else {
			pi.registerProvider(config.id, providerConfig);
		}
	};

	const stored = { free: freeModels, all: allModels };
	const toggleState = createToggleState<ProviderModelConfig>({
		providerId: config.id,
		// Resolve the EFFECTIVE view (explicit choice, else the global
		// default) so the capture matches what the user sees — a stale
		// per-provider pref must not resurrect paid models after
		// /toggle-free cleared it, and a global-off session must not be
		// clamped to the free view (#510).
		initialShowPaid: resolveModelView(config.id) === "all",
		configKey: config.showPaidConfigKey,
		initialModels: stored,
	});

	const updateModels = (nextAllModels: ProviderModelConfig[]): void => {
		const nextStored = {
			free: nextAllModels.filter((m: ProviderModelConfig) =>
				isFreeModel({ ...m, provider: config.id }, nextAllModels),
			),
			all: nextAllModels,
		};
		toggleState.setModels(nextStored);
		// Keep the object handed to registerWithGlobalToggle stable. The global
		// filter retains that reference for the lifetime of the runner.
		const current = toggleState.getStored();
		stored.free = current.free;
		stored.all = current.all;
		// Refreshes can discover models the cache predates; keep it fresh.
		persistSyncCacheEntry(config.id, baseUrl, api, nextAllModels);
	};

	const state: BuiltInProviderState = {
		stored,
		reRegister,
		setModelRegistry: (registry) => {
			currentModelRegistry = registry;
		},
		updateModels,
		toggleState,
	};
	providerStates.set(config.id, state);
	stateForRefresh = state;

	// Register a view-syncing wrapper, not the raw reRegister: the global
	// filter passes exactly stored.free / stored.all, and the wrapper keeps
	// the in-memory mode on the same view. Without this, a later
	// session_start applyCurrent would resurrect the pre-filter view — the
	// "toggle-free every session" shape (#510).
	registerWithGlobalToggle(
		config.id,
		stored,
		(models) => {
			state.toggleState.applyMode(
				models === state.stored.all ? "all" : "free",
				state.reRegister,
			);
		},
		true,
	);

	// Sync registration re-reads the cache; only captures/refreshes persist.
	if (source !== "cache-sync") {
		persistSyncCacheEntry(config.id, baseUrl, api, allModels);
	}

	_logger.info(
		`[built-in-toggle] ${config.id}: ${source} ${allModels.length} models (${freeModels.length} free)`,
	);

	return state;
}

function createDiscoveredOpenCodeModel(
	id: string,
	config: BuiltInToggleConfig,
): ProviderModelConfig {
	const api = resolveOpenCodeModelApi(id, config.id);
	// Placeholder cost, replaced by the published one when there is one.
	const free = id.toLowerCase().includes("free");
	return {
		id,
		name: id,
		api,
		baseUrl: getOpenCodeModelBaseUrl(api, config.baseUrl),
		reasoning: true,
		input: ["text"],
		cost: {
			input: free ? 0 : 1,
			output: free ? 0 : 1,
			cacheRead: 0,
			cacheWrite: 0,
		},
		contextWindow: 200_000,
		maxTokens: 32_000,
		headers: createOpenCodeHeaders(getOpenCodeSession()) as Record<
			string,
			string
		>,
	};
}

async function fetchRefreshedOpenCodeModels(
	config: BuiltInToggleConfig,
	fallbackModels: ProviderModelConfig[],
	signal?: AbortSignal,
): Promise<ProviderModelConfig[]> {
	const rows = await fetchOpenCodeCatalog(config.baseUrl, signal);
	const knownById = new Map(fallbackModels.map((model) => [model.id, model]));
	return applyOpenCodeProtocolDefaults(
		rows.map(({ id, cost }) => {
			const model =
				knownById.get(id) ?? createDiscoveredOpenCodeModel(id, config);
			// Known models too: an earlier discovery may have cached a placeholder.
			if (!cost) return model;
			return {
				...model,
				cost: { ...model.cost, ...cost },
				// A published price outranks "free" in the name.
				_freeKnown: true,
				_isFree: cost.input === 0 && cost.output === 0,
			};
		}),
		config.id,
		config.baseUrl,
	);
}

/**
 * Refresh only after the initial capture has registered. Pi's built-in
 * OpenCode provider is a static catalog, so ModelRegistry.refresh() cannot
 * discover the public Zen endpoint for our renamed `opencode-free` provider.
 * Keeping this request detached preserves the fast session_start path.
 */
function scheduleEndpointRefresh(
	config: BuiltInToggleConfig,
	state: BuiltInProviderState,
): void {
	if (!config.refreshEndpoint || pendingEndpointRefreshes.has(config.id))
		return;

	let task: Promise<void> | undefined;
	task = (async () => {
		try {
			// Shared with refreshModels: when Pi's global refresh nudge fires
			// on the same session_start, both paths join one request instead
			// of fetching the tier endpoint twice.
			const refreshed = await fetchSharedCatalog(config, state.stored.all);
			// Poisoning guard: an empty live response must not wipe the captured
			// catalog (same retain-on-empty rule as refreshModels above).
			if (refreshed.length === 0) {
				recordNativeEmptyRetain(config.id);
				_logger.warn(
					`[built-in-toggle] ${config.id}: endpoint refresh returned no models; retaining ${state.stored.all.length} cached models`,
				);
				return;
			}
			state.updateModels(refreshed);
			recordNativeRefreshOk(config.id, refreshed.length);
			const applied = state.toggleState.applyCurrent(state.reRegister);
			_logger.info(
				`[built-in-toggle] ${config.id}: endpoint refresh ${applied.models.length}/${refreshed.length} ${applied.mode} models`,
			);
		} catch (error) {
			// Retain silently: resolve (don't rethrow) so a transient stall
			// stays a log line. The rejection previously propagated to anyone
			// awaiting pendingEndpointRefreshes plus a second
			// session-start-metrics "detached failed" warn per blip.
			// Counters keep /free-health aware of the stale catalog.
			recordNetworkFetch(config.id, undefined, false);
			// A stale ctx just means the session moved on mid-refresh (#509)
			// — routine, not a warning.
			if (isStaleContextError(error)) {
				_logger.info(
					`[built-in-toggle] ${config.id}: session changed during endpoint refresh; keeping cached catalog`,
					{
						error: error instanceof Error ? error.message : String(error),
					},
				);
				return;
			}
			_logger.warn(`[built-in-toggle] ${config.id}: endpoint refresh failed`, {
				error: error instanceof Error ? error.message : String(error),
				stack: error instanceof Error ? error.stack : undefined,
			});
			return;
		} finally {
			if (pendingEndpointRefreshes.get(config.id) === task) {
				pendingEndpointRefreshes.delete(config.id);
			}
		}
	})();

	pendingEndpointRefreshes.set(config.id, task);
	trackDetachedSessionStart(
		`built-in-toggle-refresh-${config.id}`,
		task,
		// The task already logs a credential-free, status-only failure.
		() => {},
	);
}

// =============================================================================
// Per-provider toggle command
// =============================================================================

function registerToggleCommand(
	pi: ExtensionAPI,
	config: BuiltInToggleConfig,
): void {
	const commandName = `toggle-${config.id}`;
	pi.registerCommand(commandName, {
		description: `Toggle free/paid ${config.id} models`,
		handler: async (_args, ctx) => {
			try {
				// One run tag for capture-wait + apply + persist.
				await withRunId(() => runToggleCommand(ctx));
			} catch (error) {
				// The command ctx may belong to a replaced session (#509).
				// There is no live UI left to explain that on — drop it
				// quietly. Real errors still propagate as Extension errors.
				if (!isStaleContextError(error)) throw error;
				_logger.info(
					`[built-in-toggle] ${config.id}: session changed during toggle; ignoring`,
					{
						error: error instanceof Error ? error.message : String(error),
					},
				);
			}
		},
	});

	/**
	 * Toggle-command body, extracted so the registration can guard it
	 * against Pi's stale-context throws (#509). The ctx type is structural:
	 * both event and command contexts expose this surface.
	 */
	async function runToggleCommand(
		ctx: NotifyCtxLike & { modelRegistry: CurrentModelRegistry },
	): Promise<void> {
		// A detached session-start capture may still be in flight; wait for
		// it instead of racing a second capture (which would overwrite
		// provider state and could clobber the view the user is toggling).
		await pendingCaptures.get(config.id)?.task;
		let state = providerStates.get(config.id);
		if (!state) {
			// Models may have loaded after session_start — try capture again.
			state = await tryCaptureProvider(pi, config, ctx);
		} else if (ctx.modelRegistry) {
			// Commands run with the current session context; refresh the
			// registry even when the catalog was captured in an older session.
			state.setModelRegistry(ctx.modelRegistry);
		}
		if (!state) {
			ctx.ui.notify(
				`${config.id}: models not loaded yet. Start a session first, then try again.`,
				"warning",
			);
			return;
		}

		// Flip the EFFECTIVE view atomically: resolve + flip + persist happen
		// inside one locked config read-modify-write, so two rapid toggles
		// cannot read the same pre-write state and collapse (#603).
		const done = await saveOrNotify(ctx, `${config.id} view`, () =>
			toggleModelViewOverride(config.id),
		);
		if (!done) return;
		const next = done.saved;
		const applied = state.toggleState.applyMode(next, state.reRegister);
		recordAction(
			"toggle",
			`${config.id} ${next === applied.mode ? "" : `(asked ${next}, got ${applied.mode}) `}${applied.mode} (${applied.models.length} models)`,
		);

		const count = applyHidden(applied.models, config.id).length;
		ctx.ui.notify(
			applied.mode === "all"
				? `${config.id}: showing all ${count} models`
				: `${config.id}: showing ${count} free models`,
			"info",
		);
	}
}

// =============================================================================
// Helpers
// =============================================================================

function modelToProviderConfig(m: Model<Api>): ProviderModelConfig {
	// OpenCode's backend treats a foreign client identity (e.g. pi's own
	// `x-opencode-client: pi` attribution stamp) as a third-party caller and
	// drops free-tier models to the fallback rate limit. Stamp the CLI
	// identity on the MODEL (pi-ai merges only model.headers into requests, and
	// pi's attribution merge lets model headers override its own stamp).
	const base: ProviderModelConfig = {
		id: m.id,
		name: m.name,
		api: m.api,
		// Pi's persisted OpenCode catalog may still contain the pre-/v1
		// Anthropic base URL. Preserve per-model routing when re-registering;
		// otherwise the first model's URL is shared by every model.
		baseUrl: getOpenCodeModelBaseUrl(m.api, m.baseUrl),
		reasoning: m.reasoning,
		input: m.input,
		cost: m.cost,
		contextWindow: m.contextWindow,
		maxTokens: m.maxTokens,
		compat: (m as any).compat,
		headers: createOpenCodeHeaders(getOpenCodeSession(), m.headers) as Record<
			string,
			string
		>,
	};

	// Keep the wire API in the canonical catalog. Registration/refresh stamp
	// dispatch copies; the wrapper reads this metadata at request time so
	// Anthropic/Responses/Google routes remain protocol-correct.
	return base;
}

async function resolveApiKey(
	providerId: string,
	modelRegistry: CurrentModelRegistry,
): Promise<string | undefined> {
	// OpenCode and OpenCode Go share the same Zen API key, but Pi persists
	// credentials by provider id. Reuse a key stored under Pi's native
	// `opencode-go` id (Pi owns that credential and provider) so free OpenCode
	// models remain available after login.
	if (providerId === "opencode-free" || providerId === "opencode") {
		const sharedKey = await modelRegistry.getApiKeyForProvider?.("opencode-go");
		if (sharedKey) return sharedKey;
		const ownKey = await modelRegistry.getApiKeyForProvider?.(providerId);
		if (ownKey) return ownKey;
		const configKey = getOpencodeApiKey();
		if (configKey) return configKey;
	}

	// No credential means no override. An unconditional $OPENCODE_API_KEY
	// makes Pi throw during refresh auth resolution when the variable is absent,
	// before our refreshModels callback runs (#504).
	return undefined;
}
