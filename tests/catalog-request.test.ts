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
let answer: () => Response;
let startup: typeof import("../lib/startup-timing.ts");
let request: typeof import("../lib/catalog-request.ts");
const registered = new Map<string, Provider>();

beforeAll(async () => {
	home = mkdtempSync(join(tmpdir(), "catalog-request-"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => answer()),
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

const failures = (id: string) =>
	startup.getStartupSummary().cacheNetwork.find((e) => e.provider === id)
		?.networkFailures ?? 0;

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
		await unrecorded(["tokenrouter", "bai", "routeway", "novita", "sambanova"]),
	).toEqual([]);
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
