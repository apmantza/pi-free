/**
 * InferX refresh transitions and their log records (#690), driven through
 * the registered native provider (inferxProvider -> refreshModels ->
 * fetchInferxModels -> fetchOpenAICompatibleModels). Only HTTP is stubbed;
 * the logger mirrors warnings to console.warn at LOG_LEVEL=warn.
 */

import { mkdirSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import type { Provider } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removeHome } from "./helpers/remove-home.ts";

let home: string;
let warn: ReturnType<typeof vi.spyOn>;
let respond: (signal: AbortSignal | undefined) => Promise<Response>;

beforeEach(() => {
	mkdirSync(resolve(".smoke-artifacts"), { recursive: true });
	home = mkdtempSync(resolve(".smoke-artifacts", "inferx-log-"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("PI_CODING_AGENT_DIR", resolve(home, ".pi/agent"));
	vi.stubEnv("INFERX_API_KEY", "");
	// Mirror warnings to the console, where this test observes them.
	vi.stubEnv("LOG_LEVEL", "warn");
	vi.resetModules();
	warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	respond = async () => Response.json({ data: [] });
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input instanceof Request ? input.url : input);
			if (url.startsWith("https://model.inferx.net/"))
				return respond(init?.signal ?? undefined);
			return Response.json({});
		}),
	);
});

afterEach(async () => {
	warn.mockRestore();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	await removeHome(home);
});

async function registered(): Promise<Provider> {
	const { default: inferx } = await import("../providers/inferx/inferx.ts");
	let provider: Provider | undefined;
	await inferx({
		registerProvider: (p: Provider) => {
			provider ??= p;
		},
		registerCommand: vi.fn(),
		on: vi.fn(),
	} as never);
	return provider!;
}

function refresh(provider: Provider, signal?: AbortSignal) {
	return provider.refreshModels?.({
		allowNetwork: true,
		credential: { type: "api_key", key: "ix-fixture" },
		store: { read: async () => undefined, write: async () => {} },
		...(signal && { signal }),
	} as never);
}

function warnings(): string[] {
	return warn.mock.calls.map((call: unknown[]) => String(call[0]));
}

// Recurrence: Pi supersedes the startup refresh by aborting it. The shared
// fetcher returns [] for an abort without logging (convention 15), and
// InferX then warned "Catalog returned no usable chat models" as if the
// catalog were broken.
it("an aborted refresh logs no warning", async () => {
	const controller = new AbortController();
	respond = async (signal) => {
		controller.abort();
		throw signal?.reason ?? new Error("aborted");
	};
	await refresh(await registered(), controller.signal);
	expect(warnings().filter((w) => w.includes("inferx"))).toEqual([]);
});

// A failed fetch is already logged once by the shared fetcher as an error;
// InferX does not add a second "no usable chat models" warning for it.
it("a failed fetch is not reported as an empty catalog", async () => {
	respond = async () =>
		Response.json({ error: "no tenant context" }, { status: 401 });
	await refresh(await registered());
	expect(warnings().filter((w) => w.includes("no usable chat models"))).toEqual(
		[],
	);
});

// The warning stays for what it describes: the catalog answered, and none
// of its rows is a chat model.
// Recurrence (#708): a stale stored credential 401s on every refresh and
// the log line named neither the key source nor the upstream reason, so
// debugging took ~20 minutes. The failed-fetch line must carry both: the
// stored credential that produced the token and InferX's reason phrase
// ("no tenant context" vs "invalid auth token" are distinguishable).
it("a 401 names the key source and the upstream reason", async () => {
	const error = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		respond = async () =>
			Response.json(
				{ error: "invalid auth token" },
				{ status: 401, statusText: "Unauthorized" },
			);
		await refresh(await registered());
		const lines = [
			...warn.mock.calls.map((c: unknown[]) => String(c[0])),
			...error.mock.calls.map((c: unknown[]) => String(c[0])),
		];
		const joined = lines.join("\n");
		expect(joined).toContain("401");
		expect(joined).toContain("invalid auth token");
		expect(joined).toContain("stored");
	} finally {
		error.mockRestore();
	}
});

