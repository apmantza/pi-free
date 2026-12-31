/**
 * The plugin on Pi Roam's own test server: every built-in plugin, this one
 * built as an install builds it, and `stub.ts` for the providers' servers.
 * Run with `npm run test:roam` (Node 26, Pi Roam installed).
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type Credential,
	type Ctx,
	type IdOf,
	idOf,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	sessionOf,
	type ThingId,
	ThingsList,
	until,
	uuidv7,
	withTicks,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type AttemptId, flowOf } from "@earendil-works/pi-roam/v1/auth";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
	makeThing,
	makeWorkspace,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import {
	AgentConversation,
	AgentKind,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	modelProviderCases,
	owner as machineOwner,
	type PagePerson,
	person,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { OpenRouter, OpenRouterFree, PROVIDER_KINDS } from "../contract.ts";
import { definitionOf } from "../built.ts";
import type { ProviderKind } from "../contract.ts";
import {
	ANSWER,
	GOOD_KEY,
	NEXT_KEY,
	startStub,
	stopStub,
	stub,
} from "./stub.ts";

/** The repository: Pi Roam finds the plugin through its `package.json`. */
const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));

const kindOf = (id: string) =>
	(id === "openrouter"
		? OpenRouter
		: PROVIDER_KINDS.find(({ provider }) => provider.providerId === id)!
				.Kind) as ProviderKind;

let t: TestServer;
let owner: PagePerson;
let reader: PagePerson;
let outsider: PagePerson;
/** A session, and it as a workspace: its agents use what lives there. */
let session: SessionId;
let place: WorkspaceId;

before(async () => {
	await startStub();
	t = await testServer(
		{ plugins: [REPOSITORY], modelCatalogOrigin: "https://pi.dev" },
		context,
	);
	owner = await machineOwner(t, context);
	place = await asServer(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person: owner.person } as const;
		const workspace = await things.pi({}, ctx);
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace, name: "Test", input: {}, by },
			ctx,
		);
		return made.workspace;
	});
	session = sessionOf(place);
	reader = await person(
		t,
		{ name: "Reader", in: [place], role: "viewer" },
		context,
	);
	outsider = await person(t, { name: "Outsider" }, context);
});

beforeEach(() => stub.reset());

after(async () => {
	const errors = [...(t?.errors ?? [])];
	await t?.close(context);
	stopStub();
	// A provider's own refusals are reported; they are what a test asked for.
	assert.deepEqual(errors, [], "the server reported no failure");
});

function asServer<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) {
	return t.host.root(fn, context);
}

/** A sign-in the owner finished with `key`, waiting to be used. */
function signedIn(id: string, key: string): Promise<AttemptId> {
	return finished(id, { type: "api_key", key });
}

function finished(id: string, credential: Credential): Promise<AttemptId> {
	return asServer(async (ctx) =>
		(await ctx.get(CredentialSignIns, { person: owner.person })).hold(
			{ flow: flowOf(kindOf(id)), credential },
			ctx,
		),
	);
}

const make = async (id: string, key?: string): Promise<ThingId> =>
	makeFrom(id, key === undefined ? undefined : await signedIn(id, key));

async function makeFrom(id: string, attempt?: AttemptId): Promise<ThingId> {
	const input = attempt === undefined ? {} : { attempt };
	return asServer(async (ctx) => {
		const by = { kind: "person", person: owner.person } as const;
		const { thing } = await makeThing(
			await ctx.get(Things, {}),
			kindOf(id),
			{ workspace: place, name: id, input, by },
			ctx,
		);
		return thing;
	});
}

