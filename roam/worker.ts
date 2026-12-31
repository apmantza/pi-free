/**
 * Chat requests, on a session's worker: pi-free's request code over pi-ai's
 * protocols. The held provider gives the models and the key.
 */

import { defineFacet } from "@earendil-works/pi-roam/v1";
import {
	anthropicMessagesApi,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	createProvider,
	envApiKeyAuth,
	openAICompletionsApi,
	type ProviderStreams,
} from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { type Definition, definitionOf, definitionStreams } from "./built.ts";
import { PROVIDER_KINDS } from "./contract.ts";

/** The provider's requests: its headers, protocols, payload and clean-up. */
function requests(definition: Definition): ProviderStreams {
	const { headers = { "User-Agent": "pi-free-providers" } } = definition;
	const streams = definitionStreams(definition, {
		"openai-completions": openAICompletionsApi(),
		"anthropic-messages": anthropicMessagesApi(),
	});
	return {
		stream: (model, context, options) =>
			cleaned(
				definition,
				model.id,
				streams.stream({ ...model, headers }, context, options),
			),
		streamSimple: (model, context, options) =>
			cleaned(
				definition,
				model.id,
				streams.streamSimple({ ...model, headers }, context, options),
			),
	};
}

/** `source`, its finished message without the provider's own markup. */
function cleaned(
	definition: Definition,
	model: string,
	source: AssistantMessageEventStream,
): AssistantMessageEventStream {
	if (definition.cleanMessage === undefined) return source;
	const target = createAssistantMessageEventStream();
	void (async () => {
		for await (const event of source) {
			target.push(
				event.type === "done"
					? {
							...event,
							message:
								definition.cleanMessage?.(event.message, model) ??
								event.message,
						}
					: event,
			);
		}
		target.end();
	})();
	return target;
}

export default defineFacet((_host, self) => {
	for (const { Kind } of PROVIDER_KINDS) thingHarness(self, Kind);
	self.contribute(
		ModelProviderCode,
		PROVIDER_KINDS.map(({ provider: { providerId: id, name }, Kind }) => ({
			kind: Kind.name,
			load: async () =>
				createProvider({
					id,
					name,
					auth: { apiKey: envApiKeyAuth(`${name} API key`, []) },
					models: [],
					api: requests(definitionOf(id)),
				}),
		})),
	);
});
