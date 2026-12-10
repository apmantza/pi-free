/**
 * Nodecode model catalog (`api.nodecode.ai/v1/models`).
 *
 * Nodecode (https://nodecode.ai/docs/cyber) exposes an OpenAI-compatible API
 * at `https://api.nodecode.ai/v1`. `GET /v1/models` is public, while chat
 * completions require a `sk-nc-...` key (`401 invalid_api_key` without one),
 * so Pi keeps the provider hidden until a credential resolves (#697).
 *
 * Catalog adaptation through `fetchOpenRouterCompatibleModels` (convention 21):
 *   - Admits only `kind === "chat"` rows (`nodecode-image-v1` has `kind: "image"`
 *     and is dropped).
 *   - Drops classifier/decision rows (`nodecode-decide-v1`): live probes
 *     confirmed it rejects standard chat/tool requests with HTTP 400 because
 *     it expects a decision-schema JSON payload.
 *   - Converts per-million USD prices (`input_per_million`,
 *     `output_per_million`, `cached_input_per_million`) into the per-token
 *     strings expected by `mapOpenRouterModel`, which publishes exact USD per
 *     million tokens and stamps `_pricingKnown: false` whenever a price is
 *     missing or negative (defect shape 15).
 *   - Strips DeepSeek `thinkingFormat` after models.dev enrichment: live
 *     probes against `api.nodecode.ai/v1/chat/completions` confirmed that
 *     `thinking: { type: "disabled" }` is ignored while `reasoning_effort`
 *     (`"none"`, `"low"`, `"medium"`, `"high"`, `"max"`) controls reasoning
 *     cleanly.
 */

import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { applyHidden } from "../../config.ts";
import { BASE_URL_NODECODE, PROVIDER_NODECODE } from "../../constants.ts";
import { createLogger } from "../../lib/logger.ts";
import type { OpenRouterCatalogRow } from "../../lib/model-map.ts";
import { thinkingLevelMapFromEfforts } from "../../lib/model-metadata.ts";
import { type ChatModelConfig, isChatModelConfig } from "../../lib/types.ts";
import { fetchOpenRouterCompatibleModels } from "../model-fetcher.ts";

const _logger = createLogger("nodecode-models");

const CLASSIFIER_NAME_PATTERN = /\b(classifier|decision)\b/i;

const NODECODE_EFFORTS = ["none", "low", "medium", "high", "max"] as const;

const NODECODE_BASE_COMPAT: NonNullable<ChatModelConfig["compat"]> = {
	supportsStore: false,
	supportsDeveloperRole: false,
	supportsReasoningEffort: true,
	requiresReasoningContentOnAssistantMessages: true,
};

type PriceValue = number | string | null | undefined;

export interface NodecodeCatalogPricing {
	input_per_million?: PriceValue;
	output_per_million?: PriceValue;
	cached_input_per_million?: PriceValue;
	currency?: string | null;
}

export interface NodecodeCatalogRow extends OpenRouterCatalogRow {
	kind?: string | null;
	max_output_tokens?: number | null;
	pricing?:
		| (NonNullable<OpenRouterCatalogRow["pricing"]> & NodecodeCatalogPricing)
		| undefined;
}

function perTokenStringFromPerMillion(value: PriceValue): string | undefined {
	if (value === null || value === undefined) return undefined;
	if (typeof value === "string" && value.trim() === "") return undefined;
	const perMillion = Number(value);
	if (!Number.isFinite(perMillion) || perMillion < 0) return undefined;
	return String(perMillion / 1_000_000);
}

function isNodecodeClassifierRow(row: NodecodeCatalogRow): boolean {
	if (row.id === "nodecode-decide-v1") return true;
	return typeof row.name === "string" && CLASSIFIER_NAME_PATTERN.test(row.name);
}

/**
 * Adapt a Nodecode `/v1/models` row for `fetchOpenRouterCompatibleModels`.
 * Returns `undefined` for non-chat and classifier-only models.
 */
