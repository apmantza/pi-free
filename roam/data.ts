/**
 * One made provider's data on the server: which secret holds its credential,
 * which models it offers, and its last catalog, kept so that a restart without
 * a network still lists models.
 *
 * Built as Pi Roam's Radius provider is, on what Pi Roam gives every kind: a
 * thing value to keep it in (gone with its thing), the stored catalog's shape
 * and check, the model rows, the refresh timer, and `authorizeStored`, which
 * reads a credential and refreshes an expired account. What is left of its
 * free use is not kept (`usage.ts`); the count of its requests is (`count.ts`).
 */

import {
	type Api,
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	type Credential,
	type Ctx,
	EpochMs,
	epochOf,
	type FacetHost,
	type IdOf,
	invalid,
	type JsonValue,
	method,
	type Model,
	NO_TIME,
	nul,
	obj,
	oneOf,
	type PiRoamPrincipal,
	PluginError,
	reportError,
	type Schema,
	type Static,
	str,
	ThingId,
	unknown,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import {
	ModelsRefreshedAt,
	RequestAuth,
	SignInMethod,
} from "@earendil-works/pi-roam/v1/providers";
import {
	createProvider,
	envApiKeyAuth,
	loadProvider,
	type Provider,
	ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import {
	AccountCatalog,
	authorizeStored,
	CheckSchedule,
	CredentialChange,
	type CredentialRow,
	ModelRows,
	modelDefinition,
	modelInfo,
	modelRows,
	settleStored,
	usableModels,
} from "@earendil-works/pi-roam/v1/server/providers";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { type Definition, definitionOf, fetchRoamModels } from "./built.ts";
import { CatalogView, PROVIDER_KINDS, type ProviderKind } from "./contract.ts";
import { counted, NO_COUNT, nextSpan, StoredCount, usedOf } from "./count.ts";
import { messages } from "./messages.ts";
import { OpenCodeRelay } from "./opencode.ts";
import { piFreePlugin } from "./plugin.ts";
import { type DailyLimit, dailyLimit } from "./providers.ts";
import { withoutKey } from "./secret.ts";
import {
	isLasting,
	Left,
	LONGEST_USE_MS,
	Report,
	REPORT_THING,
	REPORT_TICKET,
	Used,
	usefulMs,
} from "./usage.ts";

/** Pi Roam's own times for a live catalog: a fresh one's age, and a retry. */
const REFRESH_MS = 4 * 60 * 60 * 1000;
const RETRY_MS = 15 * 60 * 1000;

/** A pi-ai model definition as plain JSON. */
type JsonModel = { readonly id: string; readonly [field: string]: JsonValue };

/** The provider's models as last listed, and the ids of the free ones. */
type Listing = {
	catalog: { models: JsonModel[]; checkedAt: number };
	free: string[];
};
const Listing = obj({
	catalog: AccountCatalog,
	free: arr(str()),
	// `AccountCatalog` leaves its models unknown; `listModels` makes them JSON.
}) as unknown as Schema<Listing>;

/** What is kept of a provider, as its kind's thing value (`storedProvider`). */
const Stored = obj({
	/** Its credential's secret; empty: it is used without one. */
	token: str(),
	method: SignInMethod,
	/** When the credential last needed a sign-in again; 0: it works. */
	failedAt: EpochMs,
	/** The server run that refreshes the credential now; empty: none. */
	holder: str(),
	view: CatalogView,
	listing: Listing,
});

type StoredData = Static<typeof Stored>;

/** The state of a credential just stored, or of none. */
const FRESH = { method: "api_key", failedAt: NO_TIME, holder: "" } as const;

function storedProvider({ provider, Kind }: (typeof PROVIDER_KINDS)[number]) {
	return {
		definition: definitionOf(provider.providerId),
		Kind,
		StoredValue: piFreePlugin.thingValue(
			Kind,
			`${provider.providerId}-stored`,
			{
				version: 1,
				schema: Stored,
				empty: {
					token: "",
					...FRESH,
					view: "free",
					listing: { catalog: { models: [], checkedAt: 0 }, free: [] },
				},
			},
		),
		CountValue: piFreePlugin.thingValue(Kind, `${provider.providerId}-count`, {
			version: 1,
			schema: StoredCount,
			empty: NO_COUNT,
		}),
	};
}

export const PROVIDERS = PROVIDER_KINDS.map(storedProvider);

/** A finished sign-in: its stored credential and what that listed. */
const SignedIn = obj({
	token: str(),
	method: SignInMethod,
	listing: Listing,
});

export const ProviderData = piFreePlugin.local("provider-data", {
	version: 1,
	params: { thing: ThingId, provider: str() },
	members: {
		view: CatalogView,
		left: Left,
		used: Used,
		rows: ModelRows,
		refreshedAt: ModelsRefreshedAt,
		method: SignInMethod,
		status: oneOf("signedIn", "signInAgain"),
		/** Selects a credential just stored and what it listed. */
		signedIn: method(SignedIn, nul()),
		setView: method(obj({ view: CatalogView }), nul()),
		refresh: method(obj({}), nul()),
		/** Counts an answer and keeps what it said, if `ticket` is still good. */
		report: method(Report, nul()),
		/** What a request sends; an expired account is refreshed first. */
		authorize: method(obj({}), RequestAuth),
		/** Changes the credential's state while `token` is selected. */
		settle: method(obj({ token: str(), change: CredentialChange }), bool()),
		/** One offered model's pi-ai definition; `null`: it is not offered. */
		definition: method(obj({ model: str() }), unknown()),
	},
});

/** What a made provider starts with: a sign-in, or none. */
export const startOf = (signedIn: {
	token: string;
	method?: SignInMethod;
	listing: Listing;
}) => ({ ...FRESH, ...signedIn, view: "free" as const });

const noRequests = () => {
	throw new Error("pi-free: chat requests run in a session's worker");
};

/** The provider's sign-ins, as pi-ai has them. */
export function piProvider({ providerId, name, oauth }: Definition): Provider {
	return createProvider({
		id: providerId,
		name,
		auth: {
			apiKey: envApiKeyAuth(`${name} API key`, []),
			...(oauth && {
				oauth: {
					name: oauth.name,
					login: oauth.login,
					refresh: oauth.refresh,
					toAuth: async (credential) => ({ apiKey: oauth.toKey(credential) }),
				},
			}),
		},
		models: [],
		api: { stream: noRequests, streamSimple: noRequests },
	});
}

/** The key or bearer token `credential` sends. */
export function keyOf({ oauth }: Definition, credential: Credential): string {
	if (credential.type === "api_key") return credential.key ?? "";
	if (oauth === undefined) throw invalid("args", "pi-free: no such sign-in");
	return oauth.toKey(credential);
}

/** Lists a provider's models with `key`; empty: without one. */
export async function listModels(
	definition: Definition,
	key: string,
	ctx: Pick<Context, "abortSignal">,
): Promise<Listing> {
	const { name, anonymousKey } = definition;
	const used = key === "" ? anonymousKey : key;
	if (used === undefined) {
		throw new PluginError(
			piFreePlugin.id("key-missing"),
			`pi-free: ${name} needs an API key`,
			{ message: messages.message("keyMissing", name) },
		);
	}
	try {
		const { models, free } = await fetchRoamModels(
			definition,
			used,
			(await loadProvider(definition.knownModelsFrom ?? ""))?.getModels() ?? [],
			ctx.abortSignal,
		);
		// The worker sends the provider's headers; Cline's change with time.
		const usable = usableModels(
			models.map(({ headers: _headers, ...model }) => model),
			name,
		).map(modelDefinition) as unknown as JsonModel[];
		if (usable.length === 0) throw new Error("no chat models");
		return { catalog: { models: usable, checkedAt: Date.now() }, free };
	} catch (error) {
		const said = error instanceof Error ? error.message : String(error);
		const reason = withoutKey(said, used);
		throw new PluginError(
			piFreePlugin.id("list-failed"),
			`pi-free: ${reason}`,
			{ message: messages.message("listFailed", name, reason) },
		);
	}
}

export function serveProviderData(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		ProviderData,
		({ thing, provider: id }, object) => {
			const made = PROVIDERS.find(
				({ definition }) => definition.providerId === id,
			);
			if (made === undefined)
				throw invalid("args", `pi-free: no provider ${id}`);
			const { definition, StoredValue, CountValue } = made;
			const pi = piProvider(definition);
			const stored = StoredValue.at(object, thing as IdOf<ProviderKind>);
			const secrets = object.get(Secrets, {});
			const relay =
				definition.client === "opencode"
					? object.get(OpenCodeRelay, {})
					: undefined;
			const runtime = object.registry(ServerRuntime);
			const schedule = new CheckSchedule();
			const offered = object.derive([stored.value], ([{ listing, view }]) =>
				listing.catalog.models.filter(
					(model) => view === "all" || listing.free.includes(model.id),
				),
			);

			// What is left, and whose it is (`usage.ts`).
			let ticket: { readonly token: string; readonly id: string } | undefined;
			const reported = object.writable<{
				readonly token: string;
				readonly left: Left;
			} | null>(null);
			const stale = new CheckSchedule();
			object.onLive((live) =>
				stale.run(async () => {
					stale.dueAt(Number.POSITIVE_INFINITY);
					reported.set(null);
				}, live),
			);
			const left = object.derive([stored.value, reported], ([now, last]) =>
				last?.token === now.token ? last.left : null,
			);

			// The count of its free requests (`count.ts`), and the time it is for.
			const daily = dailyLimit(definition.usage);
			const count = CountValue.at(object, thing as IdOf<ProviderKind>);
			const countedAt = object.writable(Date.now());
			const aging = new CheckSchedule();
			const age = (limit: DailyLimit) => {
				const now = Date.now();
				countedAt.set(now);
				aging.dueAt(nextSpan(limit, now));
			};
			if (daily !== undefined)
				object.onLive((live) => {
					age(daily);
					return aging.run(async () => age(daily), live);
				});

			const reportTo = (token: string): Record<string, string> => {
				if (ticket?.token !== token) ticket = { token, id: uuidv7() };
				return { [REPORT_THING]: thing, [REPORT_TICKET]: ticket.id };
			};

			const row = (): CredentialRow => {
				const { host: server } = runtime.value;
				return {
					secrets,
					host: server,
					step: async (decide, context) => {
						let answer!: ReturnType<typeof decide>["answer"];
						const change = (now: StoredData): StoredData => {
							const decided = decide({ thing, ...now });
							answer = decided.answer;
							const changed = decided.change ?? {};
							if (changed.method !== undefined) now.method = changed.method;
							if (changed.holder !== undefined) now.holder = changed.holder;
							if (changed.failedAt !== undefined)
								now.failedAt = changed.failedAt;
							return now;
						};
						// A value is written from server code's own root.
						await server.root((ctx) => stored.update(change, ctx), context);
						return answer;
					},
					settleLater: (token, change) =>
						server.root(
							async (ctx) =>
								(await ctx.get(ProviderData, { thing, provider: id })).settle(
									{ token, change },
									ctx,
								),
							BACKGROUND_CONTEXT,
						),
					// No account of ours has models of its own to cut from.
					models: async () => [],
				};
			};
			// `authorizeStored` asks for one at a time per credential.
			let tail: Promise<unknown> = Promise.resolve();
			const authorize = (ctx: Ctx<PiRoamPrincipal>): Promise<RequestAuth> => {
				const run = tail.then(async () => {
					const now = stored.value.value;
					if (relay !== undefined) {
						const { baseUrl } = definition;
						const env = await relay.route({ baseUrl }, ctx);
						return {
							auth: { apiKey: definition.anonymousKey ?? "" },
							env: { ...env, ...reportTo(now.token) },
						};
					}
					const answer: RequestAuth = await authorizeStored(
						{ thing, ...now },
						pi,
						row(),
						ctx,
					);
					return { ...answer, env: { ...answer.env, ...reportTo(now.token) } };
				});
				tail = run.catch(() => undefined);
				return run;
			};
			const refresh = async (
				ctx: Ctx<PiRoamPrincipal>,
				signal: Context = ctx,
			): Promise<void> => {
				const { token } = stored.value.value;
				const { auth } = await authorize(ctx);
				const listing = await listModels(definition, auth.apiKey ?? "", signal);
				await stored.update((now) => {
					// Signed in again meanwhile: that key's own listing stays. Removed
					// meanwhile (no time): a listing would bring its value back.
					if (now.token === token && now.listing.catalog.checkedAt !== 0)
						now.listing = listing;
					return now;
				}, ctx);
				schedule.dueIn(REFRESH_MS);
			};

			object.onLive((live) => {
				schedule.dueAt(
					stored.value.value.listing.catalog.checkedAt + REFRESH_MS,
				);
				return schedule.run(async (ctx) => {
					// Removed: only its empty value has no time. The object may stay
					// for an hour, and look again: a backup can bring it back.
					if (stored.value.value.listing.catalog.checkedAt === 0)
						return schedule.dueIn(REFRESH_MS);
					try {
						await refresh(live, ctx);
					} catch (error) {
						ctx.abortSignal?.throwIfAborted();
						schedule.dueIn(RETRY_MS);
						reportError(
							`pi-free: ${definition.name}'s models were not refreshed`,
							error,
							ctx,
						);
					}
				}, live);
			});

			return {
				view: object.derive([stored.value], ([{ view }]) => view),
				left,
				used: object.derive(
					[stored.value, left, count.value, countedAt],
					([{ token }, said, own, now]) =>
						daily === undefined ||
						own.token !== token ||
						(said !== null && isLasting(said.figures))
							? []
							: usedOf(own.counts, daily, now),
				),
				method: object.derive([stored.value], ([now]) => now.method),
				status: object.derive([stored.value], ([{ failedAt }]) =>
					failedAt > 0 ? ("signInAgain" as const) : ("signedIn" as const),
				),
				rows: modelRows(
					object,
					object.derive([offered], ([models]) =>
						models.map((model) => modelInfo(model as unknown as Model<Api>)),
					),
				),
				refreshedAt: object.derive(
					[stored.value],
					([{ listing }]): ModelsRefreshedAt => ({
						kind: "refreshed",
						at: epochOf(listing.catalog.checkedAt),
					}),
				),
				signedIn: async (signedIn, ctx) => {
					await stored.update(
						(now) => ({ ...now, ...FRESH, ...signedIn }),
						ctx,
					);
					schedule.dueIn(REFRESH_MS);
					// The credential it replaces is forgotten.
					await secrets.keepOnly({ thing, tokens: [signedIn.token] }, ctx);
					return null;
				},
				setView: async ({ view }, ctx) =>
					stored.update((now) => ({ ...now, view }), ctx),
				refresh: async (_args, ctx) => {
					await refresh(ctx);
					return null;
				},
				report: async ({ ticket: used, model, figures }, ctx) => {
					if (ticket?.id !== used) return null;
					const { token } = ticket;
					const at = epochOf(Date.now());
					if (figures !== undefined) {
						reported.set({ token, left: { figures, at } });
						stale.dueIn(usefulMs(figures));
					}
					if (
						daily !== undefined &&
						stored.value.value.listing.free.includes(model)
					) {
						await count.update(
							(now) => ({
								token,
								counts: counted(
									now.token === token ? now.counts : [],
									model,
									daily,
									at,
								),
							}),
							ctx,
						);
						age(daily);
					}
					return null;
				},
				authorize: (_args, ctx) => authorize(ctx),
				settle: ({ token, change }, ctx) =>
					settleStored(row(), token, change, ctx),
				definition: async ({ model }) =>
					offered.value.find((each) => each.id === model) ?? null,
			};
		},
		{ linger: LONGEST_USE_MS },
	);
}
