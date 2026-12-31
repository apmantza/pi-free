/**
 * B.AI Provider Extension
 *
 * B.AI (https://b.ai) is an OpenAI-compatible LLM gateway providing access
 * to many models (OpenAI, Anthropic, Google, DeepSeek, Qwen, GLM, Kimi).
 *
 * API: https://api.b.ai/v1
 * Models: /v1/models
 * Chat: /v1/chat/completions
 *
 * Pricing is not exposed via the /v1/models endpoint, so all models
 * default to cost=0. The `isFreeModel` Route B detection (name contains
 * "free") is therefore used. As a result, with `free_only: true` no b.ai
 * models will be visible until you run `/toggle-bai` to enable paid models.
 *
 * Only `:free`-suffixed ids are stamped free. The 2026-08 promotion that
 * made deepseek-v4-flash, deepseek-v4-flash-vision-exp and mimo-v2.5 free
 * has ended: the pricing page prices all three (checked 2026-11-14, #675).
 *
 * Setup:
 *   BAI_API_KEY=sk-...
 *   # or add bai_api_key to ~/.pi/free.json
 */

import type { ChatModelConfig } from "../../lib/types.ts";
import { BASE_URL_BAI, PROVIDER_BAI } from "../../constants.ts";
import { fetchCatalogRows } from "../../lib/catalog-request.ts";
import { createLogger } from "../../lib/logger.ts";
import { safeEnrichModelsWithModelsDev } from "../../lib/model-metadata.ts";
import {
	getProxyModelCompat,
	isLikelyReasoningModel,
} from "../../lib/provider-compat.ts";
import { cleanModelName } from "../../lib/util.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";

const _logger = createLogger("bai");

// =============================================================================
// Known Free Models
// B.AI doesn't expose pricing via /v1/models, so known-free models are
// detected by name suffix. Catches `:free`-tagged models the gateway
// advertises as promotional.
// =============================================================================

function isBaiKnownFree(modelId: string): boolean {
	return modelId.toLowerCase().endsWith(":free");
}

// =============================================================================
// Types
// =============================================================================

interface BaiModel {
	id: string;
	object?: string;
	created?: number;
	owned_by?: string;
	supported_endpoint_types?: string[];
}

// =============================================================================
// Helpers
// =============================================================================

/** Text-capable chat endpoints (excludes image/video/audio-only types) */
const CHAT_ENDPOINT_TYPES = new Set([
	"openai",
	"openai-response",
	"anthropic",
	"anthropic-compatible",
	"gemini",
]);

function isTextChatModel(model: BaiModel): boolean {
	const endpoints = model.supported_endpoint_types ?? [];
	if (endpoints.length === 0) {
		// No endpoint info — assume text chat (matches TokenRouter fallback)
		return true;
	}
	return endpoints.some((t) => CHAT_ENDPOINT_TYPES.has(t));
}

function mapBaiModel(model: BaiModel): ChatModelConfig & {
	_pricingKnown?: boolean;
	_freeKnown?: boolean;
	_isFree?: boolean;
} {
	const name = cleanModelName(model.id);
	const reasoning = isLikelyReasoningModel({ id: model.id, name });
	const isKnownFree = isBaiKnownFree(model.id);

	return {
		id: model.id,
		name,
		reasoning,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 16_384,
		compat: getProxyModelCompat({ id: model.id, name }),
		// Known-free models bypass name-based detection entirely
		_freeKnown: isKnownFree,
		_isFree: isKnownFree,
		// Non-free models signal no pricing data (name-based detection only)
		_pricingKnown: false,
	} as ChatModelConfig & {
		_pricingKnown?: boolean;
		_freeKnown?: boolean;
		_isFree?: boolean;
	};
}

// =============================================================================
// Fetch Models
// =============================================================================

async function fetchBaiModels(
	apiKey: string,
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ChatModelConfig[]> {
	_logger.info("[bai] Fetching models from B.AI API...");

	const rows = await fetchCatalogRows<BaiModel>({
		providerId: PROVIDER_BAI,
		url: `${BASE_URL_BAI}/models`,
		apiKey,
		signal,
		fetchFn,
	});
	const models = rows.filter(isTextChatModel);

	_logger.info(`[bai] Fetched ${models.length} text chat models`);
	const enriched = await safeEnrichModelsWithModelsDev(
		models.map(mapBaiModel),
		{ providerId: PROVIDER_BAI },
	);
	return enriched;
}

export const baiDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.bai,
	fetchModels: fetchBaiModels,
};
