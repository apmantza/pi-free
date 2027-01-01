/**
 * The plugin on Pi Roam's own test server: every built-in plugin, this one
 * built as an install builds it, and `stub.ts` for the providers' servers.
 * Run with `npm run test:roam` (Node 26, Pi Roam installed).
 */

import assert from "node:assert/strict";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it, mock } from "node:test";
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
import { PROVIDERS, startOf } from "../data.ts";
import type { Figure } from "../usage.ts";
import {
	ANSWER,
	GOOD_KEY,
	NEXT_KEY,
	startStub,
	stopStub,
	stub,
} from "./stub.ts";

/** What was stored of an OrcaRouter provider before there was a count. */
const STORED: ReturnType<typeof startOf> = JSON.parse(
	readFileSync(
		new URL(
			"../../tests/fixtures/roam-stored-provider-2026-12-31.json",
			import.meta.url,
		),
		"utf8",
	),
);
const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
/**
 * A copy of what is published, which a test edits and applies. Pi Roam finds
 * the plugin through its `package.json`.
 */
let copy: string;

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
	const artifacts = join(REPOSITORY, ".smoke-artifacts");
	mkdirSync(artifacts, { recursive: true });
	copy = mkdtempSync(join(artifacts, "roam-plugin-"));
	for (const part of ["package.json", "dist", "roam"])
		cpSync(join(REPOSITORY, part), join(copy, part), { recursive: true });
	t = await testServer(
		{ plugins: [copy], modelCatalogOrigin: "https://pi.dev" },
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
	rmSync(copy, { recursive: true, force: true });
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

// Pi Roam takes the key out of its own providers' errors only; a plugin's are
// kept in the conversation as the provider wrote them.
describe("a key a provider's error repeats", () => {
	const QUOTA = "insufficient_quota";
	const failing = async (
		id: string,
		thing: ThingId,
		key: string,
		model: string,
	) => {
		stub.chats = [];
		stub.refusals = [{ code: QUOTA, message: `Refused ${key}, sorry.` }];
		const refused = await turn(thing, model, ", sorry.");
		assert.equal(stub.chats[0]!.key, keyOfChat(id, key));
		stub.breakOff = `Broke off at ${key}, sorry.`;
		const broken = await turn(thing, model, ", sorry.");
		stub.breakOff = undefined;
		for (const said of [refused, broken]) {
			assert.ok(!said.includes(key), said);
			assert.match(said, /\[redacted\], sorry\./);
		}
	};
	const keyOfChat = (id: string, key: string) =>
		id === "cline" ? `workos:${key}` : key;

	it("is not shown for an API key", async () => {
		const thing = await make("agnes", GOOD_KEY);
		await failing("agnes", thing, GOOD_KEY, "agnes-3.0-flash");
	});

	// TokenRouter's answers were rewritten already, on another path.
	it("is not shown where answers are cleaned up too", async () => {
		const thing = await make("tokenrouter", GOOD_KEY);
		await failing("tokenrouter", thing, GOOD_KEY, "minimax/minimax-m3:free");
	});

	it("is not shown for an account's token, with or without its prefix", async () => {
		const kilo = await make("kilo", "kilo-account");
		const [model] = await modelsOf("kilo", kilo);
		await failing("kilo", kilo, "kilo-account", model!);
		const cline = await makeFrom(
			"cline",
			await finished("cline", {
				type: "oauth",
				access: "cline-secret-token",
				refresh: "cline-refresh",
				expires: Date.now() + 3_600_000,
			}),
		);
		const [free] = await modelsOf("cline", cline);
		await failing("cline", cline, "cline-secret-token", free!);
	});

	// `Headers` quotes a value it cannot carry.
	it("is not shown when it cannot be sent at all", async () => {
		await assert.rejects(
			make("agnes", "topsecret\nmorsel"),
			(error: Error & { data?: unknown }) => {
				const shown = `${error.message} ${JSON.stringify(error)}`;
				assert.doesNotMatch(shown, /topsecret|morsel/);
				return true;
			},
		);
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
		const thing = await make("agnes", GOOD_KEY);
		await holding("agnes", thing, reader, async (ref) => {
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

/** Edits the plugin and applies that: its code is loaded anew. */
async function edit(
	file: string,
	change: (code: string) => string,
): Promise<void> {
	const path = join(copy, file);
	writeFileSync(path, change(readFileSync(path, "utf8")));
	await until(
		t.plugins,
		({ dirty }) => dirty.length > 0,
		within("the edit to be seen", context),
	);
	await t.apply(context);
}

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

// LLM7 was removed; whoever had added it keeps the stored provider. Agnes
// stands in for it: a plugin without its entries is what an update brings.
describe("a provider pi-free no longer has", () => {
	it("fails the turn that uses it, and leaves the others alone", async () => {
		const removed = await make("agnes", GOOD_KEY);
		const other = await make("kilo", GOOD_KEY);
		const table = "dist/providers/provider-table.js";
		const list = join(copy, "dist/providers/definitions.js");
		const code = readFileSync(join(copy, table), "utf8");
		const listCode = readFileSync(list, "utf8");
		try {
			await turn(
				removed,
				"agnes-3.0-flash",
				"/agnes-3.0-flash is not available",
				async (main, ctx) => {
					await until(
						withTicks(main, "read")!.view,
						(view) => JSON.stringify(view).includes(ANSWER),
						within("the answer before the update", ctx),
					);
					writeFileSync(list, listCode.replace(/^ *agnesDefinition,\n/m, ""));
					await edit(table, () =>
						code.replace(/^ {4}agnes: \{.*?^ {4}\},\n/ms, ""),
					);
					await withTicks(main, "send")!.submit(
						{
							parts: ["Hello agnes-3.0-flash"],
							whenBusy: "steer",
							requestId: uuidv7(),
						},
						ctx,
					);
				},
			);
			assert.match(await turn(other, "kilo-auto/free"), /Hi from the stub/);
		} finally {
			writeFileSync(list, listCode);
			await edit(table, () => code);
		}
		// It works again should an update bring it back.
		assert.deepEqual(await modelsOf("agnes", removed), ["agnes-3.0-flash"]);
	});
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

	// The request sent after the wait used the key, the access and the model
	// list from before it.
	it("is followed by a request with the key of then", async () => {
		const thing = await make("infron", GOOD_KEY);
		stub.refusals = [limit(4)];
		await turn(
			thing,
			(await modelsOf("infron", thing))[0]!,
			ANSWER,
			async () => {
				while (stub.chats.length === 0) await delay(20);
				const attempt = await signedIn("infron", NEXT_KEY);
				await holding("infron", thing, owner, (ref, ctx) =>
					ref.signInAgain!({ attempt }, ctx),
				);
			},
		);
		assert.deepEqual(
			stub.chats.map(({ key }) => key),
			[GOOD_KEY, NEXT_KEY],
		);
	});

	it("is followed by none for a paid model switched off meanwhile", async () => {
		const thing = await make("infron", GOOD_KEY);
		const setView = (view: "all" | "free") =>
			holding("infron", thing, owner, (ref, ctx) =>
				ref.setView!({ view }, ctx),
			);
		const free = await modelsOf("infron", thing);
		await setView("all");
		const paid = (await modelsOf("infron", thing)).find(
			(model) => !free.includes(model),
		)!;
		stub.refusals = [limit(3)];
		await turn(thing, paid, "", async () => {
			while (stub.chats.length === 0) await delay(20);
			await setView("free");
			await delay(8000);
		});
		assert.equal(stub.chats.length, 1);
	});

	// The limit is per minute; a wait for days shows nothing and looks hung.
	it("is not waited out beyond two minutes", async () => {
		const thing = await make("infron", GOOD_KEY);
		stub.refusals = [limit(121)];
		await turn(thing, (await modelsOf("infron", thing))[0]!);
		assert.equal(stub.chats.length, 2);
		assert.ok(waits()[0]! < 20_000, `waited ${waits()[0]} ms`);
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

	it("keep that provider's key out of an error that repeats it", async () => {
		const thing = await view(await openRouter());
		stub.refusals = [
			{ code: "insufficient_quota", message: `Refused ${GOOD_KEY}, sorry.` },
		];
		const said = await turn(thing, FREE, ", sorry.");
		assert.match(said, /\[redacted\], sorry\./);
		assert.ok(!said.includes(GOOD_KEY), said);
	});

	// The view would otherwise hand its key to those the provider's owner
	// keeps out.
	const setRole = (
		thing: ThingId,
		party:
			| { kind: "agent"; session: typeof session }
			| Pick<PagePerson, "kind" | "person">,
		role: "none",
	) =>
		t.host.root(
			async (ctx) =>
				withTicks(
					await ctx.get(Workspace, { workspace: place }),
					"share",
				)!.setRole({ thing, party, role }, ctx),
			context,
			{ principal: owner },
		);

	it("need access to that provider itself", async () => {
		const source = await openRouter();
		await assert.rejects(view(source, outsider), /no access/);
		await assert.rejects(view(await make("agnes", GOOD_KEY)), /no access/);
		// In the workspace, with a role that takes the provider away.
		const kept = await person(
			t,
			{ name: "Kept out", in: [place], role: "editor" },
			context,
		);
		await setRole(source, { kind: "person", person: kept.person }, "none");
		await assert.rejects(view(source, kept), /no access/);
		const thing = await view(source);
		await setRole(source, { kind: "agent", session }, "none");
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

	const port = (thing: ThingId) =>
		holding(
			"opencode-free",
			thing,
			{ kind: "worker", session },
			async (ref, ctx) =>
				(await ref.authorize!({}, ctx)).env?.PI_FREE_RELAY_PORT,
		);
	const ask = async (to: string | undefined, signal?: AbortSignal) =>
		fetch(`http://127.0.0.1:${to}/inference/v1/chat/completions`, {
			method: "POST",
			body: "{}",
			signal,
		});
	const answers = (to: string | undefined) =>
		ask(to, AbortSignal.timeout(2000)).then(
			() => true,
			() => false,
		);
	const gone = async (to: string | undefined) => {
		for (let tries = 0; tries < 50; tries += 1) {
			if (!(await answers(to))) return true;
			await delay(100);
		}
		return false;
	};
	// A comment would build to the same code, which is kept.
	const reload = () =>
		edit("roam/server.ts", (code) =>
			code.replace("a person signs in", "$& now"),
		);

	// Every edit and apply left one more Bun process behind.
	it("stops its relay with the plugin, once its last answer ended", async () => {
		const thing = await make("opencode-free");
		const first = await port(thing);
		const { promise, resolve } = Promise.withResolvers<void>();
		stub.hold = promise;
		const live = await ask(first);
		await reload();
		const second = await port(thing);
		assert.notEqual(second, first);
		stub.hold = undefined;
		assert.ok(await answers(first), "an answer still runs");
		resolve();
		assert.match(await live.text(), /\[DONE\]/);
		assert.ok(await gone(first), "the relay ended");
		await reload();
		assert.ok(await gone(second), "the next one ended too");
	});

	// A server runs for weeks: Bun installed meanwhile was not looked for.
	it("tries again after a start that failed", async () => {
		const bun = process.env.PI_FREE_OPENCODE_BUN;
		const thing = await make("opencode-free");
		process.kill(Number((await ask(await port(thing))).headers.get("x-relay")));
		await delay(500);
		process.env.PI_FREE_OPENCODE_BUN = "/nowhere/bun";
		assert.equal(await port(thing), undefined);
		process.env.PI_FREE_OPENCODE_BUN = bun;
		assert.match(String(await port(thing)), /^\d+$/);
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

describe("what is left of a provider's free use", () => {
	// Header shapes the providers were seen to send, with an account's id,
	// which must go no further than the worker.
	const AMD = {
		"x-ratelimit-limit-user-budget-usd": "10.000000",
		"x-ratelimit-remaining-user-budget-usd": "2.500000",
		"x-ratelimit-limit-user-rpm": "20",
		"x-ratelimit-remaining-user-rpm": "19",
		"x-account-id": "acct-secret",
	};
	const month = (remaining: number) => ({
		remaining,
		limit: 10,
		unit: "usd" as const,
		window: "month" as const,
	});
	const agent = () => ({ kind: "worker", session }) as const;
	const authorized = (id: string, thing: ThingId) =>
		holding(id, thing, agent(), async (ref, ctx) => {
			const { env } = await ref.authorize!({}, ctx);
			return env!.PI_FREE_USAGE_TICKET!;
		});
	const report = (thing: ThingId, ticket: string, remaining: number) =>
		holding("agnes", thing, agent(), (ref, ctx) =>
			ref.report!({ ticket, model: "m", figures: [month(remaining)] }, ctx),
		);
	/** What a page of `by` reads, once `ready`. */
	const left = (
		id: string,
		thing: ThingId,
		ready: (value: unknown) => boolean = () => true,
		by: PagePerson = owner,
	) =>
		holding(id, thing, by, (ref, ctx) =>
			until(ref.left!, ready, within("the figure", ctx)),
		);
	const reported = (value: unknown) => value !== null;
	/** Has `id` answer one request with `headers`. */
	const answered = async (
		id: string,
		headers: Record<string, string>,
		answer?: string,
	): Promise<ThingId> => {
		const thing = await make(id, GOOD_KEY);
		stub.headers = headers;
		await holding(id, thing, owner, (ref, ctx) =>
			ref.setView!({ view: "all" }, ctx),
		);
		const [model] = await modelsOf(id, thing);
		await turn(thing, model!, answer);
		return thing;
	};

	it("is what its last answer said, with the time, for every reader", async () => {
		const asked = Date.now();
		const thing = await answered("amd-tokenlab", AMD);
		const now = await left("amd-tokenlab", thing, reported);
		assert.deepEqual(now!.figures, [month(2.5)]);
		assert.ok(now!.at >= asked && now!.at <= Date.now());
		assert.doesNotMatch(JSON.stringify(now), /acct-secret/);
		assert.deepEqual(
			await left("amd-tokenlab", thing, reported, reader),
			now,
			"the same for another person",
		);
	});

	// A refusal is when the figure matters most.
	it("is read from a refusal too", async () => {
		stub.refusals = [{ code: "insufficient_quota", message: "Used up." }];
		const thing = await answered(
			"sambanova",
			{
				"x-ratelimit-limit-requests-day": "400",
				"x-ratelimit-remaining-requests-day": "0",
			},
			"Used up.",
		);
		const now = await left("sambanova", thing, reported);
		assert.equal(now!.figures[0]!.remaining, 0);
	});

	it("is an amount without a limit for Venice's balance", async () => {
		const thing = await answered("venice", {
			"x-ratelimit-limit-requests": "500",
			"x-ratelimit-remaining-requests": "499",
			"X-Venice-Balance-USD": "4.2061",
		});
		const now = await left("venice", thing, reported);
		assert.deepEqual(now!.figures, [
			{ remaining: 4.2061, limit: null, unit: "usd", window: null },
		]);
	});

	// The meter would show what the person's last account had left.
	it("goes with the key it was reported for", async () => {
		const thing = await make("agnes", GOOD_KEY);
		const old = await authorized("agnes", thing);
		await report(thing, old, 9);
		assert.deepEqual((await left("agnes", thing))!.figures, [month(9)]);
		const attempt = await signedIn("agnes", NEXT_KEY);
		await holding("agnes", thing, owner, (ref, ctx) =>
			ref.signInAgain!({ attempt }, ctx),
		);
		assert.equal(await left("agnes", thing), null);
		const next = await authorized("agnes", thing);
		assert.notEqual(next, old);
		// An answer to the old key that ends only now.
		await report(thing, old, 8);
		assert.equal(await left("agnes", thing), null);
		await report(thing, next, 7);
		assert.deepEqual((await left("agnes", thing))!.figures, [month(7)]);
	});

	// Leaving the chat for the settings lost it: with no page and no request
	// left, the object that kept it was gone at once.
	it("stays while nobody looks", async () => {
		const thing = await answered("amd-tokenlab", AMD);
		await left("amd-tokenlab", thing, reported);
		await delay(500);
		assert.notEqual(await left("amd-tokenlab", thing), null);
	});

	// "3 of 60 left" is wrong a minute later, and right again only by chance.
	it("goes after a minute when it is for no longer window", async () => {
		// Waits of about a minute take a second, and move the clock on.
		const { setTimeout: timer } = globalThis;
		const now = Date.now.bind(Date);
		let passed = 0;
		const clock = mock.method(Date, "now", () => now() + passed);
		const quick = mock.method(globalThis, "setTimeout", ((
			run: () => void,
			ms = 0,
		) =>
			ms > 59_000 && ms <= 60_000
				? timer(() => {
						passed += ms;
						run();
					}, 1000)
				: timer(run, ms)) as typeof setTimeout);
		try {
			const thing = await answered("agnes", {
				"x-ratelimit-limit": "60",
				"x-ratelimit-remaining": "3",
			});
			await left("agnes", thing, reported);
			const budget = await answered("amd-tokenlab", AMD);
			await left("amd-tokenlab", budget, reported);
			await holding("agnes", thing, owner, (ref, ctx) =>
				until(
					ref.left!,
					(value) => value === null,
					within("the figure to go", ctx),
				),
			);
			await delay(1500);
			assert.deepEqual((await left("amd-tokenlab", budget))!.figures, [
				month(2.5),
			]);
		} finally {
			quick.mock.restore();
			clock.mock.restore();
		}
	});

	// An agent stored 200,000 figures, and an empty list read "Left balance".
	it("is one or two figures, and stays when a report has others", async () => {
		const thing = await make("agnes", GOOD_KEY);
		const ticket = await authorized("agnes", thing);
		await report(thing, ticket, 9);
		for (const figures of [[], [month(1), month(2), month(3)]]) {
			await assert.rejects(
				holding("agnes", thing, agent(), (ref, ctx) =>
					ref.report!({ ticket, model: "m", figures }, ctx),
				),
				/figures/,
			);
		}
		assert.deepEqual((await left("agnes", thing))!.figures, [month(9)]);
	});

	it("is written by agents that may use the provider, and read by its readers", async () => {
		const thing = await make("agnes", GOOD_KEY);
		await holding("agnes", thing, reader, async (ref) => {
			assert.equal(ref.report, undefined);
			assert.notEqual(ref.left, undefined);
		});
		await assert.rejects(left("agnes", thing, undefined, outsider));
	});
});

describe("the count of a provider's free requests", () => {
	const HOUR = 60 * 60 * 1000;
	const agent = () => ({ kind: "worker", session }) as const;
	const authorized = (id: string, thing: ThingId) =>
		holding(id, thing, agent(), async (ref, ctx) => {
			const { env } = await ref.authorize!({}, ctx);
			return env!.PI_FREE_USAGE_TICKET!;
		});
	/** Reports one answer of `model`, as a session's worker does. */
	const report = async (
		id: string,
		thing: ThingId,
		model: string,
		more: { ticket?: string; figures?: Figure[] } = {},
	) => {
		const ticket = more.ticket ?? (await authorized(id, thing));
		await holding(id, thing, agent(), (ref, ctx) =>
			ref.report!({ ticket, model, ...more }, ctx),
		);
	};
	type Counts = { model: string; used: number }[];
	const used = (
		id: string,
		thing: ThingId,
		ready: (value: Counts) => boolean = () => true,
	) =>
		holding(id, thing, reader, (ref, ctx) =>
			until(ref.used!, ready, within("the count", ctx)),
		);
	/** The count of a limit all models share. */
	const all = (count: number): Counts => [{ model: "", used: count }];
	const FREE = "minimax/minimax-m3:free";

	// Left out, a refused one could promise a request the provider will not give.
	it("has each answer to a free model, refused and repeated ones too", async () => {
		const thing = await make("orcarouter", GOOD_KEY);
		assert.deepEqual(await used("orcarouter", thing), []);
		stub.refusals = [{ code: "rate_limited", message: "Too many requests." }];
		await turn(thing, FREE);
		assert.equal(stub.chats.length, 2, "Pi Roam tried again");
		const two = (now: Counts) => now[0]?.used === 2;
		assert.deepEqual(await used("orcarouter", thing, two), all(2));
		await holding("orcarouter", thing, owner, (ref, ctx) =>
			ref.setView!({ view: "all" }, ctx),
		);
		await turn(thing, "deepseek/deepseek-v4-flash");
		await delay(500);
		assert.deepEqual(await used("orcarouter", thing), all(2), "a paid model");
	});

	it("has every answer when sessions report at once, and outlives a restart", async () => {
		const thing = await make("orcarouter", GOOD_KEY);
		const ticket = await authorized("orcarouter", thing);
		await Promise.all(
			Array.from({ length: 10 }, () =>
				report("orcarouter", thing, FREE, { ticket }),
			),
		);
		assert.deepEqual(await used("orcarouter", thing), all(10));
		t = await t.restart(context);
		assert.deepEqual(await used("orcarouter", thing), all(10));
		await report("orcarouter", thing, FREE);
		assert.deepEqual(await used("orcarouter", thing), all(11));
	});

	// Another account's requests would be set against this one's limit.
	it("starts over with another key", async () => {
		const thing = await make("orcarouter", GOOD_KEY);
		const ticket = await authorized("orcarouter", thing);
		await report("orcarouter", thing, FREE, { ticket });
		const attempt = await signedIn("orcarouter", NEXT_KEY);
		await holding("orcarouter", thing, owner, (ref, ctx) =>
			ref.signInAgain!({ attempt }, ctx),
		);
		assert.deepEqual(await used("orcarouter", thing), []);
		await report("orcarouter", thing, FREE);
		// An answer to the old key that ends only now.
		await report("orcarouter", thing, FREE, { ticket });
		assert.deepEqual(await used("orcarouter", thing), all(1));
	});

	/** Runs `fn` with a clock that it can set. */
	const clocked = async (fn: (to: (time: number) => void) => Promise<void>) => {
		const now = Date.now.bind(Date);
		let passed = 0;
		const clock = mock.method(Date, "now", () => now() + passed);
		try {
			await fn((time) => {
				passed = time - now();
			});
		} finally {
			clock.mock.restore();
		}
	};
	const midnight = () => (Math.floor(Date.now() / (24 * HOUR)) + 1) * 24 * HOUR;

	it("starts over at 00:00 UTC, on an open page too", () =>
		clocked(async (to) => {
			const thing = await make("orcarouter", GOOD_KEY);
			const ticket = await authorized("orcarouter", thing);
			const reset = midnight();
			to(reset - 4000);
			await report("orcarouter", thing, FREE, { ticket });
			assert.deepEqual(await used("orcarouter", thing), all(1));
			await used("orcarouter", thing, (now) => now.length === 0);
			assert.ok(Date.now() >= reset, "not before");
			await report("orcarouter", thing, FREE, { ticket });
			assert.deepEqual(await used("orcarouter", thing), all(1));
		}));

	// Shown as of today, it would promise a new day that may not have begun.
	it("goes back 24 hours, to the full hour, where the reset is not published", () =>
		clocked(async (to) => {
			const thing = await make("requesty", GOOD_KEY);
			const [model] = await modelsOf("requesty", thing);
			const reset = midnight();
			to(reset - HOUR / 2);
			await report("requesty", thing, model!);
			to(reset + HOUR / 2);
			await report("requesty", thing, model!);
			assert.deepEqual(await used("requesty", thing), all(2));
			// The first one's hour is over for a day at `reset` + 24 hours.
			to(reset + 24 * HOUR - 4000);
			t = await t.restart(context);
			assert.deepEqual(await used("requesty", thing), all(2));
			const one = (now: Counts) => now[0]?.used === 1;
			assert.deepEqual(await used("requesty", thing, one), all(1));
			assert.ok(Date.now() >= reset + 24 * HOUR, "not before");
		}));

	it("is one per model where each has its own limit", async () => {
		const thing = await make("fastrouter", GOOD_KEY);
		const [one, two] = await modelsOf("fastrouter", thing);
		for (const model of [one!, two!, two!])
			await report("fastrouter", thing, model);
		assert.deepEqual(await used("fastrouter", thing), [
			{ model: two, used: 2 },
			{ model: one, used: 1 },
		]);
	});

	// A model of a made-up name would be kept, and shown, for a day.
	it("has none without a known daily limit, nor of an unlisted model", async () => {
		const kilo = await make("kilo", GOOD_KEY);
		await report("kilo", kilo, (await modelsOf("kilo", kilo))[0]!);
		assert.deepEqual(await used("kilo", kilo), []);
		const orca = await make("orcarouter", GOOD_KEY);
		await report("orcarouter", orca, "made/up");
		assert.deepEqual(await used("orcarouter", orca), []);
	});

	it("gives way to what the provider said, and counts on meanwhile", async () => {
		const thing = await make("orcarouter", GOOD_KEY);
		await report("orcarouter", thing, FREE);
		const figures: Figure[] = [
			{ remaining: 9, limit: 50, unit: "requests", window: "day" },
		];
		await report("orcarouter", thing, FREE, { figures });
		assert.deepEqual(await used("orcarouter", thing), []);
		// A restart forgets the provider's figure (`usage.ts`).
		t = await t.restart(context);
		assert.deepEqual(await used("orcarouter", thing), all(2));
	});

	// "9 of 10 left" is for a minute: 48 of the day's 50 were used and hidden,
	// and each answer hid them again.
	it("stays beside a figure for less than a day", async () => {
		const thing = await make("orcarouter", GOOD_KEY);
		await report("orcarouter", thing, FREE);
		const figures: Figure[] = [
			{ remaining: 9, limit: 10, unit: "requests", window: null },
		];
		await report("orcarouter", thing, FREE, { figures });
		assert.deepEqual(await used("orcarouter", thing), all(2));
		await holding("orcarouter", thing, reader, async (ref, ctx) => {
			const left = await until(ref.left!, () => true, within("it", ctx));
			assert.deepEqual(left!.figures, figures);
		});
		// A balance is what is left of everything, until it is used up.
		const balance = { remaining: 4, limit: null, unit: "usd", window: null };
		await report("orcarouter", thing, FREE, { figures: [balance as Figure] });
		assert.deepEqual(await used("orcarouter", thing), []);
	});

	// Stored before there was a count: refused, the provider would be lost.
	it("starts for a provider stored before it", async () => {
		const thing = await make("orcarouter", GOOD_KEY);
		const { StoredValue } = PROVIDERS.find(
			(each) => each.definition.providerId === "orcarouter",
		)!;
		const credential = { type: "api_key", key: NEXT_KEY };
		const value = new TextEncoder().encode(JSON.stringify(credential));
		await asServer(async (ctx) => {
			const secrets = await ctx.get(Secrets, {});
			const token = await secrets.put({ thing, value }, ctx);
			await StoredValue.start(
				thing as Parameters<typeof StoredValue.start>[0],
				{ ...STORED, token },
				ctx,
			);
		});
		t = await t.restart(context);
		assert.equal(await keyOf("orcarouter", thing), NEXT_KEY);
		assert.deepEqual(await modelsOf("orcarouter", thing), STORED.listing.free);
		assert.deepEqual(await used("orcarouter", thing), []);
		await report("orcarouter", thing, FREE);
		assert.deepEqual(await used("orcarouter", thing), all(1));
	});
});

describe("the scheduled refresh of a provider's models", () => {
	/** Runs `fn` while waits of about four hours take a second. */
	const hurried = async (fn: () => Promise<void>) => {
		const { setTimeout: timer } = globalThis;
		const now = Date.now.bind(Date);
		const wait = 4 * 60 * 60 * 1000;
		let passed = 0;
		const clock = mock.method(Date, "now", () => now() + passed);
		const quick = mock.method(globalThis, "setTimeout", ((
			run: () => void,
			ms = 0,
			// Node passes some of its own.
			...args: []
		) =>
			ms > wait - 60_000 && ms <= wait
				? timer(() => {
						passed += ms;
						run(...args);
					}, 1000)
				: timer(run, ms, ...args)) as typeof setTimeout);
		try {
			await fn();
		} finally {
			quick.mock.restore();
			clock.mock.restore();
		}
	};
	const refreshed = async (list: () => string[]) => {
		for (let tries = 0; list().length === 0 && tries < 50; tries += 1)
			await delay(100);
		return list().length > 0;
	};
	const remove = async (thing: ThingId) => {
		await asServer(async (ctx) =>
			(await ctx.get(Things, {})).remove({ thing }, ctx),
		);
		// Its value is gone a moment later; a refresh under way ends.
		await delay(500);
	};

	// Its object stays an hour, and logged a failure every 15 minutes.
	it("ends with the provider, without an error", () =>
		hurried(async () => {
			const thing = await make("agnes", GOOD_KEY);
			await modelsOf("agnes", thing);
			stub.asked = [];
			assert.ok(await refreshed(() => stub.asked), "it runs before");
			await remove(thing);
			stub.asked = [];
			const lines = mock.method(console, "error");
			await delay(2500);
			lines.mock.restore();
			const said = lines.mock.calls.map((call) => String(call.arguments[0]));
			assert.deepEqual(
				said.filter((line) => line.includes("not refreshed")),
				[],
			);
			assert.deepEqual(stub.asked, []);
		}));

	// OpenCode Free needs no key, so it was asked again for a removed one; one
	// that is back from a backup is asked again. The answer to a request under
	// way at the removal wrote the models back, and the requests went on.
	it("asks nothing for a removed provider, and again for one put back", () =>
		hurried(async () => {
			// Providers of earlier tests are refreshed too, whenever theirs is due:
			// one of them was counted here in about half the runs.
			const asked = () => stub.listed.filter((each) => each === "opencode.ai");
			const thing = await make("opencode-free");
			const kept = await modelsOf("opencode-free", thing);
			stub.listed = [];
			const answer = Promise.withResolvers<void>();
			stub.held = answer.promise;
			assert.ok(await refreshed(asked), "it runs before");
			await remove(thing);
			answer.resolve();
			stub.held = undefined;
			stub.listed = [];
			await delay(2500);
			assert.deepEqual(asked(), []);
			const { StoredValue } = PROVIDERS.find(
				(each) => each.definition.providerId === "opencode-free",
			)!;
			const listing = {
				catalog: { models: kept.map((id) => ({ id })), checkedAt: 1 },
				free: kept,
			};
			await asServer((ctx) =>
				StoredValue.start(
					thing as Parameters<typeof StoredValue.start>[0],
					startOf({ token: "", listing }),
					ctx,
				),
			);
			assert.ok(await refreshed(asked), "it runs again");
		}));
});

describe("signing in with an account", () => {
	type Notice = { type: string; userCode?: string; url?: string };
	/** A notice the page draws as a step. */
	const isPage = ({ type }: Notice) =>
		type === "auth_url" || type === "device_code";
	/** Signs in as a person's page does; `during` acts on what it is shown. */
	async function signIn(
		id: string,
		during: (notices: readonly Notice[]) => Promise<unknown>,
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
				(now) => now?.attempt === attempt && now.notices.some(isPage),
				within("the sign-in page", ctx),
			);
			await during(working!.notices.filter(isPage));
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
		const attempt = await signIn("kilo", async (notices) => {
			// One step each on the page; `poll-token` is Kilo's secret.
			assert.deepEqual(
				notices.map((each) => each.type === "device_code" && each.userCode),
				["ABCD-1234"],
			);
		});
		const thing = await makeFrom("kilo", attempt);
		assert.equal(await keyOf("kilo", thing), "kilo-account");
	});

	it("works with Cline's page, which answers on this machine", async () => {
		const attempt = await signIn("cline", ([page]) =>
			fetch(`${page!.url}?code=abc`),
		);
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
