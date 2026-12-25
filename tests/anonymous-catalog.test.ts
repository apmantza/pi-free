/**
 * Logged-out provider visibility (#530).
 *
 * Pi hides providers whose auth doesn't resolve: if apiKey.resolve()
 * returns undefined the catalog never fetches and /model stays clean.
 * Providers whose catalogs are unusable without a key must therefore
 * resolve undefined when no credential is configured — a visible-but-
 * unchattable catalog is clutter, not discovery. Only a provider whose
 * models work without a key (llm7) resolves keyless; cline and fastrouter
 * serve public catalogs but chat needs a credential (#697). Providers whose
 * login comes from PROVIDER_META are covered by provider-table.test.ts.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("../config.ts", () => ({
	getKiloApiKey: () => undefined,
	getZenmuxApiKey: () => undefined,
	getClineApiKey: () => undefined,
	getLlm7ApiKey: () => undefined,
	// Non-key exports pulled in transitively by lib/registry / native-provider.
	getFreeOnly: () => false,
	saveConfig: async () => undefined,
	applyHidden: (models: unknown[]) => models,
}));

import { kiloApiKeyAuth } from "../providers/kilo/kilo-auth.ts";
import { zenmuxAuth } from "../providers/zenmux/zenmux-auth.ts";
import { clineApiKeyAuth } from "../providers/cline/cline-auth.ts";
import { llm7Auth } from "../providers/llm7/llm7-auth.ts";
import { createNativeApiKeyAuth } from "../lib/native-provider.ts";

function resolveInput() {
	return {
		ctx: {} as never,
		credential: undefined,
		signal: new AbortController().signal,
	} as never;
}

describe("custom-resolver providers hide without a key (#530)", () => {
	it.each([
		["kilo", { apiKey: kiloApiKeyAuth }],
		["zenmux", zenmuxAuth],
		["cline", { apiKey: clineApiKeyAuth }],
	])("%s resolves undefined without a key", async (_name, auth) => {
		expect(await auth.apiKey?.resolve(resolveInput())).toBeUndefined();
	});
});

describe("keyless allowlist still resolves (llm7)", () => {
	it("llm7 resolves keyless auth for its anonymous tier", async () => {
		const result = await llm7Auth.apiKey?.resolve(resolveInput());
		expect(result).toBeDefined();
		expect(result?.auth).toBeDefined();
		// No apiKey.check: a check would hide the anonymous catalog.
		expect(llm7Auth.apiKey).not.toHaveProperty("check");
	});
});

describe("createNativeApiKeyAuth", () => {
	it("resolves undefined without a key", async () => {
		const auth = createNativeApiKeyAuth({
			name: "Test key",
			prompt: "Test key",
			source: "TEST_API_KEY",
			getApiKey: () => undefined,
		});
		expect(await auth.apiKey?.resolve(resolveInput())).toBeUndefined();
	});

	it("still prefers stored and ambient keys when configured", async () => {
		const auth = createNativeApiKeyAuth({
			name: "Test key",
			prompt: "Test key",
			source: "TEST_API_KEY",
			getApiKey: () => "ambient-key",
		});
		expect(
			await auth.apiKey?.resolve({
				ctx: {} as never,
				credential: { type: "api_key", key: "stored-key" },
				signal: new AbortController().signal,
			} as never),
		).toMatchObject({
			auth: { apiKey: "stored-key" },
			source: "stored API key",
		});
		expect(await auth.apiKey?.resolve(resolveInput())).toMatchObject({
			auth: { apiKey: "ambient-key" },
			source: "TEST_API_KEY",
		});
	});
});
