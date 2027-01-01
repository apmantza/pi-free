/**
 * Shared model fetching for OpenRouter-compatible APIs.
 * Consolidates duplicate logic from openrouter.ts and kilo-models.ts
 */

import { fetchCatalogRows } from "../lib/catalog-request.ts";
import type { OpenRouterCatalogRow } from "../lib/model-map.ts";
import { safeEnrichModelsWithModelsDev } from "../lib/model-metadata.ts";
import type { ChatModelConfig } from "../lib/types.ts";
import { mapOpenRouterModel } from "../lib/util.ts";

interface FetchModelsOptions<Row extends OpenRouterCatalogRow> {
	/** Provider id for scoped models.dev enrichment (e.g., openrouter, kilo). */
	providerId?: string | undefined;
	/** Base URL for the API (e.g., https://api.openrouter.ai/api/v1) */
	baseUrl: string;
	/** API key for authentication (optional) */
	apiKey?: string | undefined;
	/**
	 * Drop models whose `architecture.output_modalities` include ANY of these
	 * modalities, even when "text" is also present (e.g. image-generation
	 * hybrids like gemini-flash-image). Unlike the default text-output check,
	 * this never keeps such models for chat use.
	 */
	excludeOutputModalities?: string[];
	/**
	 * Read the gateway's own fields from each raw row before the shared
	 * filter and mapping run: return the row to map (for example with
	 * `isFree` taken from a gateway-specific flag), or `undefined` to drop it.
	 * `Row` names the extra fields the adapter reads.
	 */
	adaptRow?: (row: Row) => OpenRouterCatalogRow | undefined;
	/**
	 * Limits for a row that publishes none; default 4096 each. `adaptRow` must
	 * not write them into the row, where they would count as declared.
	 */
	placeholderLimits?: { contextWindow: number; maxTokens: number };
	/** Abort signal owned by the native provider refresh lifecycle. */
	signal?: AbortSignal | undefined;
	/** Default: the global `fetch`. */
	fetchFn?: typeof fetch | undefined;
}

/**
 * Fetch models from an OpenRouter-compatible API.
 * Handles response parsing, filtering, and mapping to ChatModelConfig.
 */
export async function fetchOpenRouterCompatibleModels<
	Row extends OpenRouterCatalogRow = OpenRouterCatalogRow,
>(options: FetchModelsOptions<Row>): Promise<ChatModelConfig[]> {
	const { baseUrl, apiKey, excludeOutputModalities, adaptRow, signal } =
		options;

	const catalog = await fetchCatalogRows<Row>({
		providerId: options.providerId ?? baseUrl,
		url: `${baseUrl}/models`,
		apiKey,
		signal,
		fetchFn: options.fetchFn,
		headers: { "User-Agent": "pi-free-providers" },
	});

	const rows: OpenRouterCatalogRow[] = adaptRow
		? catalog.flatMap((row) => adaptRow(row) ?? [])
		: catalog;

	const models = rows
		.filter((m) => {
			// Filter out models that cannot produce text output (image/video/audio
			// generation, embedding-only, etc.). Keep models with no output
			// modality info to avoid over-filtering older endpoints.
			const outputMods = m.architecture?.output_modalities ?? [];
			if (outputMods.length > 0 && !outputMods.includes("text")) return false;

			// Stricter capability exclusion for providers whose free views must
			// not contain media-generation hybrids (image+text output etc.).
			if (
				excludeOutputModalities &&
				outputMods.some((mod) => excludeOutputModalities.includes(mod))
			)
				return false;

			return true;
		})
		.map((row) => mapOpenRouterModel(row, options.placeholderLimits));

	return safeEnrichModelsWithModelsDev(models, {
		providerId: options.providerId,
	});
}
