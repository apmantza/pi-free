/**
 * /free-usage (#794), through pi-free's real entry, Pi's
 * real command dispatcher and session files written by Pi's own
 * SessionManager. HTTP fails.
 */
import {
	appendFileSync,
	chmodSync,
	mkdirSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import {
	bootPiSession,
	disposePiSession,
	piDir,
} from "./helpers/pi-session.ts";

afterEach(() => {
	vi.useRealTimers();
	return disposePiSession();
});

const HOUR = 60 * 60 * 1000;
const FREE = "openrouter/free";
const PAID = "openrouter/auto";

function reply(options: {
	provider?: string;
	model?: string;
	hoursAgo?: number;
	error?: string;
	text?: string;
}) {
	return {
		role: "assistant" as const,
		content: [{ type: "text" as const, text: options.text ?? "hi" }],
		api: "openai-completions" as const,
		provider: options.provider ?? "openrouter",
		model: options.model ?? FREE,
		usage: {
			input: 1000,
			output: 20,
			cacheRead: 300,
			cacheWrite: 0,
			totalTokens: 1320,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: options.error ? ("error" as const) : ("stop" as const),
		...(options.error ? { errorMessage: options.error } : {}),
		timestamp: Date.now() - (options.hoursAgo ?? 0) * HOUR,
	};
}

async function boot(freeOnly = false) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(null, { status: 503 })),
	);
	return bootPiSession({
		config: { free_only: freeOnly },
		auth: { openrouter: { type: "api_key", key: "k" } },
	});
}

const folder = (project: string) => {
	const dir = resolve(piDir(), "agent", "sessions", project);
	mkdirSync(dir, { recursive: true });
	return dir;
};

function savedSession(project: string, replies: ReturnType<typeof reply>[]) {
	const manager = SessionManager.create(piDir(), folder(project));
	manager.appendMessage({ role: "user", content: "q", timestamp: Date.now() });
	for (const message of replies) manager.appendMessage(message);
	return manager;
}

