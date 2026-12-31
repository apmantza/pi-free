/** Ollama Cloud's catalog: `/v1/models`, then `/api/show` for each model. */

import { BASE_URL_OLLAMA, PROVIDER_OLLAMA } from "../../constants.ts";
import { fetchCatalogRows } from "../../lib/catalog-request.ts";
import { createLogger } from "../../lib/logger.ts";
import { keepToolCallingModels } from "../../lib/model-map.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import type { ChatModelConfig } from "../../lib/types.ts";
import { fetchWithTimeout, withSignal } from "../../lib/util.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";
import { resolveThinkingMap } from "./thinking-levels.ts";

const _logger = createLogger("ollama-cloud");

// =============================================================================
// Constants
// =============================================================================

/** Base URL for non-OpenAI-compatible endpoints (e.g. /api/show). */
const OLLAMA_API_BASE = BASE_URL_OLLAMA.replace(/\/v1\/?$/, "");
const DETAIL_FETCH_TIMEOUT_MS = 10000;
const DETAIL_CONCURRENCY = 8;

// =============================================================================
// Known 403 models (listed but return "access denied" on /v1/chat/completions)
// These are models that appear in /v1/models but aren't provisioned for chat.
// Add new IDs here as they surface via /probe-ollama command.
// =============================================================================
const OLLAMA_KNOWN_403_MODELS: ReadonlySet<string> = new Set([
	// Example entries - populate via probe-ollama.mjs
	// "model-id-that-403s",
]);

// =============================================================================
// Fallback models (used when API is unreachable and no cache exists)
// =============================================================================
const cloudModel = (
	id: string,
	name: string,
	contextWindow: number,
): ChatModelConfig => ({
	id,
	name,
	reasoning: true,
	thinkingLevelMap: resolveThinkingMap(id, ["thinking", "tools"]),
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow,
	maxTokens: 32768,
	compat: { supportsDeveloperRole: false },
});

export const FALLBACK_MODELS: ChatModelConfig[] = [
	cloudModel("glm-5.2", "GLM 5.2", 1000000),
	cloudModel("glm-5.1", "GLM 5.1", 202752),
	cloudModel("deepseek-v4-pro", "DeepSeek V4 Pro", 524288),
	cloudModel("deepseek-v4-pro:0813", "DeepSeek V4 Pro 0813", 524288),
	cloudModel("deepseek-v4-pro:preview", "DeepSeek V4 Pro Preview", 524288),
	cloudModel("deepseek-v4-flash:0731", "DeepSeek V4 Flash 0731", 1048576),
	cloudModel("deepseek-v4-flash:preview", "DeepSeek V4 Flash Preview", 1048576),
	cloudModel("kimi-k3", "Kimi K3", 1048576),
	cloudModel("kimi-k2.7-code", "Kimi K2.7 Code", 262144),
	cloudModel("kimi-k2.6", "Kimi K2.6", 262144),
	cloudModel("gemma4:31b", "Gemma 4 31B", 262144),
	cloudModel("qwen3.5:397b", "Qwen 3.5 397B", 262144),
	cloudModel("minimax-m3", "MiniMax M3", 524288),
	cloudModel("minimax-m2.7", "MiniMax M2.7", 196608),
	cloudModel("nemotron-3-ultra", "Nemotron 3 Ultra", 262144),
	cloudModel("nemotron-3-super", "Nemotron 3 Super", 262144),
	cloudModel("nemotron-3-nano:30b", "Nemotron 3 Nano 30B", 262144),
	cloudModel("gpt-oss:120b", "GPT-OSS 120B", 131072),
	cloudModel("gpt-oss:20b", "GPT-OSS 20B", 131072),
	{
		id: "mistral-large-3:675b",
		name: "Mistral Large 3 675B",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 262144,
		maxTokens: 32768,
		compat: { supportsDeveloperRole: false },
	},
];

// =============================================================================
// Types
// =============================================================================

/** Response from POST /api/show */
interface OllamaShowResponse {
	details: {
		parent_model: string;
		format: string;
		family: string;
		families: string[] | null;
		parameter_size: string;
		quantization_level: string;
	};
	model_info: Record<string, unknown>;
	capabilities: string[];
	modified_at: string;
}

// =============================================================================
// Utility: concurrent map with bounded parallelism
// =============================================================================

async function concurrentMap<T, R>(
	items: T[],
	workers: number,
	fn: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
	const results: PromiseSettledResult<R>[] = Array.from({
		length: items.length,
	});
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.max(1, workers) }, async () => {
			while (next < items.length) {
				const index = next++;
				try {
					results[index] = {
						status: "fulfilled",
						// Pool guard (`next < items.length`) proves defined.
						value: await fn(items[index]!),
					};
				} catch (reason) {
					results[index] = { status: "rejected", reason };
				}
			}
			return undefined;
		}),
	);
	return results;
}

// =============================================================================
// Fetch: /v1/models → list of model IDs
// =============================================================================

async function fetchModelIds(
	apiKey: string,
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<string[]> {
	const rows = await fetchCatalogRows<{ id: string }>({
		providerId: PROVIDER_OLLAMA,
		url: `${BASE_URL_OLLAMA}/models`,
		apiKey,
		signal,
		fetchFn,
	});
	return rows.map((m) => m.id);
}

// =============================================================================
// Fetch: /api/show → per-model capabilities
// =============================================================================

async function fetchModelDetails(
	apiKey: string,
	modelId: string,
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<OllamaShowResponse> {
	const response = await fetchWithTimeout(
		`${OLLAMA_API_BASE}/api/show`,
		withSignal(
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${apiKey}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ model: modelId }),
			},
			signal,
		),
		DETAIL_FETCH_TIMEOUT_MS,
		...(fetchFn ? [fetchFn] : []),
	);

	if (!response.ok) {
		throw new Error(
			`/api/show failed for ${modelId}: ${response.status} ${response.statusText}`,
		);
	}

	return (await response.json()) as OllamaShowResponse;
}

