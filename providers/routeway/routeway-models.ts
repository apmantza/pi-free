/**
 * Routeway AI Provider Extension
 *
 * Routeway exposes an OpenAI-compatible chat completions API with a model
 * catalog that includes free models marked by a `:free` suffix and zero token
 * pricing.
 *
 * API: https://api.routeway.ai/v1
 * Models: /v1/models
 * Docs: https://docs.routeway.ai
 *
 * Setup:
 *   ROUTEWAY_API_KEY=sk-...
 *   # or add routeway_api_key to ~/.pi/free.json
 */

import type { ChatModelConfig } from "../../lib/types.ts";
import { BASE_URL_ROUTEWAY, PROVIDER_ROUTEWAY } from "../../constants.ts";
import { fetchCatalogRows } from "../../lib/catalog-request.ts";
import { createLogger } from "../../lib/logger.ts";
import {
	catalogLimits,
	keepToolCallingModels,
	perMillionFromPerToken,
} from "../../lib/model-map.ts";
import { safeEnrichModelsWithModelsDev } from "../../lib/model-metadata.ts";
import {
	getProxyModelCompat,
	isLikelyReasoningModel,
} from "../../lib/provider-compat.ts";
import { cleanModelName } from "../../lib/util.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";

const _logger = createLogger("routeway");

interface RoutewayPrice {
	unit?: string;
	price_per_million_t?: number;
	price_per_token_usd?: string;
}

interface RoutewayModel {
	id: string;
	name?: string;
	short_name?: string;
	description?: string;
	context_length?: number;
	available?: boolean;
	type?: string;
	endpoints?: string[];
	pricing?: {
		input?: RoutewayPrice;
		output?: RoutewayPrice;
		caching?: {
			read?: RoutewayPrice;
			/** Per cache lifetime; live rows list "5m" and "1h", or "1h" only. */
			write?: { "5m"?: RoutewayPrice; "1h"?: RoutewayPrice };
		};
	};
	supported_parameters?: string[];
	capabilities?: {
		vision?: boolean;
		function_call?: boolean;
		reasoning?: boolean;
	};
}

/** Routeway quotes per-token or per-million; `Model.cost` is per million. */
function parsePricePerMillion(price: RoutewayPrice | undefined): number {
	if (!price) return 0;
	if (typeof price.price_per_token_usd === "string") {
		const parsed = Number.parseFloat(price.price_per_token_usd);
		if (!Number.isNaN(parsed)) return perMillionFromPerToken(parsed);
	}
	if (typeof price.price_per_million_t === "number") {
		return price.price_per_million_t;
	}
	return 0;
}

function isChatModel(model: RoutewayModel): boolean {
	return (
		model.available !== false &&
		(model.type === "chat.completions" ||
			(model.endpoints ?? []).includes("/v1/chat/completions"))
	);
}

function mapRoutewayModel(
	model: RoutewayModel,
): ChatModelConfig & { _pricingKnown?: boolean } {
	const rawName = model.short_name || model.name || model.id;
	const name = cleanModelName(rawName);
	const inputCost = parsePricePerMillion(model.pricing?.input);
	const outputCost = parsePricePerMillion(model.pricing?.output);
	const cacheRead = parsePricePerMillion(model.pricing?.caching?.read);
	// The default (5-minute) write tier; pi-ai prices 1-hour writes itself
	// (2x input). A row listing only "1h" is billed at that tier.
	const writeTiers = model.pricing?.caching?.write;
	const cacheWrite = parsePricePerMillion(
		writeTiers?.["5m"] ?? writeTiers?.["1h"],
	);
	const hasPricing = Boolean(model.pricing?.input || model.pricing?.output);
	const reasoning =
		model.capabilities?.reasoning === true ||
		(model.supported_parameters ?? []).includes("reasoning_effort") ||
		isLikelyReasoningModel({ id: model.id, name });
	const free = inputCost === 0 && outputCost === 0;

	return {
		id: model.id,
		name: `${name} (Routeway)${free ? "" : " 💰"}`,
		reasoning,
		input: model.capabilities?.vision ? ["text", "image"] : ["text"],
		cost: {
			input: inputCost,
			output: outputCost,
			cacheRead,
			cacheWrite,
		},
		...catalogLimits(
			{ contextWindow: model.context_length, maxTokens: undefined },
			{ contextWindow: 128_000, maxTokens: 16_384 },
		),
		compat: getProxyModelCompat({ id: model.id, name }),
		_pricingKnown: hasPricing,
	} as ChatModelConfig & { _pricingKnown?: boolean };
}

export async function fetchRoutewayModels(
	apiKey: string,
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ChatModelConfig[]> {
	_logger.info("[routeway] Fetching models from Routeway API...");

	const rows = await fetchCatalogRows<RoutewayModel>({
		providerId: PROVIDER_ROUTEWAY,
		url: `${BASE_URL_ROUTEWAY}/models`,
		apiKey,
		signal,
		fetchFn,
	});
	const models = keepToolCallingModels(
		PROVIDER_ROUTEWAY,
		rows.filter(isChatModel),
		(model) => model.capabilities?.function_call === true,
	);

	_logger.info(`[routeway] Fetched ${models.length} chat models`);
	const enriched = await safeEnrichModelsWithModelsDev(
		models.map(mapRoutewayModel),
		{
			providerId: PROVIDER_ROUTEWAY,
		},
	);
	return enriched;
}

export const routewayDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.routeway,
	fetchModels: fetchRoutewayModels,
};
