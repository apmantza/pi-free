import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { DEFAULT_FETCH_TIMEOUT_MS, URL_MODELS_DEV } from "../constants.ts";
import { createLogger } from "./logger.ts";
import { loadPiAiEntry } from "./pi-ai-loader.ts";
import { getProxyModelCompat } from "./provider-compat.ts";
import {
	isChatModelConfig,
	type ChatModelConfig,
	type CostConfig,
	type ModelIdentity,
	type ModelMatchHints,
	type ModelsDevEnrichedMetadata,
	type ModelsDevModel,
	type ModelsDevProvider,
} from "./types.ts";

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
const MODELS_DEV_CACHE_TTL_MS = 5 * 60 * 1000;
const MODELS_DEV_FAILURE_TTL_MS = 60_000;
const MODELS_DEV_RETRIES = 3;
const MODELS_DEV_RETRY_DELAY_MS = 250;
const MODELS_DEV_PROVIDER_ALIASES: Record<string, string> = {
	together: "togetherai",
	novita: "novita-ai",
	gmi: "gmicloud",
};
// models.dev lists only part of these gateways' catalogs, so a model their own
// entry lacks is still looked up across all providers.
const PARTIALLY_LISTED_PROVIDERS = new Set(["gmi"]);

const _logger = createLogger("model-metadata");

type ThinkingLevelMap = NonNullable<ChatModelConfig["thinkingLevelMap"]>;
type ModelCompat = NonNullable<ChatModelConfig["compat"]>;
type ModelsDevMeta = Record<string, ModelsDevModel>;
type ModelsDevMetaIndex = Map<string, ModelsDevModel>;
type CatalogCache = {
	expiresAt: number;
	promise: Promise<Record<string, ModelsDevProvider>>;
	allModels?: ModelsDevMeta;
	indexes: WeakMap<ModelsDevMeta, ModelsDevMetaIndex>;
};

