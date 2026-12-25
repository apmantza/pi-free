import type {
	Api,
	ApiKeyAuth,
	ApiKeyCredential,
	AuthContext,
	AuthInteraction,
	AuthResult,
	Credential,
	Model,
	Provider,
	ProviderAuth,
	ProviderStreams,
	RefreshModelsContext,
} from "@earendil-works/pi-ai/compat";
import type {
	ExtensionAPI,
	ExtensionContext,
	ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import type { ChatModelConfig } from "./types.ts";
import {
	applyHidden,
	getProviderApiKey,
	getProviderApiKeyEnv,
	isOhMyPiCompat,
	toggleModelViewOverride,
} from "../config.ts";
import { createLogger } from "./logger.ts";
import {
	acquireRefreshSyncLock,
	planNudgeSync,
	readRefreshSyncState,
	releaseRefreshSyncLock,
	resolveSyncTtlMs,
	writeRefreshSyncState,
} from "./refresh-sync.ts";
import { saveOrNotify } from "./save-or-notify.ts";
import { isStaleContextError } from "./stale-ctx.ts";
import { isForCoding } from "./not-for-coding.ts";
import {
	isFreeModel,
	registerWithGlobalToggle,
	resolveModelView,
} from "./registry.ts";
import {
	trackDetachedSessionStart,
	wrapSessionStartHandler,
} from "./session-start-metrics.ts";
import { notifyProbeSummary, type ProviderProbe } from "./provider-probe.ts";
import { lazyOpenAICompletionsApi } from "./lazy-compat.ts";
import { enhanceWithCI, type StoredModels } from "../provider-helper.ts";
import {
	getStartupSummary,
	recordNativeAbort,
	recordNetworkFetch,
	recordNativeEmptyRetain,
	recordNativeRefreshOk,
	recordNativeRestored,
} from "./startup-timing.ts";

const _logger = createLogger("native-provider");

/**
 * Store entries older than this are flagged stale on restore (Mn2, #437).
 * A 7-day threshold catches long-idle sessions without nagging on normal
 * 4h-throttled refreshes.
 */
const STALE_STORE_WARN_MS = 7 * 24 * 60 * 60 * 1000;

/** Providers that already emitted their one-time stale-store warn (Mn2). */
const _staleWarnedProviders = new Set<string>();

/** Providers that already warned a models-store write failure (#690). */
const _persistWarnedProviders = new Set<string>();

/** Compatibility bridge for the native single-argument registrar. */
type NativeRegistrar = {
	registerProvider(provider: Provider): void;
};

export interface NativeApiKeyAuthOptions {
	name: string;
	prompt: string;
	source: string;
	getApiKey: () => string | undefined;
}

/**
 * Env-var name behind each `createNativeApiKeyAuth` resolver, keyed by its
 * ApiKeyAuth object. The refresh path classifies an ambient token as
 * env-vs-config-file by consulting it (#708); WeakMap so auths nobody
 * registers do not leak.
 */
const apiKeyAuthEnvSource = new WeakMap<object, string>();

/** Build the standard persisted API-key auth used by keyed native providers. */
export function createNativeApiKeyAuth(
	options: NativeApiKeyAuthOptions,
): ProviderAuth {
	const apiKey: ApiKeyAuth = {
		name: options.name,
		async login(interaction: AuthInteraction): Promise<ApiKeyCredential> {
			const key = await interaction.prompt({
				type: "secret",
				message: options.prompt,
			});
			return { type: "api_key", key };
		},
		async resolve(input: {
			ctx: AuthContext;
			credential?: ApiKeyCredential;
		}): Promise<AuthResult | undefined> {
			// No anonymous fallback: without a stored credential or ambient
			// key, resolve() returns undefined and Pi hides the provider
			// from /model (#530). A visible-but-unchattable catalog is
			// clutter, not discovery — chat needs a key everywhere except
			// llm7, whose anonymous tier carries its own resolver (#697).
			const key = input.credential?.key ?? options.getApiKey();
			if (!key) {
				return undefined;
			}
			return {
				auth: { apiKey: key },
				source: input.credential?.key ? "stored API key" : options.source,
			};
		},
	};
	apiKeyAuthEnvSource.set(apiKey, options.source);
	return { apiKey };
}

export interface NativeOpenAIProviderOptions {
	providerId: string;
	name: string;
	baseUrl: string;
	/** Default: an API-key login reading the key named in PROVIDER_META. */
	auth?: ProviderAuth;
	/** Default: the key named in PROVIDER_META. */
	getApiKey?: () => string | undefined;
	initialModels?: ProviderModelConfig[] | undefined;
	fetchModels: (
		apiKey: string,
		signal?: AbortSignal,
		keySource?: string,
	) => Promise<ProviderModelConfig[]>;
	tosUrl?: string;
	suppressTosWhenKey?: boolean;
	/**
	 * Optional stream override. Defaults to the shared lazy pi-ai bridge;
	 * providers with scoped streaming needs (e.g. a retry wrapper) pass their
	 * own thin wrapper built on that bridge. The compat entry point is still
	 * only ever loaded lazily through `lib/lazy-compat.ts`.
	 */
	streams?: ProviderStreams;
	/**
	 * Optional per-model wire-protocol override. Defaults to
	 * "openai-completions" for every model. Gateways serving some models over
	 * a different transport (e.g. CommandCode's claude-* models speak
	 * Anthropic Messages) return the right Api here; pair with a `streams`
	 * override whose implementations dispatch on `model.api` so the wire
	 * transport matches what each model was published with.
	 */
	apiForModel?: (modelId: string) => Api;
}

export interface NativeOpenAIProviderHandle {
	provider: Provider<"openai-completions">;
	stored: StoredModels;
	ingest: (all: ProviderModelConfig[], free: ProviderModelConfig[]) => void;
	/**
	 * Settles once the provider first holds a catalog (seeded, restored from
	 * Pi's store, or fetched). Pi restores asynchronously after
	 * registration, so session_start alone still sees the empty lists.
	 */
	firstCatalog: Promise<void>;
}

export type NativeKeySource = "stored" | "env" | "config-file" | "ambient";

/**
 * Resolve the refresh token together with its provenance (#708). Stored
 * credentials win over ambient config/env keys by design (#530) — the
 * source is for observability, not precedence: a 401 log line must be able
 * to name which key produced the failing token. An ambient token is
 * classified "env" only when the provider's env var is actually set
 * (config resolve() checks env first); with the env unset it can only
 * have come from the config file. Providers whose auth was not built by
 * createNativeApiKeyAuth carry no env-var name and read "ambient".
 */
function nativeCredentialResolution(
	credential: Credential | undefined,
	getApiKey: () => string | undefined,
	envVarName: string | undefined,
): { token: string | undefined; source: NativeKeySource | undefined } {
	if (credential?.type === "api_key" && credential.key !== undefined) {
		return {
			token: credential.key,
			source: credential.key ? "stored" : undefined,
		};
	}
	const token = getApiKey();
	if (!token) return { token, source: undefined };
	if (!envVarName) return { token, source: "ambient" };
	return {
		token,
		source: process.env[envVarName] ? "env" : "config-file",
	};
}

/** Stamp the key provenance onto a fetch failure for the refresh log (#708). */
function annotateErrorKeySource(error: unknown, source: string): void {
	if (
		error !== null &&
		(typeof error === "object" || typeof error === "function") &&
		!("keySource" in error)
	) {
		Object.assign(error, { keySource: source });
	}
}

/**
 * Stamp gateway-safe compat on a native model.
 *
 * pi-ai defaults unknown providers to OpenAI's `developer` system-role
 * convention for reasoning models, but the aggregating gateways pi-free
 * registers forward it verbatim to upstreams that reject it — TokenRouter
 * answers with a wrapped `422 openai_error / bad_response_status_code` and
 * ZenMux with `400: developer is not one of ['system'...]` (both reproduced
 * live against Qwen-family models). `system` is universally accepted, so
 * every OpenAI-compatible model pi-free publishes opts out of the developer
 * role. Existing compat overrides are preserved.
 */
export function withGatewayCompat<
	T extends { compat?: ChatModelConfig["compat"] },
>(model: T): T {
	return {
		...model,
		compat: { ...model.compat, supportsDeveloperRole: false },
	};
}

function toNativeOpenAIModel(
	model: ProviderModelConfig,
	providerId: string,
	baseUrl: string,
	apiForModel?: (modelId: string) => Api,
): Model<Api> {
	// SAFETY: the historical Model<"openai-completions"> nominal claim widens
	// to Model<Api>: when apiForModel overrides the transport (e.g.
	// anthropic-messages for CommandCode's claude-* models) the runtime object
	// carries the right Api and the provider's streams override must dispatch
	// on model.api. Call sites filing results into openai-completions-typed
	// stores cast deliberately - pi-ai reads the runtime api field, never the
	// compile-time type parameter.
	const api = apiForModel?.(model.id) ?? "openai-completions";
	// SAFETY: widening cast — pi-ai reads the runtime api field set above,
	// never this function's compile-time return parameter.
	return withGatewayCompat({
		...model,
		api,
		provider: providerId,
		baseUrl,
	} as unknown as Model<Api>);
}

/**
 * Apply the effective catalog view to a complete native catalog. The view
 * resolves live (explicit per-provider choice, else the global default),
 * so registration-time values can never go stale across sessions (#510).
 * `forceFree` survives as the single escape hatch for provider-level
 * free-only flags (e.g. kilo's own `kilo_free_only`).
 */
export function filterNativeModels<T extends Model<Api>>(
	providerId: string,
	models: readonly T[],
	options: {
		freeModels: readonly ProviderModelConfig[];
		forceFree?: boolean;
	},
): readonly T[] {
	const freeOnly =
		options.forceFree === true || resolveModelView(providerId) === "free";
	const freeIds = new Set(options.freeModels.map((model) => model.id));
	const visible = models.filter(
		(model) => isForCoding(model.id) && (!freeOnly || freeIds.has(model.id)),
	);
	// SAFETY: T extends Model<Api> (declared on the function), and every Model
	// carries the same fields as ProviderModelConfig plus provider/api/baseUrl.
	// applyHidden is a plain passthrough filter on shared fields, so the cast
	// is read-only and cannot widen/corrupt the object shape.
	return applyHidden(
		visible as unknown as ProviderModelConfig[],
		providerId,
	) as T[];
}

/** Fill in the key lookup and login that PROVIDER_META describes. */
function withKeyDefaults(options: NativeOpenAIProviderOptions) {
	const { providerId, name } = options;
	const getApiKey = options.getApiKey ?? (() => getProviderApiKey(providerId));
	if (options.auth) return { ...options, auth: options.auth, getApiKey };
	const source = getProviderApiKeyEnv(providerId);
	if (!source) throw new Error(`${providerId} has no API key in PROVIDER_META`);
	const label = `${name} API key`;
	return {
		...options,
		getApiKey,
		auth: createNativeApiKeyAuth({
			name: label,
			prompt: label,
			source,
			getApiKey,
		}),
	};
}

/** Build a keyed OpenAI-compatible native provider with shared catalog lifecycle. */
export function createNativeOpenAIProvider(
	input: NativeOpenAIProviderOptions,
): NativeOpenAIProviderHandle {
	const options = withKeyDefaults(input);
	const streams = options.streams ?? lazyOpenAICompletionsApi();
	const stored: StoredModels = { free: [], all: [] };
	let markCatalog!: () => void;
	const firstCatalog = new Promise<void>((resolve) => {
		markCatalog = resolve;
	});
	const noteCatalog = () => {
		if (stored.all.length > 0 || stored.free.length > 0) markCatalog();
	};

	function classifyFree(
		models: Model<"openai-completions">[],
	): Model<"openai-completions">[] {
		return models.filter((model) =>
			isFreeModel({ ...model, provider: options.providerId }, models),
		);
	}

	function ingest(
		all: ProviderModelConfig[],
		free: ProviderModelConfig[],
	): void {
		stored.all = enhanceWithCI(all, options.providerId).map((model) =>
			toNativeOpenAIModel(
				model,
				options.providerId,
				options.baseUrl,
				options.apiForModel,
			),
		);
		stored.free = enhanceWithCI(free, options.providerId).map((model) =>
			toNativeOpenAIModel(
				model,
				options.providerId,
				options.baseUrl,
				options.apiForModel,
			),
		);
		noteCatalog();
	}

	const initialModels = options.initialModels ?? [];
	if (initialModels.length > 0) {
		const all = enhanceWithCI(initialModels, options.providerId).map((model) =>
			toNativeOpenAIModel(
				model,
				options.providerId,
				options.baseUrl,
				options.apiForModel,
			),
		);
		stored.all = all;
		// SAFETY: classification only reads id/name/cost fields; per-model
		// transports (apiForModel) widen the nominal type parameter only.
		stored.free = classifyFree(all as Model<"openai-completions">[]);
		noteCatalog();
	}

	async function refreshModels(context: RefreshModelsContext): Promise<void> {
		// SAFETY: per-model transports (apiForModel) widen elements to
		// Model<Api>; stored fields are ProviderModelConfig-shaped and pi-ai
		// dispatches on the runtime api field, so the casts below only relax a
		// nominal type parameter that no longer fits dual-transport providers.
		await refreshNativeProviderModels<Model<Api>>(
			options.providerId,
			context,
			(storedModels) => {
				stored.all = storedModels;
				stored.free = classifyFree(
					storedModels as Model<"openai-completions">[],
				);
			},
			async () => {
				const { token, source } = nativeCredentialResolution(
					context.credential,
					options.getApiKey,
					options.auth.apiKey
						? apiKeyAuthEnvSource.get(options.auth.apiKey)
						: undefined,
				);
				if (!token) return [];
				let all: ProviderModelConfig[];
				try {
					all = await options.fetchModels(token, context.signal, source);
				} catch (err) {
					// Thread provenance to the shared failure log below (#708);
					// fetchers that swallow their own errors receive it as the
					// third fetchModels argument for their own log line.
					if (source) annotateErrorKeySource(err, source);
					throw err;
				}
				return enhanceWithCI(all, options.providerId).map((model) =>
					toNativeOpenAIModel(
						model,
						options.providerId,
						options.baseUrl,
						options.apiForModel,
					),
				);
			},
			(models) => {
				stored.all = models;
				stored.free = classifyFree(models as Model<"openai-completions">[]);
			},
			stored,
		);
		noteCatalog();
	}

	const provider: Provider<"openai-completions"> = {
		id: options.providerId,
		name: options.name,
		baseUrl: options.baseUrl,
		headers: { "User-Agent": "pi-free-providers" },
		auth: options.auth,
		getModels: () =>
			(stored.all.length > 0
				? stored.all
				: stored.free) as Model<"openai-completions">[],
		filterModels: (models) =>
			filterNativeModels(options.providerId, models, {
				freeModels: stored.free,
			}),
		refreshModels,
		stream: (model, context, streamOptions) =>
			streams.stream(model, context, streamOptions),
		streamSimple: (model, context, streamOptions) =>
			streams.streamSimple(model, context, streamOptions),
	};

	return {
		provider,
		stored,
		ingest,
		firstCatalog,
	};
}

/** Register a shared keyed OpenAI-compatible native provider and its lifecycle. */
export function registerNativeOpenAIProvider(
	pi: ExtensionAPI,
	input: NativeOpenAIProviderOptions,
): NativeOpenAIProviderHandle {
	const options = withKeyDefaults(input);
	const handle = createNativeOpenAIProvider(options);
	registerNativeProvider(pi, handle.provider);
	const reRegister = () => {
		registerNativeProvider(pi, handle.provider);
	};
	registerWithGlobalToggle(
		options.providerId,
		handle.stored,
		reRegister,
		Boolean(options.getApiKey()),
		{ native: true, invalidate: reRegister },
	);
	registerNativeProviderToggle(pi, {
		providerId: options.providerId,
		stored: handle.stored,
		reRegister,
	});
	if (options.tosUrl) {
		let tosShown = false;
		pi.on("model_select", (_event, ctx) => {
			if (tosShown || ctx.model?.provider !== options.providerId) return;
			tosShown = true;
			if (options.suppressTosWhenKey && options.getApiKey()) return;
			_logger.debug("Free-model terms notice", {
				provider: options.providerId,
				termsUrl: options.tosUrl,
			});
		});
	}
	registerNativeProviderRefresh(pi, options.providerId);
	return handle;
}

/**
 * Register a standard availability probe for a native OpenAI provider.
 *
 * Everything the probe needs is read when it runs, never captured at
 * registration (defect shape 2, #690): the key is the one Pi resolves now
 * (a stored `/login` credential, else the ambient key), and the models are
 * the provider's current lists, which every restore and refresh replaces.
 */
export function registerNativeAvailabilityProbe(
	pi: ExtensionAPI,
	options: {
		providerId: string;
		label: string;
		getApiKey: () => string | undefined;
		probe: ProviderProbe;
		handle: NativeOpenAIProviderHandle;
	},
): void {
	const { providerId, label, getApiKey, probe, handle } = options;
	const currentKey = async (ctx: ExtensionContext) =>
		(await ctx.modelRegistry?.getApiKeyForProvider?.(providerId)) ??
		getApiKey();
	pi.registerCommand(`probe-${providerId}`, {
		description: `Test all ${label} models for availability`,
		handler: async (_args, ctx) => {
			const apiKey = await currentKey(ctx);
			if (!apiKey) {
				ctx.ui.notify(`No ${label} API key configured`, "warning");
				return;
			}
			const models = applyHidden(handle.stored.all, providerId);
			ctx.ui.notify(`Probing ${models.length} ${label} models…`, "info");
			const summary = await probe.run(apiKey, models, {
				onHidden: () => registerNativeProvider(pi, handle.provider),
			});
			notifyProbeSummary(ctx, label, summary);
		},
	});
	// Built at the first keyed session_start, from the state current once
	// the catalog lands; the handler's own latch keeps it once per process.
	let autoProbe: (() => void | Promise<void>) | undefined;
	pi.on(
		"session_start",
		wrapSessionStartHandler(
			`${providerId}-auto-probe`,
			async (_event: unknown, ctx: ExtensionContext) => {
				if (autoProbe) return autoProbe();
				// Key first, while this session's ctx is current; the free list
				// only once Pi has restored or fetched it.
				const apiKey = await currentKey(ctx);
				if (!apiKey) return;
				await handle.firstCatalog;
				autoProbe ??= probe.autoProbeHandler(
					apiKey,
					applyHidden(handle.stored.free, providerId),
					() => registerNativeProvider(pi, handle.provider),
				);
				await autoProbe();
			},
			{ detached: true },
		),
	);
}

/**
 * Compatibility bridge for hosts like Oh My Pi (`omp`) or earlier Pi runtimes
 * that only implement the two-argument signature:
 *   registerProvider(name: string, config: ProviderConfig): void
 *
 * Only used when {@link shouldUseLegacyProviderBridge} opts in (see below).
 *
 * SAFETY: every `as any` below touches the legacy host's undocumented
 * registration surface, which has no shared types in this repo. Each cast
 * is confined to reading one optional field or forwarding one callback;
 * nothing is written back into the native Provider object.
 */
export function registerLegacyProviderFromNative(
	pi: ExtensionAPI,
	complete: Provider,
): void {
	const provider = withVisibleCatalog(complete);
	const id = provider.id;
	const models = [...provider.getModels()];

	// 1. OAuth bridge: adapt native AuthInteraction login/refresh to OMP callbacks
	let oauth: Record<string, unknown> | undefined;
	const nativeOAuth = (provider.auth as any)?.oauth;
	if (nativeOAuth) {
		oauth = {
			name: nativeOAuth.name ?? provider.name ?? id,
			login: async (callbacks: any) => {
				if (typeof nativeOAuth.login === "function") {
					const interaction = {
						signal: callbacks?.signal,
						notify: (ev: any) => {
							if (ev.type === "auth_url") {
								callbacks?.onAuth?.({
									url: ev.url,
									instructions: ev.instructions,
								});
							} else if (ev.type === "device_code") {
								callbacks?.onDeviceCode?.(ev);
							} else if (ev.type === "progress") {
								callbacks?.onProgress?.(ev.message);
							}
						},
						prompt: async (p: any) => {
							if (p.type === "manual_code" && callbacks?.onManualCodeInput) {
								return callbacks.onManualCodeInput();
							}
							if (p.type === "select" && callbacks?.onSelect) {
								return callbacks.onSelect(p);
							}
							if (callbacks?.onPrompt) {
								return callbacks.onPrompt({
									message: p.message,
									defaultValue: p.placeholder,
								});
							}
							return "";
						},
					};
					return await nativeOAuth.login(interaction);
				}
				return {};
			},
			refreshToken: async (credentials: any) => {
				if (typeof nativeOAuth.refresh === "function") {
					return await nativeOAuth.refresh(credentials);
				}
				return credentials;
			},
			getApiKey: (credentials: any) => {
				// 1. If access token is already a string on credentials, return it synchronously
				if (typeof credentials?.access === "string") {
					return credentials.access;
				}
				// 2. Fall back to calling toAuth synchronously if it isn't a promise
				if (typeof nativeOAuth.toAuth === "function") {
					const authRes = nativeOAuth.toAuth(credentials);
					if (authRes && typeof authRes.then !== "function") {
						return authRes?.apiKey ?? credentials?.access;
					}
				}
				return credentials?.access;
			},
		};
	}

	// 2. API Key resolution
	let apiKey: string | undefined;
	const nativeApiKey = (provider.auth as any)?.apiKey;
	if (nativeApiKey && typeof nativeApiKey.getApiKey === "function") {
		apiKey = nativeApiKey.getApiKey();
	}
	if (!apiKey && typeof (provider.auth as any)?.getApiKey === "function") {
		apiKey = (provider.auth as any).getApiKey();
	}

	// In OMP runtime registration:
	// If models has elements, OMP requires apiKey or oauthConfigured: Boolean(oauth).
	// If neither is present, OMP throws. In that case, if models are present but unauthenticated,
	// provide an inert sentinel so OMP registers the catalog. This value only
	// satisfies OMP's registration gate — real auth flows through `oauth` or
	// `apiKey` above when present. Whether OMP ever transmits the sentinel
	// upstream is unverified on a live host: never put a real credential here.
	const effectiveApiKey =
		apiKey ||
		(oauth ? undefined : models.length > 0 ? "placeholder" : undefined);

	const config: Record<string, unknown> = {
		name: provider.name ?? id,
		baseUrl: provider.baseUrl ?? "",
		api: "openai-completions",
		headers: provider.headers ?? undefined,
		models,
		...(effectiveApiKey ? { apiKey: effectiveApiKey } : {}),
		...(oauth ? { oauth } : {}),
	};

	const host = legacyHost(pi);
	// A changed view of a catalog pi-free already holds needs no request.
	let answerFromMemory =
		host.registry !== undefined && complete.getModels().length > 0;
	if (typeof provider.refreshModels === "function") {
		config.fetchDynamicModels = async () => {
			if (answerFromMemory) {
				answerFromMemory = false;
				return provider.getModels();
			}
			try {
				await provider.refreshModels?.({
					allowNetwork: true,
					signal: AbortSignal.timeout(15000),
					publish: async (pub) => {
						pub.update?.();
						return true;
					},
				});
			} catch {
				// Keep the catalog already in memory, if there is one.
			}
			// Without a catalog this is empty too. Failing instead would leave
			// OMP's own rows for this id in the list, paid ones included.
			return provider.getModels();
		};
	}

	// Before the first session OMP is still loading: a plain registration is
	// all it needs. Later calls mean the visible list changed (a toggle, a
	// hide, a login). OMP ignores a registration without models, and after a
	// restart shows the list it saved, so drop the old registration and have
	// OMP ask for and save the current list (#791).
	host.providers.set(id, complete);
	if (host.registry) (pi as any).unregisterProvider?.(id);
	(pi.registerProvider as any)(id, config);
	if (host.registry) void refetchOnLegacyHost(host.registry, [id]);
}

/** What pi-free uses of Oh My Pi's model registry. */
interface LegacyHostRegistry {
	getAll?(): Model<Api>[];
	awaitInitialBackgroundRefresh?(): Promise<void>;
	/** Unlike `refreshProvider`, asks no other provider. */
	refreshDiscoverableProviders?(
		ids: string[],
		strategy: "online",
	): Promise<void>;
}

interface LegacyHost {
	/** Known from the first session on. */
	registry?: LegacyHostRegistry;
	providers: Map<string, Provider>;
}

const legacyHosts = new WeakMap<ExtensionAPI, LegacyHost>();

function legacyHost(pi: ExtensionAPI): LegacyHost {
	const known = legacyHosts.get(pi);
	if (known) return known;
	const host: LegacyHost = { providers: new Map() };
	legacyHosts.set(pi, host);
	pi.on(
		"session_start",
		wrapSessionStartHandler(
			"legacy-host-lists",
			async (_event: unknown, ctx: ExtensionContext) => {
				const registry = ctx.modelRegistry as unknown as LegacyHostRegistry;
				host.registry = registry;
				await registry.awaitInitialBackgroundRefresh?.();
				await refetchOnLegacyHost(registry, misfits(host, registry));
			},
			{ detached: true },
		),
	);
	return host;
}

/**
 * Providers for which OMP lists models the view leaves out. OMP ships its own
 * catalog for some of our ids (823 rows for Kilo, most of them paid). Our list
 * replaces it, but an empty list does so only until OMP restarts: hide Kilo,
 * restart, and all 823 were back (#791).
 */
function misfits(host: LegacyHost, registry: LegacyHostRegistry): string[] {
	const listed = registry.getAll?.() ?? [];
	return [...host.providers].flatMap(([id, provider]) => {
		const rows = listed.filter((model) => model.provider === id);
		// Only a price proves a row is not ours: the view cannot tell which $0
		// rows are free before the catalog is fetched.
		const priced = rows.filter(
			({ cost }) => (cost?.input ?? 0) > 0 || (cost?.output ?? 0) > 0,
		);
		const kept = provider.filterModels?.(priced, undefined) ?? priced;
		const fits =
			kept.length === priced.length &&
			applyHidden(rows, id).length === rows.length;
		return fits ? [] : [id];
	});
}

/** Have OMP ask these providers for their list again. */
async function refetchOnLegacyHost(
	registry: LegacyHostRegistry,
	ids: string[],
): Promise<void> {
	if (ids.length === 0) return;
	try {
		await registry.refreshDiscoverableProviders?.(ids, "online");
	} catch (error) {
		_logger.warn("Oh My Pi did not refresh the changed model list", {
			providers: ids,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

/**
 * Whether this host needs the legacy two-argument provider bridge.
 *
 * Decision order (first match wins):
 *
 * 1. Explicit override — `oh_my_pi_compat` in `~/.pi/free.json` (or
 *    `OH_MY_PI_COMPAT=1`) forces the bridge, e.g. for OMP API drift or
 *    other legacy-only hosts.
 * 2. Native capability — a host exposing `registerNativeProvider` speaks
 *    native Provider objects; the bridge is never needed there.
 * 3. Auto-detect — Oh My Pi exposes a legacy-only two-argument
 *    `registerProvider(name, config)` plus OMP-specific API members. Both
 *    markers below are verified against can1357/oh-my-pi
 *    (`packages/coding-agent/src/extensibility/extensions/types.ts`:
 *    `registerFileWriteFallback`, injected `arktype` shim) and both are
 *    absent from the installed stock-Pi bundle, so an unknown future host
 *    falls through to the native default instead of being misrouted.
 *
 * Deliberately NOT based on `Function.length`: stock Pi's extension-facing
 * `registerProvider(providerOrName, config)` overload also has `.length 2`
 * (it dispatches on `typeof providerOrName`), so an arity check routes the
 * standard host down the legacy path — the exact regression this guard
 * exists to prevent. Exported so the rule is unit-tested directly.
 */
export function shouldUseLegacyProviderBridge(pi: ExtensionAPI): boolean {
	if (isOhMyPiCompat()) return true;
	// SAFETY: capability probes only — read optional members off the host
	// object; no calls, no writes, no behavioral assumptions beyond presence.
	const maybeNative = pi as unknown as {
		registerNativeProvider?: unknown;
	};
	if (typeof maybeNative.registerNativeProvider === "function") return false;
	return "registerFileWriteFallback" in pi && "arktype" in pi;
}

/** Register a native provider across the current dev snapshot, >=0.81 peers, and Oh My Pi (omp). */
export function registerNativeProvider(
	pi: ExtensionAPI,
	provider: Provider,
): void {
	if (shouldUseLegacyProviderBridge(pi)) {
		// Host expects the legacy (name, config) form — bridge to it.
		registerLegacyProviderFromNative(pi, provider);
		return;
	}

	// SAFETY: this bridge exists only because the declared peer minimum
	// registerProvider(provider) single-arg signature is not satisfiable with
	// the pinned dev snapshot's ExtensionAPI. Provider is the exact runtime
	// value pi-ai expects; the cast changes no data, only the nominal type.
	(pi as unknown as NativeRegistrar).registerProvider(
		withVisibleCatalog(provider),
	);
}

/**
 * The provider as Pi should see it: `getModels()` already narrowed to the
 * live view. Pi rebuilds its provisional availability snapshot from the
 * unfiltered `getModels()` on every registerProvider and refresh start
 * (model-runtime `updateModelSnapshot`) and only applies `filterModels` in
 * the availability pass that follows, so a complete-catalog `getModels()`
 * flashed paid models into the free view on every refresh, retry and
 * toggle (#672). Every native `filterModels` here ignores the credential
 * (the view is pi-free policy, not credential availability), so applying it
 * eagerly is exact and Pi's later pass over the result is a no-op. The
 * provider object itself keeps the complete catalog for the toggle, probes
 * and tests. One view per provider, so every re-register still hands Pi
 * the same object (the toggle/hide `reRegister()` contract).
 */
const visibleCatalogViews = new WeakMap<Provider, Provider>();

function withVisibleCatalog(provider: Provider): Provider {
	let view = visibleCatalogViews.get(provider);
	if (!view) {
		view = {
			...provider,
			getModels: () => {
				const models = provider.getModels();
				return provider.filterModels?.(models, undefined) ?? models;
			},
		};
		visibleCatalogViews.set(provider, view);
	}
	return view;
}

interface NativeToggleOptions {
	providerId: string;
	stored: StoredModels;
	reRegister: () => void;
}

/** Register the standard free/all toggle used by native providers. */
export function registerNativeProviderToggle(
	pi: ExtensionAPI,
	options: NativeToggleOptions,
): void {
	const { providerId, stored, reRegister } = options;

	pi.registerCommand(`toggle-${providerId}`, {
		description: `Toggle between free and all ${providerId} models`,
		handler: async (_args, ctx) => {
			// Flip the EFFECTIVE view atomically (resolve + flip + persist in
			// one locked read-modify-write), so two rapid toggles cannot read
			// the same pre-write state and collapse (#603). Persisted under
			// the provider id, so the old divergent snake_case keys
			// (e.g. ollama-cloud → ollama_show_paid) are gone; a legacy
			// explicit `true` still counts as "all".
			const done = await saveOrNotify(ctx, `${providerId} view`, () =>
				toggleModelViewOverride(providerId),
			);
			if (!done) return;
			const next = done.saved;
			const showPaid = next === "all";

			reRegister();

			// stored.all may still be the restored subset (complete is set
			// only by a network publication): never present subset counts
			// as catalog totals (TLC ToggleB NoSubsetAsAll).
			const complete = stored.complete === true;
			const allCount = applyHidden(stored.all, providerId).length;
			const freeCount = applyHidden(stored.free, providerId).length;
			const paidCount = allCount - freeCount;
			if (showPaid && stored.all.length > 0) {
				ctx.ui.notify(
					complete
						? `${providerId}: showing all ${allCount} models (${freeCount} free, ${paidCount} paid)`
						: `${providerId}: showing ${allCount} restored models (full catalog not yet fetched; paid count unknown)`,
					"info",
				);
			} else {
				ctx.ui.notify(
					complete
						? `${providerId}: showing ${freeCount} free models (${paidCount} paid hidden)`
						: `${providerId}: showing ${freeCount} restored free models (full catalog not yet fetched)`,
					"info",
				);
			}
		},
	});
}

/**
 * Backoff schedule for refresh attempts after the initial nudge.
 * TLC model RefreshB (tla/RefreshB.cfg): 1 initial + 3 retries exhaust
 * a storm budget of 3 adversarial re-registers; further attempts would only
 * repeat the same race, so the nudge then stands down loudly and the next
 * session_start tries again with a fresh budget.
 */
const NUDGE_RETRY_DELAYS_MS = [5_000, 15_000, 30_000];

/**
 * Nudge epoch: bumped on every session_start. A pending retry whose epoch
 * no longer matches belongs to a previous runner (a reload creates a new
 * runner while the old timer is still in flight in the same process) and
 * must stand down — otherwise the obsolete retry's scoped refresh
 * supersedes the new nudge's generations and both abort each other.
 */
let nudgeEpoch = 0;

interface CompletionCounts {
	refreshOks: number;
	emptyRetains: number;
	networkFailures: number;
}

/**
 * Completion counters per in-scope provider, from the startup-timing
 * ledger. A provider whose counters are unchanged across a refresh() call
 * published nothing — Pi swallows per-provider aborts, so a clean result
 * alone proves nothing (TLC NoFalseClean). An empty-retain counts as
 * completion: the provider ran a full network generation and genuinely
 * found nothing (e.g. no token). So does a network failure (#708).
 * An unreadable ledger yields no entries, which reads as "no progress"
 * (retry direction), never as false completion.
 */
function nativeCompletionSnapshot(
	ids: readonly string[],
): Map<string, CompletionCounts> {
	try {
		const entries = getStartupSummary().cacheNetwork;
		const known = new Map(entries.map((entry) => [entry.provider, entry]));
		return new Map(
			ids.map((id) => {
				const entry = known.get(id);
				return [
					id,
					{
						refreshOks: entry?.refreshOks ?? 0,
						emptyRetains: entry?.emptyRetains ?? 0,
						networkFailures: entry?.networkFailures ?? 0,
					},
				];
			}),
		);
	} catch {
		return new Map();
	}
}

/** Providers for which one of `counters` moved between two snapshots. */
function providersThatMoved(
	before: Map<string, CompletionCounts>,
	after: Map<string, CompletionCounts>,
	...counters: (keyof CompletionCounts)[]
): Set<string> {
	const moved = new Set<string>();
	for (const [id, counts] of after) {
		const previous = before.get(id);
		if (previous && counters.some((key) => counts[key] !== previous[key])) {
			moved.add(id);
		}
	}
	return moved;
}

/**
 * Provider ids that asked for the session-start refresh nudge. The nudge
 * refreshes exactly these (never the whole registry): tiers Pi owns
 * outright (opencode-free/go, openrouter) never register here, so their
 * credential failures (e.g. a missing OPENCODE_API_KEY) cannot fail a
 * refresh that is none of their business. A Set (not the global
 * registry) keeps the scope on providers that opted in, with no coupling
 * to registration order.
 */
const nudgeProviderIds = new Set<string>();

/** Opted-in providers whose refresh never touches the network (LLM7). */
const staticCatalogIds = new Set<string>();

/**
 * Nudge Pi's model refresh once per extension session, scoped to the
 * opted-in providers.
 *
 * Two hard-won constraints shape this:
 *
 * - Pi supersedes an in-flight refresh per provider when a newer refresh
 *   begins — and every registerProvider/unregister fires a global offline
 *   refresh. pi-free's own session-start captures re-register providers
 *   ~40ms after this nudge fires, so an unscoped, unretried network
 *   refresh is deterministically aborted before slow fetches land (empty
 *   catalog on fresh installs). The nudge therefore retries once when
 *   aborted, after the re-registration storm has settled.
 * - Pi reports per-provider errors for the WHOLE registry, including
 *   tiers pi-free does not refresh (missing OPENCODE_API_KEY). Only
 *   errors for the scoped ids fail this nudge; anything else is noise.
 *
 * Registering this handler once per provider while calling a global
 * refresh caused every handler to abort the previous providers' fetches
 * in a tight loop on session resume (kept: the WeakSet guard below).
 */
const nativeRefreshRegistrations = new WeakSet<object>();

export function registerNativeProviderRefresh(
	pi: ExtensionAPI,
	providerId: string,
	options: {
		/** The catalog is built locally, so a good refresh of it is no
		 * evidence that the network works (see `completedRoundOutcome`). */
		staticCatalog?: boolean;
	} = {},
): void {
	if (options.staticCatalog) staticCatalogIds.add(providerId);
	// The opt-in id must land before the once-per-runner guard below: every
	// provider registers through here on the same `pi`, so returning early
	// before adding would leave only the first provider (kilo) in the nudge
	// scope and every other catalog (e.g. zenmux) stale forever (#551). The
	// guard still ensures a single session_start handler per runner.
	nudgeProviderIds.add(providerId);
	if (nativeRefreshRegistrations.has(pi as object)) return;
	nativeRefreshRegistrations.add(pi as object);

	pi.on(
		"session_start",
		wrapSessionStartHandler("native-model-refresh", (_event, ctx) => {
			const epoch = ++nudgeEpoch;
			void runRefreshNudge(ctx, epoch, 0);
			return Promise.resolve();
		}),
	);
}

/**
 * Quiet-sync lease for the in-flight nudge round (see lib/refresh-sync.ts).
 * Own-process rounds are already serialized by the epoch guard, so the
 * file lock only arbitrates *across* processes (fan-out children): when
 * this process already holds the lease, a new session's nudge proceeds
 * under epoch rules instead of being locked out by its predecessor.
 * The lease then belongs to the newer round: only the round of the current
 * epoch may release it or record an outcome.
 */
let syncLeaseHeld = false;

function releaseSyncLeaseUnmarked(): void {
	if (!syncLeaseHeld) return;
	syncLeaseHeld = false;
	releaseRefreshSyncLock();
}

function finishSyncRound(outcome: "success" | "failure"): void {
	const now = Date.now();
	const state = readRefreshSyncState();
	writeRefreshSyncState({
		version: 1,
		lastSuccessAt: outcome === "success" ? now : state.lastSuccessAt,
		lastFailureAt: outcome === "failure" ? now : state.lastFailureAt,
	});
	releaseSyncLeaseUnmarked();
}

/**
 * The providers in `ids` whose auth does not resolve. Pi skips their network
 * refresh, so their silence is final; silence from any other provider means
 * its refresh was superseded and must be retried.
 *
 * Pi's status is a synchronous snapshot with no side effects, but the
 * re-registrations of a normal session start leave it stale: it then calls
 * keyed providers unconfigured, exactly when their refresh was superseded.
 * So "configured" is taken from the snapshot, and "not configured" only
 * after Pi resolves the auth live. Live resolution is not free: it runs a
 * models.json `!command` key again and renews an expired OAuth token, so
 * providers the snapshot already calls configured are not asked.
 * A live check that throws, or a host without the status method, counts as
 * "has auth" (retry). On Pi 0.86 that includes a stored key that does not
 * resolve, so such a round still retries and records a failure there.
 */
async function providersWithoutAuth(
	registry: ExtensionContext["modelRegistry"] | undefined,
	ids: readonly string[],
): Promise<Set<string>> {
	const unkeyed = new Set<string>();
	await Promise.all(
		ids.map(async (id) => {
			if (registry?.getProviderAuthStatus?.(id).configured !== false) return;
			try {
				if (!(await registry.getProviderAuth(id))) unkeyed.add(id);
			} catch (error) {
				_logger.debug("[native-model-refresh] auth check failed", {
					provider: id,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}),
	);
	return unkeyed;
}

/**
 * What a complete round tells the other processes. How each way a round can
 * end maps onto the shared state:
 *
 * | round ends with                                  | shared state        |
 * | ------------------------------------------------ | ------------------- |
 * | complete, some provider fetched a catalog        | success (1h TTL)    |
 * | complete, none fetched and some failed           | failure (5 min)     |
 * | complete, none fetched, none failed              | success (1h TTL)    |
 * | complete, no provider has auth (static ones aside) | none; lease released |
 * | incomplete, attempts left                        | none; retry         |
 * | incomplete, attempts exhausted                   | failure (5 min)     |
 * | provider errors or a thrown refresh              | failure (5 min)     |
 * | superseded, however it ends                      | none; lease stays with the newer round |
 * | stale ctx, no registry, none in scope            | none; lease released |
 *
 * "Complete" needs every scoped provider to fetch, retain or fail, except
 * those whose auth does not resolve (#749):
 *
 * | auth after the refresh             | effect on the round                |
 * | ---------------------------------- | ---------------------------------- |
 * | resolves, something recorded       | complete                           |
 * | resolves, nothing recorded         | incomplete (superseded or aborted) |
 * | does not resolve                   | nothing to wait for                |
 * | Pi's refresh failed to resolve it  | provider error: failure            |
 * | only our own check throws          | incomplete                         |
 * | key added during the round         | resolves now: incomplete           |
 * | anonymous (LLM7)                   | resolves, but its static catalog   |
 * |                                    | never proves a working network     |
 *
 * With no auth anywhere nothing was asked, so nothing is recorded: the next
 * start after the user adds a key must fetch, not find an hour of quiet.
 * After `/login`, Pi refreshes that provider itself, outside this gate.
 *
 * A mixed complete round is a success: one dead key or one gateway outage must not
 * make every process refetch every catalog each 5 minutes. With nothing
 * fetched, a failure means "offline" or "every key is bad", and both want
 * the short backoff. Failed providers are never retried inside the round
 * (#708). The final attempt decides; each attempt covers the whole scope.
 */
function completedRoundOutcome(
	before: Map<string, CompletionCounts>,
	after: Map<string, CompletionCounts>,
	unkeyed: ReadonlySet<string>,
): "success" | "failure" | "unmarked" {
	const canFetch = [...after.keys()].some(
		(id) => !staticCatalogIds.has(id) && !unkeyed.has(id),
	);
	if (!canFetch) return "unmarked";
	const fetched = [...providersThatMoved(before, after, "refreshOks")].some(
		(id) => !staticCatalogIds.has(id),
	);
	if (fetched) return "success";
	const failed = providersThatMoved(before, after, "networkFailures");
	return failed.size > 0 ? "failure" : "success";
}

/**
 * Attempt-0 quiet-sync gate (lib/refresh-sync.ts): returns false when this
 * nudge must stand down — fresh catalog, failure backoff, or a peer
 * process mid-round. Fail-open on any state-file trouble (plan + lock
 * both default to fetching), so a broken sidecar degrades to the
 * pre-gate behavior, never to a permanently stale catalog.
 */
function enterSyncRound(): boolean {
	if (syncLeaseHeld) return true;
	const now = Date.now();
	const plan = planNudgeSync(readRefreshSyncState(), now, resolveSyncTtlMs());
	if (!plan.fetch) {
		_logger.debug("[native-model-refresh] skipping nudge (quiet sync)", {
			reason: plan.reason,
		});
		return false;
	}
	if (!acquireRefreshSyncLock(now)) {
		_logger.debug("[native-model-refresh] skipping nudge (quiet sync)", {
			reason: "locked",
		});
		return false;
	}
	syncLeaseHeld = true;
	return true;
}

async function runRefreshNudge(
	ctx: ExtensionContext,
	epoch: number,
	attempt: number,
): Promise<void> {
	// A newer session started while we were queued: its nudge owns refresh now.
	if (epoch !== nudgeEpoch) return;
	if (attempt === 0 && !enterSyncRound()) return;
	try {
		if (nudgeProviderIds.size === 0) {
			releaseSyncLeaseUnmarked();
			_logger.debug(
				"[native-model-refresh] no providers opted in; skipping nudge",
			);
			return;
		}
		const scopedIds = [...nudgeProviderIds];
		const before = nativeCompletionSnapshot(scopedIds);
		const registry = ctx.modelRegistry;
		const result = await registry?.refresh?.({
			allowNetwork: true,
			providers: scopedIds,
		});
		// Pi swallows per-provider aborts, so a clean result is not proof
		// that anything published: retry while a provider that can fetch
		// shows no completion stamp (TLC RefreshB).
		const after = nativeCompletionSnapshot(scopedIds);
		const completed = providersThatMoved(
			before,
			after,
			"refreshOks",
			"emptyRetains",
			"networkFailures",
		);
		const silent = scopedIds.filter((id) => !completed.has(id));
		const unkeyed = await providersWithoutAuth(registry, silent);
		const incomplete = silent.filter((id) => !unkeyed.has(id));
		// A newer session started mid-refresh: its nudge owns the next attempt.
		// The lease is that round's too now, and so is the outcome (#757).
		if (epoch !== nudgeEpoch) return;
		if (!result) {
			releaseSyncLeaseUnmarked();
			_logger.debug(
				"[native-model-refresh] registry refresh unavailable; skipping nudge",
			);
			return;
		}
		const ownErrors = [...result.errors].filter(([id]) =>
			nudgeProviderIds.has(id),
		);
		if (ownErrors.length > 0) {
			throw new Error(
				`Pi model refresh reported ${ownErrors.length} pi-free provider error(s): ` +
					ownErrors
						.map(([id, error]) => `${id} :: ${error.message}`)
						.join(" | "),
			);
		}
		if (incomplete.length === 0) {
			const outcome = completedRoundOutcome(before, after, unkeyed);
			if (outcome === "unmarked") releaseSyncLeaseUnmarked();
			else finishSyncRound(outcome);
			trackDetachedSessionStart(
				"native-model-refresh",
				Promise.resolve(),
				undefined,
			);
			_logger.debug(
				`[native-model-refresh] ${completed.size} provider(s) completed`,
				{ outcome, withoutAuth: unkeyed.size },
			);
			return;
		}
		if (attempt >= NUDGE_RETRY_DELAYS_MS.length) {
			finishSyncRound("failure");
			_logger.warn(
				"[native-model-refresh] refresh incomplete; catalogs stay as-is until the next refresh",
				{ providers: incomplete },
			);
			return;
		}
		if (result.aborted) {
			_logger.info(
				"[native-model-refresh] refresh superseded; retrying with backoff",
				{ attempt: attempt + 1, providers: incomplete },
			);
		} else {
			_logger.info(
				"[native-model-refresh] refresh published nothing; retrying with backoff",
				{ attempt: attempt + 1, providers: incomplete },
			);
		}
		const delay = NUDGE_RETRY_DELAYS_MS[attempt] ?? 30_000;
		setTimeout(() => {
			// Obsolete retry from a previous runner: the current epoch's
			// nudge owns refresh; firing would abort its generations.
			if (epoch !== nudgeEpoch) return;
			trackDetachedSessionStart(
				`native-model-refresh-retry-${attempt + 1}`,
				runRefreshNudge(ctx, epoch, attempt + 1),
				(err) => logRefreshFailure(err),
			);
		}, delay);
		return;
	} catch (err) {
		const superseded = epoch !== nudgeEpoch;
		// A replaced session invalidates the captured ctx mid-nudge (#509) —
		// routine, not a warning.
		if (isStaleContextError(err)) {
			if (!superseded) releaseSyncLeaseUnmarked();
			_logger.info(
				"[native-model-refresh] session changed mid-nudge; dropping",
				{
					error: err instanceof Error ? err.message : String(err),
				},
			);
			return;
		}
		if (!superseded) finishSyncRound("failure");
		logRefreshFailure(err);
	}
}

function logRefreshFailure(error: unknown): void {
	_logger.warn("Model refresh nudge failed", {
		error: error instanceof Error ? error.message : String(error),
	});
}

/** Restore one provider's catalog from Pi's native models store. */
type NativeModelsStoreEntry = {
	models: readonly Model<Api>[];
	checkedAt: number;
};

type NativeRefreshContext = {
	allowNetwork: boolean;
	signal?: AbortSignal;
	/** Pi 0.84+ immutable store snapshot. */
	stored?: NativeModelsStoreEntry;
	/** Pi 0.84+ generation-checked publication API. */
	publish?: (publication: {
		persist?: NativeModelsStoreEntry | null;
		update?: (() => void) | undefined;
	}) => Promise<boolean>;
	/** Pi <=0.83 legacy provider store. */
	store?: {
		read: () => Promise<NativeModelsStoreEntry | undefined>;
		write: (entry: NativeModelsStoreEntry) => Promise<void>;
	};
};

function getNativeRefreshContext(
	context: RefreshModelsContext,
): NativeRefreshContext {
	// SAFETY: NativeRefreshContext is a superset of RefreshModelsContext (the
	// published/stored fields are optional on both), so the cast only lets
	// callers read the extra optional fields; it never fabricates data.
	return context as unknown as NativeRefreshContext;
}

function usesNativePublication(context: RefreshModelsContext): boolean {
	return typeof getNativeRefreshContext(context).publish === "function";
}

/** Restore one provider's catalog from Pi's native models store. */
export async function restoreNativeProviderModels<T extends Model<Api>>(
	providerId: string,
	context: RefreshModelsContext,
	onModels: (models: T[]) => void,
): Promise<void> {
	const nativeContext = getNativeRefreshContext(context);
	try {
		// Pi 0.84+ has already read the provider-scoped store and supplies an
		// immutable snapshot. Never read the old context.store in this path.
		const entry = usesNativePublication(context)
			? nativeContext.stored
			: await nativeContext.store?.read();
		const restored = (entry?.models ?? []).filter(
			(model) => model.provider === providerId,
		);
		// Restored entries may predate the gateway-compat stamp (written by an
		// older build); re-stamp so the offline window before the next refresh
		// still sends `system` instead of `developer`.
		const models = restored.map((model) => withGatewayCompat(model)) as T[];
		if (entry) {
			// M1: a store restore happened (even with 0 models — that is how
			// "refresh ok with 0 models" is later distinguished from "never ran").
			const storeAgeMs =
				typeof entry.checkedAt === "number"
					? Date.now() - entry.checkedAt
					: undefined;
			recordNativeRestored(providerId, storeAgeMs);
			// Mn2: warn once per provider when the restored entry is stale.
			if (
				storeAgeMs !== undefined &&
				storeAgeMs > STALE_STORE_WARN_MS &&
				!_staleWarnedProviders.has(providerId)
			) {
				_staleWarnedProviders.add(providerId);
				_logger.warn(`Stale ${providerId} models store`, {
					ageMs: Math.round(storeAgeMs),
					ageDays: Number((storeAgeMs / (24 * 60 * 60 * 1000)).toFixed(1)),
					modelCount: models.length,
				});
			}
		}
		if (models.length > 0) onModels(models);
	} catch (err) {
		_logger.warn(
			`Failed to read ${providerId} models store; continuing empty`,
			{
				error: err instanceof Error ? err.message : String(err),
			},
		);
	}
}

/** Refresh, publish, and persist a native provider catalog.
 *
 * `stored`, when passed, receives the completeness flag the toggle
 * notifies on: `false` when a restore publishes a possibly-partial
 * subset, `true` once a network generation publishes the complete
 * catalog. Centralized here so bespoke callers cannot forget it (#609);
 * every provider's `stored` is the same `StoredModels` record the toggle
 * reads.
 */
export async function refreshNativeProviderModels<T extends Model<Api>>(
	providerId: string,
	context: RefreshModelsContext,
	onRestore: (models: T[]) => void,
	fetchModels: () => Promise<T[]>,
	onFetched: (models: T[]) => void,
	stored?: StoredModels,
): Promise<void> {
	await restoreNativeProviderModels<T>(providerId, context, (models) => {
		// A restore is a fallback for a catalog no network generation has
		// published yet, never a downgrade of one that has. Pi fires a global
		// allowNetwork:false refresh on every registerProvider
		// (model-runtime.registerNativeProvider), and the store snapshot it
		// carries is whatever the last persist wrote — under a free view that
		// is the view-filtered subset (#519), e.g. 1 of 92. Applying it would
		// collapse the complete in-session catalog the moment any toggle /
		// hide re-registers the provider, so the "all" view the user just
		// selected would offer the free subset instead of the paid catalog.
		if (stored?.complete === true) return;
		// A restore publishes a possibly free-view-only subset, never the
		// catalog (TLC ToggleB) — mark before delegating so even a
		// throwing onRestore leaves the safe value.
		if (stored) stored.complete = false;
		onRestore(models);
	});
	// Offline init (allowNetwork=false) is not an abort: the refresh never ran.
	if (!context.allowNetwork) return;
	if (context.signal?.aborted) {
		// M1: cancellation is expected — count it, never log as an error (#15).
		recordNativeAbort(providerId);
		return;
	}

	try {
		const models = await fetchModels();
		if (context.signal?.aborted) {
			recordNativeAbort(providerId);
			return;
		}
		if (models.length === 0) {
			// M1: a completed refresh that returned nothing retained the previous
			// list — recorded so it is distinguishable from "refresh never ran".
			recordNativeEmptyRetain(providerId);
			return;
		}
		// Persist the EFFECTIVE view, not the complete fetch: under a free
		// view the store keeps only free models, so Pi's per-refresh
		// structuredClone + store write (the ~59% startup-CPU sink from
		// #519) scale with visible models, not the full paid catalog.
		// In-memory state still takes the complete list via onFetched, so
		// toggling to all works offline until the next network refresh.
		//
		// Each persisted model carries the free verdict judged against the
		// COMPLETE catalog (`_freeKnown`, which isFreeModel honors first). A
		// free-view record holds no priced sibling, so re-judging it alone on
		// restore read as "pricing not exposed", found no "free" name, and
		// emptied the free view until the next network refresh (#672).
		const freeView = resolveModelView(providerId) === "free";
		const persistModels = models.flatMap((model) => {
			const free = isFreeModel(
				{ ...model, provider: providerId },
				models as ProviderModelConfig[],
			);
			if (freeView && !free) return [];
			return [{ ...model, _freeKnown: true, _isFree: free }];
		});
		_logger.debug(
			`[${providerId}] persisting ${persistModels.length}/${models.length} models (${resolveModelView(providerId)} view)`,
		);
		// Only count as "ok" if persistence actually published: a superseded
		// generation (publish() returns false — update never ran) or a store
		// write failure must not inflate the success counter.
		if (
			await persistNativeProviderModels(
				providerId,
				context,
				persistModels,
				() => {
					// Publication ran, so the complete catalog is live:
					// mark before delegating, same safe-default order.
					if (stored) stored.complete = true;
					onFetched(models);
				},
			)
		) {
			// Telemetry counts the fetched catalog (refresh productivity),
			// not the persisted view — the view filter above only shrinks
			// what hits the disk/network-clone path.
			recordNativeRefreshOk(providerId, models.length);
		}
	} catch (err) {
		// Pi may abort a superseded refresh; cancellation is not a provider error.
		if (context.signal?.aborted) {
			recordNativeAbort(providerId);
			return;
		}
		// A completed generation that failed is still an answer (#708):
		// record the network failure so the completion snapshot moves and
		// the refresh nudge does not retry an all-401 round to exhaustion.
		recordNetworkFetch(providerId, undefined, false);
		const keySource =
			err !== null &&
			typeof err === "object" &&
			"keySource" in err &&
			typeof (err as { keySource?: unknown }).keySource === "string"
				? (err as { keySource: string }).keySource
				: undefined;
		_logger.warn(`Failed to refresh ${providerId} models; retaining previous`, {
			error: err instanceof Error ? err.message : String(err),
			...(keySource ? { keySource } : {}),
		});
	}
}

/**
 * Persist a native provider catalog while retaining the previous store on
 * failure. Returns true when the catalog was actually published (a superseded
 * generation, where Pi's publish() returns false and the update never ran,
 * yields false — callers must not count it as a successful refresh).
 */
export async function persistNativeProviderModels(
	providerId: string,
	context: RefreshModelsContext,
	models: readonly Model<Api>[],
	onPublished?: () => void,
): Promise<boolean> {
	const nativeContext = getNativeRefreshContext(context);
	try {
		if (usesNativePublication(context) && nativeContext.publish) {
			const published = await nativeContext.publish({
				persist: {
					models,
					checkedAt: Date.now(),
				},
				// Pi runs this only if this refresh generation is still current.
				update: onPublished,
			});
			return published !== false;
		}

		onPublished?.();
		await nativeContext.store?.write({
			models,
			checkedAt: Date.now(),
		});
		return true;
	} catch (err) {
		// Pi aborts a superseded generation's store write: a normal
		// transition, counted like every other native abort (#690).
		if (context.signal?.aborted) {
			recordNativeAbort(providerId);
			return false;
		}
		// A store that stays unwritable fails on every refresh: one warning
		// per provider per session, the rest at debug.
		const log = _persistWarnedProviders.has(providerId)
			? _logger.debug
			: _logger.warn;
		_persistWarnedProviders.add(providerId);
		log(`Failed to persist ${providerId} models to store`, {
			error: err instanceof Error ? err.message : String(err),
		});
		return false;
	}
}
