/**
 * Novita AI Provider Extension
 *
 * Novita AI deploys 100+ open-source models with an OpenAI-compatible API.
 * Known for competitive pricing, globally distributed GPU infrastructure,
 * and support for chat, vision, and Anthropic-compatible endpoints.
 *
 * API: https://api.novita.ai/openai/v1
 * Models: /v1/models returns non-standard pricing fields (input_token_price_per_m,
 * output_token_price_per_m) plus rich metadata (context_size, max_output_tokens,
 * features for reasoning, input_modalities for vision).
 *
 * Setup:
 *   1. Sign up at https://novita.ai
 *   2. Get API key from dashboard
 *   3. Set NOVITA_API_KEY env var or add to ~/.pi/free.json
 *
 * Usage:
 *   pi install git:github.com/apmantza/pi-free
 *   # Set NOVITA_API_KEY env var
 *   # Models appear in /model selector
 */
// @ts-nocheck


import type {
	ExtensionAPI,
	ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import { getNovitaApiKey, getNovitaShowPaid } from "../../config.ts";
import {
	BASE_URL_NOVITA,
	DEFAULT_FETCH_TIMEOUT_MS,
	PROVIDER_NOVITA,
} from "../../constants.ts";
import { createLogger } from "../../lib/logger.ts";
import { recordNetworkFetch } from "../../lib/startup-timing.ts";
import { keepToolCallingModels } from "../../lib/model-map.ts";
import { safeEnrichModelsWithModelsDev } from "../../lib/model-metadata.ts";
import {
	getProxyModelCompat,
	isLikelyReasoningModel,
} from "../../lib/provider-compat.ts";
import { createOpenAIAvailabilityProbe } from "../../lib/provider-probe.ts";
import {
	registerNativeAvailabilityProbe,
	registerNativeOpenAIProvider,
} from "../../lib/native-provider.ts";
import { fetchWithRetry, withSignal } from "../../lib/util.ts";
import { novitaAuth } from "./novita-auth.ts";

const _logger = createLogger("novita");

/** Novita's integer `*_price_per_m` units per USD (3000 = $0.30/M). */
const NOVITA_PRICE_UNITS_PER_USD = 10_000;

// =============================================================================
// Types
// =============================================================================

/** One `pricing.*` entry; `price_per_m` is in NOVITA_PRICE_UNITS_PER_USD. */
interface NovitaPrice {
	price_per_m?: number;
}

interface NovitaModel {
	id: string;
	display_name?: string;
	description?: string;
	input_token_price_per_m?: number;
	output_token_price_per_m?: number;
	pricing?: {
		prompt?: NovitaPrice;
		completion?: NovitaPrice;
		input_cache_read?: NovitaPrice;
		input_cache_write?: NovitaPrice;
	} | null;
	context_size?: number;
	max_output_tokens?: number;
	features?: string[];
	input_modalities?: string[];
	output_modalities?: string[];
	model_type?: string;
	endpoints?: string[];
	status?: number;
}

/**
 * Internal Novita smoke-test models (`ai_infer_test_1..3`) are zero-priced and
 * typed `chat`, but are not real inference endpoints. They carry no
 * distinguishing structured metadata, so the id pattern is the only signal.
 */
const INTERNAL_TEST_MODEL_PATTERN = /^ai_infer_test/;

/**
 * Generation-output modalities: models producing these cannot serve as chat
 * agents even when text is also listed (fastrouter applies the same rule
 * through the shared fetcher's excludeOutputModalities).
 */
const NON_CHAT_OUTPUT_MODALITIES: ReadonlySet<string> = new Set([
	"image",
	"audio",
	"video",
	"speech",
]);

/** A `pricing.*` entry in USD per million tokens, if published. */
function usdPerMillion(price: NovitaPrice | undefined): number | undefined {
	const units = price?.price_per_m;
	return typeof units === "number"
		? units / NOVITA_PRICE_UNITS_PER_USD
		: undefined;
}

// =============================================================================
// Fetch
// =============================================================================

export async function fetchNovitaModels(
	apiKey: string,
	signal?: AbortSignal,
): Promise<ProviderModelConfig[]> {
	_logger.info("[novita] Fetching models from Novita API...");

	try {
		const response = await fetchWithRetry(
			`${BASE_URL_NOVITA}/models`,
			withSignal(
				{
					headers: {
						...(apiKey && { Authorization: `Bearer ${apiKey}` }),
						"Content-Type": "application/json",
					},
				},
				signal,
			),
			3,
			1000,
			DEFAULT_FETCH_TIMEOUT_MS,
		);

		if (!response.ok) {
			throw new Error(`Novita API error: ${response.status}`);
		}

		const json = (await response.json()) as { data?: NovitaModel[] };
		const chatRows = (json.data ?? [])
			.filter((m) => m.status === 1 && m.model_type === "chat")
			// Generation-output models (image/video/audio) cannot serve as
			// chat agents even when text is also listed (2 live on
			// 2026-10-15, #608). Vision *understanding* (input modalities)
			// stays: it is legitimate chat input.
			.filter(
				(m) =>
					!(m.output_modalities ?? []).some((mod) =>
						NON_CHAT_OUTPUT_MODALITIES.has(mod),
					),
			)
			// Novita exposes internal smoke-test entries (`ai_infer_test_1..3`)
			// as zero-priced chat models; they are not usable endpoints.
			.filter((m) => !INTERNAL_TEST_MODEL_PATTERN.test(m.id));
		const models = keepToolCallingModels(PROVIDER_NOVITA, chatRows, (m) =>
			(m.features ?? []).includes("function-calling"),
		);

		_logger.info(`[novita] Fetched ${models.length} models`);

		const mapped = models.map((m): ProviderModelConfig => {
			const name = m.display_name || m.id.split("/").pop() || m.id;
			const reasoning =
				(m.features ?? []).includes("reasoning") ||
				isLikelyReasoningModel({ id: m.id, name });
			const hasVision = m.input_modalities?.includes("image") ?? false;

			// `*_price_per_m` is in 1/10,000 USD per million tokens: 3000 is
			// listed beside `price_per_m_decimal: "0.3"` ($0.30/M). `Model.cost`
			// is USD per million.
			const inputCost =
				(m.input_token_price_per_m ?? 0) / NOVITA_PRICE_UNITS_PER_USD;
			const outputCost =
				(m.output_token_price_per_m ?? 0) / NOVITA_PRICE_UNITS_PER_USD;
			// The `pricing` block is where Novita publishes a price: every
			// priced row carries pricing.prompt/completion equal to the flat
			// fields. Rows with `pricing: null` (live: nvrouter/auto and
			// nvrouter/fusion, routers billed at the routed model's rate, plus
			// bunny, apodex-1.1-mini, dev/glm46) carry flat 0s that are
			// placeholders, not prices (defect shape 15).
			const hasPricing =
				usdPerMillion(m.pricing?.prompt) !== undefined &&
				usdPerMillion(m.pricing?.completion) !== undefined;

			return {
				id: m.id,
				name,
				reasoning,
				input: hasVision ? ["text", "image"] : ["text"],
				cost: {
					input: inputCost,
					output: outputCost,
					cacheRead: usdPerMillion(m.pricing?.input_cache_read) ?? 0,
					// The default (short) write tier; pi-ai prices 1-hour writes
					// itself (2x input), so input_cache_write_1h is not read.
					cacheWrite: usdPerMillion(m.pricing?.input_cache_write) ?? 0,
				},
				contextWindow: m.context_size ?? 128_000,
				maxTokens: m.max_output_tokens ?? 16_384,
				compat: getProxyModelCompat({ id: m.id, name }),
				_pricingKnown: hasPricing,
			} as ProviderModelConfig & { _pricingKnown?: boolean };
		});

		return await safeEnrichModelsWithModelsDev(mapped, {
			providerId: PROVIDER_NOVITA,
		});
	} catch (error) {
		// Pi may abort a superseded refresh; cancellation is not a provider error.
		if (signal?.aborted) return [];
		recordNetworkFetch(PROVIDER_NOVITA, undefined, false);
		_logger.error("[novita] Failed to fetch models:", {
			error: error instanceof Error ? error.message : String(error),
		});
		return [];
	}
}

export default function novitaProvider(pi: ExtensionAPI): Promise<void> {
	const handle = registerNativeOpenAIProvider(pi, {
		providerId: PROVIDER_NOVITA,
		name: "Novita AI",
		baseUrl: BASE_URL_NOVITA,
		auth: novitaAuth,
		getApiKey: getNovitaApiKey,
		getShowPaid: getNovitaShowPaid,
		fetchModels: (apiKey, signal) => fetchNovitaModels(apiKey, signal),
		tosUrl: "https://novita.ai/terms",
	});
	// Registered keyless too: the probe resolves the key when it runs, so a
	// /login during the session is honored (#690).
	registerNativeAvailabilityProbe(pi, {
		providerId: PROVIDER_NOVITA,
		label: "Novita AI",
		getApiKey: getNovitaApiKey,
		probe: createOpenAIAvailabilityProbe(PROVIDER_NOVITA, BASE_URL_NOVITA),
		handle,
	});
	return Promise.resolve();
}
