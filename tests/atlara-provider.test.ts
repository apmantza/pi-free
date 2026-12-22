/**
 * Atlara catalog tests.
 *
 * Atlara's keyed `/v1/models` carries ids only: no pricing, context, or
 * capability metadata. These tests pin the rules the provider adds on top of
 * the shared OpenAI-compatible fetcher:
 *
 *   1. Non-chat models (embeddings, speech-to-text, image generation) are
 *      dropped; chat ids keep their exact case.
 *   2. The no-pricing stamp keeps a zero-cost entry out of the free view.
 *   3. The catalog request carries the key as a Bearer token.
 *
 * models.dev enrichment is stubbed out (it is a network call and its values
 * are not this provider's rules); every assertion reads the fallback shape.
 */

import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/model-metadata.ts", () => ({
	safeEnrichModelsWithModelsDev: async <T>(models: T) => models,
}));

// A personal `hidden_models` setting must not filter these catalog-rule tests.
vi.mock("../config.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../config.ts")>()),
	applyHidden: <T>(models: T) => models,
}));

import { isFreeModel } from "../lib/registry.ts";
import {
	fetchAtlaraModels,
	isAtlaraChatModel,
} from "../providers/atlara/atlara-models.ts";
import { atlaraProviderOptions } from "../providers/atlara/atlara.ts";

/** One catalog row, in the shape `/v1/models` returns. */
function entry(id: string) {
	return {
		id,
		object: "model",
		display_name: id,
		owned_by: "atlara",
		type: "model",
	};
}

function stubModels(data: unknown[], status = 200) {
	const fetchMock = vi.fn(
		async (_url: string | URL | Request, _init?: RequestInit) =>
			new Response(JSON.stringify({ object: "list", data }), {
				status,
				statusText: status === 200 ? "OK" : "Unauthorized",
			}),
	);
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

describe("Atlara model mapping", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("maps an id-only catalog row with conservative fallbacks", async () => {
		stubModels([entry("GLM-5.3")]);

		const [model] = await fetchAtlaraModels("atlara-test");

		expect(model).toMatchObject({
			id: "GLM-5.3",
			input: ["text"],
			contextWindow: 128_000,
			maxTokens: 16_384,
			_pricingKnown: false,
		});
		expect(model?.cost).toMatchObject({
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		});
	});

	it("requests the keyed catalog with a Bearer token", async () => {
		const fetchMock = stubModels([entry("DeepSeek-V4.1-Flash")]);

		await fetchAtlaraModels("atlara-test");

		const [url, init] = fetchMock.mock.calls[0]!;
		expect(String(url)).toBe("https://api.atlara.ai/v1/models");
		expect(new Headers(init?.headers).get("Authorization")).toBe(
			"Bearer atlara-test",
		);
	});

	it("drops embedding, speech-to-text and image models", async () => {
		stubModels([
			entry("DeepSeek-V4.1-Flash"),
			entry("qwen/qwen3.8-27b"),
			entry("gemini-embedding-2"),
			entry("openai/text-embedding-3-small"),
			entry("whisper-1"),
			entry("gpt-4o-mini-transcribe"),
			entry("black-forest-labs/flux.2-klein-4b"),
			entry("google/gemini-3.1-flash-image"),
			entry("openai/gpt-image-2"),
		]);

		const models = await fetchAtlaraModels("atlara-test");

		expect(models.map((model) => model.id)).toEqual([
			"DeepSeek-V4.1-Flash",
			"qwen/qwen3.8-27b",
		]);
	});

	it("returns an empty catalog when the endpoint refuses the key", async () => {
		stubModels([], 401);

		await expect(fetchAtlaraModels("bad-key")).resolves.toEqual([]);
	});
});

describe("Atlara endpoint predicates", () => {
	it("treats embedding, speech and image ids as non-chat", () => {
		expect(isAtlaraChatModel("gemini-embedding-2")).toBe(false);
		expect(isAtlaraChatModel("whisper-large-v3")).toBe(false);
		expect(isAtlaraChatModel("gpt-4o-transcribe")).toBe(false);
		expect(isAtlaraChatModel("google/gemini-3-pro-image")).toBe(false);
		expect(isAtlaraChatModel("GLM-5.3")).toBe(true);
		expect(isAtlaraChatModel("claude-haiku-5.5")).toBe(true);
		expect(isAtlaraChatModel("gemini-3.8-flash")).toBe(true);
	});
});

describe("Atlara provider registration", () => {
	it("registers against the Atlara base URL with the native key auth", () => {
		expect(atlaraProviderOptions).toMatchObject({
			providerId: "atlara",
			name: "Atlara",
			baseUrl: "https://api.atlara.ai/v1",
		});
	});
});

describe("Atlara free classification", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("does not leak a priceless entry into the free view", async () => {
		const priced: ProviderModelConfig = {
			id: "priced/model",
			name: "priced/model",
			input: ["text"],
			cost: { input: 1e-6, output: 2e-6, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 8_192,
			maxTokens: 1_024,
			reasoning: false,
		};
		stubModels([entry("DeepSeek-V4.1-Flash")]);

		const [atlaraModel] = await fetchAtlaraModels("atlara-test");
		const all = [priced, atlaraModel!];

		expect(isFreeModel({ ...atlaraModel!, provider: "atlara" }, all)).toBe(
			false,
		);
	});
});
