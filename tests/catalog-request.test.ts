/**
 * A failed catalog request is recorded as a failure, never as "no models".
 *
 * Recurrence this prevents (#768): TokenRouter answered every failure with an
 * empty list, so an outage or a rejected key counted as a finished refresh
 * and the session-start retry skipped it. Drives the providers pi-free really
 * registers through their real refresh; only HTTP is stubbed.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai/compat";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { removeHome } from "./helpers/remove-home.ts";

let home: string;
let answer: (init?: RequestInit) => Response | Promise<Response>;
let startup: typeof import("../lib/startup-timing.ts");
let request: typeof import("../lib/catalog-request.ts");
const registered = new Map<string, Provider>();

beforeAll(async () => {
	home = mkdtempSync(join(tmpdir(), "catalog-request-"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_url: unknown, init?: RequestInit) => answer(init)),
	);
	vi.resetModules();
	startup = await import("../lib/startup-timing.ts");
	request = await import("../lib/catalog-request.ts");
	const { default: piFree } = await import("../index.ts");
	const pi = new Proxy(
		{
			registerProvider: (provider: Provider) =>
				registered.set(provider.id, provider),
		} as Record<string, unknown>,
		{ get: (target, name) => target[name as string] ?? (() => undefined) },
	);
	answer = () => new Response(null, { status: 404 });
	await piFree(pi as never);
}, 60_000);

afterAll(async () => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	await removeHome(home);
});

const entry = (id: string) =>
	startup.getStartupSummary().cacheNetwork.find((e) => e.provider === id);
const failures = (id: string) => entry(id)?.networkFailures ?? 0;

/** Providers whose refresh does not record exactly one failure. */
async function unrecorded(ids: string[]): Promise<string[]> {
	const wrong: string[] = [];
	for (const id of ids) {
		const before = failures(id);
		await registered.get(id)?.refreshModels?.({
			credential: { type: "api_key", key: "test-key" },
			allowNetwork: true,
			force: true,
			signal: new AbortController().signal,
			store: { read: async () => undefined, write: async () => undefined },
		} as never);
		if (failures(id) !== before + 1)
			wrong.push(`${id}: ${failures(id) - before}`);
	}
	return wrong;
}

it("records one failure per provider when the key is rejected", async () => {
	// With a list in the body, only the status says the request failed.
	answer = () => Response.json({ error: "bad key", data: [] }, { status: 401 });
	// LLM7 is left out: its keyless model list is built in, not fetched.
	const ids = [...registered.keys()].filter((id) => id !== "llm7");
	expect(ids.length).toBeGreaterThan(20);
	expect(await unrecorded(ids)).toEqual([]);
}, 60_000);

it("records one failure when the answer holds no model list", async () => {
	answer = () => Response.json({ message: "maintenance" });
	expect(
		await unrecorded([
			"tokenrouter",
			"bai",
			"routeway",
			"novita",
			"sambanova",
			"anyapi",
			"orcarouter",
			"xkiro",
			"opengateway",
			"deepinfra",
			"venice",
			"requesty",
			"infron",
			"commandcode",
			"fastrouter",
			"amd-tokenlab",
			"trustedrouter",
			"merge",
			"kilo",
			"cline",
			"zenmux",
			"ollama-cloud",
		]),
	).toEqual([]);
});

it("does not also record a failed catalog as an empty one", async () => {
	// The shared fetcher logged a failure and then answered "no models", so
	// StepFun, SambaNova, GMI, InferX and Agnes counted as both. Kilo, Cline
	// and ZenMux did the same in their own fetchers.
	answer = () => Response.json({ error: "bad key" }, { status: 401 });
	const ids = ["stepfun", "sambanova", "gmi", "inferx", "agnes"];
	ids.push("merge", "kilo", "cline", "zenmux");
	expect(await unrecorded(ids)).toEqual([]);
	expect(ids.filter((id) => entry(id)?.emptyRetains)).toEqual([]);
});

