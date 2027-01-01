/**
 * Cline model fetching.
 *
 * Fetches Cline's own model catalog from api.cline.bot instead of OpenRouter.
 * Cline also exposes a list of the models it serves for free. Those may have
 * non-zero list pricing in the catalog, so they are marked zero-cost; no other
 * model is free, whatever its price (#816).
 */

import {
	BASE_URL_CLINE,
	CLINE_EXTENSION_VERSION,
	DEFAULT_FETCH_TIMEOUT_MS,
	PROVIDER_CLINE,
	VS_CODE_VERSION,
} from "../../constants.ts";
import { isFreeModel } from "../../lib/free-models.ts";
import { fetchCatalogRows } from "../../lib/catalog-request.ts";
import type { ChatModelConfig } from "../../lib/types.ts";
import { safeEnrichModelsWithModelsDev } from "../../lib/model-metadata.ts";
import {
	catalogLimits,
	firstPositiveLimit,
	hasRouterPricing,
	perMillionFromPerToken,
} from "../../lib/model-map.ts";
import { getProxyModelCompat } from "../../lib/provider-compat.ts";
import { cleanModelName, fetchWithRetry, withSignal } from "../../lib/util.ts";

interface ClineRaw {
	id: string;
	name?: string;
	description?: string | null;
	context_length?: number | null;
	supported_parameters?: string[] | null;
	architecture?: {
		modality?: string | string[] | null;
		input_modalities?: string[] | null;
		output_modalities?: string[] | null;
	} | null;
	top_provider?: {
		max_completion_tokens?: number | null;
		context_length?: number | null;
	} | null;
	pricing?: {
		prompt?: string | null;
		completion?: string | null;
		input_cache_read?: string | null;
		input_cache_write?: string | null;
	} | null;
}

interface ClineRecommendedModel {
	id: string;
	name?: string;
	description?: string;
	tags?: string[];
}

interface ClineRecommendedModelsResponse {
	recommended?: ClineRecommendedModel[];
	free?: ClineRecommendedModel[];
}

function buildClineFetchHeaders(): Record<string, string> {
	return {
		Accept: "application/json",
		"Content-Type": "application/json",
		"User-Agent": `Cline/${CLINE_EXTENSION_VERSION}`,
		"X-PLATFORM": "Visual Studio Code",
		"X-PLATFORM-VERSION": VS_CODE_VERSION,
		"X-CLIENT-TYPE": "VSCode Extension",
		"X-CLIENT-VERSION": CLINE_EXTENSION_VERSION,
		"X-CORE-VERSION": CLINE_EXTENSION_VERSION,
	};
}

function extractNameFromId(id: string): string {
	const part = id.split("/")[1] ?? id;
	return part
		.split(/[-_]/)
		.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
		.join(" ");
}

/**
 * Parse a pricing string to USD per million tokens.
 * Cline returns pricing as string per token (e.g. "0.0001" or "0").
 */
function parsePricing(pricingStr: string | null | undefined): number {
	if (!pricingStr || pricingStr === "0") return 0;
	const parsed = Number.parseFloat(pricingStr);
	return Number.isNaN(parsed) ? 0 : perMillionFromPerToken(parsed);
}

function modalityIncludes(
	modality: string | string[] | null | undefined,
	needle: string,
): boolean {
	if (Array.isArray(modality)) return modality.includes(needle);
	return typeof modality === "string" && modality.includes(needle);
}

/**
 * Admit only text-only output. Gateways serve music, image and video
 * generators through the chat surface with `text` beside the media modality
 * (lyria-3-*-preview: ["text", "audio"] at $0, gemini-*-image, gpt-5-image),
 * so "has text" let them into the picker and the free view (#676). A row with
 * no output signal is refused.
 */
function hasTextOnlyOutput(info: ClineRaw): boolean {
	const outputMods = info.architecture?.output_modalities;
	if (Array.isArray(outputMods) && outputMods.length > 0) {
		return outputMods.every((mod) => mod === "text");
	}
	const modality = info.architecture?.modality;
	return typeof modality === "string" && modality.endsWith("->text");
}

function supportsImages(info: ClineRaw): boolean {
	const inputMods = info.architecture?.input_modalities;
	if (Array.isArray(inputMods) && inputMods.includes("image")) return true;
	return modalityIncludes(info.architecture?.modality, "image");
}

function modelFromRecommended(
	model: ClineRecommendedModel,
): ChatModelConfig & { _pricingKnown?: boolean } {
	const name = model.name?.trim() || extractNameFromId(model.id);
	return {
		id: model.id,
		name: `${cleanModelName(name)} (Cline)`,
		reasoning: false,
		input: ["text"],
		cost: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		},
		contextWindow: 1_000_000,
		maxTokens: 65_536,
		_pricingKnown: true,
		_freeKnown: true,
		_isFree: true,
	} as ChatModelConfig & { _pricingKnown?: boolean };
}

// Cline's recommended-models `free` list alone decides what is free. A $0 row
// of the catalog is not enough: it copies OpenRouter's `:free` rows, which
// Cline answers with 404 "model not supported" (#816). Match ids exactly:
// fuzzy aliasing (e.g. stripping date suffixes) turned genuinely paid dated
// variants like `deepseek/deepseek-v4-flash-0731` into free models that then
// fail with 402 insufficient credits at request time.

