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
	type Provider,
	type ProviderStreams,
	type StreamOptions,
} from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { type Definition, definitionOf, definitionStreams } from "./built.ts";
import { OpenRouterFree, PROVIDER_KINDS } from "./contract.ts";
import { openCodeRequests } from "./opencode.ts";
import { dailyLimit } from "./providers.ts";
import { type Held, reporting } from "./report.ts";
import { withoutKey } from "./secret.ts";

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
	return answering(definition, {
		stream: (model, context, options) =>
			streams.stream({ ...model, headers }, context, options),
		streamSimple: (model, context, options) =>
			streams.streamSimple({ ...model, headers }, context, options),
	});
}

/** The longest wait a refusal may ask for; the limits are per minute. */
const LONGEST_WAIT_MS = 2 * 60 * 1000;

type AnswerRules = Pick<Definition, "cleanMessage" | "retryAfterMs">;

/** `streams` with their answers as the conversation may keep them. */
const answering = (
	rules: AnswerRules,
	streams: ProviderStreams,
): ProviderStreams => ({
	stream: (model, context, options) =>
		answered(rules, model.id, options, streams.stream(model, context, options)),
	streamSimple: (model, context, options) =>
		answered(
			rules,
			model.id,
			options,
			streams.streamSimple(model, context, options),
		),
});

/**
 * An answer with the provider's own markup taken out, and the key out of its
 * error. A refusal that names a wait (`retryAfterMs`, only ever an HTTP
 * status, so nothing was said yet) is passed on after that wait: Pi Roam's own
 * retry then follows it, counted, and with the key, the access and the model
 * list of that moment. Pi Roam's retry delays cannot be set by a provider, and
 * nothing public shows a person that a provider waits.
 */
function answered(
	{ cleanMessage, retryAfterMs }: AnswerRules,
	model: string,
	options: StreamOptions | undefined,
	source: AssistantMessageEventStream,
): AssistantMessageEventStream {
	const { apiKey = "", signal } = options ?? {};
	const target = createAssistantMessageEventStream();
	const pass = async (): Promise<void> => {
		for await (const event of source) {
			if (event.type === "done") {
				const message = cleanMessage?.(event.message, model) ?? event.message;
				target.push({ ...event, message });
			} else if (event.type === "error") {
				const { errorMessage } = event.error;
				const wait = retryAfterMs?.(errorMessage) ?? 0;
				if (wait > 0 && wait <= LONGEST_WAIT_MS)
					await setTimeout(wait, undefined, { signal }).catch(() => undefined);
				target.push({
					...event,
					error: {
						...event.error,
						...(errorMessage !== undefined && {
							errorMessage: withoutKey(errorMessage, apiKey),
						}),
					},
				});
			} else target.push(event);
		}
	};
	void pass().then(() => target.end());
	return target;
}

/** Pi Roam's OpenRouter requests; its own errors name the key unredacted. */
async function openRouter(): Promise<Provider> {
	const provider = (await loadProvider("openrouter"))!;
	return { ...provider, ...answering({}, provider) };
}

export default defineFacet((_host, self) => {
	/** The session's providers by kind: where a report goes. */
	const held = new Map<string, readonly Held[]>();
	for (const { Kind } of PROVIDER_KINDS)
		thingHarness(self, Kind, (things) => {
			held.set(Kind.name, things);
			return {};
		});
	thingHarness(self, OpenRouterFree);
	self.contribute(ModelProviderCode, [
		{
			kind: OpenRouterFree.name,
			load: openRouter,
		},
		...PROVIDER_KINDS.map(
			({ provider: { providerId: id, name, usage }, Kind }) => ({
				kind: Kind.name,
				load: async () =>
					createProvider({
						id,
						name,
						auth: { apiKey: envApiKeyAuth(`${name} API key`, []) },
						models: [],
						api: reporting(
							() => held.get(Kind.name) ?? [],
							dailyLimit(usage) !== undefined,
							requests(definitionOf(id)),
						),
					}),
			}),
		),
	]);
});
