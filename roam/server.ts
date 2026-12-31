/** The provider kinds on the server: making one, signing in, its models. */

import {
	type Credential,
	type Ctx,
	defineFacet,
	invalid,
	type JsonValue,
	type PersonId,
	type PiRoamPrincipal,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import { type AttemptId, flowOf } from "@earendil-works/pi-roam/v1/auth";
import {
	DEFAULT_PROMPT_CACHE,
	PromptCache,
	type ModelProviderInfo,
	type ProviderTypeId,
	messages as providersMessages,
} from "@earendil-works/pi-roam/v1/providers";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	CredentialFlows,
	saveSignInCredential,
} from "@earendil-works/pi-roam/v1/server/auth";
import {
	ModelDefinitions,
	piAiFlow,
	setPromptCache,
} from "@earendil-works/pi-roam/v1/server/providers";
import {
	keyOf,
	listModels,
	piProvider,
	ProviderData,
	PROVIDERS,
	serveProviderData,
	startOf,
} from "./data.ts";
import { serveOpenCodeRelay } from "./opencode.ts";
import {
	OPENROUTER_FREE_DEFINITIONS,
	serveOpenRouterFree,
} from "./openrouter.ts";
import { piFreePlugin } from "./plugin.ts";

export default defineFacet((host, self) => {
	serveOpenCodeRelay(host);
	serveProviderData(host);
	serveOpenRouterFree(host);

	for (const { definition, Kind, StoredValue, CountValue } of PROVIDERS) {
		const { providerId: id, name } = definition;
		const flow = flowOf(Kind);
		const PromptCacheValue = piFreePlugin.thingValue(
			Kind,
			`${id}-prompt-cache`,
			{
				version: 1,
				schema: PromptCache,
				empty: DEFAULT_PROMPT_CACHE,
			},
		);

		/** Stores the finished sign-in's credential once it lists the models. */
		const signIn = async (
			thing: ThingId,
			by: { readonly kind: string; readonly person?: PersonId },
			attempt: AttemptId,
			ctx: Ctx<PiRoamPrincipal>,
		) => {
			if (by.kind !== "person" || by.person === undefined)
				throw invalid("args", "pi-free: a person signs in");
			const { token, metadata } = await saveSignInCredential(
				{ person: by.person, attempt, flow, thing, binding: "unbound" },
				async (value) => {
					// `piAiFlow` signs in with pi-ai's credentials.
					const credential = value as unknown as Credential;
					const key = keyOf(definition, credential);
					return {
						value,
						metadata: {
							method: credential.type,
							listing: await listModels(definition, key, ctx),
						},
					};
				},
				ctx,
			);
			return { token, ...metadata };
		};

		thingServer(host, Kind, {
			values: [PromptCacheValue, StoredValue, CountValue],
			implement: ({ thing, caller, self: object }) => {
				const data = object.get(ProviderData, { thing, provider: id });
				const promptCache = PromptCacheValue.at(object, thing);
				return {
					info: object.derive(
						[data.method, data.status],
						([method, status]): ModelProviderInfo => ({
							providerType: id as ProviderTypeId,
							providerName: name,
							method,
							status,
							catalog: { kind: "listed" },
						}),
					),
					models: object.list("models", data.rows).value,
					modelsRefreshedAt: object.derive([data.refreshedAt], ([at]) => at),
					promptCache: promptCache.value,
					setPromptCache: (change, ctx) =>
						setPromptCache(promptCache, change, ctx),
					view: () => data.view,
					left: () => data.left,
					used: () => data.used,
					report: (args, ctx) => data.report(args, ctx),
					setView: async (args, ctx) => {
						await data.setView(args, ctx);
						return null;
					},
					authorize: (_args, ctx) => data.authorize({}, ctx),
					signInAgain: async ({ attempt }, ctx) => {
						await data.signedIn(await signIn(thing, caller, attempt, ctx), ctx);
						return null;
					},
					refreshModels: (_args, ctx) => data.refresh({}, ctx),
				};
			},
			making: async ({ thing, input, by }, ctx) => {
				const made =
					input.attempt === undefined
						? { token: "", listing: await listModels(definition, "", ctx) }
						: await signIn(thing, by, input.attempt, ctx);
				await StoredValue.start(thing, startOf(made), ctx);
			},
		});
	}

	self.contribute(
		CredentialFlows,
		PROVIDERS.filter(({ definition }) => definition.signIn !== "none").map(
			({ definition, Kind }) => {
				const { name, oauth } = definition;
				const label = (text: string) =>
					providersMessages.message("providerText", text);
				return piAiFlow(
					flowOf(Kind),
					{
						apiKey: label(`${name} API key`),
						...(oauth && { oauth: label(`${oauth.name} account`) }),
						...(oauth?.deviceCode && { deviceCode: true }),
					},
					async () => piProvider(definition),
				);
			},
		),
	);
	self.contribute(ModelDefinitions, [
		OPENROUTER_FREE_DEFINITIONS,
		...PROVIDERS.map(({ definition, Kind }) => ({
			kind: Kind.name,
			definition: async (
				thing: ThingId,
				model: string,
				ctx: Ctx<PiRoamPrincipal>,
			) => {
				const data = await ctx.get(ProviderData, {
					thing,
					provider: definition.providerId,
				});
				return ((await data.definition({ model }, ctx)) ?? undefined) as
					| JsonValue
					| undefined;
			},
		})),
	]);
});
