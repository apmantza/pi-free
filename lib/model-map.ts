/**
 * Model mapping, filtering, and OpenAI-compatible catalog fetching.
 *
 * Split out of lib/util.ts (arch lifecycle review): this module owns
 * everything that shapes provider model lists. Fetch primitives live
 * in lib/fetch.ts; lib/util.ts re-exports both so existing importers
 * are untouched.
 */

import { createLogger } from "./logger.ts";
import { fetchCatalogRows } from "./catalog-request.ts";
import { safeEnrichModelsWithModelsDev } from "./model-metadata.ts";
import {
	getProxyModelCompat,
	isLikelyReasoningModel,
} from "./provider-compat.ts";
import type { ChatModelConfig, DeclaredLimits } from "./types.ts";

/**
 * Optional callbacks that providers can pass to
 * `fetchOpenAICompatibleModels` to override default reasoning/compat
 * detection logic. Keeping these as injected dependencies (rather
 * than hard-coding `isLikelyReasoningModel` / `getProxyModelCompat`)
 * lets `lib/util.ts` stay decoupled from `lib/provider-compat.ts`.
 */
export interface OpenAIModelCallbacks {
	/**
	 * Determine whether a model is a reasoning model.
	 * If omitted, defaults to `isLikelyReasoningModel` from provider-compat.
	 */
	detectReasoning?: (model: { id: string; name?: string }) => boolean;
	/**
	 * Determine proxy-compat overrides for a model.
	 * If omitted, defaults to `getProxyModelCompat` from provider-compat.
	 */
	getProxyCompat?: (model: {
		id: string;
		name?: string;
	}) => ChatModelConfig["compat"] | undefined;
}

// =============================================================================
// Tool-calling Gate
// =============================================================================

/**
 * Pi runs every model as an agent, so each turn sends tool definitions; a model
 * that cannot call tools rejects them or answers without acting. Where a
 * catalog states tool support per row, publish only the rows that declare it:
 * the predicate returns true for the catalog's known-good declaration, and
 * false, absent or malformed values are refused (#690: Venice, Novita,
 * Requesty, Routeway, Ollama Cloud).
 *
 * Gate only a catalog whose flag is a real per-row statement. Infron's
 * `supports_function_calling` is false on placeholder rows whose upstream
 * calls tools (anthropic/claude-sonnet-4.5 lists streaming, vision, JSON mode
 * and tools all false), so Infron stays ungated.
 */
export function keepToolCallingModels<T>(
	providerId: string,
	rows: readonly T[],
	declaresToolCalling: (row: T) => boolean,
): T[] {
	const kept = rows.filter(declaresToolCalling);
	const dropped = rows.length - kept.length;
	if (dropped > 0) {
		createLogger(providerId).debug(
			`[${providerId}] Dropped ${dropped} models without tool calling`,
		);
	}
	return kept;
}

// =============================================================================
// Model Name Cleaning
// =============================================================================

/**
 * Strip provider prefix from model names.
 * OpenRouter/Kilo return names like "Provider : Model Name" or "Provider / Model Name".
 * We only want the model name part.
 */
export function cleanModelName(name: string): string {
	// Handle patterns like "Provider : Model Name" or "Provider / Model Name"
	const colonIdx = name.indexOf(":");
	const slashIdx = name.indexOf("/");
	let idx = -1;
	if (colonIdx === -1 && slashIdx === -1) {
		// Neither found — return trimmed name as-is
		return name.trim();
	}
	if (colonIdx === -1) {
		// Only slash found
		idx = slashIdx;
	} else if (slashIdx === -1) {
		// Only colon found
		idx = colonIdx;
	} else {
		// Both found — use the earliest
		idx = Math.min(colonIdx, slashIdx);
	}
	return name.slice(idx + 1).trim();
}

// =============================================================================
// Model Mapping
// =============================================================================

/**
 * Convert a USD-per-token catalog price (OpenRouter convention: "0.000008")
 * to the USD-per-million-tokens unit of `Model.cost`: pi-ai's
 * `calculateCost` charges `(cost.input / 1_000_000) * tokens`. Every
 * per-token source goes through here; per-million sources (models.dev,
 * DeepInfra, ZenMux, Venice, ...) publish their value unchanged. The
 * `toPrecision` drops binary float noise (0.0000003 * 1e6 is
 * 0.30000000000000004), so a published price reads as the catalog's.
 */
