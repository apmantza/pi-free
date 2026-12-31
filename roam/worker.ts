/**
 * Chat requests, on a session's worker: pi-free's request code over pi-ai's
 * protocols. The held provider gives the models and the key.
 */

import { setTimeout } from "node:timers/promises";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import {
	anthropicMessagesApi,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	createProvider,
	envApiKeyAuth,
	googleGenerativeAIApi,
	loadProvider,
	normalizeContext,
	openAICompletionsApi,
	openAIResponsesApi,
	type ProviderStreams,
} from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { type Definition, definitionOf, definitionStreams } from "./built.ts";
import { OpenRouterFree, PROVIDER_KINDS } from "./contract.ts";
import { openCodeRequests } from "./opencode.ts";

/** The provider's requests: its headers, protocols, payload and clean-up. */
function requests(definition: Definition): ProviderStreams {
	const protocols = {
		"openai-completions": openAICompletionsApi(),
		"anthropic-messages": anthropicMessagesApi(),
		"openai-responses": openAIResponsesApi(),
		"google-generative-ai": googleGenerativeAIApi(),
	};
	if (definition.client === "opencode")
		return openCodeRequests(protocols, normalizeContext);
	const { headers = { "User-Agent": "pi-free-providers" } } = definition;
	const streams = definitionStreams(definition, protocols);
	return {
		stream: (model, context, options) =>
			answered(definition, model.id, options?.signal, () =>
				streams.stream({ ...model, headers }, context, options),
			),
		streamSimple: (model, context, options) =>
			answered(definition, model.id, options?.signal, () =>
				streams.streamSimple({ ...model, headers }, context, options),
			),
	};
}

/**
 * What `send` answers, with the provider's own markup taken out. A refusal
 * that names a wait (`retryAfterMs`, only ever an HTTP status, so nothing was
 * said yet) is waited out and asked once more; a
 * second one goes to Pi Roam's retries, whose delays a provider cannot set.
 */
function answered(
	{ cleanMessage, retryAfterMs }: Definition,
	model: string,
	signal: AbortSignal | undefined,
	send: () => AssistantMessageEventStream,
): AssistantMessageEventStream {
	if (cleanMessage === undefined && retryAfterMs === undefined) return send();
	const target = createAssistantMessageEventStream();
	const pass = async (mayWait: boolean): Promise<void> => {
		for await (const event of send()) {
			if (mayWait && event.type === "error") {
				const delay = retryAfterMs?.(event.error.errorMessage);
				if (delay !== undefined) {
					// Stopped meanwhile: the request then ends as aborted by itself.
					await setTimeout(delay, undefined, { signal }).catch(() => undefined);
					return pass(false);
				}
			}
			target.push(
				event.type === "done"
					? {
							...event,
							message: cleanMessage?.(event.message, model) ?? event.message,
						}
					: event,
			);
		}
	};
	void pass(true).then(() => target.end());
	return target;
}

export default defineFacet((_host, self) => {
	for (const { Kind } of PROVIDER_KINDS) thingHarness(self, Kind);
	thingHarness(self, OpenRouterFree);
	self.contribute(ModelProviderCode, [
		{
			kind: OpenRouterFree.name,
			load: async () => (await loadProvider("openrouter"))!,
		},
		...PROVIDER_KINDS.map(({ provider: { providerId: id, name }, Kind }) => ({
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
	]);
});