function modelFromCatalog(
	info: ClineRaw,
	freeToTryIds: ReadonlySet<string>,
): ChatModelConfig & { _pricingKnown?: boolean } {
	const isReasoning = Boolean(
		info.supported_parameters?.includes("include_reasoning") ||
		info.supported_parameters?.includes("reasoning"),
	);
	const isFreeToTry = freeToTryIds.has(info.id);
	// Router rows ("-1") are not priced: stamped pricing-unknown, never $0.
	const isRouted = !isFreeToTry && hasRouterPricing(info.pricing);
	const listed = !isFreeToTry && !isRouted;
	const inputCost = listed ? parsePricing(info.pricing?.prompt) : 0;
	const outputCost = listed ? parsePricing(info.pricing?.completion) : 0;
	const cacheRead = listed ? parsePricing(info.pricing?.input_cache_read) : 0;
	const cacheWrite = listed ? parsePricing(info.pricing?.input_cache_write) : 0;
	const cleanName = info.name
		? cleanModelName(info.name)
		: extractNameFromId(info.id);

	return {
		id: info.id,
		name: `${cleanName} (Cline)${isFreeToTry ? "" : " 💰"}`,
		reasoning: isReasoning,
		input: supportsImages(info) ? ["text", "image"] : ["text"],
		cost: {
			input: inputCost,
			output: outputCost,
			cacheRead,
			cacheWrite,
		},
		...catalogLimits(
			{
				contextWindow: firstPositiveLimit(
					info.context_length,
					info.top_provider?.context_length,
				),
				maxTokens: info.top_provider?.max_completion_tokens,
			},
			{ contextWindow: 128_000, maxTokens: 8_192 },
		),
		...(getProxyModelCompat({ id: info.id, name: info.name })
			? { compat: getProxyModelCompat({ id: info.id, name: info.name }) }
			: {}),
		_pricingKnown:
			!isRouted && info.pricing !== null && info.pricing !== undefined,
		_freeKnown: true,
		_isFree: isFreeToTry,
	} as ChatModelConfig & { _pricingKnown?: boolean; compat?: any };
}

async function fetchClineRecommendedFreeModels(
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ClineRecommendedModel[]> {
	const response = await fetchWithRetry(
		`${BASE_URL_CLINE}/ai/cline/recommended-models`,
		withSignal({ headers: buildClineFetchHeaders() }, signal),
		3,
		1000,
		DEFAULT_FETCH_TIMEOUT_MS,
		fetchFn,
	);

	if (!response.ok) {
		throw new Error(`Cline's list of free models: HTTP ${response.status}`);
	}

	const json = (await response.json()) as ClineRecommendedModelsResponse;
	const free = json.free?.filter?.((m) => m?.id);
	// No usable id in a filled list is a changed format, not "nothing is free".
	if (!free || (json.free!.length > 0 && free.length === 0)) {
		throw new Error("Cline's list of free models is missing from its reply");
	}
	return free;
}

async function fetchClineModels(
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ChatModelConfig[]> {
	const [catalogModels, recommendedFreeModels] = await Promise.all([
		fetchCatalogRows<ClineRaw>({
			providerId: PROVIDER_CLINE,
			url: `${BASE_URL_CLINE}/ai/cline/models`,
			signal,
			fetchFn,
			headers: buildClineFetchHeaders(),
		}),
		fetchClineRecommendedFreeModels(signal, fetchFn),
	]);
	const recommendedFreeIds = new Set(recommendedFreeModels.map((m) => m.id));

	const models: Array<ChatModelConfig & { _pricingKnown?: boolean }> = [];
	const seen = new Set<string>();

	for (const info of catalogModels) {
		// Refused rows too, or the loop below would add them back.
		seen.add(info.id);
		if (!hasTextOnlyOutput(info)) continue;
		models.push(modelFromCatalog(info, recommendedFreeIds));
	}

	// The recommended/free-to-try endpoint can lead the full catalog. Include
	// those exact IDs so newly promoted models (e.g. alibaba/qwen3.7-plus) show up.
	for (const model of recommendedFreeModels) {
		if (seen.has(model.id)) continue;
		models.push(modelFromRecommended(model));
		seen.add(model.id);
	}

	return safeEnrichModelsWithModelsDev(models, {
		providerId: PROVIDER_CLINE,
	});
}

// =============================================================================
// Native provider catalog (createProvider object form)
// =============================================================================

/**
 * Fetch the full Cline catalog, split into `{ all, free }` using the shared
 * adaptive free detection. The catalog is public (no credential required).
 *
 * Throws when the catalog request fails; the refresh keeps the old list.
 */
export async function fetchClineCatalog(options?: {
	signal?: AbortSignal | undefined;
	fetchFn?: typeof fetch | undefined;
}): Promise<{ all: ChatModelConfig[]; free: ChatModelConfig[] }> {
	const all = await fetchClineModels(options?.signal, options?.fetchFn);
	const free = all.filter((m) =>
		isFreeModel({ ...m, provider: PROVIDER_CLINE }, all),
	);
	return { all, free };
}
