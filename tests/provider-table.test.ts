/**
 * Every PROVIDER_META entry is complete: its keys are in the free.json
 * template, its docs name them, and the provider Pi registers reads them.
 *
 * Recurrence this prevents (#767): a trial provider shipped without template
 * keys, a docs row or a no-key test and nothing noticed. OrcaRouter and Xkiro
 * were missing from docs/configuration.md that way.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai/compat";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import type { PROVIDER_META as Table } from "../config.ts";
import { removeHome } from "./helpers/remove-home.ts";

type Entry = (typeof Table)[number];

const doc = (name: string) =>
	readFileSync(new URL(`../docs/${name}`, import.meta.url), "utf8");

let home: string;
let config: typeof import("../config.ts");
let keyed: (Entry & { apiKey: NonNullable<Entry["apiKey"]> })[];
let template: Record<string, unknown>;
const registered = new Map<string, Provider>();
type Handler = (args: string, ctx: unknown) => Promise<void>;
const registeredCommands = new Map<string, Handler>();

async function resolveKey(id: string): Promise<unknown> {
	const auth = registered.get(id)?.auth.apiKey;
	if (!auth) throw new Error(`${id} registered no API-key auth`);
	const result = await auth.resolve({
		ctx: {} as never,
		signal: new AbortController().signal,
	});
	return result && [result.auth.apiKey, result.source];
}

beforeAll(async () => {
	home = mkdtempSync(join(tmpdir(), "provider-table-"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(null, { status: 503 })),
	);
	vi.resetModules();
	config = await import("../config.ts");
	keyed = config.PROVIDER_META.filter((entry) => entry.apiKey) as typeof keyed;
	for (const { apiKey } of keyed) vi.stubEnv(apiKey.env, "");
	template = JSON.parse(readFileSync(join(home, ".pi/free.json"), "utf8"));

	const { default: piFree } = await import("../index.ts");
	// Providers and commands matter here; every other host call is a no-op.
	const pi = new Proxy(
		{
			registerProvider: (provider: Provider) =>
				registered.set(provider.id, provider),
			registerCommand: (name: string, command: { handler: Handler }) =>
				registeredCommands.set(name, command.handler),
		} as Record<string, unknown>,
		{ get: (target, name) => target[name as string] ?? (() => undefined) },
	);
	await piFree(pi as never);
}, 60_000);

afterAll(async () => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	await removeHome(home);
});

afterEach(async () => {
	for (const { apiKey } of keyed) vi.stubEnv(apiKey.env, "");
	await config.saveConfig(
		Object.fromEntries(keyed.map((e) => [e.apiKey.field, ""])),
	);
});

describe("PROVIDER_META", () => {
	it("lists every provider pi-free registers", () => {
		const ids = config.PROVIDER_META.map((entry) => entry.id);
		expect([...registered.keys()].filter((id) => !ids.includes(id))).toEqual(
			[],
		);
		expect(keyed.filter(({ id }) => !registered.has(id))).toEqual([]);
		// Every check below loops over `keyed`, so an entry that forgot its
		// `apiKey` would be skipped. Only Pi owns these credentials.
		expect(ids.filter((id) => !keyed.some((e) => e.id === id)).sort()).toEqual([
			"opencode",
			"opencode-free",
			"openrouter",
		]);
	});

	// Pi registers each provider from its own file, so one missing from the
	// shared list works on Pi and is silently absent from Pi Roam.
	it("has a shared definition for every provider, naming the same one", async () => {
		const { PROVIDER_DEFINITIONS } =
			await import("../providers/definitions.ts");
		const facts = (list: Iterable<{ id: string; name: string }>) =>
			[...list].map(({ id, name }) => `${id}: ${name}`).sort();
		expect(
			facts(
				PROVIDER_DEFINITIONS.map(({ providerId: id, name }) => ({ id, name })),
			),
		).toEqual(
			facts([
				...keyed.map(({ id }) => ({
					id,
					name: registered.get(id)?.name ?? "",
				})),
				// No key of its own; Pi's side captures the models Pi knows.
				{ id: "opencode-free", name: "OpenCode Zen (free)" },
			]),
		);
	});

	it("has its keys in the free.json template and in the docs", () => {
		const configuration = doc("configuration.md");
		const providers = doc("providers.md");
		const commands = doc("commands.md");
		const missing = keyed.flatMap(({ id, apiKey, showPaidKey }) =>
			[
				apiKey.field in template || `template: ${apiKey.field}`,
				showPaidKey in template || `template: ${showPaidKey}`,
				configuration.includes(`| \`${apiKey.field}\` | \`${apiKey.env}\``) ||
					`configuration.md: ${apiKey.field} and ${apiKey.env}`,
				providers.includes(apiKey.env) || `providers.md: ${apiKey.env}`,
				commands.includes(`/toggle-${id}`) || `commands.md: /toggle-${id}`,
			].filter((row) => row !== true),
		);
		expect(missing).toEqual([]);
	});

	it("names the login after the provider when it comes from the table", () => {
		expect(registered.get("stepfun")?.auth.apiKey?.name).toBe(
			"StepFun API key",
		);
	});

	// Recurrence (#690): /probe-<id> used a key captured at registration. Pi
	// normally supplies the key; this covers a host that returns none.
	it("gives /probe-<id> the configured key when Pi has no login stored", async () => {
		const probe = async (id: string) => {
			const notify = vi.fn();
			await registeredCommands.get(`probe-${id}`)?.("", { ui: { notify } });
			return String(notify.mock.calls[0]?.[0]);
		};
		for (const id of ["deepinfra", "novita", "routeway", "sambanova"]) {
			const env = config.getProviderApiKeyEnv(id) as string;
			expect(await probe(id)).toMatch(/^No .* API key configured$/);
			vi.stubEnv(env, "env-key");
			expect(await probe(id)).toMatch(/^Probing /);
		}
	});

	it("resolves each provider's key from the file, then the env var, and nothing without one", async () => {
		// LLM7 alone works without a key (#697).
		for (const { id } of keyed) {
			if (id !== "llm7")
				expect([id, await resolveKey(id)]).toEqual([id, undefined]);
		}

		await config.saveConfig(
			Object.fromEntries(keyed.map((e) => [e.apiKey.field, `file-${e.id}`])),
		);
		for (const { id } of keyed) {
			expect([id, await resolveKey(id)]).toEqual([
				id,
				[`file-${id}`, expect.any(String)],
			]);
		}

		for (const { id, apiKey } of keyed) vi.stubEnv(apiKey.env, `env-${id}`);
		for (const { id, apiKey } of keyed) {
			expect([id, await resolveKey(id)]).toEqual([
				id,
				[`env-${id}`, expect.stringContaining(apiKey.env)],
			]);
		}
	});
});