// A rejection body that echoes the credential must never land in the log:
// the reason is redacted of the exact apiKey before truncation (CR R2).
it("a 401 body echoing the key is redacted in the log", async () => {
	const error = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		respond = async () =>
			Response.json(
				{ error: "Invalid API key: ix-fixture" },
				{ status: 401, statusText: "Unauthorized" },
			);
		await refresh(await registered());
		const lines = [
			...warn.mock.calls.map((c: unknown[]) => String(c[0])),
			...error.mock.calls.map((c: unknown[]) => String(c[0])),
		];
		const joined = lines.join("\n");
		expect(joined).toContain("Invalid API key:");
		expect(joined).toContain("[redacted]");
		expect(joined).not.toContain("ix-fixture");
	} finally {
		error.mockRestore();
	}
});

// A rejection whose body never finishes must not park the refresh: the
// reason read is deadline- and size-bounded (CR R1). Pre-fix this hangs
// until the test timeout.
it("a 401 with a never-ending body still completes the refresh", async () => {
	respond = async () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('{"error":"partial'));
				// Deliberately never close: headers arrived, body stalls.
			},
		});
		return new Response(stream, {
			status: 401,
			statusText: "Unauthorized",
			headers: { "Content-Type": "application/json" },
		});
	};
	const started = Date.now();
	await refresh(await registered());
	expect(Date.now() - started).toBeLessThan(10_000);
}, 15_000);

// CodeRabbit follow-up: cancellation itself can hang (a source whose
// cancel() never settles). The bounded read must not await it.
it("a 401 whose body cancel never settles still completes the refresh", async () => {
	respond = async () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('{"error":"PARTIALMARKER'));
			},
			cancel() {
				return new Promise<void>(() => {});
			},
		});
		return new Response(stream, {
			status: 401,
			statusText: "Unauthorized",
			headers: { "Content-Type": "application/json" },
		});
	};
	const error = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		const started = Date.now();
		await refresh(await registered());
		expect(Date.now() - started).toBeLessThan(10_000);
		const joined = [
			...warn.mock.calls.map((c: unknown[]) => String(c[0])),
			...error.mock.calls.map((c: unknown[]) => String(c[0])),
		].join("\n");
		// A timed-out read is status-only: partial diagnostics never log.
		expect(joined).not.toContain("PARTIALMARKER");
	} finally {
		error.mockRestore();
	}
}, 15_000);

// CodeRabbit follow-up: the size bound counts bytes, before decoding —
// a single 10,000-byte multibyte chunk must stop the read after one pull
// (it is 5,000 UTF-16 chars, so a char-counted limit pulls again).
it("a 401 body over the byte cap stops the read after the first chunk", async () => {
	let pulls = 0;
	let cancels = 0;
	respond = async () => {
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				pulls += 1;
				controller.enqueue(new TextEncoder().encode("\u00e9".repeat(5_000)));
			},
			cancel() {
				cancels += 1;
			},
		});
		return new Response(stream, { status: 401 });
	};
	await refresh(await registered());
	// Read-ahead may pull one extra chunk before the first read resolves;
	// the char-counted pre-fix loop pulled 3 (10000 chars > 8192 cap).
	expect(pulls).toBeLessThanOrEqual(2);
	expect(cancels).toBeGreaterThanOrEqual(1);
});

// CodeRabbit follow-up: reaching the cap exactly (remaining == 0) must
// still cancel the still-open body, not just break out of the loop.
it("a 401 body landing exactly on the byte cap cancels the open stream", async () => {
	let cancels = 0;
	respond = async () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(8_192).fill(0x61));
			},
			pull() {
				// Body stays open after the exact-cap chunk.
			},
			cancel() {
				cancels += 1;
			},
		});
		return new Response(stream, { status: 401 });
	};
	await refresh(await registered());
	expect(cancels).toBeGreaterThanOrEqual(1);
});

it("warns when the catalog lists only non-chat endpoints", async () => {
	respond = async () =>
		Response.json({ data: [{ id: "Qwen3-Embedding-8B", object: "model" }] });
	await refresh(await registered());
	expect(
		warnings().filter((w) => w.includes("no usable chat models")),
	).toHaveLength(1);
});
