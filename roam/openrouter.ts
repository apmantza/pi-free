/**
 * The free models of a Pi Roam OpenRouter provider, as a provider of its own.
 * It keeps only which one it shows: the models, their definitions and the key
 * stay that provider's, and a session uses the key only with its own access to
 * it. The requests are pi-ai's, as for the provider itself.
 */

import {
	arr,
	type Context,
	type Ctx,
	type FacetHost,
	forbidden,
	type IdOf,
	invalid,
	isChordError,
	type JsonValue,
	method,
	obj,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	str,
	ThingId,
	unknown,
	untilAborted,
	withCancel,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	DEFAULT_PROMPT_CACHE,
	ModelInfo,
	ModelProviderInfo,
	ModelsRefreshedAt,
	PromptCache,
	ProviderId,
	type ProviderTypeId,
} from "@earendil-works/pi-roam/v1/providers";
import {
	callerKey,
	ServerRuntime,
	Things,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
	ModelDefinitions,
	ModelRows,
	modelRows,
	setPromptCache,
} from "@earendil-works/pi-roam/v1/server/providers";
import { isOpenRouterFreeModel } from "./built.ts";
import { OpenRouter, OpenRouterFree } from "./contract.ts";
import { messages } from "./messages.ts";
import { piFreePlugin } from "./plugin.ts";

type OpenRouterId = IdOf<typeof OpenRouter>;

/** The OpenRouter provider a free view shows. */
const Source = piFreePlugin.thingValue(OpenRouterFree, "openrouter-source", {
	version: 1,
	schema: obj({ provider: str() }),
	empty: { provider: "" },
});
const PromptCacheValue = piFreePlugin.thingValue(
	OpenRouterFree,
	"openrouter-free-prompt-cache",
	{ version: 1, schema: PromptCache, empty: DEFAULT_PROMPT_CACHE },
);

const Shown = {
	info: ModelProviderInfo,
	refreshedAt: ModelsRefreshedAt,
	models: arr(ModelInfo),
};
type Shown = {
	info: ModelProviderInfo;
	refreshedAt: ModelsRefreshedAt;
	models: ModelInfo[];
};

/** What is shown of a provider that was removed. */
const GONE: Shown = {
	info: {
		providerType: "openrouter" as ProviderTypeId,
		providerName: "OpenRouter",
		method: "api_key",
		status: "signInAgain",
		catalog: { kind: "listed" },
	},
	refreshedAt: { kind: "none" },
	models: [],
};

/** One free view on the server, followed once for everyone who has it open. */
const FreeView = piFreePlugin.local("openrouter-free-view", {
	version: 1,
	params: { thing: ThingId },
	members: {
		source: str(),
		info: Shown.info,
		refreshedAt: Shown.refreshedAt,
		rows: ModelRows,
		/** One free model's pi-ai definition; `null`: it is not offered. */
		definition: method(obj({ model: str() }), unknown()),
	},
});

