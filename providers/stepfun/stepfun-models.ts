/** StepFun's OpenAI-compatible model catalog. */

import type { ChatModelConfig } from "../../lib/types.ts";
import { BASE_URL_STEPFUN, PROVIDER_STEPFUN } from "../../constants.ts";
import { fetchOpenAICompatibleModels } from "../../lib/util.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";

/**
 * Fetch StepFun's authenticated `/models` catalog.
 *
 * StepFun's Step Plan endpoint follows the OpenAI model-list shape. The
 * shared mapper preserves any pricing/capability metadata exposed by the
 * endpoint and applies models.dev enrichment without introducing a second
 * cache or freshness policy.
 */
export async function fetchStepfunModels(
	apiKey: string,
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ChatModelConfig[]> {
	const models = await fetchOpenAICompatibleModels(
		PROVIDER_STEPFUN,
		BASE_URL_STEPFUN,
		apiKey,
		{
			contextWindow: 128_000,
			maxTokens: 16_384,
		},
		undefined,
		signal,
		fetchFn,
	);
	return models;
}

export const stepfunDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.stepfun,
	fetchModels: fetchStepfunModels,
};
