/**
 * Artificial Analysis client for the monthly benchmark refresh.
 *
 * Reads the free-tier model list (https://artificialanalysis.ai/data-api/docs/reference).
 * The Intelligence Index is the only overall score it publishes: the coding
 * index is always null, and per-benchmark scores and model metadata are Pro-only.
 */

export const FREE_MODELS_URL =
	"https://artificialanalysis.ai/api/v2/language/models/free";

/** 4000 models at the documented page size; a free key allows 100 requests a day. */
const MAX_PAGES = 20;

export interface BenchmarkModel {
	name: string;
	evaluations?: {
		artificial_analysis_intelligence_index?: number | null;
	} | null;
}

export interface BenchmarkCatalogEntry {
	intelligenceIndex: number;
	originalModel: string;
	lastUpdated: string;
}

interface ModelsPage {
	message?: unknown;
	pagination?: { has_more?: unknown };
	data?: unknown;
}

/** Every model on every page, or an error: a partial list is never returned. */
export async function fetchBenchmarkModels(
	apiKey: string,
	fetchImpl: typeof fetch = fetch,
): Promise<BenchmarkModel[]> {
	const models: BenchmarkModel[] = [];
	for (let page = 1; page <= MAX_PAGES; page++) {
		const response = await fetchImpl(`${FREE_MODELS_URL}?page=${page}`, {
			headers: { "x-api-key": apiKey, Accept: "application/json" },
		});
		const body = (await response.json().catch(() => null)) as ModelsPage | null;
		if (!response.ok) {
			const message = typeof body?.message === "string" ? body.message : "";
			throw new Error(
				`API error: ${response.status} ${response.statusText} ${message}`.trim(),
			);
		}
		const hasMore = body?.pagination?.has_more;
		if (!Array.isArray(body?.data) || typeof hasMore !== "boolean") {
			throw new Error(`API response page ${page} has no models or no paging`);
		}
		models.push(...(body.data as BenchmarkModel[]));
		if (!hasMore) return models;
	}
	throw new Error(`API response has more than ${MAX_PAGES} pages`);
}

function normalizeModelName(name: string): string {
	let key = name.toLowerCase().replace(/[^-a-z0-9.+]+/g, "-");
	// Strip leading/trailing dashes (no regex — avoids backtracking flags)
	while (key.startsWith("-")) key = key.slice(1);
	while (key.endsWith("-")) key = key.slice(0, -1);
	return key;
}

/** The runtime catalog: every model that has an Intelligence Index (0 counts); throws if none has. */
export function toBenchmarkCatalog(
	models: BenchmarkModel[],
	today: string,
): Record<string, BenchmarkCatalogEntry> {
	const catalog: Record<string, BenchmarkCatalogEntry> = {};
	for (const model of models) {
		const score = model.evaluations?.artificial_analysis_intelligence_index;
		if (typeof score !== "number" || !Number.isFinite(score)) continue;
		catalog[normalizeModelName(model.name)] = {
			intelligenceIndex: Number(score.toFixed(3)),
			originalModel: model.name.replaceAll(/[\n\r]/g, "_"),
			lastUpdated: today,
		};
	}
	// PR #653: a response whose score field was not recognized replaced the
	// whole catalog with entries no lookup could use.
	if (Object.keys(catalog).length === 0) {
		throw new Error("no model in the API response has an Intelligence Index");
	}
	return catalog;
}