let catalogCache: CatalogCache | undefined;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clearModelsDevMetaCache(): void {
	catalogCache = undefined;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function fetchModelsDevCatalog(): Promise<
	Record<string, ModelsDevProvider>
> {
	let lastError: unknown;

	for (let attempt = 1; attempt <= MODELS_DEV_RETRIES; attempt++) {
		try {
			const response = await fetch(URL_MODELS_DEV, {
				headers: { "User-Agent": "pi-free-providers" },
				signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
			});
			if (response.ok) {
				return (await response.json()) as Record<string, ModelsDevProvider>;
			}

			lastError = new Error(
				`HTTP ${response.status} ${response.statusText}`.trim(),
			);
		} catch (error) {
			lastError = error;
		}

		if (attempt < MODELS_DEV_RETRIES) {
			await sleep(MODELS_DEV_RETRY_DELAY_MS);
		}
	}

	// Thrown, not answered as {}: the cache below must be able to tell a
	// failure from an empty catalog. It logs and degrades for its callers.
	throw lastError;
}

function getModelsDevCatalogCache(): CatalogCache {
	const now = Date.now();
	if (catalogCache && catalogCache.expiresAt > now) {
		return catalogCache;
	}

	const cache: CatalogCache = {
		expiresAt: now + MODELS_DEV_CACHE_TTL_MS,
		promise: Promise.resolve({}),
		indexes: new WeakMap(),
	};
	cache.promise = fetchModelsDevCatalog().catch((error) => {
		// Remembered briefly, so providers refreshing one after another do not
		// each wait out their own three attempts against a dead models.dev.
		cache.expiresAt = Date.now() + MODELS_DEV_FAILURE_TTL_MS;
		_logger.warn("Failed to load models.dev metadata", {
			error: errorMessage(error),
		});
		return {};
	});
	catalogCache = cache;
	return cache;
}

function collectAllModels(
	catalog: Record<string, ModelsDevProvider>,
): Record<string, ModelsDevModel> {
	const allModels: Record<string, ModelsDevModel> = {};
	for (const [providerKey, provider] of Object.entries(catalog)) {
		for (const [modelId, model] of Object.entries(provider.models ?? {})) {
			allModels[`${provider.id ?? providerKey}/${modelId}`] = model;
		}
	}
	return allModels;
}

function hasModels(
	models: Record<string, ModelsDevModel> | undefined,
): models is Record<string, ModelsDevModel> {
	return models !== undefined && Object.keys(models).length > 0;
}

function findProviderModels(
	catalog: Record<string, ModelsDevProvider>,
	providerId: string,
): Record<string, ModelsDevModel> | undefined {
	const ids = new Set(
		[providerId, MODELS_DEV_PROVIDER_ALIASES[providerId]].filter(
			(id): id is string => Boolean(id),
		),
	);

	for (const id of ids) {
		const directModels = catalog[id]?.models;
		if (hasModels(directModels)) return directModels;
	}

	for (const provider of Object.values(catalog)) {
		if (provider?.id && ids.has(provider.id) && hasModels(provider.models)) {
			return provider.models;
		}
	}

	return undefined;
}

export async function fetchModelsDevMeta(
	providerId?: string,
): Promise<ModelsDevMeta> {
	const cache = getModelsDevCatalogCache();
	const catalog = await cache.promise;
	if (providerId) {
		const scopedModels = findProviderModels(catalog, providerId);
		if (scopedModels) return scopedModels;
	}

	return (cache.allModels ??= collectAllModels(catalog));
}

function normalizeModelKey(id: string): string {
	return id
		.toLowerCase()
		.replace(/^~/, "")
		.replace(/:free$/, "")
		.replace(/-free$/, "");
}

function buildModelMetaIndex(meta: ModelsDevMeta): ModelsDevMetaIndex {
	const index = new Map<string, ModelsDevModel>();
	for (const [key, model] of Object.entries(meta)) {
		for (const value of [key, model.id, key.split("/").pop()]) {
			if (value) index.set(normalizeModelKey(value), model);
		}
	}
	return index;
}

function getModelMetaIndex(meta: ModelsDevMeta): ModelsDevMetaIndex {
	const cache = catalogCache;
	if (!cache) return buildModelMetaIndex(meta);

	const cached = cache.indexes.get(meta);
	if (cached) return cached;

	const index = buildModelMetaIndex(meta);
	cache.indexes.set(meta, index);
	return index;
}

function findModelDevMeta(
	index: Map<string, ModelsDevModel>,
	modelId: string,
): ModelsDevModel | undefined {
	const id = normalizeModelKey(modelId);
	return index.get(id) ?? index.get(id.split("/").pop() ?? id);
}

function isTextOnly(input: ProviderModelConfig["input"]): boolean {
	return input.length === 1 && input[0] === "text";
}

function costLooksLikeFallback(cost: CostConfig): boolean {
	return (
		cost.input === 0 &&
		cost.output === 0 &&
		cost.cacheRead === 0 &&
		cost.cacheWrite === 0
	);
}

/** models.dev quotes USD per million tokens, the unit of `Model.cost`. */
function costFromModelsDev(
	cost: ModelsDevModel["cost"],
): CostConfig | undefined {
	if (!cost) return undefined;
	return {
		input: cost.input,
		output: cost.output,
		cacheRead: cost.cache_read ?? 0,
		cacheWrite: cost.cache_write ?? 0,
	};
}

/**
 * Map a model's declared `reasoning_effort` values onto Pi's thinking levels.
 * Only declared values are ever sent: every Pi level the list does not name
 * maps to `null` (hidden, and pi-ai clamps to a supported neighbour), so a
 * value outside this known set, or an empty list, yields a map that sends
 * nothing. Off is "none" (OpenAI spelling) or "off" (on/off toggles such as
 * Xkiro's Nemotron rows); a toggle's "on" serves as high. xhigh falls back to
 * "max" when only "max" is declared. Shared by models.dev `reasoning_options`
 * and gateways that publish per-model effort lists (Xkiro).
 */
export function thinkingLevelMapFromEfforts(
	declared: readonly string[],
): ThinkingLevelMap {
	const values = new Set(declared);
	return {
		off: values.has("none") ? "none" : values.has("off") ? "off" : null,
		minimal: values.has("minimal") ? "minimal" : null,
		low: values.has("low") ? "low" : null,
		medium: values.has("medium") ? "medium" : null,
		high: values.has("high") ? "high" : values.has("on") ? "on" : null,
		xhigh: values.has("xhigh") ? "xhigh" : values.has("max") ? "max" : null,
	};
}

function thinkingMapFromReasoningOptions(
	options: ModelsDevModel["reasoning_options"],
): ThinkingLevelMap | undefined {
	const effort = options?.find((option) => option.type === "effort");
	if (!effort?.values?.length) return undefined;
	return thinkingLevelMapFromEfforts(effort.values);
}

function identityFromMeta(
	model: ProviderModelConfig,
	meta: ModelsDevModel,
): ModelIdentity {
	return {
		id: [model.id, meta.id, meta.family, meta.provider]
			.filter(Boolean)
			.join(" "),
		name: [model.name, meta.name].filter(Boolean).join(" "),
		family: meta.family,
		provider: meta.provider,
	};
}

function mergeCompat(
	existing: ChatModelConfig["compat"],
	derived: ChatModelConfig["compat"],
): ChatModelConfig["compat"] | undefined {
	if (!existing) return derived;
	if (!derived) return existing;
	return { ...(derived as ModelCompat), ...(existing as ModelCompat) };
}

export interface ModelsDevEnrichmentOptions {
	/** Provider id to scope models.dev lookup. Omit to search all providers. */
	providerId?: string | undefined;
	/** Values treated as provider defaults and safe to replace from models.dev. */
	fallbackContextWindows?: number[];
	fallbackMaxTokens?: number[];
	/** Fill image modality when the provider exposed text-only fallback. */
	enrichInput?: boolean;
	/** Fill reasoning flag and effort map from models.dev. */
	enrichReasoning?: boolean;
	/** Fill cost only when explicitly enabled and current cost is all-zero fallback. */
	enrichCost?: "never" | "fallback-only";
	/** Add model/family compat without overwriting existing compat keys. */
	enrichCompat?: boolean;
}

interface EnrichmentContext {
	index: Map<string, ModelsDevModel>;
	allProvidersIndex: ModelsDevMetaIndex | undefined;
	fallbackContextWindows: Set<number>;
	fallbackMaxTokens: Set<number>;
	enrichInput: boolean;
	enrichReasoning: boolean;
	enrichCost: "never" | "fallback-only";
	enrichCompat: boolean;
}

function enrichModel<T extends ChatModelConfig>(
	model: T,
	ctx: EnrichmentContext,
): T & ModelsDevEnrichedMetadata {
	const modelMeta =
		findModelDevMeta(ctx.index, model.id) ??
		(ctx.allProvidersIndex &&
			findModelDevMeta(ctx.allProvidersIndex, model.id));
	if (!modelMeta) return model;

	const contextWindow =
		modelMeta.limit && ctx.fallbackContextWindows.has(model.contextWindow)
			? modelMeta.limit.context
			: model.contextWindow;
	const maxTokens =
		modelMeta.limit && ctx.fallbackMaxTokens.has(model.maxTokens)
			? modelMeta.limit.output
			: model.maxTokens;
	const input =
		ctx.enrichInput &&
		isTextOnly(model.input) &&
		modelMeta.modalities?.input?.includes("image")
			? (["text", "image"] as const)
			: model.input;
	const reasoning =
		ctx.enrichReasoning && modelMeta.reasoning === true
			? true
			: model.reasoning;
	const thinkingLevelMap =
		ctx.enrichReasoning && model.thinkingLevelMap === undefined
			? thinkingMapFromReasoningOptions(modelMeta.reasoning_options)
			: model.thinkingLevelMap;
	const cost =
		ctx.enrichCost === "fallback-only" && costLooksLikeFallback(model.cost)
			? (costFromModelsDev(modelMeta.cost) ?? model.cost)
			: model.cost;
	const compat = ctx.enrichCompat
		? mergeCompat(
				model.compat,
				getProxyModelCompat(identityFromMeta(model, modelMeta)),
			)
		: model.compat;

	const modelsDevMetadata: ModelMatchHints = {
		id: modelMeta.id,
		name: modelMeta.name,
		...(modelMeta.family ? { family: modelMeta.family } : {}),
		...(modelMeta.provider ? { provider: modelMeta.provider } : {}),
	};

	return {
		...model,
		contextWindow,
		maxTokens,
		input,
		reasoning,
		...(thinkingLevelMap ? { thinkingLevelMap } : {}),
		cost,
		...(compat ? { compat } : {}),
		modelsDev: modelsDevMetadata,
	};
}

/**
 * Fill Pi-usable model fields from models.dev when provider APIs only expose
 * generic defaults. Fail-open: network/API failures leave models unchanged.
 */
export async function enrichModelsWithModelsDev<T extends ProviderModelConfig>(
	models: T[],
	options: ModelsDevEnrichmentOptions = {},
): Promise<Array<T & ModelsDevEnrichedMetadata>> {
	if (models.length === 0) return models;

	let meta: Record<string, ModelsDevModel>;
	let allProvidersMeta: ModelsDevMeta | undefined;
	try {
		meta = await fetchModelsDevMeta(options.providerId);
		if (PARTIALLY_LISTED_PROVIDERS.has(options.providerId ?? "")) {
			allProvidersMeta = await fetchModelsDevMeta();
		}
	} catch (error) {
		_logger.warn("Failed to load models.dev metadata", {
			providerId: options.providerId,
			error: errorMessage(error),
		});
		return models;
	}
	if (Object.keys(meta).length === 0) return models;

	const ctx: EnrichmentContext = {
		index: getModelMetaIndex(meta),
		allProvidersIndex: allProvidersMeta && getModelMetaIndex(allProvidersMeta),
		fallbackContextWindows: new Set(
			options.fallbackContextWindows ?? [DEFAULT_CONTEXT_WINDOW, 4096],
		),
		fallbackMaxTokens: new Set(
			options.fallbackMaxTokens ?? [DEFAULT_MAX_TOKENS, 4096],
		),
		enrichInput: options.enrichInput ?? true,
		enrichReasoning: options.enrichReasoning ?? true,
		enrichCost: options.enrichCost ?? "never",
		enrichCompat: options.enrichCompat ?? true,
	};

	return models.map((model) => {
		try {
			// Chat-only enrichment: image/classifier entries pass through
			// unchanged (pi 1.x union). The cast is safe: ModelsDevEnrichedMetadata
			// only adds an optional field the entry already satisfies by absence.
			if (!isChatModelConfig(model)) {
				return model as T & ModelsDevEnrichedMetadata;
			}
			return enrichModel(model, ctx);
		} catch (error) {
			_logger.warn("Failed to enrich model from models.dev metadata", {
				modelId: model.id,
				error: errorMessage(error),
			});
			return model;
		}
	});
}

export async function safeEnrichModelsWithModelsDev<
	T extends ProviderModelConfig,
>(
	models: T[],
	options: ModelsDevEnrichmentOptions = {},
): Promise<Array<T & ModelsDevEnrichedMetadata>> {
	try {
		return await enrichModelsWithModelsDev(models, options);
	} catch {
		return models;
	}
}

// =============================================================================
// Native catalog fallback (Pi's build-time models.dev snapshot)
// =============================================================================

type NativeCatalogModel = Pick<
	ChatModelConfig,
	"id" | "api" | "baseUrl" | "compat" | "contextWindow" | "maxTokens" | "cost"
>;

type PiAiProvidersAll = typeof import("@earendil-works/pi-ai/providers/all");

let builtinModelsModulePromise: Promise<PiAiProvidersAll> | undefined;

/**
 * Single-flight cached dynamic import of Pi's build-time native catalog.
 * The module is heavy and only needed on the models.dev enrichment fallback
 * paths, so it must never be imported eagerly at startup.
 */
function loadBuiltinModelsModule(): Promise<PiAiProvidersAll> {
	if (!builtinModelsModulePromise) {
		builtinModelsModulePromise = loadPiAiEntry<PiAiProvidersAll>(
			"providers/all",
		).catch((error) => {
			// Do not cache failures: a transient load error must not break
			// every later fallback lookup.
			builtinModelsModulePromise = undefined;
			throw error;
		});
	}
	return builtinModelsModulePromise;
}

function getNativeCatalogModels(
	providerId: string,
): Promise<NativeCatalogModel[]> {
	return loadBuiltinModelsModule()
		.then(({ getBuiltinModels }) => {
			return getBuiltinModels(
				providerId as Parameters<typeof getBuiltinModels>[0],
			) as NativeCatalogModel[];
		})
		.catch(() => []);
}

function hasZeroTokenCost(cost: CostConfig): boolean {
	return (
		cost.input === 0 &&
		cost.output === 0 &&
		cost.cacheRead === 0 &&
		cost.cacheWrite === 0
	);
}

/**
 * Mark dynamic models whose IDs are known to be free in Pi's native catalog.
 * Some OpenCode endpoints omit pricing, but `big-pickle` is free without a
 * `-free` suffix. Preserve that authoritative native signal for dynamic
 * discovery while leaving unknown models on the normal name-based path.
 */
export async function applyNativeFreeMetadata<T extends ProviderModelConfig>(
	models: T[],
	providerId: string,
): Promise<Array<T & { _freeKnown?: boolean; _isFree?: boolean }>> {
	const nativeById = new Map(
		(await getNativeCatalogModels(providerId)).map((model) => [
			model.id,
			model,
		]),
	);

	return models.map((model) => {
		const native = nativeById.get(model.id);
		if (!native || !hasZeroTokenCost(native.cost)) return model;
		return { ...model, _freeKnown: true, _isFree: true };
	});
}

/**
 * Preserve Pi's per-model protocol metadata when a dynamic endpoint only
 * returns model IDs. This prevents a live catalog refresh from flattening
 * Anthropic, Responses, and Google models into one OpenAI-compatible route.
 */
export async function applyNativeProtocolMetadata<
	T extends ProviderModelConfig,
>(models: T[], providerId: string): Promise<T[]> {
	const nativeById = new Map(
		(await getNativeCatalogModels(providerId)).map((model) => [
			model.id,
			model,
		]),
	);

	return models.map((model) => {
		const native = nativeById.get(model.id);
		if (!native || !isChatModelConfig(model)) return model;

		const compat =
			native.compat || model.compat
				? { ...native.compat, ...model.compat }
				: undefined;
		return {
			...model,
			...(native.api ? { api: native.api } : {}),
			...(native.baseUrl ? { baseUrl: native.baseUrl } : {}),
			...(compat ? { compat } : {}),
		};
	});
}