it("keeps no half of a catalog when a later page fails", async () => {
	let pages = 0;
	answer = () =>
		++pages === 1
			? Response.json({ data: [], has_more: true, next_cursor: "2" })
			: Response.json({ message: "maintenance" });
	expect([await unrecorded(["merge"]), pages]).toEqual([[], 2]);
});

it("tries a catalog again after a server error", async () => {
	// Venice, Requesty, Infron and CommandCode gave up after one 503.
	for (const id of ["venice", "requesty", "infron", "commandcode"]) {
		let tries = 0;
		answer = () =>
			++tries === 1
				? new Response(null, { status: 503 })
				: Response.json({ data: [] });
		expect([id, await unrecorded([id]), tries]).toEqual([id, [`${id}: 0`], 2]);
	}
});

it("introduces itself to OpenGateway by name", async () => {
	// Kept from before the shared request, which sends no name of its own.
	answer = () => Response.json({ data: [] });
	await unrecorded(["opengateway"]);
	const [, init] = vi.mocked(fetch).mock.lastCall ?? [];
	const sent = new Headers(init?.headers);
	expect([sent.get("user-agent"), sent.get("authorization")]).toEqual([
		"pi-free-providers",
		"Bearer test-key",
	]);
});

it("reads both list shapes, and leaves out an empty key", async () => {
	answer = () => Response.json({ data: [{ id: "a" }] });
	const get = (apiKey?: string) =>
		request.fetchCatalogRows({
			providerId: "x",
			url: "https://x.test",
			apiKey,
		});
	expect(await get("key")).toEqual([{ id: "a" }]);
	answer = () => Response.json([{ id: "b" }]);
	expect(await get("")).toEqual([{ id: "b" }]);
	const sent = vi.mocked(fetch).mock.calls.slice(-2);
	expect(
		sent.map(([, init]) => new Headers(init?.headers).get("authorization")),
	).toEqual(["Bearer key", null]);
});

it("reports the start of an oversized rejection, without the key", async () => {
	// Recurrence: a body over the cap in one piece was cut at the wrong end, so
	// the log showed the last bytes of an error page instead of the reason.
	answer = () =>
		new Response(`no tenant for test-key ${"x".repeat(10_000)}`, {
			status: 403,
		});
	await expect(
		request.fetchCatalogRows({
			providerId: "x",
			url: "https://x.test",
			apiKey: "test-key",
		}),
	).rejects.toThrow("x API error: 403 no tenant for [redacted] xxx");
});

// One per fetcher: own, shared OpenAI-compatible, Kilo's, Merge's, ZenMux's.
it.each(["novita", "stepfun", "kilo", "merge", "zenmux"])(
	"stops %s's request when the refresh is aborted, and records no failure",
	async (id) => {
		// Without the caller's signal, a closed session kept its request and its
		// retries running.
		const caller = new AbortController();
		let reached: (signal: AbortSignal | null | undefined) => void;
		const sent = new Promise<AbortSignal | null | undefined>((resolve) => {
			reached = resolve;
		});
		answer = (init) =>
			new Promise((_resolve, reject) => {
				reached(init?.signal);
				init?.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason),
				);
				// Lets the test end when the signal never arrives.
				setTimeout(() => reject(new Error("never aborted")), 500);
			});
		const before = failures(id);
		const refresh = registered.get(id)?.refreshModels?.({
			credential: { type: "api_key", key: "test-key" },
			allowNetwork: true,
			force: true,
			signal: caller.signal,
			store: { read: async () => undefined, write: async () => undefined },
		} as never);
		const signal = await sent;
		caller.abort();
		expect(signal?.aborted).toBe(true);
		await Promise.resolve(refresh).catch(() => undefined);
		expect(failures(id)).toBe(before);
	},
);

it("sends the key to a gateway that needs it", async () => {
	answer = () => Response.json({ data: [] });
	for (const id of ["kilo", "zenmux", "merge", "stepfun"]) {
		vi.mocked(fetch).mockClear();
		await unrecorded([id]);
		const sent = vi
			.mocked(fetch)
			.mock.calls.map(([, init]) =>
				new Headers(init?.headers).get("authorization"),
			);
		expect([id, sent]).toEqual([id, ["Bearer test-key"]]);
	}
});
