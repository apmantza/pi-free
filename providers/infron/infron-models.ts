/**
 * Infron AI model catalog (llm.onerouter.pro/v1/models).
 *
 * Infron AI (infron.ai) runs its unified gateway on OneRouter
 * (llm.onerouter.pro). The /models schema is OpenRouter-inspired but NOT
 * identical: flat `min_prompt_price`/`min_completion_price` numbers in USD
 * per MILLION tokens (verified against Google's list pricing: gemini-3.1-
 * flash-lite reports 0.125/0.75), a `category_type` string, flat
 * `input_modalities`/`output_modalities` arrays with inconsistent casing,
 * and no per-model reasoning flag. Mapped here instead of through the shared
 * OpenRouter-compatible fetcher.
 *
 * Free models: exactly the zero-priced LLM entries (one on 2026-11-14,
 * `qwen/qwen3.8-27b:free`; the set changes with the gateway's offers).
 * Classification follows published pricing via Route A
 * (`_pricingKnown: true`, no free/paid override).
 *
 * Limits: the model-level `context_length` can exceed what any serving
 * provider accepts (live 2026-11-14: qwen3.8-27b:free lists 256000 while its
 * only provider serves 204000, and the gateway answered a Pi turn sized from
 * 256000 with a 400). The published window is the largest per-provider
 * `providers[].context_length`, bounded by the model-level value.
 */

import type { ChatModelConfig } from "../../lib/types.ts";
import { BASE_URL_INFRON, PROVIDER_INFRON } from "../../constants.ts";
import { fetchCatalogRows } from "../../lib/catalog-request.ts";
import { createLogger } from "../../lib/logger.ts";
import { isLikelyReasoningModel } from "../../lib/provider-compat.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";

const _logger = createLogger("infron-models");

interface InfronCatalogModel {
	id?: unknown;
	category_type?: unknown;
	is_display_only?: unknown;
	display_name?: unknown;
	context_length?: unknown;
	max_output_tokens?: unknown;
	min_prompt_price?: unknown;
	min_completion_price?: unknown;
	input_modalities?: unknown;
	supported_endpoint_types?: unknown;
	providers?: unknown;
}

/** Fallback context window for entries that omit `context_length`. */
const FALLBACK_CONTEXT_WINDOW = 128_000;

/** Fallback max output tokens for entries that omit `max_output_tokens`. */
const FALLBACK_MAX_TOKENS = 4_096;

/**
 * pi-ai keeps this many tokens of every window free when it sizes a request
 * (`CONTEXT_SAFETY_TOKENS` in its simple-options), so a provider window at or
 * below it cannot serve any turn. The live catalog lists gpt-5-chat on azure
 * at 400 tokens beside a 128000 model window; such a value is not used.
 */
const PI_AI_CONTEXT_SAFETY_TOKENS = 4_096;

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value)
		? value
		: undefined;
}

function asStringArray(value: unknown): string[] {
	return Array.isArray(value)
		? value
				.filter((v): v is string => typeof v === "string")
				.map((v) => v.toLowerCase())
		: [];
}

/**
 * The window a request can actually use: the largest one any serving provider
 * accepts (the gateway routes a long request to a provider that fits it),
 * never above the model-level `context_length`.
 */
function servedContextWindow(entry: InfronCatalogModel): number {
	const listed = asNumber(entry.context_length) ?? FALLBACK_CONTEXT_WINDOW;
	const served = (Array.isArray(entry.providers) ? entry.providers : [])
		.map((provider: unknown) =>
			provider && typeof provider === "object"
				? asNumber((provider as { context_length?: unknown }).context_length)
				: undefined,
		)
		.filter(
			(window): window is number =>
				window !== undefined && window > PI_AI_CONTEXT_SAFETY_TOKENS,
		);
	return served.length > 0 ? Math.min(listed, Math.max(...served)) : listed;
}

/**
 * Map one catalog entry to the pi-free model config shape. Returns undefined
 * for non-LLM categories (embeddings, rerankers, image/video/TTS), display-only
 * placeholders, and unusable entries rather than guessing.
 */