export function adaptNodecodeRow(
	row: NodecodeCatalogRow,
): OpenRouterCatalogRow | undefined {
	if (row.kind !== "chat") return undefined;
	if (isNodecodeClassifierRow(row)) return undefined;

	const prompt = perTokenStringFromPerMillion(row.pricing?.input_per_million);
	const completion = perTokenStringFromPerMillion(
		row.pricing?.output_per_million,
	);
	const cacheRead = perTokenStringFromPerMillion(
		row.pricing?.cached_input_per_million,
	);
	const hasAnyPrice =
		prompt !== undefined || completion !== undefined || cacheRead !== undefined;

	const architecture =
		row.architecture ??
		(row.id === "nodecode-cyber-v1"
			? { input_modalities: ["text", "image"], output_modalities: ["text"] }
			: { input_modalities: ["text"], output_modalities: ["text"] });

	return {
		id: row.id,
		name: row.name ?? row.id,
		...(typeof row.context_length === "number" &&
			row.context_length > 0 && { context_length: row.context_length }),
		...(typeof row.max_output_tokens === "number" &&
			row.max_output_tokens > 0 && {
				max_completion_tokens: row.max_output_tokens,
			}),
		architecture,
		...(hasAnyPrice && {
			pricing: {
				...(prompt !== undefined && { prompt }),
				...(completion !== undefined && { completion }),
				...(cacheRead !== undefined && { input_cache_read: cacheRead }),
			},
		}),
	};
}

/**
 * Strip DeepSeek's `thinkingFormat` while preserving `reasoning_effort` and
 * `reasoning_content` replay on `api.nodecode.ai/v1/chat/completions`.
 */
function normalizeNodecodeCompat(
	compat: ChatModelConfig["compat"],
): NonNullable<ChatModelConfig["compat"]> {
	if (!compat) return { ...NODECODE_BASE_COMPAT };
	if (!("thinkingFormat" in compat)) {
		return { ...NODECODE_BASE_COMPAT, ...compat };
	}
	const { thinkingFormat: _ignored, ...rest } = compat;
	return { ...NODECODE_BASE_COMPAT, ...rest };
}

function normalizeNodecodeModel(model: ChatModelConfig): ChatModelConfig {
	const isReasoning = model.reasoning || model.id === "nodecode-cyber-v1";
	if (!isReasoning) {
		return model;
	}
	return {
		...model,
		reasoning: true,
		compat: normalizeNodecodeCompat(model.compat),
		thinkingLevelMap: thinkingLevelMapFromEfforts(NODECODE_EFFORTS),
	};
}

/**
 * Fetch Nodecode's public `/v1/models` catalog and map admitted chat models.
 *
 * `GET /v1/models` is intentionally fetched without an `Authorization` header:
 * Nodecode's unauthenticated catalog includes per-million USD `pricing`
 * metadata (`input_per_million`, `output_per_million`,
 * `cached_input_per_million`), whereas authenticated requests omit `pricing`.
 * Provider visibility and chat turns still require a configured key via
 * `nodecodeAuth` (#697).
 */
export async function fetchNodecodeModels(
	_apiKey?: string,
	signal?: AbortSignal,
): Promise<ProviderModelConfig[]> {
	if (signal?.aborted) return [];

	let models: ProviderModelConfig[];
	try {
		models = await fetchOpenRouterCompatibleModels<NodecodeCatalogRow>({
			providerId: PROVIDER_NODECODE,
			baseUrl: BASE_URL_NODECODE,
			adaptRow: adaptNodecodeRow,
			signal,
		});
	} catch (error) {
		if (signal?.aborted) return [];
		throw error;
	}

	if (models.length === 0) {
		_logger.warn("[nodecode] Catalog returned no usable chat models");
	}

	return applyHidden(
		models.filter(isChatModelConfig).map(normalizeNodecodeModel),
		PROVIDER_NODECODE,
	);
}
