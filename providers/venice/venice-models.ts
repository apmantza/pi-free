/**
 * Venice AI model catalog (api.venice.ai/api/v1/models?type=text).
 *
 * The schema is Venice-specific — nested `model_spec` with per-million-token
 * `pricing.{input,output,cache_input,cache_write}.usd` and a
 * `capabilities` flag block — so it is mapped here instead of through the
 * shared OpenRouter-compatible fetcher. Pricing is exposed inline for every
 * text model, which feeds pi-free's cost-based free-model detection (Route A)
 * without any curated list.
 *
 * Units: Venice reports USD per million tokens, the unit of `Model.cost`
 * (pi-ai's calculateCost divides by 1e6), so prices publish unchanged.
 *
 * Balance gate: Venice requires a POSITIVE account balance for ALL inference,
 * including zero-priced models — a $0/$0 catalog entry still answers HTTP 402
 * "Insufficient USD or Diem balance" for an unfunded key (verified live).
 * Classification intentionally follows the published pricing data anyway
 * (Route A): a $0-listed model is classified free and surfaces in the
 * free-only view; the balance requirement surfaces as a request-time error,
 * consistent with how every other keyed gateway behaves.
 */

import type { ChatModelConfig } from "../../lib/types.ts";
import { BASE_URL_VENICE, PROVIDER_VENICE } from "../../constants.ts";
import { fetchCatalogRows } from "../../lib/catalog-request.ts";
import { createLogger } from "../../lib/logger.ts";
import { keepToolCallingModels } from "../../lib/model-map.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";

const _logger = createLogger("venice-models");

interface VeniceCatalogPrice {
	usd?: unknown;
}

interface VeniceCatalogModel {
	id?: unknown;
	type?: unknown;
	context_length?: unknown;
	model_spec?: {
		name?: unknown;
		pricing?: {
			input?: VeniceCatalogPrice;
			output?: VeniceCatalogPrice;
			cache_input?: VeniceCatalogPrice;
			cache_write?: VeniceCatalogPrice;
		};
		availableContextTokens?: unknown;
		maxCompletionTokens?: unknown;
		capabilities?: {
			supportsReasoning?: unknown;
			supportsReasoningEffort?: unknown;
			reasoningEffortOptions?: unknown;
			supportsVision?: unknown;
			supportsMultipleImages?: unknown;
			supportsFunctionCalling?: unknown;
		};
		description?: unknown;
	};
}

/** Fallback context window for entries that omit `context_length`. */
const FALLBACK_CONTEXT_WINDOW = 128_000;

/** Fallback max output tokens for entries that omit `maxCompletionTokens`. */
const FALLBACK_MAX_TOKENS = 4_096;

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value)
		? value
		: undefined;
}

/** A Venice USD-per-million price (the `Model.cost` unit), if published. */
function usdPerMillion(
	price: VeniceCatalogPrice | undefined,
): number | undefined {
	return asNumber(price?.usd);
}

