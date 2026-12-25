/**
 * /free-usage and the footer count (#794), through pi-free's real entry, Pi's
 * real command dispatcher and session files written by Pi's own
 * SessionManager. HTTP fails.
 */
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import {
	bootPiSession,
	disposePiSession,
	piDir,
} from "./helpers/pi-session.ts";

afterEach(disposePiSession);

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

async function boot() {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(null, { status: 503 })),
	);
	return bootPiSession({
		config: { free_only: false },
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
			"(paid models)": ["1", "0", "1.0k", "300", "20"],
			"gone/model:free (not listed now)": ["1", "0", "1.0k", "300", "20"],
		},
		"Last 30 days": {
			openrouter: ["6", "2 (1×429)", "6.0k", "1.8k", "120"],
			[FREE]: ["4", "2 (1×429)", "4.0k", "1.2k", "80"],
			"(paid models)": ["1", "0", "1.0k", "300", "20"],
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

it("reads the session folder the user chose, not the ones beside it", async () => {
	const booted = await boot();
	const custom = resolve(piDir(), "mine", "chats");
	mkdirSync(custom, { recursive: true });
	const other = resolve(piDir(), "mine", "other");
	mkdirSync(other);
	const line = { type: "message", id: "1", message: reply({}) };
	writeFileSync(resolve(other, "x.jsonl"), `${JSON.stringify(line)}\n`);
	const manager = SessionManager.create(piDir(), custom);
	manager.appendMessage({ role: "user", content: "q", timestamp: Date.now() });
	manager.appendMessage(reply({}));
	vi.spyOn(booted.session.sessionManager, "getSessionDir").mockReturnValue(
		manager.getSessionDir(),
	);
	const { sections } = await report(booted);
	expect(sections["Last 24 hours"]!.openrouter![0]).toBe("1");
});

it("shows the session's requests to the provider in use in the footer", async () => {
	const booted = await boot();
	const statuses: (string | undefined)[] = [];
	const { session, runtime } = booted;
	await session.bindExtensions({
		uiContext: {
			notify: () => {},
			setStatus: (key: string, text: string | undefined) => {
				if (key === "free-usage") statuses.push(text);
			},
		} as never,
	});
	session.sessionManager.appendMessage(reply({}));
	session.sessionManager.appendMessage(reply({ error: "terminated" }));
	session.sessionManager.appendMessage(
		reply({ provider: "kilo", model: "some-model" }),
	);
	await session.setModel(runtime.getModel("openrouter", FREE)!);
	expect(statuses.at(-1)).toBe("openrouter: 2 requests this session");
	session.sessionManager.appendMessage(reply({}));
	await session.extensionRunner.emit({
		type: "turn_end",
		turnIndex: 0,
		message: reply({}),
		toolResults: [],
	} as never);
	expect(statuses.at(-1)).toBe("openrouter: 3 requests this session");
});