export function perMillionFromPerToken(price: number): number {
	return Number((price * 1_000_000).toPrecision(12));
}

/**
 * Parse one OpenRouter-style catalog price. Only a numeric, non-negative
 * string is a known price; "", null, missing, non-numeric and negative values
 * are unknown, never $0 (defect shape 15: FastRouter publishes "" for
 * unpublished prices, and `Number.parseFloat("")` is NaN). Negative values are
 * router sentinels, see `hasRouterPricing`. The catalog quotes USD per token;
 * the result is USD per million tokens.
 */
function parseCatalogPrice(
	value: string | number | null | undefined,
): number | undefined {
	if (typeof value === "string") {
		if (value.trim() === "") return undefined;
	} else if (typeof value !== "number") {
		return undefined;
	}
	const price = Number(value);
	return Number.isFinite(price) && price >= 0
		? perMillionFromPerToken(price)
		: undefined;
}

/**
 * Routers (kilo-auto/*, openrouter/auto, openrouter/fusion,
 * nvidia/switchyard, ...) list prompt/completion "-1": billed at the routed
 * model's rate. That is not a price: `mapOpenRouterModel` publishes such rows
 * pricing-unknown, and catalog mappers that stamp their own pricing
 * provenance (Cline) ask this before calling a row priced.
 */
export function hasRouterPricing(
	pricing:
		| {
				prompt?: string | number | null | undefined;
				completion?: string | number | null | undefined;
		  }
		| null
		| undefined,
): boolean {
	return [pricing?.prompt, pricing?.completion].some(
		(price) => price !== null && price !== undefined && Number(price) < 0,
	);
}

/** The fields of an OpenRouter-style `/models` row that the mapper reads. */
export interface OpenRouterCatalogRow {
	id: string;
	name: string;
	context_length?: number;
	max_completion_tokens?: number | null;
	top_provider?: {
		context_length?: number | null;
		max_completion_tokens?: number | null;
	};
	pricing?:
		| {
				prompt?: string | null;
				completion?: string | null;
				input_cache_read?: string | null;
				input_cache_write?: string | null;
		  }
		| undefined;
	architecture?: {
		input_modalities?: string[] | null;
		output_modalities?: string[] | null;
	};
	supported_parameters?: string[] | null;
	/** Authoritative free/paid flag, when the gateway publishes one. */
	isFree?: boolean;
}

/**
 * First published limit; 0 (OrcaRouter, FastRouter, Requesty) and negative
 * values mean "not published".
 */
export function firstPositiveLimit(
	...limits: (number | null | undefined)[]
): number | undefined {
	return limits.find(
		(limit): limit is number => typeof limit === "number" && limit > 0,
	);
}

/**
 * A catalog row's limits: what the API published, else the placeholder. The
 * stamp tells models.dev enrichment which is which, because a declared
 * 128,000 looks the same as the placeholder.
 */
export function catalogLimits(
	published: {
		contextWindow: number | null | undefined;
		maxTokens: number | null | undefined;
	},
	placeholder: { contextWindow: number; maxTokens: number },
): Pick<ChatModelConfig, "contextWindow" | "maxTokens"> &
	Required<DeclaredLimits> {
	const contextWindow = firstPositiveLimit(published.contextWindow);
	const maxTokens = firstPositiveLimit(published.maxTokens);
	return {
		contextWindow: contextWindow ?? placeholder.contextWindow,
		maxTokens: maxTokens ?? placeholder.maxTokens,
		_declaredLimits: {
			contextWindow: contextWindow !== undefined,
			maxTokens: maxTokens !== undefined,
		},
	};
}

/**
 * Map OpenRouter/Kilo API model to ChatModelConfig
 * Shared between OpenRouter and Kilo providers
 */
