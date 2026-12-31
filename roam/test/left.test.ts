/**
 * What is left of a provider's free use, on the real page: in the provider's
 * settings and under a session's chat box. That an answer's headers become the
 * figure is `providers.test.ts`'s. Needs a Chromium: Pi Roam's test kit skips
 * without `PI_ROAM_BROWSER_TESTS=1` (and `CHROMIUM_BIN`).
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type Ctx,
	idOf,
	type PiRoamPrincipal,
	sessionOf,
	type ThingId,
	ThingsList,
	until,
	withTicks,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
	makeThing,
	makeWorkspace,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import {
	AgentKind,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { PROVIDER_KINDS } from "../contract.ts";
import type { Figure } from "../usage.ts";
import { GOOD_KEY, NEXT_KEY, startStub, stopStub, stub } from "./stub.ts";

const PLUGIN = fileURLToPath(new URL("../../", import.meta.url));
const kindOf = (id: string) =>
	PROVIDER_KINDS.find(({ provider }) => provider.providerId === id)!.Kind;

const LEFT = '[data-pi-free="left"]';
const LIMITS = '[data-pi-free="limits"]';
const USED = '[data-pi-free="used"]';
const COMPOSER = '[data-pi-free="composer-left"]';
const text = (selector: string) =>
	`(document.querySelector(${JSON.stringify(selector)})?.textContent ?? "")`;

const month = (remaining: number): Figure => ({
	remaining,
	limit: 10,
	unit: "usd",
	window: "month",
});

describe("what is left, on the page", { skip: BROWSER_SKIP }, () => {
	let page: OpenedPage;
	let place: WorkspaceId;

	const asServer = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
		page.server.host.root(fn, context);
	const as = <T>(
		principal: PiRoamPrincipal,
		fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	) => page.server.host.root(fn, context, { principal });
	const agent = () => ({ kind: "worker", session: sessionOf(place) }) as const;
	const attempt = (id: string, key: string) =>
		asServer(async (ctx) =>
			(await ctx.get(CredentialSignIns, { person: page.as.person })).hold(
				{ flow: flowOf(kindOf(id)), credential: { type: "api_key", key } },
				ctx,
			),
		);
	const make = async (id: string, name: string): Promise<ThingId> => {
		const input = { attempt: await attempt(id, GOOD_KEY) };
		return asServer(async (ctx) => {
			const by = { kind: "person", person: page.as.person } as const;
			const things = await ctx.get(Things, {});
			const at = { workspace: place, name, input, by };
			return (await makeThing(things, kindOf(id), at, ctx)).thing;
		});
	};
	const hold = (ctx: Ctx<PiRoamPrincipal>, id: string, thing: ThingId) =>
		ctx.get(kindOf(id).contract, { workspace: place, thing });
	/** Reports `figures` as the session's worker does after an answer. */
	const report = (id: string, thing: ThingId, ...figures: Figure[]) =>
		as(agent(), async (ctx) => {
			const ref = await hold(ctx, id, thing);
			const { env } = await ref.authorize!({}, ctx);
			const ticket = env!.PI_FREE_USAGE_TICKET!;
			await ref.report!({ ticket, model: "m", figures }, ctx);
		});
	/** Reports `times` answers of the free model at `index`; gives its id. */
	const answered = (id: string, thing: ThingId, times: number, index = 0) =>
		as(agent(), async (ctx) => {
			const ref = await hold(ctx, id, thing);
			const { env } = await ref.authorize!({}, ctx);
			const ticket = env!.PI_FREE_USAGE_TICKET!;
			const models = await until(
				ref.models!,
				({ rows }) => rows.length > index,
				within("its models", ctx),
			);
			const model = models.rows[index]!.model as string;
			for (let sent = 0; sent < times; sent += 1)
				await ref.report!({ ticket, model }, ctx);
			return model;
		});
	/** Has the session use `thing`, with its first model or `wanted`. */
	const choose = (id: string, thing: ThingId, wanted?: string) =>
		as(page.as, async (ctx) => {
			const kinds = await page.server.host.registry(ModelDefinitions, ctx);
			assert.ok(kinds.value.has(kindOf(id).name));
			const held = await hold(ctx, id, thing);
			await held.setView!({ view: "all" }, ctx);
			const models = await until(
				held.models!,
				({ rows }) => rows.length > 0,
				within("its models", ctx),
			);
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
			const agentRef = await ctx.get(AgentKind.contract, {
				workspace: place,
				thing: idOf(AgentKind, rows[0]!)!,
			});
			const conversation = (await until(
				agentRef.main,
				(key) => key !== null,
				within("the main conversation", ctx),
			))!;
			const model = {
				provider: thing as ProviderId,
				model: (wanted ?? models.rows[0]!.model) as ModelId,
				thinking: "off",
			} as const;
			await withTicks(agentRef, "configure")!.setModel(
				{ conversation, model },
				ctx,
			);
		});
	const settings = (thing: ThingId) =>
		page.open(`/at/w/${place}/t/${thing}/settings`);
	const chat = () => page.open(`/at/w/${place}`);
	/** Pictures for a person to look at, where one asked for them. */
	const shots = async (name: string) => {
		const folder = process.env.PI_ROAM_SHOTS;
		if (folder === undefined) return;
		const { browser } = page;
		for (const [size, viewport] of [
			["phone", PHONE],
			["desktop", DESKTOP],
		] as const) {
			await browser.size(viewport);
			await browser.evaluate("new Promise((done) => setTimeout(done, 700))");
			await browser.screenshot(join(folder, `${name}-${size}.png`));
		}
	};
	/** How a meter reads: neutral, warning or negative; none: no meter. */
	const meter = (selector: string) =>
		page.browser.evaluate<string | null>(
			`document.querySelector('${selector} [data-semantic]')?.dataset.semantic ?? null`,
		);
	const shows = (selector: string, words: string) =>
		page.browser.wait(`${text(selector)}.includes(${JSON.stringify(words)})`);
	const gone = (selector: string) =>
		page.browser.wait(`document.querySelector('${selector}') === null`);

	before(async () => {
		await startStub();
		page = await openPage(
			{ plugins: [PLUGIN], as: owner, viewport: DESKTOP },
			context,
		);
		place = await asServer(async (ctx) => {
			const things = await ctx.get(Things, {});
			const by = { kind: "person", person: page.as.person } as const;
			const workspace = await things.pi({}, ctx);
			const at = { workspace, name: "Test", input: {}, by };
			return (await makeWorkspace(things, SessionWorkspace, at, ctx)).workspace;
		});
	});
	beforeEach(() => stub.reset());
	after(async () => {
		await page?.close(context);
		stopStub();
	});

	it("is a meter in the provider's settings, beside its known limits", async () => {
		const thing = await make("amd-tokenlab", "AMD");
		await settings(thing);
		const { browser } = page;
		await shows(LIMITS, "20 requests a minute");
		assert.equal(await browser.evaluate(text(LEFT)), "");
		await report("amd-tokenlab", thing, month(2.5));
		await shows(LEFT, "$2.50 of $10.00 left this month");
		assert.match(await browser.evaluate(text(LEFT)), /reported at \d/);
		assert.equal(await meter(LEFT), "warning");
		await shots("settings");
	});

	// "20 to 60" alone reads as if it differed by model, and a budget without
	// its owner or reset says little.
	it("are stated with what they depend on and when they start over", async () => {
		await settings(await make("requesty", "Requesty"));
		await shows(
			LIMITS,
			"20 to 60 requests a minute · 200 to 1,000 requests a day · shared by the organization across free models; the higher limits are for paying organizations · starts over every day",
		);
	});

	// ZenMux answers at a balance of zero; Routeway's pages contradict each
	// other, which is no range.
	it("claim neither a balance nor a range the provider does not", async () => {
		await settings(await make("zenmux", "ZenMux"));
		await shows(LIMITS, "the balance must not be negative");
		assert.doesNotMatch(await page.browser.evaluate(text(LIMITS)), /needs a/);
		await settings(await make("routeway", "Routeway"));
		await shows(LIMITS, "its pages say both 5 and 20 requests a minute");
		assert.doesNotMatch(await page.browser.evaluate(text(LIMITS)), /5 to 20/);
	});

	// A balance has no limit: a meter would be full or empty at random.
	it("is an amount and no meter for a balance", async () => {
		const thing = await make("venice", "Venice");
		await settings(thing);
		await shows(LIMITS, "needs a balance");
		const balance = { limit: null, window: null };
		await report(
			"venice",
			thing,
			{ ...balance, remaining: 4.2061, unit: "usd" },
			{ ...balance, remaining: 12.5, unit: "diem" },
		);
		await shows(LEFT, "$4.21 + 12.50 DIEM balance");
		assert.equal(await meter(LEFT), null);
	});

	it("is under the chat box for the provider in use, and only there", async () => {
		const amd = await make("amd-tokenlab", "AMD");
		const agnes = await make("agnes", "Agnes");
		await choose("amd-tokenlab", amd);
		await report("agnes", agnes, month(3));
		await chat();
		const { browser } = page;
		await browser.wait(
			`document.querySelector("[data-composer-field]") !== null`,
		);
		await browser.settled("body");
		assert.equal(
			await browser.evaluate(text(COMPOSER)),
			"",
			"nothing reported",
		);
		for (const [remaining, semantic] of [
			[9, "neutral"],
			[2.5, "warning"],
			[1, "negative"],
		] as const) {
			await report("amd-tokenlab", amd, month(remaining));
			await shows(
				COMPOSER,
				`$${remaining.toFixed(2)} of $10.00 left this month`,
			);
			assert.match(await browser.evaluate(text(COMPOSER)), /^AMD/);
			assert.equal(await meter(COMPOSER), semantic);
			if (semantic === "neutral") await shots("composer");
		}
		await shots("composer-low");
		await choose("agnes", agnes);
		await shows(COMPOSER, "$3.00 of $10.00");
		// The new key's account has reported nothing yet.
		const input = { attempt: await attempt("agnes", NEXT_KEY) };
		await as(page.as, async (ctx) =>
			(await hold(ctx, "agnes", agnes)).signInAgain!(input, ctx),
		);
		await gone(COMPOSER);
	});

	it("is pi-free's own count where the provider reports nothing", async () => {
		const thing = await make("orcarouter", "OrcaRouter");
		await settings(thing);
		const { browser } = page;
		await shows(LIMITS, "50 requests a day");
		assert.equal(await browser.evaluate(text(USED)), "", "nothing counted");
		const model = await answered("orcarouter", thing, 40);
		const words = "about 40 of 50 free requests used today";
		await shows(USED, words);
		await shows(USED, "counted by pi-free");
		assert.equal(await meter(USED), "warning");
		await shots("counted");
		// A minute's figure does not say how much of the day is used.
		const minute = { limit: 10, unit: "requests", window: null } as const;
		await report("orcarouter", thing, { ...minute, remaining: 9 });
		await shows(LEFT, "9 of 10 requests left");
		await shows(USED, words);
		await shots("counted-both");
		await choose("orcarouter", thing, model);
		await chat();
		await shows(COMPOSER, words);
		assert.doesNotMatch(await browser.evaluate(text(COMPOSER)), /9 of 10/);
		await shots("composer-counted");
		// The provider's own figure for a day or longer is the better one.
		await report("orcarouter", thing, month(9));
		await shows(COMPOSER, "$9.00 of $10.00 left this month");
		assert.doesNotMatch(await browser.evaluate(text(COMPOSER)), /about/);
	});

	// "Of 1,000" would promise 800 requests a non-paying account has not.
	it("counts against the lower limit, over 24 hours, for Requesty", async () => {
		const thing = await make("requesty", "Requesty");
		await answered("requesty", thing, 1);
		await settings(thing);
		await shows(
			USED,
			"about 1 of at least 200 free requests used in the last 24 hours",
		);
	});

	// Another model's count says nothing about the one being used.
	it("is the conversation's model's where each has its own limit", async () => {
		const thing = await make("fastrouter", "FastRouter");
		const one = await answered("fastrouter", thing, 1, 0);
		const two = await answered("fastrouter", thing, 3, 1);
		await settings(thing);
		await shows(USED, `about 3 of 10 free requests used today (${two})`);
		await choose("fastrouter", thing, one);
		await chat();
		await shows(COMPOSER, `about 1 of 10 free requests used today (${one})`);
		// Squeezed by words of two lines, the meter ran under the first of them.
		await page.browser.size(PHONE);
		const [lines, gap] = await page.browser.evaluate<[number, number]>(`(() => {
			const row = document.querySelector('${COMPOSER}');
			const words = document.createRange();
			words.selectNodeContents(row.lastChild);
			const track = row.querySelector("[data-semantic] > span");
			return [
				words.getClientRects().length,
				words.getBoundingClientRect().left - track.getBoundingClientRect().right,
			];
		})()`);
		await shots("composer-model");
		await page.browser.size(DESKTOP);
		assert.ok(lines > 1, "the words wrap");
		assert.ok(gap > 0, `the meter ends ${gap} px before the words`);
	});
});
