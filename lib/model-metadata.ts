import { DEFAULT_FETCH_TIMEOUT_MS, URL_MODELS_DEV } from "../constants.ts";
import { createLogger } from "./logger.ts";
import { getProxyModelCompat } from "./provider-compat.ts";
import {
	isChatModelConfig,
	type ChatModelConfig,
	type CostConfig,
	type DeclaredLimits,
	type ModelIdentity,
	type ModelMatchHints,
	type ModelsDevEnrichedMetadata,
	type ModelsDevModel,
	type ModelsDevProvider,
} from "./types.ts";

// A model missing from the provider's own entry borrows only its sizes and
// image input from another host: how it is asked to think is the host's, and on
// 2027-01-01 effort lists differed for 31-47% of shared models. GMI has always
// borrowed that too, and its API says nothing about it.
const BORROWS_THINKING = new Set(["gmi"]);

// Placeholders a mapper publishes for a limit its API does not declare.
const PLACEHOLDER_CONTEXT_WINDOWS = new Set([128_000, 4096]);
const PLACEHOLDER_MAX_TOKENS = new Set([16_384, 4096]);
const MODELS_DEV_CACHE_TTL_MS = 5 * 60 * 1000;
const MODELS_DEV_FAILURE_TTL_MS = 60_000;
const MODELS_DEV_RETRIES = 3;
const MODELS_DEV_RETRY_DELAY_MS = 250;
const MODELS_DEV_PROVIDER_ALIASES: Record<string, string> = {
	together: "togetherai",
	novita: "novita-ai",
	gmi: "gmicloud",
};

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

function isTextOnly(input: ChatModelConfig["input"]): boolean {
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
	model: ChatModelConfig,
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
	/**
	 * Provider whose models.dev entry is searched first. A model it lacks is
	 * looked up across all providers, as every model is when this is omitted.
	 */
	providerId?: string | undefined;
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
	allProvidersIndex: ModelsDevMetaIndex;
	borrowsThinking: boolean;
	enrichInput: boolean;
	enrichReasoning: boolean;
	enrichCost: "never" | "fallback-only";
	enrichCompat: boolean;
}

function enrichModel<T extends ChatModelConfig & DeclaredLimits>(
	model: T,
	ctx: EnrichmentContext,
): T & ModelsDevEnrichedMetadata {
	const ownMeta = findModelDevMeta(ctx.index, model.id);
	const modelMeta =
		ownMeta ?? findModelDevMeta(ctx.allProvidersIndex, model.id);
	if (!modelMeta) return model;
	const knowsThinking = ownMeta !== undefined || ctx.borrowsThinking;

	const contextWindow =
		modelMeta.limit &&
		!model._declaredLimits?.contextWindow &&
		PLACEHOLDER_CONTEXT_WINDOWS.has(model.contextWindow)
			? modelMeta.limit.context || model.contextWindow
			: model.contextWindow;
	const maxTokens =
		modelMeta.limit &&
		!model._declaredLimits?.maxTokens &&
		PLACEHOLDER_MAX_TOKENS.has(model.maxTokens)
			? modelMeta.limit.output || model.maxTokens
			: model.maxTokens;
	const input =
		ctx.enrichInput &&
		isTextOnly(model.input) &&
		modelMeta.modalities?.input?.includes("image")
			? (["text", "image"] as const)
			: model.input;
	const reasoning =
		ctx.enrichReasoning && knowsThinking && modelMeta.reasoning === true
			? true
			: model.reasoning;
	const thinkingLevelMap =
		ctx.enrichReasoning && knowsThinking && model.thinkingLevelMap === undefined
			? thinkingMapFromReasoningOptions(modelMeta.reasoning_options)
			: model.thinkingLevelMap;
	const cost =
		ctx.enrichCost === "fallback-only" && costLooksLikeFallback(model.cost)
			? (costFromModelsDev(modelMeta.cost) ?? model.cost)
			: model.cost;
	const compat =
		ctx.enrichCompat && knowsThinking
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
export async function enrichModelsWithModelsDev<T extends ChatModelConfig>(
	models: T[],
	options: ModelsDevEnrichmentOptions = {},
): Promise<Array<T & ModelsDevEnrichedMetadata>> {
	if (models.length === 0) return models;

	let meta: Record<string, ModelsDevModel>;
	let allProvidersMeta: ModelsDevMeta;
	try {
		meta = await fetchModelsDevMeta(options.providerId);
		allProvidersMeta = await fetchModelsDevMeta();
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
		allProvidersIndex: getModelMetaIndex(allProvidersMeta),
		borrowsThinking: BORROWS_THINKING.has(options.providerId ?? ""),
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

export async function safeEnrichModelsWithModelsDev<T extends ChatModelConfig>(
	models: T[],
	options: ModelsDevEnrichmentOptions = {},
): Promise<Array<T & ModelsDevEnrichedMetadata>> {
	try {
		return await enrichModelsWithModelsDev(models, options);
	} catch {
		return models;
	}
}