export function mapOpenRouterModel(
	m: OpenRouterCatalogRow,
	placeholderLimits = { contextWindow: 4096, maxTokens: 4096 },
): ChatModelConfig {
	const promptPrice = parseCatalogPrice(m.pricing?.prompt);
	const completionPrice = parseCatalogPrice(m.pricing?.completion);
	const supportedParameters = m.supported_parameters ?? [];
	const reasoning =
		supportedParameters.includes("reasoning") ||
		supportedParameters.includes("reasoning_effort");

	return {
		id: m.id,
		name: cleanModelName(m.name),
		reasoning,
		...(reasoning && { thinkingLevelMap: { off: "none" } }),
		input: m.architecture?.input_modalities?.includes("image")
			? (["text", "image"] as const)
			: (["text"] as const),
		cost: {
			input: promptPrice ?? 0,
			output: completionPrice ?? 0,
			cacheRead: parseCatalogPrice(m.pricing?.input_cache_read) ?? 0,
			cacheWrite: parseCatalogPrice(m.pricing?.input_cache_write) ?? 0,
		},
		...catalogLimits(
			{
				contextWindow: firstPositiveLimit(
					m.context_length,
					m.top_provider?.context_length,
				),
				maxTokens: firstPositiveLimit(
					m.max_completion_tokens,
					m.top_provider?.max_completion_tokens,
				),
			},
			placeholderLimits,
		),
		// The $0 defaults above are placeholders, not prices: a missing token
		// price leaves pricing unknown so Route A falls back to the name.
		_pricingKnown: promptPrice !== undefined && completionPrice !== undefined,
		...(typeof m.isFree === "boolean" && {
			_freeKnown: true,
			_isFree: m.isFree,
		}),
	} as ChatModelConfig & {
		_pricingKnown?: boolean;
		_freeKnown?: boolean;
		_isFree?: boolean;
	};
}

// =============================================================================
// OpenAI-Compatible Provider Helpers
// =============================================================================

/**
 * Defaults for mapping models from OpenAI-compatible /v1/models endpoints.
 */
export interface OpenAIModelDefaults {
	/** Per-model cost defaults in USD per million tokens (0 for free tiers). */
	cost?: { input: number; output: number };
	/** Default context window (tokens). */
	contextWindow?: number;
	/** Default max output tokens. */
	maxTokens?: number;
	/** Default input modalities. */
	input?: string[];
}

/**
 * Generic model shape returned by OpenAI-compatible /v1/models endpoints.
 *
 * Some providers (SambaNova, DeepInfra) return extended fields beyond
 * the standard OpenAI format. We accept them loosely and use what's
 * available, falling back to defaults otherwise.
 */
interface OpenAIModelEntry {
	id: string;
	object?: string;
	created?: number;
	owned_by?: string;
	/** Extended: per-model reasoning capability (some providers expose this) */
	reasoning?: boolean;
	/** Extended: input modalities (some providers expose this) */
	input_modalities?: string[];
	/** Extended: per-model context length (SambaNova, etc.) */
	context_length?: number;
	/** Extended: alternate field name for context length */
	max_context_length?: number;
	/** Extended: alternate field name for context length (snake_case) */
	context_window?: number;
	/** Extended: per-model max completion tokens (SambaNova, etc.) */
	max_completion_tokens?: number;
	/** Extended: alternate field name for max tokens */
	max_tokens?: number;
	/** Extended: per-model pricing (SambaNova, etc.) */
	pricing?: { prompt?: string | number; completion?: string | number };
	/** Extended: authoritative free/paid flag (camelCase, OpenRouter convention). */
	isFree?: boolean;
	/** Extended: authoritative free/paid flag (snake_case, GMI Cloud convention). */
	is_free?: boolean;
}

/**
 * Fetch and map models from an OpenAI-compatible /v1/models endpoint.
 *
 * Eliminates ~40 lines of duplicated fetch→parse→map boilerplate
 * that was repeated in DeepInfra and SambaNova providers.
 */
/**
 * Per-model field resolvers for `fetchOpenAICompatibleModels` (arch
 * lifecycle review). Each gateway names the same datum differently
 * (`context_length` vs `max_context_length` vs `context_window`, …), so
 * every resolver tries the per-model fields first and falls back to the
 * provider defaults. Split out of one 24-complexity inline `.map`
 * callback so each rule reads — and tests — in isolation.
 */
