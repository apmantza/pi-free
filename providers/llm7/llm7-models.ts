/**
 * LLM7 model catalog and conversion.
 *
 * LLM7.io routes requests across multiple upstream providers through a single
 * OpenAI-compatible endpoint. Its "models" are routing selectors, not specific
 * model IDs:
 *
 *   - "default" — first available free model (free)
 *   - "fast" — lowest latency option (free)
 *   - "pro" — highest quality, longer reasoning (paid, $12/mo subscription)
 *
 * The catalog is STATIC (no network fetch): the selectors never change, so
 * `fetchLlm7Catalog` builds them locally. The native provider's refreshModels
 * therefore performs zero network I/O even when `allowNetwork` is true.
 */

import type { ChatModelConfig } from "../../lib/types.ts";
import { LLM7_ANONYMOUS_KEY, PROVIDER_LLM7 } from "../../constants.ts";
import { isFreeModel } from "../../lib/free-models.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";

// =============================================================================
// Model Definitions
// =============================================================================

const LLM7_MODELS: ChatModelConfig[] = [
	{
		id: "default",
		name: "LLM7 Default",
		reasoning: false,
		input: ["text"],
		cost: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		},
		contextWindow: 32_000,
		maxTokens: 4_096,
	},
	{
		id: "fast",
		name: "LLM7 Fast",
		reasoning: false,
		input: ["text"],
		cost: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		},
		contextWindow: 32_000,
		maxTokens: 4_096,
	},
	{
		id: "pro",
		name: "LLM7 Pro",
		reasoning: false,
		input: ["text"],
		cost: {
			input: 0.3, // Requires $12/mo LLM7 Pro subscription
			output: 0.9,
			cacheRead: 0,
			cacheWrite: 0,
		},
		contextWindow: 32_000,
		maxTokens: 4_096,
	},
];

// =============================================================================
// Catalog (static — no network)
// =============================================================================

/**
 * Build the LLM7 catalog, split into `{ all, free }` using the shared adaptive
 * free detection (Route A: "pro" exposes non-zero pricing, so free = zero-cost
 * input AND output → the "default" and "fast" selectors).
 *
 * Purely local: no fetch, no credential, never throws.
 */
export function fetchLlm7Catalog(): {
	all: ChatModelConfig[];
	free: ChatModelConfig[];
} {
	const all = LLM7_MODELS;
	const free = all.filter((m) =>
		isFreeModel({ ...m, provider: PROVIDER_LLM7 }, all),
	);
	return { all, free };
}

export const llm7Definition: ProviderDefinition = {
	...PROVIDER_TABLE.llm7,
	initialModels: LLM7_MODELS,
	fetchModels: () => Promise.resolve(LLM7_MODELS),
	publicCatalog: true,
	staticCatalog: true,
	anonymousKey: LLM7_ANONYMOUS_KEY,
};