/** A session file holding exactly these lines. */
function rawSession(file: string, entries: object[]) {
	writeFileSync(file, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
}
const entryOf = (message: object, id = "1") => ({
	type: "message",
	id,
	message,
});

/** `[requests, failed, input, cached, output]` by row name, per section. */
async function report(booted: Awaited<ReturnType<typeof boot>>) {
	booted.notices.length = 0;
	await booted.session.prompt("/free-usage");
	const text = booted.notices.join("\n");
	const sections: Record<string, Record<string, string[]>> = {};
	let current: Record<string, string[]> = {};
	for (const line of text.split("\n")) {
		if (/^(This session|Last )/.test(line)) {
			current = sections[line] = {};
			continue;
		}
		const cells = line.trim().split(/ {2,}/);
		if (cells.length === 6) current[cells[0]!] = cells.slice(1);
	}
	return { text, sections };
}

it("splits use by session, day and month, and by free and paid", async () => {
	const booted = await boot();
	savedSession("--a--", [
		reply({ hoursAgo: 2 }),
		reply({ hoursAgo: 3, model: PAID }),
		reply({ hoursAgo: 48, error: "429 Too Many Requests" }),
		reply({ hoursAgo: 49, error: "terminated" }),
		reply({ hoursAgo: 24 * 31 }),
	]);
	savedSession("--b--", [reply({ hoursAgo: 5, model: "gone/model:free" })]);
	// An unsaved session is in no file, and still counts.
	// A resumed one can hold replies older than the month.
	booted.session.sessionManager.appendMessage(reply({ hoursAgo: 24 * 31 }));
	booted.session.sessionManager.appendMessage(reply({}));

	const { sections } = await report(booted);
	expect(sections).toEqual({
		"This session": {
			openrouter: ["2", "0", "2.0k", "600", "40"],
			[FREE]: ["2", "0", "2.0k", "600", "40"],
		},
		"Last 24 hours": {
			openrouter: ["4", "0", "4.0k", "1.2k", "80"],
			[FREE]: ["2", "0", "2.0k", "600", "40"],
			"(not free)": ["1", "0", "1.0k", "300", "20"],
			"gone/model:free (not listed now)": ["1", "0", "1.0k", "300", "20"],
		},
		"Last 30 days": {
			openrouter: ["6", "2 (1×429)", "6.0k", "1.8k", "120"],
			[FREE]: ["4", "2 (1×429)", "4.0k", "1.2k", "80"],
			"(not free)": ["1", "0", "1.0k", "300", "20"],
			"gone/model:free (not listed now)": ["1", "0", "1.0k", "300", "20"],
		},
	});
});

// A fork copies the conversation into a new file: the copies were never sent.
it("counts a message copied into a forked session once", async () => {
	const booted = await boot();
	const parent = savedSession("--a--", [reply({ hoursAgo: 1 })]);
	const fork = SessionManager.forkFrom(
		parent.getSessionFile()!,
		piDir(),
		folder("--b--"),
	);
	fork.appendMessage(reply({ hoursAgo: 0.5 }));
	const { sections } = await report(booted);
	expect(sections["Last 24 hours"]!.openrouter![0]).toBe("2");
});

// Recurrence (#785): Pi lists some paid plans at $0. They are not ours.
it("leaves out providers pi-free does not register", async () => {
	const booted = await boot();
	savedSession("--a--", [
		reply({ provider: "qwen-token-plan", model: "some-model" }),
		reply({ provider: "kilo", model: "some-model" }),
	]);
	booted.session.sessionManager.appendMessage(
		reply({ provider: "qwen-token-plan", model: "some-model" }),
	);
	const { text, sections } = await report(booted);
	expect(Object.keys(sections["Last 24 hours"]!)).toEqual([
		"kilo",
		"some-model (not listed now)",
	]);
	expect(text).not.toContain("qwen");
});

// readline splits at U+2028, which JSON leaves unescaped: the reply was lost.
it("reads every line of a file, whatever the text or a line cut short", async () => {
	const booted = await boot();
	const saved = savedSession("--a--", [
		reply({ text: "line\u2028separator" }),
		reply({ text: "x".repeat(3 * 1024 * 1024) }),
	]);
	appendFileSync(saved.getSessionFile()!, '{"type":"message","id":"half\n');
	saved.appendMessage(reply({}));
	const { text, sections } = await report(booted);
	expect(sections["Last 24 hours"]!.openrouter![0]).toBe("3");
	expect(text).not.toContain("could not be read");
});

it("says so when a session file cannot be read", async () => {
	const booted = await boot();
	savedSession("--a--", [reply({})]);
	// A folder with a session file's name fails the same way for every user.
	mkdirSync(resolve(folder("--a--"), "broken.jsonl"));
	const { text, sections } = await report(booted);
	expect(sections["Last 24 hours"]!.openrouter![0]).toBe("1");
	expect(text).toContain("1 session file(s) or folder(s) could not be read");
});

// Hundreds of megabytes of old sessions would otherwise be read every time.
it("does not open files untouched for 30 days", async () => {
	const booted = await boot();
	const old = resolve(folder("--a--"), "old.jsonl");
	writeFileSync(
		old,
		`${JSON.stringify({ type: "message", id: "1", message: reply({}) })}\n`,
	);
	const month = new Date(Date.now() - 31 * 24 * HOUR);
	utimesSync(old, month, month);
	const { sections } = await report(booted);
	expect(sections["Last 30 days"]).toEqual({});
});

// Recurrence: with a folder of the user's own, everything saved in Pi's folder
// before (or by other projects) vanished from the totals.
it("reads the folder the user chose and Pi's own, not the ones beside it", async () => {
	const booted = await boot();
	savedSession("--a--", [reply({})]);
	const custom = resolve(piDir(), "sessions", "mine");
	const other = resolve(piDir(), "sessions", "other");
	mkdirSync(custom, { recursive: true });
	mkdirSync(other);
	rawSession(resolve(custom, "x.jsonl"), [entryOf(reply({}), "2")]);
	// It can be any folder, the home folder too: do not walk through it.
	mkdirSync(resolve(custom, "deeper"));
	rawSession(resolve(custom, "deeper", "x.jsonl"), [entryOf(reply({}), "4")]);
	rawSession(resolve(other, "x.jsonl"), [entryOf(reply({}), "3")]);
	vi.spyOn(booted.session.sessionManager, "getSessionDir").mockReturnValue(
		custom,
	);
	const { sections } = await report(booted);
	expect(sections["Last 24 hours"]!.openrouter![0]).toBe("2");
});

// Subagent extensions save their sessions below the project's folder.
it("reads subfolders, and only session files in them", async () => {
	const booted = await boot();
	const nested = resolve(folder("--a--"), "subagents", "one");
	mkdirSync(nested, { recursive: true });
	rawSession(resolve(nested, "x.jsonl"), [entryOf(reply({}))]);
	rawSession(resolve(nested, "x.jsonl.bak"), [entryOf(reply({}), "2")]);
	const { text, sections } = await report(booted);
	expect(sections["Last 24 hours"]!.openrouter![0]).toBe("1");
	expect(text).not.toContain("could not be read");
});

// Oh My Pi keeps its sessions beside Pi's, in the same layout.
it("reads every project of a host with its own agent folder", async () => {
	const booted = await boot();
	savedSession("--a--", [reply({})]);
	const root = resolve(piDir(), "..", ".omp", "agent", "sessions");
	for (const project of ["--b--", "--c--"]) {
		mkdirSync(resolve(root, project), { recursive: true });
		rawSession(resolve(root, project, "x.jsonl"), [
			entryOf(reply({}), project),
		]);
	}
	vi.spyOn(booted.session.sessionManager, "getSessionDir").mockReturnValue(
		resolve(root, "--b--"),
	);
	const { sections } = await report(booted);
	expect(sections["Last 24 hours"]!.openrouter![0]).toBe("3");
});

it("follows PI_CODING_AGENT_DIR to another place", async () => {
	const booted = await boot();
	savedSession("--a--", [reply({})]);
	const moved = resolve(piDir(), "moved");
	mkdirSync(resolve(moved, "sessions", "--b--"), { recursive: true });
	rawSession(resolve(moved, "sessions", "--b--", "x.jsonl"), [
		entryOf(reply({ provider: "kilo" })),
	]);
	vi.stubEnv("PI_CODING_AGENT_DIR", moved);
	const { sections } = await report(booted);
	expect(Object.keys(sections["Last 24 hours"]!)[0]).toBe("kilo");
});

it("finds Pi's folder when it is configured with a leading ~", async () => {
	const booted = await boot();
	savedSession("--a--", [reply({})]);
	vi.stubEnv("PI_CODING_AGENT_DIR", "~/.pi/agent");
	const { sections } = await report(booted);
	expect(sections["Last 24 hours"]!.openrouter![0]).toBe("1");
});

// Recurrence: the free view, on by default, takes paid models out of Pi's
// list, and each then showed as "not listed now".
it("knows a paid OpenRouter model the free view removed", async () => {
	const booted = await boot(true);
	expect(booted.runtime.getModel("openrouter", PAID)).toBeUndefined();
	savedSession("--a--", [reply({ model: PAID }), reply({})]);
	const { sections } = await report(booted);
	expect(Object.keys(sections["Last 24 hours"]!)).toEqual([
		"openrouter",
		"(not free)",
		FREE,
	]);
});

it("lists free models of pi-free's own providers by name, busiest first", async () => {
	const price = (value: number) => ({ price_per_million_t: value });
	vi.stubEnv("ROUTEWAY_API_KEY", "fixture");
	vi.stubGlobal("fetch", async (input: unknown) => {
		const url = String(input instanceof Request ? input.url : input);
		if (url !== "https://api.routeway.ai/v1/models")
			return new Response(null, { status: 401 });
		return Response.json({
			data: [0, 1].map((value) => ({
				id: value ? "costly" : "gift:free",
				name: value ? "costly" : "gift",
				type: "chat.completions",
				pricing: { input: price(value), output: price(value) },
				capabilities: { function_call: true },
			})),
		});
	});
	const booted = await bootPiSession({ config: { free_only: false } });
	// Pi's own offline refresh after a registration cancels this one if it lands
	// later, and the catalog then stays empty (seen on Windows CI).
	await vi.waitFor(async () => {
		await booted.runtime.refresh({
			allowNetwork: true,
			providers: ["routeway"],
		});
		expect(booted.runtime.getModel("routeway", "costly")).toBeDefined();
	}, 10_000);
	savedSession("--a--", [
		reply({}),
		reply({ provider: "routeway", model: "costly" }),
		reply({ provider: "routeway", model: "gift:free" }),
		reply({ provider: "routeway", model: "gift:free" }),
	]);
	const { sections } = await report(booted);
	expect(Object.keys(sections["Last 24 hours"]!).slice(0, 4)).toEqual([
		"routeway",
		"gift:free",
		"(not free)",
		"openrouter",
	]);
});

it("counts usage entries and cache writes, and survives odd values", async () => {
	const booted = await boot();
	const timestamp = new Date().toISOString();
	const base = { type: "usage", provider: "openrouter", model: FREE };
	rawSession(resolve(folder("--a--"), "x.jsonl"), [
		{ ...base, id: "1", timestamp, usage: { input: 999_000, cacheWrite: 960 } },
		{ ...base, id: "2", timestamp, usage: { input: "7", output: null } },
		{ ...base, id: "3", timestamp: "never", usage: { input: 5 } },
	]);
	// Ids are unique within one file only.
	rawSession(resolve(folder("--b--"), "x.jsonl"), [
		{ ...base, id: "1", timestamp: reply({ hoursAgo: 1 }).timestamp },
	]);
	const { sections } = await report(booted);
	expect(sections["Last 24 hours"]!.openrouter).toEqual([
		"3",
		"0",
		"1.0M",
		"0",
		"0",
	]);
	expect(sections["Last 30 days"]).toEqual(sections["Last 24 hours"]);
});

it("shortens a name that would push the columns apart", async () => {
	const booted = await boot();
	savedSession("--a--", [reply({ model: "m".repeat(60) })]);
	const { sections } = await report(booted);
	expect(Object.keys(sections["Last 24 hours"]!)[1]).toBe(`${"m".repeat(37)}…`);
});

// Links need a privilege on Windows, and folders there have no read bit.
it.skipIf(process.platform === "win32")(
	"warns about a folder it may not read, not about a deleted file",
	async () => {
		const booted = await boot();
		symlinkSync("/nowhere.jsonl", resolve(folder("--a--"), "gone.jsonl"));
		// A link back up would be followed for ever.
		symlinkSync(folder("--a--"), resolve(folder("--a--"), "loop"));
		expect((await report(booted)).text).not.toContain("could not be read");
		const locked = folder("--b--");
		rawSession(resolve(locked, "x.jsonl"), [entryOf(reply({}))]);
		chmodSync(locked, 0o000);
		try {
			expect((await report(booted)).text).toContain(
				"1 session file(s) or folder(s) could not be read",
			);
		} finally {
			chmodSync(locked, 0o700);
		}
	},
);

it("adds the quota a provider reported itself", async () => {
	const booted = await boot();
	savedSession("--a--", [reply({})]);
	const { processQuotaResponse } = await import("../lib/quota-monitor.ts");
	expect((await report(booted)).text).not.toContain("as reported by");
	processQuotaResponse("openrouter", 200, {
		"x-ratelimit-limit": "50",
		"x-ratelimit-remaining": "40",
	});
	expect((await report(booted)).text).toContain(
		"Left, as reported by the provider\nopenrouter: 40/50 (80%)",
	);
});

/** Midday, so that the last 24 hours reach into the day before. */
const NOON = Date.parse("2026-12-31T12:00:00Z");

/** Boots at `now` with these free models listed (and a paid `costly`). */
async function bootWith(free: Record<string, string[]>, now = NOON) {
	vi.useFakeTimers({ toFake: ["Date"], now });
	const booted = await boot();
	const { getProviderRegistry } = await import("../lib/registry.ts");
	for (const [provider, ids] of Object.entries(free)) {
		const { stored } = getProviderRegistry().get(provider)!;
		const model = (id: string) => ({ id }) as (typeof stored.free)[number];
		stored.free = ids.map(model);
		stored.all = [...ids, "costly"].map(model);
	}
	return booted;
}
const estimates = async (booted: Awaited<ReturnType<typeof boot>>) => {
	const [, rest] = (await report(booted)).text.split("daily limit\n");
	return rest?.split("\n\n")[0]!.split("\n");
};

it("sets free requests since the reset against the daily limit", async () => {
	const booted = await bootWith({ orcarouter: ["a:free", "b:free"] });
	const orca = (model: string, hoursAgo: number, error?: string) =>
		reply({ provider: "orcarouter", model, hoursAgo, ...(error && { error }) });
	savedSession("--a--", [
		orca("a:free", 1),
		// A refusal is a request too; each retry is saved on its own.
		orca("a:free", 2, "429 Too Many Requests"),
		orca("a:free", 2, "429 Too Many Requests"),
		orca("costly", 3),
		orca("a:free", 12), // 00:00 UTC
		orca("a:free", 12.01), // the day before
	]);
	// A second session at the same time.
	savedSession("--b--", [orca("b:free", 1)]);
	expect(await estimates(booted)).toEqual([
		"  orcarouter: about 5 of 50 used today (starts over at 00:00 UTC)",
	]);
});

it("counts the last 24 hours where the reset is not published", async () => {
	const booted = await bootWith({ requesty: ["r"] });
	savedSession(
		"--a--",
		[1, 23, 25].map((hoursAgo) =>
			reply({ provider: "requesty", model: "r", hoursAgo }),
		),
	);
	// 200 or 1000 a day: only the lower one is certain.
	expect(await estimates(booted)).toEqual([
		"  requesty: about 2 of at least 200 used in the last 24 hours (when its day starts over is not published)",
	]);
});

it("counts each model where each has its own limit", async () => {
	const booted = await bootWith({ fastrouter: ["f1", "f2"] });
	savedSession(
		"--a--",
		["f1", "f2", "f2"].map((model) => reply({ provider: "fastrouter", model })),
	);
	expect(await estimates(booted)).toEqual([
		"  fastrouter f2: about 2 of 10 used today (starts over at 00:00 UTC)",
		"  fastrouter f1: about 1 of 10 used today (starts over at 00:00 UTC)",
	]);
});

it("shows no estimate without a known limit or a free request", async () => {
	const booted = await bootWith({ kilo: ["k"], xkiro: ["x"], sambanova: [] });
	savedSession("--a--", [
		reply({ provider: "kilo", model: "k" }),
		reply({ provider: "xkiro", model: "x" }),
		reply({ provider: "sambanova", model: "costly" }),
	]);
	expect(await estimates(booted)).toBeUndefined();
});

// Counted per file, each fork would take its parent's requests off the day.
it("estimates with a request in a forked session once", async () => {
	const booted = await bootWith({ orcarouter: ["a:free"] });
	const orca = (hoursAgo: number) =>
		reply({ provider: "orcarouter", model: "a:free", hoursAgo });
	const parent = savedSession("--a--", [orca(2)]);
	const fork = SessionManager.forkFrom(
		parent.getSessionFile()!,
		piDir(),
		folder("--b--"),
	);
	fork.appendMessage(orca(1));
	expect(await estimates(booted)).toEqual([
		"  orcarouter: about 2 of 50 used today (starts over at 00:00 UTC)",
	]);
});