function resolveOpenAILimits(
	m: OpenAIModelEntry,
	defaults: OpenAIModelDefaults,
): ReturnType<typeof catalogLimits> {
	return catalogLimits(
		{
			contextWindow: firstPositiveLimit(
				m.context_length,
				m.max_context_length,
				m.context_window,
			),
			maxTokens: firstPositiveLimit(m.max_completion_tokens, m.max_tokens),
		},
		{
			contextWindow: defaults.contextWindow ?? 128_000,
			maxTokens: defaults.maxTokens ?? 4_096,
		},
	);
}

function resolveOpenAIReasoning(
	m: OpenAIModelEntry,
	name: string,
	detectReasoning: (model: { id: string; name?: string }) => boolean,
): boolean {
	return m.reasoning ?? detectReasoning({ id: m.id, name });
}

function resolveOpenAIInput(
	m: OpenAIModelEntry,
	defaults: OpenAIModelDefaults,
): ChatModelConfig["input"] {
	const hasVision = m.input_modalities?.includes("image") ?? false;
	return (
		(defaults.input as ChatModelConfig["input"]) ??
		(hasVision ? ["text", "image"] : ["text"])
	);
}

function resolveOpenAIModelCost(
	m: OpenAIModelEntry,
	defaults: OpenAIModelDefaults,
): { input: number; output: number; pricingKnown: boolean } {
	// Gateways on this path (SambaNova, GMI) quote OpenRouter-style
	// USD-per-token prices. Pricing is known only when BOTH token prices
	// parse (#704): a partial, empty, or negative pricing object used to
	// publish as a known $0 here while the OpenRouter sibling mapper
	// (mapOpenRouterModel) already required both — one rule, both paths.
	const apiInput = parseCatalogPrice(m.pricing?.prompt);
	const apiOutput = parseCatalogPrice(m.pricing?.completion);
	return {
		input: apiInput ?? defaults.cost?.input ?? 0,
		output: apiOutput ?? defaults.cost?.output ?? 0,
		pricingKnown: apiInput !== undefined && apiOutput !== undefined,
	};
}

function mapOpenAIEntry(
	m: OpenAIModelEntry,
	defaults: OpenAIModelDefaults,
	detectReasoning: (model: { id: string; name?: string }) => boolean,
	getCompat: (model: {
		id: string;
		name?: string;
	}) => ChatModelConfig["compat"] | undefined,
): ChatModelConfig {
	const name = m.id.split("/").pop() || m.id;
	const reasoning = resolveOpenAIReasoning(m, name, detectReasoning);
	const cost = resolveOpenAIModelCost(m, defaults);
	return {
		id: m.id,
		name,
		reasoning,
		input: resolveOpenAIInput(m, defaults),
		cost: {
			input: cost.input,
			output: cost.output,
			cacheRead: 0,
			cacheWrite: 0,
		},
		...resolveOpenAILimits(m, defaults),
		compat: getCompat({ id: m.id, name }),
		_pricingKnown: cost.pricingKnown,
		...((typeof m.isFree === "boolean" || typeof m.is_free === "boolean") && {
			_freeKnown: true,
			_isFree: (m.isFree ?? m.is_free) === true,
		}),
	} as ChatModelConfig & {
		_pricingKnown?: boolean;
		_freeKnown?: boolean;
		_isFree?: boolean;
	};
}

export async function fetchOpenAICompatibleModels(
	providerId: string,
	baseUrl: string,
	apiKey: string,
	defaults: OpenAIModelDefaults = {},
	callbacks: OpenAIModelCallbacks = {},
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ChatModelConfig[]> {
	const logger = createLogger(providerId);
	const detectReasoning = callbacks.detectReasoning ?? isLikelyReasoningModel;
	const getCompat = callbacks.getProxyCompat ?? getProxyModelCompat;

	logger.info(`[${providerId}] Fetching models...`);

	const models = await fetchCatalogRows<OpenAIModelEntry>({
		providerId,
		url: `${baseUrl}/models`,
		apiKey,
		signal,
		fetchFn,
		timeoutMs: 30_000,
	});

	logger.info(`[${providerId}] Fetched ${models.length} models`);

	const mapped = models
		.filter((m) => m.id)
		.map((m) => mapOpenAIEntry(m, defaults, detectReasoning, getCompat));

	return await safeEnrichModelsWithModelsDev(mapped, { providerId });
}
