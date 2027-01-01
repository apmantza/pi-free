import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	clearModelsDevMetaCache,
	enrichModelsWithModelsDev,
	fetchModelsDevMeta,
} from "../lib/model-metadata.ts";
import {
	applyNativeFreeMetadata,
	applyNativeProtocolMetadata,
} from "../lib/native-catalog.ts";

const baseModel: ProviderModelConfig = {
	id: "opaque/model-id",
	name: "Opaque Model",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128_000,
	maxTokens: 16_384,
};

function mockModelsDev(catalog: unknown) {
	vi.spyOn(globalThis, "fetch").mockResolvedValue({
		ok: true,
		json: async () => catalog,
	} as Response);
}

describe("models.dev metadata enrichment", () => {
	afterEach(() => {
		clearModelsDevMetaCache();
		vi.restoreAllMocks();
	});

	// Recurrence: the fetcher answered {} after its last failed attempt, so
	// the cache kept "no metadata" as a good catalog for 5 minutes and every
	// provider refreshed in that window lost its limits, reasoning and compat.
	it.each([
		["network error", () => Promise.reject(new TypeError("fetch failed"))],
		["HTTP 503", () => Promise.resolve(new Response("down", { status: 503 }))],
	])(
		"forgets a failed catalog fetch after a minute (%s)",
		async (_name, fail) => {
			const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(fail);

			// Callers still degrade to their own metadata instead of throwing.
			await expect(
				enrichModelsWithModelsDev([baseModel], { providerId: "deepinfra" }),
			).resolves.toEqual([baseModel]);
			expect(fetchSpy).toHaveBeenCalledTimes(3);

			// A provider asking later in the same outage does not wait again.
			await enrichModelsWithModelsDev([baseModel], { providerId: "novita" });
			expect(fetchSpy).toHaveBeenCalledTimes(3);

			const later = Date.now() + 60_001;
			vi.spyOn(Date, "now").mockReturnValue(later);
			mockModelsDev({
				deepinfra: {
					id: "deepinfra",
					models: {
						"opaque/model-id": {
							id: "opaque/model-id",
							name: "Opaque Model",
							limit: { context: 262_144, output: 32_768 },
						},
					},
				},
			});
			const [recovered] = await enrichModelsWithModelsDev([baseModel], {
				providerId: "deepinfra",
			});
			expect(recovered?.contextWindow).toBe(262_144);
		},
	);

	it("shares one failing fetch between concurrent callers", async () => {
		// Guards the outage cost: providers refresh in parallel, and each must
		// not run its own three attempts against a dead models.dev.
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockRejectedValue(new TypeError("fetch failed"));
		await Promise.all(
			["deepinfra", "novita", "bai"].map((providerId) =>
				enrichModelsWithModelsDev([baseModel], { providerId }),
			),
		);
		expect(fetchSpy).toHaveBeenCalledTimes(3);
	});

	it("enriches fallback limits, modalities, reasoning, thinking map, compat, and CI hints", async () => {
		mockModelsDev({
			deepinfra: {
				id: "deepinfra",
				models: {
					"opaque/model-id": {
						id: "moonshotai/Kimi-K2.6",
						name: "Kimi K2.6",
						family: "kimi-k2",
						provider: "moonshotai",
						reasoning: true,
						reasoning_options: [
							{ type: "effort", values: ["low", "medium", "high"] },
						],
						modalities: { input: ["text", "image"], output: ["text"] },
						limit: { context: 262_144, output: 32_768 },
						cost: { input: 1, output: 3, cache_read: 0.2, cache_write: 1 },
					},
				},
			},
		});

		const enriched0 = await enrichModelsWithModelsDev([baseModel], {
			providerId: "deepinfra",
		});
		const model = enriched0[0]!;

		expect(model.contextWindow).toBe(262_144);
		expect(model.maxTokens).toBe(32_768);
		expect(model.input).toEqual(["text", "image"]);
		expect(model.reasoning).toBe(true);
		expect(model.thinkingLevelMap).toEqual({
			off: null,
			minimal: null,
			low: "low",
			medium: "medium",
			high: "high",
			xhigh: null,
		});
		expect(model.compat).toEqual({
			supportsStore: false,
			supportsDeveloperRole: false,
			supportsReasoningEffort: true,
			requiresReasoningContentOnAssistantMessages: true,
		});
		expect(model.modelsDev).toEqual({
			id: "moonshotai/Kimi-K2.6",
			name: "Kimi K2.6",
			family: "kimi-k2",
			provider: "moonshotai",
		});
		// Cost is intentionally not trusted by default for gateway providers.
		expect(model.cost).toEqual(baseModel.cost);
	});

	it("preserves explicit provider values and compat keys", async () => {
		mockModelsDev({
			openrouter: {
				id: "openrouter",
				models: {
					"opaque/model-id": {
						id: "deepseek/deepseek-v3.2",
						name: "DeepSeek V3.2",
						family: "deepseek-v3",
						reasoning: true,
						modalities: { input: ["text", "image"], output: ["text"] },
						limit: { context: 262_144, output: 32_768 },
					},
				},
			},
		});
		const explicit: ProviderModelConfig = {
			...baseModel,
			input: ["text", "image"],
			contextWindow: 131_072,
			maxTokens: 8_192,
			compat: { supportsDeveloperRole: true },
		};

		const enriched1 = await enrichModelsWithModelsDev([explicit], {
			providerId: "openrouter",
		});
		const model = enriched1[0]!;

		expect(model.contextWindow).toBe(131_072);
		expect(model.maxTokens).toBe(8_192);
		expect(model.input).toEqual(["text", "image"]);
		expect(model.compat).toEqual({
			supportsStore: false,
			supportsDeveloperRole: true,
			supportsReasoningEffort: true,
			requiresReasoningContentOnAssistantMessages: true,
			thinkingFormat: "deepseek",
		});
	});

	it("can enrich fallback costs when explicitly enabled", async () => {
		mockModelsDev({
			openrouter: {
				id: "openrouter",
				models: {
					"opaque/model-id": {
						id: "opaque/model-id",
						name: "Opaque Model",
						reasoning: false,
						limit: { context: 128_000, output: 16_384 },
						cost: { input: 2, output: 8, cache_read: 0.5, cache_write: 1 },
					},
				},
			},
		});

		const enriched2 = await enrichModelsWithModelsDev([baseModel], {
			providerId: "openrouter",
			enrichCost: "fallback-only",
		});
		const model = enriched2[0]!;

		expect(model.cost).toEqual({
			input: 2,
			output: 8,
			cacheRead: 0.5,
			cacheWrite: 1,
		});
	});

	it("uses provider aliases, provider id fields, and falls back to the full catalog", async () => {
		mockModelsDev({
			"non-canonical-key": {
				id: "togetherai",
				models: {
					"Qwen/Qwen3.6-Plus": {
						id: "Qwen/Qwen3.6-Plus",
						name: "Qwen3.6 Plus",
						reasoning: true,
						limit: { context: 131_072, output: 16_384 },
					},
				},
			},
		});

		expect(
			(await fetchModelsDevMeta("together"))["Qwen/Qwen3.6-Plus"],
		).toBeDefined();
		const enriched3 = await enrichModelsWithModelsDev(
			[{ ...baseModel, id: "Qwen/Qwen3.6-Plus" }],
			{ providerId: "gateway-not-in-catalog" },
		);
		const model = enriched3[0]!;
		expect(model.contextWindow).toBe(131_072);
	});

	// Recurrence: models.dev gained a TokenRouter entry with one model, and the
	// other 150 lost their limits because only that entry was searched.
	it("looks a model up elsewhere when the provider's own entry lacks it", async () => {
		const entry = (id: string, context: number, output: number) => ({
			id,
			name: id,
			limit: { context, output },
			reasoning: true,
			reasoning_options: [{ type: "effort", values: ["none", "high"] }],
		});
		mockModelsDev({
			tokenrouter: {
				id: "tokenrouter",
				models: { "z-ai/own": entry("z-ai/own", 1_000_000, 64_000) },
			},
			other: {
				id: "other",
				models: {
					"z-ai/own": entry("z-ai/own", 50_000, 5_000),
					"moonshotai/kimi": {
						...entry("moonshotai/kimi", 1_048_576, 262_144),
						family: "deepseek",
					},
					"vendor/zero": entry("vendor/zero", 0, 0),
				},
			},
		});

		const models = await enrichModelsWithModelsDev(
			[
				{ ...baseModel, id: "z-ai/own" },
				{ ...baseModel, id: "moonshotai/kimi" },
				{ ...baseModel, id: "vendor/zero" },
			],
			{ providerId: "tokenrouter" },
		);

		expect(models.map((m) => [m.contextWindow, m.maxTokens])).toEqual([
			[1_000_000, 64_000],
			[1_048_576, 262_144],
			// models.dev lists 0 where it knows no limit (Kilo's scaledown/toolcall).
			[128_000, 16_384],
		]);
		// How a model is asked to think is the host's: with another host's flag
		// or effort list, Pi sends values this one may reject.
		expect(models.map((m) => [m.reasoning, m.thinkingLevelMap?.off])).toEqual([
			[true, "none"],
			[false, undefined],
			[false, undefined],
		]);
		expect(models[1]?.compat).toBeUndefined();
	});

	it("reuses one models.dev catalog fetch across provider lookups", async () => {
		mockModelsDev({
			togetherai: {
				id: "togetherai",
				models: {
					"Qwen/Qwen3.6-Plus": {
						id: "Qwen/Qwen3.6-Plus",
						name: "Qwen3.6 Plus",
						reasoning: true,
						limit: { context: 131_072, output: 16_384 },
					},
				},
			},
			novita: {
				id: "novita-ai",
				models: {
					"moonshotai/Kimi-K2.6": {
						id: "moonshotai/Kimi-K2.6",
						name: "Kimi K2.6",
						reasoning: true,
						limit: { context: 131_072, output: 16_384 },
					},
				},
			},
		});

		expect(
			(await fetchModelsDevMeta("together"))["Qwen/Qwen3.6-Plus"],
		).toBeDefined();
		expect(
			(await fetchModelsDevMeta("novita"))["moonshotai/Kimi-K2.6"],
		).toBeDefined();
		expect(globalThis.fetch).toHaveBeenCalledTimes(1);
	});

	it("preserves native OpenCode protocol metadata during discovery", async () => {
		const enriched4 = await applyNativeProtocolMetadata(
			[
				{
					...baseModel,
					id: "gpt-5.4",
					name: "GPT-5.4",
				},
			],
			"opencode",
		);
		const model = enriched4[0]!;

		expect(model.api).toBe("openai-responses");
		// #647: Pi 1.3 moved Zen to /inference; preserve the installed host's
		// authoritative endpoint rather than pinning Pi 1.1's /zen URL.
		const { getBuiltinModels } =
			await import("@earendil-works/pi-ai/providers/all");
		const native = getBuiltinModels("opencode").find(
			(entry) => entry.id === model.id,
		);
		expect(native?.baseUrl).toBeTruthy();
		expect(model.baseUrl).toBe(native!.baseUrl);
		expect(model.compat).toMatchObject({
			sessionAffinityFormat: "openai-nosession",
		});
	});

	it("preserves known OpenCode free metadata when discovery omits pricing", async () => {
		const models = await applyNativeFreeMetadata(
			[
				{
					...baseModel,
					id: "big-pickle",
					name: "Big Pickle",
					_pricingKnown: false,
				},
				{
					...baseModel,
					id: "unknown-model",
					name: "Unknown Model",
					_pricingKnown: false,
				},
			],
			"opencode",
		);

		expect(models[0]).toMatchObject({
			id: "big-pickle",
			_freeKnown: true,
			_isFree: true,
		});
		expect(models[1]).not.toHaveProperty("_freeKnown");
	});

	it("fails open when metadata cannot be fetched", async () => {
		vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));

		await expect(enrichModelsWithModelsDev([baseModel])).resolves.toEqual([
			baseModel,
		]);
	});
});