// =============================================================================
// Assembly: raw /api/show data → ChatModelConfig[]
// =============================================================================

function getContextLength(modelInfo: Record<string, unknown>): number {
	for (const [key, value] of Object.entries(modelInfo)) {
		if (key.endsWith(".context_length") && typeof value === "number") {
			return value;
		}
	}
	return 128000; // fallback
}

/**
 * Build a human-readable display name from model ID and details.
 * Enriches with parameter size and quantization when available.
 */
function buildModelName(
	id: string,
	details: OllamaShowResponse["details"],
): string {
	// Convert dashes/colons to spaces for readability
	const base = id.replace(/[:-]/g, " ");
	const parts: string[] = [base];

	const params = details?.parameter_size;
	const quant = details?.quantization_level;

	if (params && quant) {
		parts.push(`(${params}, ${quant})`);
	} else if (params) {
		parts.push(`(${params})`);
	}

	return parts.join(" ");
}

function assembleModels(
	raw: Record<string, OllamaShowResponse>,
): ChatModelConfig[] {
	return keepToolCallingModels(
		PROVIDER_OLLAMA,
		Object.entries(raw),
		([, data]) => data.capabilities?.includes("tools") === true,
	).map(([id, data]) => {
		const reasoning = data.capabilities?.includes("thinking") ?? false;
		const thinkingMap = resolveThinkingMap(id, data.capabilities ?? []);

		return {
			id,
			name: buildModelName(id, data.details),
			reasoning,
			thinkingLevelMap: thinkingMap,
			input: (data.capabilities?.includes("vision")
				? ["text", "image"]
				: ["text"]) as ("text" | "image")[],
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
			},
			contextWindow: getContextLength(data.model_info ?? {}),
			maxTokens: 32768,
			compat: {
				supportsDeveloperRole: false,
				// When we provide a thinkingLevelMap, tell Pi not to use its own
				// reasoning_effort logic — we handle it ourselves.
				supportsReasoningEffort: thinkingMap != null,
			},
		};
	});
}

// =============================================================================
// Fetch all models (orchestrates /v1/models + /api/show)
// =============================================================================

export async function fetchOllamaModels(
	apiKey: string,
	cachedModels: ChatModelConfig[] = [],
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ChatModelConfig[]> {
	// Step 1: Get model IDs
	const modelIds = await fetchModelIds(apiKey, signal, fetchFn);
	_logger.info(
		`[ollama-cloud] Found ${modelIds.length} model IDs, fetching details...`,
	);

	// Step 2: Filter out known-broken and embedding models early
	const candidateIds = modelIds.filter((id) => {
		if (OLLAMA_KNOWN_403_MODELS.has(id)) return false;
		const name = id.toLowerCase();
		if (name.includes("embed")) return false;
		return true;
	});

	// Step 3: Reuse derived capabilities for models already in the cache.
	// The model list expires hourly, but /api/show capabilities are retained
	// until a model disappears and is later discovered as new.
	const cachedById = new Map(cachedModels.map((model) => [model.id, model]));
	const newCandidateIds = candidateIds.filter((id) => !cachedById.has(id));
	let succeeded = 0;
	let failed = 0;

	const detailResults = await concurrentMap(
		newCandidateIds,
		DETAIL_CONCURRENCY,
		async (id) => {
			try {
				const result = await fetchModelDetails(apiKey, id, signal, fetchFn);
				succeeded++;
				return [id, result] as const;
			} catch {
				failed++;
				throw new Error(`detail fetch failed for ${id}`);
			} finally {
				if (
					(succeeded + failed) % 10 === 0 ||
					succeeded + failed === newCandidateIds.length
				) {
					_logger.debug(
						`[ollama-cloud] Detail progress: ${succeeded + failed}/${newCandidateIds.length} (${failed} failed)`,
					);
				}
			}
		},
	);

	// Step 4: Collect successful results
	const raw: Record<string, OllamaShowResponse> = {};
	for (const result of detailResults) {
		if (result.status === "fulfilled") {
			const [id, data] = result.value;
			raw[id] = data;
		}
	}

	_logger.info(
		`[ollama-cloud] Fetched ${Object.keys(raw).length} model details` +
			(failed ? ` (${failed} failed)` : ""),
	);

	// Step 5: Assemble new models and merge them with cached capabilities in the
	// API's current order. Existing cached models are not re-requested.
	const freshModels = assembleModels(raw);
	const freshById = new Map(freshModels.map((model) => [model.id, model]));
	const models = candidateIds
		.map((id) => cachedById.get(id) ?? freshById.get(id))
		.filter((model): model is ChatModelConfig => model !== undefined);

	if (models.length === 0) {
		throw new Error("Failed to fetch any model details");
	}

	return models;
}

export const ollamaDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.ollama,
	initialModels: FALLBACK_MODELS,
	fetchModels: (apiKey, signal, fetchFn) =>
		fetchOllamaModels(apiKey, [], signal, fetchFn),
};
