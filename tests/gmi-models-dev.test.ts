/**
 * GMI models.dev enrichment, through the real GMI fetcher + native refresh.
 * Only HTTP is stubbed. models.dev files GMI Cloud under `gmicloud`, not
 * pi-free's `gmi`, and lists only part of GMI's catalog.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearModelsDevMetaCache } from "../lib/model-metadata.ts";
import {
	refreshNativeCatalog,
	useCatalogHttp,
} from "./helpers/native-catalog.ts";

function devModel(
	id: string,
	context: number,
	output: number,
	input: string[] = ["text"],
) {
	return { id, name: id, limit: { context, output }, modalities: { input } };
}

function devProvider(id: string, ...models: ReturnType<typeof devModel>[]) {
	return { id, models: Object.fromEntries(models.map((m) => [m.id, m])) };
}

const SHARED = "deepseek-ai/DeepSeek-V4-Pro";
const UNLISTED = "vendor/only-elsewhere";

const UNLISTED_ROW = {
	...devModel(UNLISTED, 200_000, 32_000, ["text", "image"]),
	reasoning: true,
};

// The other host is listed after gmicloud, so an unscoped lookup by id picks it.
const MODELS_DEV = {
	gmicloud: devProvider("gmicloud", devModel(SHARED, 1_048_576, 384_000)),
	other: devProvider(
		"other",
		devModel(SHARED, 64_000, 8_000, ["text", "image"]),
		UNLISTED_ROW,
	),
};

let rows: Record<string, unknown>[] = [];
useCatalogHttp("api.gmi-serving.com", () => ({ data: rows }), ["GMI_API_KEY"]);

describe("GMI models.dev enrichment", () => {
	beforeEach(() => {
		clearModelsDevMetaCache();
		const gmiFetch = globalThis.fetch;
		vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) =>
			String(input).startsWith("https://models.dev/")
				? Promise.resolve(Response.json(MODELS_DEV))
				: gmiFetch(input, init),
		);
	});
	afterEach(() => clearModelsDevMetaCache());

	async function refreshed(id: string, extra: Record<string, unknown> = {}) {
		rows = [{ id, ...extra }];
		const { gmiProviderOptions } = await import("../providers/gmi/gmi.ts");
		const { all } = await refreshNativeCatalog(gmiProviderOptions);
		return all[0]!;
	}

	it("takes limits and input from GMI's own models.dev entry", async () => {
		expect(await refreshed(SHARED)).toMatchObject({
			contextWindow: 1_048_576,
			maxTokens: 384_000,
			input: ["text"],
		});
	});

	it("keeps GMI's context_length and takes the output limit from gmicloud", async () => {
		expect(await refreshed(SHARED, { context_length: 500_000 })).toMatchObject({
			contextWindow: 500_000,
			maxTokens: 384_000,
			input: ["text"],
		});
	});

	it("still enriches a model the gmicloud entry does not list", async () => {
		expect(await refreshed(UNLISTED)).toMatchObject({
			contextWindow: 200_000,
			maxTokens: 32_000,
			input: ["text", "image"],
			reasoning: true,
		});
	});
});
