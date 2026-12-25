/**
 * Shared model fetching for OpenRouter-compatible APIs.
 * Consolidates duplicate logic from openrouter.ts and kilo-models.ts
 */

import { fetchCatalogRows } from "../lib/catalog-request.ts";
import type { OpenRouterCatalogRow } from "../lib/model-map.ts";
import { safeEnrichModelsWithModelsDev } from "../lib/model-metadata.ts";
import type { ProviderModelConfig } from "../lib/types.ts";
import { mapOpenRouterModel } from "../lib/util.ts";

interface FetchModelsOptions<Row extends OpenRouterCatalogRow> {
	/** Provider id for scoped models.dev enrichment (e.g., openrouter, kilo). */
	providerId?: string | undefined;
	/** Base URL for the API (e.g., https://api.openrouter.ai/api/v1) */
	baseUrl: string;
	/** API key for authentication (optional) */
	apiKey?: string | undefined;
	/** Only return free models (pricing === 0) */
	freeOnly?: boolean | undefined;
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
	/** Abort signal owned by the native provider refresh lifecycle. */
	signal?: AbortSignal | undefined;
}

/**
 * Fetch models from an OpenRouter-compatible API.
 * Handles response parsing, filtering, and mapping to ProviderModelConfig.
 */
export async function fetchOpenRouterCompatibleModels<
	Row extends OpenRouterCatalogRow = OpenRouterCatalogRow,
>(options: FetchModelsOptions<Row>): Promise<ProviderModelConfig[]> {
	const {
		baseUrl,
		apiKey,
		freeOnly = false,
		excludeOutputModalities,
		adaptRow,
		signal,
	} = options;

	const catalog = await fetchCatalogRows<Row>({
		providerId: options.providerId ?? baseUrl,
		url: `${baseUrl}/models`,
		apiKey,
		signal,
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

			// Filter by provider flag when available, otherwise pricing.
			if (freeOnly) {
				if (typeof m.isFree === "boolean") return m.isFree;
				const prompt = Number.parseFloat(m.pricing?.prompt ?? "1");
				const completion = Number.parseFloat(m.pricing?.completion ?? "1");
				if (prompt !== 0 || completion !== 0) return false;
			}

			return true;
		})
		.map(mapOpenRouterModel);

	return safeEnrichModelsWithModelsDev(models, {
		providerId: options.providerId,
	});
}