export function serveOpenRouterFree(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(FreeView, ({ thing }, object) => {
		const source = Source.at(object, thing as IdOf<typeof OpenRouterFree>);
		const runtime = object.registry(ServerRuntime);
		const definitions = object.registry(ModelDefinitions);
		const shown = object.follow(async (observer, context) => {
			// Set when it was made, and never again.
			const { provider } = source.value.value;
			const { context: life, cancel } = withCancel(context);
			const watching = Promise.withResolvers<Watches>();
			// As the server: what is listed is OpenRouter's public catalog.
			runtime.value.host
				.root(async (ctx) => {
					const ref = await hold(ctx, PI_WORKSPACE, provider);
					watching.resolve(await watchAll(ref, life));
					await untilAborted(life);
				}, life)
				.catch(watching.reject);
			const watches = await watching.promise.catch((error: unknown) => {
				cancel();
				if (isChordError(error, "forbidden")) return undefined;
				throw error;
			});
			if (watches === undefined) return { value: GONE, detach: () => {} };
			const [info, refreshedAt, models] = watches;
			const now = {
				info: info.value,
				refreshedAt: refreshedAt.value,
				models: free(models.value.rows),
			};
			const follow = <T>(
				watch: Watching<T>,
				take: (value: T) => Partial<Shown>,
			) =>
				watch.start(async (call, at) => {
					if (call.kind === "value") Object.assign(now, take(call.value));
					// Failed: the provider was removed. It may be restored.
					const value = call.kind === "value" ? { ...now } : GONE;
					observer.advance(
						{ kind: "value", value, ops: [["r", value]], retired: false },
						at,
					);
				});
			follow(info, (value) => ({ info: value }));
			follow(refreshedAt, (value) => ({ refreshedAt: value }));
			follow(models, ({ rows }) => ({ models: free(rows) }));
			return { value: { ...now }, detach: cancel };
		});
		return {
			source: object.derive([source.value], ([{ provider }]) => provider),
			info: object.derive([shown], ([now]) => now.info),
			refreshedAt: object.derive([shown], ([now]) => now.refreshedAt),
			rows: modelRows(
				object,
				object.derive([shown], ([{ models }]) => models),
			),
			definition: async ({ model }, ctx) => {
				const found = shown.value.models.find((each) => each.model === model);
				if (found === undefined) return null;
				const all = definitions.value.get(OpenRouter.name)?.value;
				const provider = source.value.value.provider as ProviderId;
				return (await all?.definition(provider, found.model, ctx)) ?? null;
			},
		};
	});

	thingServer(host, OpenRouterFree, {
		values: [Source, PromptCacheValue],
		implement: ({ thing, workspace, self: object }) => {
			const view = object.get(FreeView, { thing });
			const promptCache = PromptCacheValue.at(object, thing);
			/** Runs `use` with the provider held as the caller. */
			const withSource = async <T>(
				ctx: Ctx<PiRoamPrincipal>,
				use: (ref: Held) => Promise<T> | undefined,
			): Promise<T> => {
				const ref = await hold(ctx, workspace, view.source.value).catch(
					(error: unknown) => {
						throw isChordError(error, "forbidden") ? noAccess() : error;
					},
				);
				try {
					const answer = use(ref);
					if (answer === undefined) throw noAccess();
					return await answer;
				} finally {
					ref.release();
				}
			};
			return {
				info: view.info,
				models: object.list("models", view.rows).value,
				modelsRefreshedAt: view.refreshedAt,
				promptCache: promptCache.value,
				setPromptCache: (change, ctx) =>
					setPromptCache(promptCache, change, ctx),
				authorize: (_args, ctx) =>
					withSource(ctx, (ref) => ref.authorize?.({}, ctx)),
				signInAgain: ({ attempt }, ctx) =>
					withSource(ctx, (ref) => ref.signInAgain?.({ attempt }, ctx)),
				refreshModels: (_args, ctx) =>
					withSource(ctx, (ref) => ref.refreshModels?.({}, ctx)),
			};
		},
		making: async ({ thing, workspace, input: { provider }, by }, ctx) => {
			if (by.kind !== "person")
				throw invalid("args", "pi-free: a person adds a provider");
			const answer = await (
				await ctx.get(Things, {})
			).answerOf(
				{
					workspace,
					thing: provider,
					callerKey: callerKey({ ...by, name: "" }),
				},
				ctx,
			);
			// Whoever has an answer at all may read: that is its lowest right.
			if (answer?.kind !== OpenRouter.name) throw noAccess();
			await Source.start(thing, { provider }, ctx);
		},
	});
}

/** This kind's entry of `ModelDefinitions`. */
export const OPENROUTER_FREE_DEFINITIONS = {
	kind: OpenRouterFree.name,
	definition: async (
		thing: ProviderId,
		model: string,
		ctx: Ctx<PiRoamPrincipal>,
	) =>
		((await (await ctx.get(FreeView, { thing })).definition({ model }, ctx)) ??
			undefined) as JsonValue | undefined,
};

const hold = (
	ctx: Ctx<PiRoamPrincipal>,
	workspace: WorkspaceId,
	provider: string,
) =>
	ctx.get(OpenRouter.contract, { workspace, thing: provider as OpenRouterId });
type Held = Awaited<ReturnType<typeof hold>>;
type Watches = Awaited<ReturnType<typeof watchAll>>;
type Watching<T> = {
	start(
		take: (
			call: { kind: "value"; value: T } | { kind: "failed" },
			context: Context,
		) => Promise<void>,
	): void;
};

const watchAll = (ref: Held, context: Context) =>
	Promise.all([
		ref.info.watch(context),
		ref.modelsRefreshedAt.watch(context),
		ref.models.watch(context),
	]);

const free = (rows: readonly ModelInfo[]): ModelInfo[] =>
	rows.filter(({ model, name, cost }) =>
		isOpenRouterFreeModel({ id: model, name, cost }),
	);

const noAccess = () =>
	forbidden("pi-free: no access to the OpenRouter provider", {
		message: messages.message("noOpenRouter"),
	});
