import type { ChatModelConfig } from "../../lib/types.ts";
import { BASE_URL_ZENMUX, PROVIDER_ZENMUX } from "../../constants.ts";
import { fetchCatalogRows } from "../../lib/catalog-request.ts";
import { catalogLimits } from "../../lib/model-map.ts";
import { safeEnrichModelsWithModelsDev } from "../../lib/model-metadata.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";
import { getProxyModelCompat } from "../../lib/provider-compat.ts";
import { isFreeModel } from "../../lib/free-models.ts";

interface ZenMuxModel {
	id: string;
	display_name?: string;
	context_length?: number;
	max_tokens?: number | null;
	input_modalities?: string[];
	output_modalities?: string[];
	capabilities?: {
		reasoning?: boolean;
	};
	pricings?: Partial<Record<ZenMuxPriceKey, Array<{ value: number }>>>;
}

type ZenMuxPriceKey =
	| "prompt"
	| "completion"
	| "input_cache_read"
	| "input_cache_write"
	| "input_cache_write_5_min"
	| "input_cache_write_1_h";

/** ZenMux's USD-per-million price (the `Model.cost` unit), if listed. */
function zenmuxPrice(
	pricings: ZenMuxModel["pricings"],
	key: ZenMuxPriceKey,
): number | undefined {
	return pricings?.[key]?.[0]?.value;
}

/**
 * The cache-write price. ZenMux lists one `input_cache_write`, or one per
 * cache lifetime (`_5_min` and `_1_h`, or `_1_h` only). pi-ai prices 1-hour
 * writes itself (2x input), so the 5-minute tier is the published rate; a
 * model listing only the 1-hour tier is billed at it.
 */
function zenmuxCacheWritePrice(pricings: ZenMuxModel["pricings"]): number {
	return (
		zenmuxPrice(pricings, "input_cache_write") ??
		zenmuxPrice(pricings, "input_cache_write_5_min") ??
		zenmuxPrice(pricings, "input_cache_write_1_h") ??
		0
	);
}

/**
 * Whether a catalog entry can produce chat text. ZenMux lists image/video
 * generation, speech/transcription, embeddings and rerank endpoints alongside
 * chat models; only entries that both read and write text belong in the model
 * picker (a transcription model reads audio and writes text, #774). Entries
 * that list no modalities are kept (older/partial rows) to avoid
 * over-filtering — the same rule the shared OpenRouter-compatible fetcher
 * applies.
 */
function isChatModel(model: ZenMuxModel): boolean {
	return [model.input_modalities, model.output_modalities].every(
		(modalities) => !modalities?.length || modalities.includes("text"),
	);
}

/**
 * Fetch and convert the ZenMux catalog. The catalog endpoint is public, so a
 * missing token fetches anonymously (no Authorization header); a configured
 * token is sent when present.
 */
export async function fetchZenmuxCatalog(options: {
	token?: string | undefined;
	signal?: AbortSignal | undefined;
	fetchFn?: typeof fetch | undefined;
}): Promise<{ all: ChatModelConfig[]; free: ChatModelConfig[] }> {
	const rows = await fetchCatalogRows<ZenMuxModel>({
		providerId: PROVIDER_ZENMUX,
		url: `${BASE_URL_ZENMUX}/models`,
		apiKey: options.token,
		signal: options.signal,
		fetchFn: options.fetchFn,
	});
	// Chat entries only; see isChatModel.
	const chatModels = rows.filter(isChatModel);
	const mapped = chatModels.map((model) => {
		const inputPrice = zenmuxPrice(model.pricings, "prompt");
		const outputPrice = zenmuxPrice(model.pricings, "completion");
		return {
			id: model.id,
			name: model.display_name || model.id,
			reasoning: model.capabilities?.reasoning ?? false,
			input: model.input_modalities?.includes("image")
				? ["text", "image"]
				: ["text"],
			cost: {
				input: inputPrice ?? 0,
				output: outputPrice ?? 0,
				cacheRead: zenmuxPrice(model.pricings, "input_cache_read") ?? 0,
				cacheWrite: zenmuxCacheWritePrice(model.pricings),
			},
			...catalogLimits(
				{ contextWindow: model.context_length, maxTokens: model.max_tokens },
				{
					contextWindow: 128_000,
					// Half the window where no output limit is listed (3 live text
					// models on 2026-11-15, e.g. openai/o4-mini).
					maxTokens: model.context_length
						? Math.floor(model.context_length / 2)
						: 4096,
				},
			),
			compat: getProxyModelCompat(model),
			// Other prices (audio, search) do not make a missing token price $0.
			_pricingKnown: inputPrice !== undefined && outputPrice !== undefined,
		} as ChatModelConfig & { _pricingKnown?: boolean };
	});

	const all = await safeEnrichModelsWithModelsDev(mapped, {
		providerId: PROVIDER_ZENMUX,
	});
	const free = all.filter((model) =>
		isFreeModel({ ...model, provider: PROVIDER_ZENMUX }, all),
	);
	return { all, free };
}

export const zenmuxDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.zenmux,
	publicCatalog: true,
	fetchModels: async (apiKey, signal, fetchFn) =>
		(await fetchZenmuxCatalog({ token: apiKey, signal, fetchFn })).all,
};