export function mapInfronModel(
	entry: InfronCatalogModel,
): ChatModelConfig | undefined {
	if (typeof entry.id !== "string" || entry.id.length === 0) return undefined;
	// Only chat-completion LLMs are usable as agent models; the catalog also
	// lists embeddings, rerankers, image/video generation, TTS, and search.
	// Case-insensitive: the gateway's casing is inconsistent across fields.
	if (
		typeof entry.category_type !== "string" ||
		entry.category_type.toUpperCase() !== "LLM"
	) {
		return undefined;
	}
	if (entry.is_display_only === true) return undefined;
	// Every Infron model is published on Chat Completions, the only transport
	// this provider streams. Admit only entries the gateway lists for that
	// endpoint ("openai"); Responses-only entries ("openai-response", e.g.
	// gpt-5-codex, gpt-5-pro) and entries without a list are refused.
	if (
		!Array.isArray(entry.supported_endpoint_types) ||
		!entry.supported_endpoint_types.includes("openai")
	) {
		return undefined;
	}

	const name =
		typeof entry.display_name === "string" && entry.display_name.length > 0
			? entry.display_name
			: entry.id;
	const inputMods = asStringArray(entry.input_modalities);

	// Min prices are USD per million tokens, the unit of `Model.cost`.
	// Route A authority requires BOTH prices to arrive as genuine non-negative
	// finite numbers: a string/null/absent/negative price must NOT masquerade
	// as a verified $0 (that would stamp a paid model authoritatively free).
	const promptPrice = asNumber(entry.min_prompt_price);
	const completionPrice = asNumber(entry.min_completion_price);
	const pricingKnown =
		promptPrice !== undefined &&
		completionPrice !== undefined &&
		promptPrice >= 0 &&
		completionPrice >= 0;

	return {
		id: entry.id,
		name,
		reasoning: isLikelyReasoningModel({ id: entry.id, name }),
		input: inputMods.includes("image")
			? (["text", "image"] as const)
			: (["text"] as const),
		cost: {
			input: pricingKnown ? promptPrice : 0,
			output: pricingKnown ? completionPrice : 0,
			cacheRead: 0,
			cacheWrite: 0,
		},
		contextWindow: servedContextWindow(entry),
		maxTokens: asNumber(entry.max_output_tokens) ?? FALLBACK_MAX_TOKENS,
		// SAFETY: stamp the undocumented _pricingKnown marker consumed by
		// isFreeModel ONLY when both prices were genuine numbers (verified live
		// at implementation time for every LLM entry); otherwise leave it false
		// so detection degrades to Route B's name-based fallback instead of
		// trusting fabricated $0 costs. The field is metadata only and never
		// read by pi-ai.
		_pricingKnown: pricingKnown,
	} as ChatModelConfig & { _pricingKnown?: boolean };
}

/**
 * Fetch the complete catalog. /models answers without a key, so the key is
 * sent only when present; in production Pi calls this only once the
 * provider's auth resolves (#697).
 */
export async function fetchInfronModels(
	apiKey: string,
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ChatModelConfig[]> {
	const entries = await fetchCatalogRows<InfronCatalogModel>({
		providerId: PROVIDER_INFRON,
		url: `${BASE_URL_INFRON}/models`,
		apiKey,
		signal,
		fetchFn,
	});
	const models: ChatModelConfig[] = [];
	for (const entry of entries) {
		const mapped = mapInfronModel(entry);
		if (mapped) models.push(mapped);
	}
	if (models.length === 0) {
		_logger.warn("Infron catalog returned no usable chat models");
	}
	return models;
}

/**
 * How long Infron says to wait after a token-per-minute limit, from the
 * assistant message's own error (not Pi's summary of exhausted retries).
 */
export function infronRetryDelay(
	error: string | undefined,
): number | undefined {
	const json = error?.match(/^429[ \t]*:[ \t]*(\{[\s\S]*\})$/)?.[1];
	if (!json) return;
	let body: unknown;
	try {
		body = JSON.parse(json);
	} catch {
		return;
	}
	if (typeof body !== "object" || body === null) return;
	const { code, message } = body as { code?: unknown; message?: unknown };
	if (code !== "tpm_rate_limit_exceeded" || typeof message !== "string") return;
	const seconds = message.match(/Please try again after (\d+) seconds?\./)?.[1];
	if (!seconds) return;
	const ms = Number(seconds) * 1_000;
	// Node silently clamps overflowing timers to 1ms, defeating the cooldown.
	if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 2_147_483_647) return;
	return ms;
}

export const infronDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.infron,
	fetchModels: fetchInfronModels,
	retryAfterMs: infronRetryDelay,
};
