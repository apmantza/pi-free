/** SambaNova's catalog: OpenAI-compatible `/models` with per-row pricing. */

import { BASE_URL_SAMBANOVA, PROVIDER_SAMBANOVA } from "../../constants.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { fetchOpenAICompatibleModels } from "../../lib/util.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";

export const sambanovaDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.sambanova,
	// The shared fetcher stamps pricing provenance per row: a row without
	// `pricing` stays unknown instead of a $0 free model (defect shape 15).
	fetchModels: (apiKey, signal, fetchFn) =>
		fetchOpenAICompatibleModels(
			PROVIDER_SAMBANOVA,
			BASE_URL_SAMBANOVA,
			apiKey,
			{ maxTokens: 8_192 },
			{},
			signal,
			fetchFn,
		),
};
