/**
 * OpenCode Zen discovery must not synthesize chat models out of non-chat
 * catalog rows (#637). Live rows carry typed operation metadata
 * (`type`, `recommended_api`, `api`, `modalities`); the fetcher used to
 * keep only the id string, so decision models (jev-*) were synthesized as
 * chat and 400'd ModelProtocolUnsupported when selected. Rows are shaped
 * like the live catalog captured 2026-12-14; only HTTP is stubbed.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
	fetchOpenCodeCatalog,
	opencodeFreeDefinition,
} from "../providers/opencode-free/opencode-free-models.ts";

const fetchIds = async (baseUrl: string) =>
	(await fetchOpenCodeCatalog(baseUrl)).map((row) => row.id);

function stubCatalog(rows: unknown[]) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => Response.json({ object: "list", data: rows })),
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

const CHAT_ROWS = [
	{ id: "gpt-5.4", type: "chat", recommended_api: "responses" },
	{ id: "claude-sonnet-4.6", type: "chat", recommended_api: "messages" },
	{
		id: "deepseek-v4-flash",
		type: "chat",
		recommended_api: "chat-completions",
	},
	{
		id: "gemini-3.6-flash",
		type: "chat",
		recommended_api: "interactions",
		modalities: { input: ["text", "image/png"], output: ["text"] },
	},
];

const NON_CHAT_ROWS = [
	{
		id: "jev-1.13-free",
		type: "decision",
		recommended_api: "systemone",
		modalities: { input: ["text"], output: ["decision"] },
		api: {
			systemone: { base_url: "https://opencode.ai/inference/systemone/v1" },
		},
	},
	{
		id: "text-embedding-3-small",
		type: "embedding",
		recommended_api: "embeddings",
		modalities: { input: ["text"], output: ["embedding"] },
	},
	{ id: "gpt-image-2", type: "image", recommended_api: "images" },
	{ id: "veo-3.1", type: "video", recommended_api: "videos" },
	{ id: "kokoro-82m", type: "speech", recommended_api: "speech" },
	{ id: "whisper-1", type: "transcription", recommended_api: "transcriptions" },
	{
		id: "gpt-live-1",
		type: "realtime",
		recommended_api: "live",
		modalities: { input: ["text", "audio"], output: ["text", "audio/pcm"] },
	},
];

describe("fetchOpenCodeCatalog chat-operation gate (#637)", () => {
	it("admits every chat-operation row shape", async () => {
		stubCatalog(CHAT_ROWS);
		await expect(fetchIds("https://opencode.ai/zen/v1")).resolves.toEqual(
			CHAT_ROWS.map((r) => r.id),
		);
	});

	it("drops decision/embedding/image/video/speech/transcription/realtime rows", async () => {
		stubCatalog([...CHAT_ROWS.slice(0, 1), ...NON_CHAT_ROWS]);
		await expect(fetchIds("https://opencode.ai/zen/v1")).resolves.toEqual([
			"gpt-5.4",
		]);
	});

	it("drops an unknown future type instead of synthesizing chat (fail-closed)", async () => {
		stubCatalog([{ id: "holo-1", type: "hologram", recommended_api: "holo" }]);
		await expect(fetchIds("https://opencode.ai/zen/v1")).resolves.toEqual([]);
	});

	it("gates on recommended_api / api / modalities when type is absent", async () => {
		stubCatalog([
			{ id: "a", recommended_api: "responses" },
			{ id: "b", recommended_api: "systemone" },
			{ id: "c", api: { "chat-completions": {} } },
			{ id: "d", api: { systemone: {} } },
			{ id: "e", modalities: { input: ["text"], output: ["text"] } },
			{ id: "f", modalities: { input: ["text"], output: ["decision"] } },
		]);
		await expect(fetchIds("https://opencode.ai/zen/v1")).resolves.toEqual([
			"a",
			"c",
			"e",
		]);
	});

	it("preserves legacy id-only rows (old endpoint shape)", async () => {
		stubCatalog([{ id: "legacy-1" }, { id: "legacy-2" }]);
		await expect(fetchIds("https://opencode.ai/zen/v1")).resolves.toEqual([
			"legacy-1",
			"legacy-2",
		]);
	});
});

describe("fetchOpenCodeCatalog prices (#776)", () => {
	const price = async (cost: unknown) => {
		stubCatalog([{ id: "m", type: "chat", cost }]);
		return (await fetchOpenCodeCatalog("https://opencode.ai/zen/v1"))[0]?.cost;
	};

	it("reads the published token and cache prices", async () => {
		// claude-opus-5-6, live 2026-12-25; it was shown as 1/1.
		expect(
			await price({
				text: {
					input: { price: 4, cache: { read: 0.2, write: 5 } },
					output: { price: 20 },
				},
			}),
		).toEqual({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });
	});

	it("leaves out a cache price that depends on the duration", async () => {
		// gpt-6-sol, live 2026-12-25.
		expect(
			await price({
				text: {
					input: { price: 2, cache: { read: 0.2, write: { "30m": 2.5 } } },
					output: { price: 10 },
				},
			}),
		).toEqual({ input: 2, output: 10, cacheRead: 0.2 });
	});

	// Drift this prevents: an unpublished price read as $0 shows a paid model
	// as free.
	it.each([
		["no cost", undefined],
		["null cost", null],
		["no text price", { audio: { input: { price: 1 } } }],
		["no output price", { text: { input: { price: 0 } } }],
		["no input price", { text: { output: { price: 0 } } }],
		[
			"a negative price",
			{ text: { input: { price: -1 }, output: { price: 0 } } },
		],
		[
			"a price that is no number",
			{ text: { input: { price: "0" }, output: { price: 0 } } },
		],
	])("publishes no price for %s", async (_label, cost) => {
		expect(await price(cost)).toBeUndefined();
	});
});

// Pi Roam builds its models from the definition, not from the capture, so the
// "minimal" that Iceman refuses has to be hidden here too.
it("keeps known thinking levels and hides an unlisted minimal", async () => {
	const levels = { minimal: "minimal", low: "low" };
	const known = {
		id: "known-free",
		name: "Known",
		reasoning: true,
		thinkingLevelMap: levels,
		input: ["text" as const],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1,
		maxTokens: 1,
	};
	const models = await opencodeFreeDefinition.fetchModels(
		"",
		undefined,
		async () =>
			Response.json({ data: [{ id: "known-free" }, { id: "iceman-free" }] }),
		[known],
	);
	expect(models.map((model) => model.thinkingLevelMap)).toEqual([
		levels,
		{ minimal: null },
	]);
});