/** The levels Venice accepts as `reasoning_effort`, one per pi level. */
const VENICE_EFFORT_LEVELS = [
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;

/**
 * pi thinking levels for a model whose catalog row lists the
 * `reasoning_effort` values it accepts (`reasoningEffortOptions`, e.g.
 * ["low","medium","high","xhigh","max"]). A level the row does not list is
 * marked unsupported (null) so pi-ai clamps to the nearest listed one instead
 * of sending a value the model was never declared to take; `off` maps to
 * "none" only where "none" is listed. Rows without the list keep pi-ai's
 * defaults.
 */
function veniceThinkingLevelMap(
	capabilities: NonNullable<VeniceCatalogModel["model_spec"]>["capabilities"],
): ChatModelConfig["thinkingLevelMap"] | undefined {
	const options = capabilities?.reasoningEffortOptions;
	if (
		capabilities?.supportsReasoningEffort !== true ||
		!Array.isArray(options) ||
		options.length === 0
	) {
		return undefined;
	}
	const listed = new Set(options.filter((o) => typeof o === "string"));
	const map: NonNullable<ChatModelConfig["thinkingLevelMap"]> = {
		off: listed.has("none") ? "none" : null,
	};
	for (const level of VENICE_EFFORT_LEVELS) {
		map[level] = listed.has(level) ? level : null;
	}
	return map;
}

/**
 * Map one catalog entry to the pi-free model config shape. Returns undefined
 * for non-text endpoints and unusable entries rather than guessing.
 */
export function mapVeniceModel(
	entry: VeniceCatalogModel,
): ChatModelConfig | undefined {
	if (typeof entry.id !== "string" || entry.id.length === 0) return undefined;
	// The /models endpoint also serves image, audio, video, and embedding
	// models; only chat-completions ("text") models are usable as agent
	// models. Strict check: entries missing `type` are rejected rather than
	// assumed text (matches the Agnes defensive posture).
	if (entry.type !== "text") return undefined;

	const spec = entry.model_spec ?? {};
	const capabilities = spec.capabilities ?? {};
	const vision =
		capabilities.supportsVision === true ||
		capabilities.supportsMultipleImages === true;
	const inputPrice = usdPerMillion(spec.pricing?.input);
	const outputPrice = usdPerMillion(spec.pricing?.output);
	const reasoning = capabilities.supportsReasoning === true;
	const thinkingLevelMap = reasoning
		? veniceThinkingLevelMap(capabilities)
		: undefined;

	return {
		id: entry.id,
		name:
			typeof spec.name === "string" && spec.name.length > 0
				? spec.name
				: entry.id,
		reasoning,
		...(thinkingLevelMap && { thinkingLevelMap }),
		input: vision ? (["text", "image"] as const) : (["text"] as const),
		cost: {
			input: inputPrice ?? 0,
			output: outputPrice ?? 0,
			cacheRead: usdPerMillion(spec.pricing?.cache_input) ?? 0,
			cacheWrite: usdPerMillion(spec.pricing?.cache_write) ?? 0,
		},
		contextWindow:
			asNumber(entry.context_length) ??
			asNumber(spec.availableContextTokens) ??
			FALLBACK_CONTEXT_WINDOW,
		maxTokens: asNumber(spec.maxCompletionTokens) ?? FALLBACK_MAX_TOKENS,
		// Route A trusts the cost only when both token prices were published:
		// the $0 above is a placeholder for a missing price, never a free
		// signal (defect shape 15). Metadata only; pi-ai never reads it.
		_pricingKnown: inputPrice !== undefined && outputPrice !== undefined,
	} as ChatModelConfig & { _pricingKnown?: boolean };
}

/**
 * Fetch the complete text-model catalog. /models answers without a key, so
 * the key is sent only when present; in production Pi calls this only once
 * the provider's auth resolves (#697).
 */
export async function fetchVeniceModels(
	apiKey: string,
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ChatModelConfig[]> {
	const entries = await fetchCatalogRows<VeniceCatalogModel>({
		providerId: PROVIDER_VENICE,
		url: `${BASE_URL_VENICE}/models?type=text`,
		apiKey,
		signal,
		fetchFn,
	});
	const models: ChatModelConfig[] = [];
	const toolCalling = keepToolCallingModels(
		PROVIDER_VENICE,
		entries,
		(entry) => entry.model_spec?.capabilities?.supportsFunctionCalling === true,
	);
	for (const entry of toolCalling) {
		const mapped = mapVeniceModel(entry);
		if (mapped) models.push(mapped);
	}
	if (models.length === 0) {
		_logger.warn("Venice catalog returned no usable chat models");
	}
	return models;
}

/**
 * Venice adds its own system prompt to every chat request unless
 * `venice_parameters.include_venice_system_prompt` is false (default true,
 * docs.venice.ai chat/completions). The agent already sends its own, so every
 * request opts out.
 */
function withoutVeniceSystemPrompt(payload: unknown): unknown {
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		return payload;
	}
	return {
		...payload,
		venice_parameters: {
			...(payload as { venice_parameters?: object }).venice_parameters,
			include_venice_system_prompt: false,
		},
	};
}

export const veniceDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.venice,
	fetchModels: fetchVeniceModels,
	preparePayload: withoutVeniceSystemPrompt,
};