/** Runs `fn` with the provider held by `principal`, as a page or an agent. */
function holding<T>(
	id: string,
	thing: ThingId,
	principal: PiRoamPrincipal,
	fn: (ref: Held, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return t.host.root(
		async (ctx) => fn(await hold(ctx, id, thing), ctx),
		context,
		{ principal },
	);
}
const hold = (ctx: Ctx<PiRoamPrincipal>, id: string, thing: ThingId) =>
	ctx.get(kindOf(id).contract, { workspace: place, thing });
type Vault = Reference<typeof Secrets>;
type Held = Awaited<ReturnType<typeof hold>>;

const modelsOf = (id: string, thing: ThingId): Promise<string[]> =>
	holding(id, thing, owner, async (ref, ctx) => {
		const models = await ref.models!.watch(ctx);
		const rows = models.value!.rows.map(({ model }) => model as string);
		await models.stop();
		return rows.sort();
	});

const keyOf = (id: string, thing: ThingId) =>
	holding(
		id,
		thing,
		{ kind: "worker", session },
		async (ref, ctx) => (await ref.authorize!({}, ctx)).auth.apiKey,
	);

const definition = (id: string, thing: ThingId, model: string) =>
	asServer(async (ctx) => {
		const kinds = await t.host.registry(ModelDefinitions, ctx);
		return kinds.value
			.get(kindOf(id).name)!
			.value.definition(thing as ProviderId, model as ModelId, ctx);
	});

for (const [id, key] of [
	["llm7"],
	["agnes", GOOD_KEY],
	["kilo", GOOD_KEY],
] as const) {
	modelProviderCases(id, async () => ({
		host: t.host,
		Kind: kindOf(id),
		workspace: place,
		provider: (await make(id, key)) as ProviderId,
		maker: owner,
		reader,
		outsider,
		agent: { kind: "worker", session },
	}));
}

describe("a provider's key", () => {
	it("is optional for LLM7, whose requests then carry its anonymous token", async () => {
		const thing = await make("llm7");
		assert.equal(await keyOf("llm7", thing), "unused");
	});

	// A keyed provider made without one would answer every request with a 401.
	it("is required for Agnes", async () => {
		await assert.rejects(make("agnes"), /needs an API key/);
		assert.deepEqual(stub.asked, []);
	});

	// Stored unchecked, a mistyped key would show only at the first request.
	it("is refused when the provider refuses it, and never shown", async () => {
		await assert.rejects(make("agnes", "bad-key"), (error: Error) => {
			assert.match(error.message, /401/);
			assert.doesNotMatch(error.message, /bad-key/);
			return true;
		});
	});

	it("is replaced by signing in again, and kept over a restart", async () => {
		const thing = await make("agnes", GOOD_KEY);
		assert.equal(await keyOf("agnes", thing), GOOD_KEY);
		const vault = <T>(
			fn: (ref: Vault, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
		) => asServer(async (ctx) => fn(await ctx.get(Secrets, {}), ctx));
		const old = await vault((ref, ctx) =>
			ref.put({ thing, value: new Uint8Array([1]) }, ctx),
		);
		const attempt = await signedIn("agnes", NEXT_KEY);
		await holding("agnes", thing, owner, (ref, ctx) =>
			ref.signInAgain!({ attempt }, ctx),
		);
		assert.equal(await keyOf("agnes", thing), NEXT_KEY);
		// The key it replaces is not kept.
		await assert.rejects(
			vault((ref, ctx) => ref.get({ thing, token: old }, ctx)),
			/Secret access denied/,
		);
		t = await t.restart(context);
		assert.equal(await keyOf("agnes", thing), NEXT_KEY);
		assert.deepEqual(await modelsOf("agnes", thing), ["agnes-3.0-flash"]);
	});
});

describe("the models a provider offers", () => {
	// pi-free's promise: paid models appear only when asked for.
	it("are the free ones, until paid ones are switched on", async () => {
		const thing = await make("agnes", GOOD_KEY);
		assert.deepEqual(await modelsOf("agnes", thing), ["agnes-3.0-flash"]);
		// Hidden is not enough: a session that names it must not reach it.
		assert.equal(await definition("agnes", thing, "agnes-2.5-pro"), undefined);

		await holding("agnes", thing, owner, (ref, ctx) =>
			ref.setView!({ view: "all" }, ctx),
		);
		assert.deepEqual(await modelsOf("agnes", thing), [
			"agnes-2.5-pro",
			"agnes-3.0-flash",
		]);
		const paid = await definition("agnes", thing, "agnes-2.5-pro");
		assert.equal((paid as { id?: string } | undefined)?.id, "agnes-2.5-pro");
	});

	it("are switched by its managers only", async () => {
		const thing = await make("llm7");
		await holding("llm7", thing, reader, async (ref) => {
			assert.equal(ref.view!.value, "free");
			assert.equal(ref.setView, undefined);
		});
	});

	it("follow a refresh, and stay when one fails", async () => {
		const thing = await make("agnes", GOOD_KEY);
		const refresh = () =>
			holding("agnes", thing, owner, (ref, ctx) => ref.refreshModels!({}, ctx));
		stub.agnes = ["agnes-2.5-flash"];
		await refresh();
		assert.deepEqual(await modelsOf("agnes", thing), ["agnes-2.5-flash"]);
		stub.agnes = [];
		await assert.rejects(refresh(), /did not list|no chat models|no models/i);
		assert.deepEqual(await modelsOf("agnes", thing), ["agnes-2.5-flash"]);
	});
});

type Conversation = Reference<typeof AgentConversation>;

/** One turn of the session's agent on `model`, in its worker. */
async function turn(
	thing: ThingId,
	model: string,
	answer = ANSWER,
	/** Runs once the message is sent. */
	meanwhile?: (main: Conversation, ctx: Ctx<PiRoamPrincipal>) => Promise<void>,
): Promise<string> {
	const client = await t.client(owner, context);
	return client.root(async (ctx) => {
		const { list } = await ctx.get(ThingsList, {
			workspace: place,
			kind: AgentKind.name,
			from: "",
		});
		const { rows } = await until(
			list,
			(now) => now.rows.length > 0,
			within("the agent's row", ctx),
		);
		const agent = await ctx.get(AgentKind.contract, {
			workspace: place,
			thing: idOf(AgentKind, rows[0]!)!,
		});
		const chosen = {
			provider: thing as ProviderId,
			model: model as ModelId,
			thinking: "off",
		} as const;
		const conversation = (await until(
			agent.main,
			(key) => key !== null,
			within("the main conversation", ctx),
		))!;
		await withTicks(agent, "configure")!.setModel(
			{ conversation, model: chosen },
			ctx,
		);
		const main = await ctx.get(AgentConversation, { session, conversation });
		await withTicks(main, "send")!.submit(
			{ parts: [`Hello ${model}`], whenBusy: "steer", requestId: uuidv7() },
			ctx,
		);
		await meanwhile?.(main, ctx);
		const said = (view: unknown) => {
			const text = JSON.stringify(view);
			return text.slice(text.lastIndexOf(`Hello ${model}`));
		};
		return said(
			await until(
				withTicks(main, "read")!.view,
				(view) => said(view).includes(answer),
				within(`the answer of ${model}`, ctx),
			),
		);
	}, context);
}

// Each provider's own catalog mapper, address, headers and protocol: one that
// needs something the Pi Roam side does not carry over fails here.
describe("every provider", () => {
	for (const { provider } of PROVIDER_KINDS) {
		const { providerId: id } = provider;
		if (id === "opencode-free") continue; // no key; its own tests below
		it(`${id} lists its models and answers in a session's worker`, async () => {
			const thing = await make(id, GOOD_KEY);
			const free = await modelsOf(id, thing);
			await holding(id, thing, owner, (ref, ctx) =>
				ref.setView!({ view: "all" }, ctx),
			);
			const all = await modelsOf(id, thing);
			assert.ok(all.length > 0, "it lists models");
			// AMD's use is free, as is all of the recorded ZenMux catalog.
			if (id !== "zenmux" && id !== "amd-tokenlab")
				assert.ok(free.length < all.length, "the paid ones were hidden");
			for (const model of free) assert.ok(all.includes(model), model);

			const model = free[0] ?? all[0]!;
			await turn(thing, model);
			const chat = stub.chats[0]!;
			assert.equal(chat.key, GOOD_KEY);
			assert.equal(chat.body.model, model);
			const { headers = { "User-Agent": "pi-free-providers" } } =
				definitionOf(id);
			for (const [name, value] of Object.entries(headers)) {
				const sent = chat.headers[name.toLowerCase()];
				// Cline's task id is the worker's own.
				if (name === "X-Task-ID") assert.match(String(sent), /^[0-9A-Z]{26}$/);
				else assert.equal(sent, value, name);
			}
			const url = new URL(chat.url);
			const base = new URL(
				(provider as unknown as { baseUrl: string }).baseUrl,
			);
			assert.equal(url.host, base.host);
			if (!url.pathname.endsWith("/messages")) {
				assert.equal(url.pathname, `${base.pathname}/chat/completions`);
				// Gateways that copy OpenAI's API refuse its "developer" role.
				assert.equal(chat.body.messages[0]!.role, "system");
			}
		});
	}
});

describe("a provider's own request rules", () => {
	const showAll = (id: string, thing: ThingId) =>
		holding(id, thing, owner, (ref, ctx) => ref.setView!({ view: "all" }, ctx));

	it("send CommandCode's Claude models over Anthropic's protocol", async () => {
		const thing = await make("commandcode", GOOD_KEY);
		await showAll("commandcode", thing);
		const claude = (await modelsOf("commandcode", thing)).find((model) =>
			model.includes("claude"),
		)!;
		await turn(thing, claude);
		assert.equal(
			stub.chats[0]!.url,
			"https://api.commandcode.ai/provider/v1/messages",
		);
	});

	it("leave out Venice's own system prompt", async () => {
		const thing = await make("venice", GOOD_KEY);
		await showAll("venice", thing);
		await turn(thing, (await modelsOf("venice", thing))[0]!);
		assert.deepEqual(stub.chats[0]!.body.venice_parameters, {
			include_venice_system_prompt: false,
		});
	});

	it("take TokenRouter's inline thinking out of the finished answer", async () => {
		const thing = await make("tokenrouter", GOOD_KEY);
		stub.answer = "<think>secret plan</think>The TokenRouter answer.";
		const said = await turn(
			thing,
			"minimax/minimax-m3:free",
			"The TokenRouter answer.",
		);
		assert.doesNotMatch(said, /<think>/);
	});
});

describe("Infron's token-per-minute limit", () => {
	const limit = (seconds: number) => ({
		code: "tpm_rate_limit_exceeded",
		message: `Rate limited. Please try again after ${seconds} seconds.`,
	});
	const waits = (): number[] =>
		stub.chats.slice(1).map(({ at }, index) => at - stub.chats[index]!.at);

	// Pi Roam's own retries come after 2, 4 and 8 seconds: all of them can end
	// before the minute is over.
	it("is waited out for as long as Infron says", async () => {
		const thing = await make("infron", GOOD_KEY);
		stub.refusals = [limit(5)];
		await turn(thing, (await modelsOf("infron", thing))[0]!);
		assert.equal(stub.chats.length, 2);
		assert.ok(waits()[0]! >= 5000, `waited ${waits()[0]} ms`);
	});

	// Waiting again and again here would hide the failure from Pi Roam, whose
	// retries are counted and shown.
	it("goes to Pi Roam's retries when it still holds after that", async () => {
		const thing = await make("infron", GOOD_KEY);
		stub.refusals = [limit(1), limit(1)];
		await turn(thing, (await modelsOf("infron", thing))[0]!);
		assert.equal(stub.chats.length, 3);
		assert.ok(waits()[1]! >= 1900, `waited ${waits()[1]} ms`);
	});

	it("leaves other refusals to Pi Roam's retries", async () => {
		const thing = await make("infron", GOOD_KEY);
		stub.refusals = [{ ...limit(20), code: "rpd_limit_exceeded" }];
		await turn(thing, (await modelsOf("infron", thing))[0]!);
		assert.equal(stub.chats.length, 2);
		assert.ok(waits()[0]! < 20_000, `waited ${waits()[0]} ms`);
	});

	// A wait that outlived Stop would spend the person's quota on a turn they
	// gave up.
	it("is not waited out once the person stops the turn", async () => {
		const thing = await make("infron", GOOD_KEY);
		const model = (await modelsOf("infron", thing))[0]!;
		stub.refusals = [limit(4)];
		await turn(thing, model, "", async (main, ctx) => {
			while (stub.chats.length === 0) await delay(20);
			const stopped = Date.now();
			await withTicks(main, "stop")!.abort(ctx);
			await until(
				withTicks(main, "read")!.view,
				(view) => !JSON.stringify(view).includes('"running"'),
				within("the turn to stop", ctx),
			);
			assert.ok(Date.now() - stopped < 3000, "the turn ended at once");
		});
		await delay(4500);
		assert.equal(stub.chats.length, 1);
	});
});

describe("the free models of Pi Roam's OpenRouter", () => {
	const FREE = "z-ai/glm-5.3:free";

	/** Pi Roam's OpenRouter with the models its key may use. */
	const openRouter = async (): Promise<ThingId> => {
		const thing = await make("openrouter", GOOD_KEY);
		await holding("openrouter", thing, owner, (ref, ctx) =>
			ref.refreshModels!({}, ctx),
		);
		return thing;
	};
	/** A free view over OpenRouter provider `source`, made by `by`. */
	const view = (source: ThingId, by = owner): Promise<ThingId> =>
		asServer(async (ctx) => {
			const { thing } = await makeThing(
				await ctx.get(Things, {}),
				OpenRouterFree,
				{
					workspace: place,
					name: "free",
					input: { provider: source as ProviderId },
					by: { kind: "person", person: by.person },
				},
				ctx,
			);
			return thing;
		});
	const holdView = <T>(
		thing: ThingId,
		principal: PiRoamPrincipal,
		fn: (
			ref: Reference<typeof OpenRouterFree.contract>,
			ctx: Ctx<PiRoamPrincipal>,
		) => Promise<T>,
	): Promise<T> =>
		t.host.root(
			async (ctx) =>
				fn(
					await ctx.get(OpenRouterFree.contract, {
						workspace: place,
						thing: thing as IdOf<typeof OpenRouterFree>,
					}),
					ctx,
				),
			context,
			{ principal },
		);
	const agent = () => ({ kind: "worker", session }) as const;
	const listed = (thing: ThingId) =>
		holdView(thing, owner, async (ref, ctx) => {
			const models = await ref.models.watch(ctx);
			const { rows } = models.value;
			await models.stop();
			return rows.map(({ model }) => model as string);
		});
	const defined = (thing: ThingId, model: string) =>
		asServer(async (ctx) =>
			(await t.host.registry(ModelDefinitions, ctx)).value
				.get(OpenRouterFree.name)!
				.value.definition(thing as ProviderId, model as ModelId, ctx),
		);

	modelProviderCases("openrouter-free", async () => ({
		host: t.host,
		Kind: OpenRouterFree,
		workspace: place,
		provider: (await view(await openRouter())) as ProviderId,
		maker: owner,
		reader,
		outsider,
		agent: agent(),
	}));

	// `openrouter/auto` is listed at no cost and bills the model it picks.
	it("are the only ones it lists or gives by name", async () => {
		const source = await openRouter();
		const thing = await view(source);
		const all = await modelsOf("openrouter", source);
		const free = await listed(thing);
		assert.deepEqual(all, ["openrouter/auto", "z-ai/glm-5", FREE]);
		assert.deepEqual(free, [FREE]);
		assert.equal(await defined(thing, "openrouter/auto"), undefined);
		assert.equal(((await defined(thing, FREE)) as { id: string }).id, FREE);
	});

	it("answer with that provider's key, also a later one", async () => {
		const source = await openRouter();
		const thing = await view(source);
		await turn(thing, FREE);
		const attempt = await signedIn("openrouter", NEXT_KEY);
		await holding("openrouter", source, owner, (ref, ctx) =>
			ref.signInAgain!({ attempt }, ctx),
		);
		await turn(thing, FREE);
		assert.deepEqual(
			stub.chats.map(({ url, key, body }) => [url, key, body.model]),
			[GOOD_KEY, NEXT_KEY].map((key) => [
				"https://openrouter.ai/api/v1/chat/completions",
				key,
				FREE,
			]),
		);
	});

	// The view would otherwise hand its key to those the provider's owner
	// keeps out.
	it("need access to that provider itself", async () => {
		const source = await openRouter();
		await assert.rejects(view(source, outsider), /no access/);
		await assert.rejects(view(await make("llm7")), /no access/);
		const thing = await view(source);
		await t.host.root(
			async (ctx) =>
				withTicks(
					await ctx.get(Workspace, { workspace: place }),
					"share",
				)!.setRole(
					{ thing: source, party: { kind: "agent", session }, role: "none" },
					ctx,
				),
			context,
			{ principal: owner },
		);
		await assert.rejects(
			holdView(thing, agent(), (ref, ctx) => ref.authorize!({}, ctx)),
			/no access/,
		);
	});

	it("are gone once that provider is removed", async () => {
		const source = await openRouter();
		const thing = await view(source);
		assert.ok((await listed(thing)).length > 0);
		await asServer(async (ctx) =>
			(await ctx.get(Things, {})).remove({ thing: source }, ctx),
		);
		await delay(200);
		assert.deepEqual(await listed(thing), []);
		t = await t.restart(context);
		assert.deepEqual(await listed(thing), []);
	});
});

describe("OpenCode's free lane", () => {
	/** The relay child that forwarded each request; undefined: none did. */
	const relays = () => stub.chats.map(({ headers }) => headers["x-relay"]);

	before(() => {
		process.env.PI_FREE_OPENCODE_BUN = fileURLToPath(
			new URL("./bun.mjs", import.meta.url),
		);
	});

	it("lists what is free of what it can serve, as pi-ai describes it", async () => {
		const thing = await make("opencode-free");
		assert.deepEqual(await modelsOf("opencode-free", thing), [
			"big-pickle",
			"claude-next-free",
		]);
		const known = (await definition("opencode-free", thing, "big-pickle")) as {
			name: string;
		};
		assert.equal(known.name, "Big Pickle");
	});

	// OpenCode answers anything else with 429 FreeUsageLimitError: another
	// client's headers, an account's key, or a missing tool name.
	it("gets requests as its own client sends them, over one relay", async () => {
		const thing = await make("opencode-free");
		await turn(thing, "big-pickle");
		await turn(await make("opencode-free"), "claude-next-free");
		const [chat, anthropic] = stub.chats;
		assert.equal(
			chat!.url,
			"https://opencode.ai/inference/v1/chat/completions",
		);
		assert.equal(anthropic!.url, "https://opencode.ai/inference/v1/messages");
		for (const { key, headers, body } of stub.chats) {
			assert.equal(key, "public");
			assert.match(String(headers["user-agent"]), /^opencode\/latest\//);
			assert.equal(headers["x-opencode-client"], "cli");
			assert.match(String(headers["x-opencode-session"]), /^ses_/);
			assert.match(JSON.stringify(body), /<env>Working directory: \.<\/env>/);
			const tools = (
				body.tools as { name?: string; function?: { name: string } }[]
			).map((tool) => tool.name ?? tool.function!.name);
			for (const name of ["bash", "edit", "glob", "grep", "read"])
				assert.equal(tools.filter((tool) => tool === name).length, 1, name);
			assert.ok(tools.includes("write"), "Pi Roam's own tools stay");
		}
		assert.match(String(relays()[0]), /^\d+$/);
		assert.equal(new Set(relays()).size, 1);
	});

	// Without this the 429 reads as a used-up quota (#654).
	it("says that Bun is missing when that is why it is refused", async () => {
		const thing = await make("opencode-free");
		await turn(thing, "big-pickle");
		process.env.PI_FREE_OPENCODE_BUN = "/nowhere/bun";
		process.kill(Number(relays()[0]));
		await delay(500);
		stub.refusals = Array.from({ length: 4 }, () => ({
			code: "FreeUsageLimitError",
			message: "FreeUsageLimitError: Free usage limit reached.",
		}));
		await turn(thing, "big-pickle", "then restart Pi Roam.");
		assert.equal(relays()[1], undefined);
	});
});

describe("signing in with an account", () => {
	/** Signs in as a person's page does; `during` acts on what it is shown. */
	async function signIn(
		id: string,
		during: (url: string) => Promise<unknown> = async () => undefined,
	): Promise<AttemptId> {
		return asServer(async (ctx) => {
			const signIns = await ctx.get(CredentialSignIns, {
				person: owner.person,
			});
			const attempt = await signIns.start(
				{ flow: flowOf(kindOf(id)), method: "oauth" },
				ctx,
			);
			const working = await until(
				signIns.attempt,
				(now) =>
					now?.attempt === attempt &&
					now.notices.some(({ type }) => type === "auth_url"),
				within("the sign-in page", ctx),
			);
			const notice = working!.notices.find(({ type }) => type === "auth_url");
			await during((notice as { url: string }).url);
			const ended = await until(
				signIns.attempt,
				(now) => now?.attempt === attempt && now.status !== "working",
				within("the sign-in", ctx),
			);
			assert.equal(ended!.status, "done", JSON.stringify(ended));
			return attempt;
		});
	}

	it("works with Kilo's device code", async () => {
		const thing = await makeFrom("kilo", await signIn("kilo"));
		assert.equal(await keyOf("kilo", thing), "kilo-account");
	});

	it("works with Cline's page, which answers on this machine", async () => {
		const attempt = await signIn("cline", (url) => fetch(`${url}?code=abc`));
		const thing = await makeFrom("cline", attempt);
		assert.equal(await keyOf("cline", thing), "workos:cline-abc");
	});

	const expired = {
		type: "oauth",
		access: "cline-old",
		refresh: "cline-old-refresh",
		expires: 1,
	} as const;
	const statusOf = (thing: ThingId) =>
		holding("cline", thing, owner, async (ref) => ref.info!.value.status);

	// A second refresh would send a refresh token the first one used up.
	it("refreshes an expired one once, however many requests ask", async () => {
		const thing = await makeFrom("cline", await finished("cline", expired));
		const keys = await Promise.all([1, 2, 3].map(() => keyOf("cline", thing)));
		assert.deepEqual(new Set(keys), new Set(["workos:cline-fresh-1"]));
		t = await t.restart(context);
		assert.equal(await keyOf("cline", thing), "workos:cline-fresh-1");
		assert.equal(stub.refreshes, 1);
	});

	it("asks for a new sign-in once a refresh is refused", async () => {
		const thing = await makeFrom("cline", await finished("cline", expired));
		stub.refuseRefresh = true;
		await assert.rejects(keyOf("cline", thing), /needs a sign-in again/);
		assert.equal(await statusOf(thing), "signInAgain");
		const attempt = await signedIn("cline", NEXT_KEY);
		await holding("cline", thing, owner, (ref, ctx) =>
			ref.signInAgain!({ attempt }, ctx),
		);
		assert.equal(await statusOf(thing), "signedIn");
		assert.equal(await keyOf("cline", thing), NEXT_KEY);
	});
});
