/**
 * Ollama Cloud Provider Extension
 *
 * Provides access to Ollama's cloud-hosted models via ollama.com API.
 * Fetches per-model capabilities via /api/show for accurate reasoning,
 * vision, and context window detection.
 *
 * Requires OLLAMA_API_KEY with cloud access.
 * Get a free key at: https://ollama.com/settings/keys
 *
 * Usage:
 *   pi install git:github.com/apmantza/pi-free
 *   # Set OLLAMA_API_KEY env var
 *   # Models appear in /model selector
 *   # Use /toggle-ollama-cloud to show all vs limited set
 *   # Use /probe-ollama to detect and hide 403 models
 *   # Use /ollama-cloud-refresh to re-fetch models live
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BASE_URL_OLLAMA, PROVIDER_OLLAMA } from "../../constants.ts";
import { createLogger } from "../../lib/logger.ts";
import {
	loadProviderCache,
	saveProviderCacheGuarded,
} from "../../lib/provider-cache.ts";
import {
	createProviderProbe,
	type ProbeSummary,
} from "../../lib/provider-probe.ts";
import type { ChatModelConfig } from "../../lib/types.ts";
import { fetchWithTimeout } from "../../lib/util.ts";
import { FALLBACK_MODELS, fetchOllamaModels } from "./ollama-models.ts";
import {
	createOllamaProvider as createNativeOllamaProvider,
	registerOllamaProvider,
	type OllamaProviderDeps,
} from "./ollama-provider.ts";

const _logger = createLogger("ollama-cloud");

/**
 * Probe configured models, auto-hide 403s, and refresh the cache.
 * Exported for the cache-guard regression test (#607); production
 * reaches it through OLLAMA_PROVIDER_DEPS.probeModels.
 */
export async function runOllamaProbe(
	apiKey: string,
	modelsToTest: ChatModelConfig[],
	applyModels: (models: ChatModelConfig[]) => void,
	options: { useCache?: boolean; onHidden?: () => void } = {},
): Promise<ProbeSummary> {
	const summary = await ollamaProbe.run(apiKey, modelsToTest, options);
	if (summary.broken.length === 0) return summary;

	// Re-fetch and re-register; `onHidden` already dropped the hidden models.
	// Guarded like the native paths: a degenerate re-fetch keeps the
	// previous cache AND the live list instead of poisoning both (#607).
	try {
		const fresh = await fetchOllamaModels(
			apiKey,
			loadProviderCache(PROVIDER_OLLAMA),
		);
		if (!(await saveProviderCacheGuarded(PROVIDER_OLLAMA, fresh))) {
			_logger.warn(
				"Ollama post-probe refresh returned a degenerate list; keeping current models",
				{ fetched: fresh.length },
			);
			return summary;
		}
		applyModels(fresh);
	} catch (error) {
		// If refresh fails, keep current models. The next refresh/probe will
		// retry — but stay diagnosable instead of failing silently.
		_logger.warn("Ollama post-probe refresh failed; keeping current models", {
			error: error instanceof Error ? error.message : String(error),
		});
	}

	return summary;
}

const ollamaProbe = createProviderProbe({
	providerId: PROVIDER_OLLAMA,
	probeModel: probeOllamaModel,
});

const OLLAMA_PROVIDER_DEPS: OllamaProviderDeps = {
	fallbackModels: FALLBACK_MODELS,
	fetchModels: fetchOllamaModels,
	probeModels: runOllamaProbe,
};

export function createOllamaProvider(initialModels?: ChatModelConfig[]) {
	return initialModels === undefined
		? createNativeOllamaProvider(OLLAMA_PROVIDER_DEPS)
		: createNativeOllamaProvider(OLLAMA_PROVIDER_DEPS, initialModels);
}

export default function ollamaProvider(pi: ExtensionAPI): Promise<void> {
	registerOllamaProvider(pi, OLLAMA_PROVIDER_DEPS);
	return Promise.resolve();
}

// =============================================================================
// Probe helper
// =============================================================================

/**
 * Probe a single Ollama model with a minimal chat request.
 * Returns "broken" only for deterministic 403s; network errors and 5xx are
 * unknown.
 */
async function probeOllamaModel(
	apiKey: string,
	modelId: string,
): Promise<"ok" | "broken" | "unknown"> {
	try {
		const response = await fetchWithTimeout(
			`${BASE_URL_OLLAMA}/chat/completions`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${apiKey}`,
					"Content-Type": "application/json",
					"User-Agent": "pi-free-providers",
				},
				body: JSON.stringify({
					model: modelId,
					messages: [{ role: "user", content: "hi" }],
					max_tokens: 1,
				}),
			},
			10000,
		);
		// 5xx = the gateway failed; caching "ok" would skip the retry for 24h
		if (response.status >= 500) return "unknown";
		// 403 = access denied (model not provisioned)
		// 200/400/401/etc = at least accessible
		return response.status === 403 ? "broken" : "ok";
	} catch {
		// Network errors / timeouts are not "access denied"
		return "unknown";
	}
}
