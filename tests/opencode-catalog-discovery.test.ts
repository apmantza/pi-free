/**
 * OpenCode Zen discovery must not synthesize chat models out of non-chat
 * catalog rows (#637). Live rows carry typed operation metadata
 * (`type`, `recommended_api`, `api`, `modalities`); the fetcher used to
 * keep only the id string, so decision models (jev-*) were synthesized as
 * chat and 400'd ModelProtocolUnsupported when selected. Rows are shaped
 * like the live catalog captured 2026-12-14; only HTTP is stubbed.
 */
// @ts-nocheck


import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchOpenCodeModelIds } from "../providers/opencode-session.ts";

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

describe("fetchOpenCodeModelIds chat-operation gate (#637)", () => {
	it("admits every chat-operation row shape", async () => {
		stubCatalog(CHAT_ROWS);
		await expect(
			fetchOpenCodeModelIds("https://opencode.ai/zen/v1"),
		).resolves.toEqual(CHAT_ROWS.map((r) => r.id));
	});

	it("drops decision/embedding/image/video/speech/transcription/realtime rows", async () => {
		stubCatalog([...CHAT_ROWS.slice(0, 1), ...NON_CHAT_ROWS]);
		await expect(
			fetchOpenCodeModelIds("https://opencode.ai/zen/v1"),
		).resolves.toEqual(["gpt-5.4"]);
	});

	it("drops an unknown future type instead of synthesizing chat (fail-closed)", async () => {
		stubCatalog([{ id: "holo-1", type: "hologram", recommended_api: "holo" }]);
		await expect(
			fetchOpenCodeModelIds("https://opencode.ai/zen/v1"),
		).resolves.toEqual([]);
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
		await expect(
			fetchOpenCodeModelIds("https://opencode.ai/zen/v1"),
		).resolves.toEqual(["a", "c", "e"]);
	});

	it("preserves legacy id-only rows (old endpoint shape)", async () => {
		stubCatalog([{ id: "legacy-1" }, { id: "legacy-2" }]);
		await expect(
			fetchOpenCodeModelIds("https://opencode.ai/zen/v1"),
		).resolves.toEqual(["legacy-1", "legacy-2"]);
	});
});
