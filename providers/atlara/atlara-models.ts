/**
 * Atlara model catalog (`api.atlara.ai/v1/models`).
 *
 * Atlara (https://atlara.ai) is a local-first, OpenAI-compatible AI API: one
 * key covers open models (DeepSeek, GLM, Qwen) plus Claude, GPT and Gemini.
 * The keyed `/v1/models` list carries only `id`, `object`, `display_name`,
 * `owned_by` and `type`, with no pricing, context, capability, or modality
 * fields. Ids are case-sensitive (`DeepSeek-V4.1-Flash`, `GLM-5.3`).
 *
 * Context windows, output limits, modalities, and reasoning therefore come
 * from models.dev enrichment where an id matches; every entry keeps the
 * conservative 128K/16K defaults otherwise. One catalog fact is NOT in the
 * payload and cannot be enriched:
 *
 *   - Non-chat models (embeddings, speech-to-text, image generation) are
 *     listed beside the chat models, so they are dropped by id pattern.
 *
 * Pricing: the list publishes none. Entries are stamped
 * `_pricingKnown: false`, which degrades `isFreeModel` to its name-based
 * check instead of trusting a fabricated $0. No id carries "free" and Atlara
 * bills every hosted model from prepaid credits, so the catalog appears in
 * the paid view (`/toggle-atlara`, `atlara_show_paid`).
 */

import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { applyHidden } from "../../config.ts";
import { BASE_URL_ATLARA, PROVIDER_ATLARA } from "../../constants.ts";
import { createLogger } from "../../lib/logger.ts";
import { fetchOpenAICompatibleModels } from "../../lib/util.ts";

const _logger = createLogger("atlara-models");

/** Conservative defaults replaced by models.dev metadata when it resolves. */
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;

/**
 * Ids that are not chat-completion models: embeddings
 * (`gemini-embedding-2`, `openai/text-embedding-3-small`), speech-to-text
 * (`whisper-1`, `gpt-4o-transcribe`), and image generators
 * (`black-forest-labs/flux.2-klein-4b`, `google/gemini-3.1-flash-image`,
 * `openai/gpt-image-2`).
 */
const NON_CHAT_MODEL_PATTERN =
	/(^|[-_/.])(embed|embedding|rerank|whisper|transcribe|tts|image|flux)/i;

/** True for catalog entries usable as agent chat models. */
export function isAtlaraChatModel(id: string): boolean {
	return !NON_CHAT_MODEL_PATTERN.test(id);
}

/**
 * Fetch Atlara's keyed catalog and map it to pi-free model records.
 *
 * The shared OpenAI-compatible fetcher owns request shaping, retries, abort
 * handling, per-entry mapping, models.dev enrichment, and the
 * `_pricingKnown` stamp; Atlara only adds the non-chat rule above.
 */
export async function fetchAtlaraModels(
	apiKey: string,
	signal?: AbortSignal,
	keySource?: string,
): Promise<ProviderModelConfig[]> {
	const models = await fetchOpenAICompatibleModels(
		PROVIDER_ATLARA,
		BASE_URL_ATLARA,
		apiKey,
		{ contextWindow: DEFAULT_CONTEXT_WINDOW, maxTokens: DEFAULT_MAX_TOKENS },
		{},
		signal,
		keySource,
	);

	const chatModels = models.filter((model) => isAtlaraChatModel(model.id));
	const dropped = models.length - chatModels.length;
	if (dropped > 0) {
		_logger.info(`[atlara] Dropped ${dropped} non-chat models`);
	}
	// Only a catalog that answered with rows, none of them chat, is reported
	// here. The shared fetcher returns [] for an aborted refresh (Pi
	// supersedes the startup one; convention 15) and for a failure it has
	// already logged, and neither is an unusable catalog (#690).
	if (models.length > 0 && chatModels.length === 0) {
		_logger.warn("[atlara] Catalog returned no usable chat models");
	}
	return applyHidden(chatModels, PROVIDER_ATLARA);
}
