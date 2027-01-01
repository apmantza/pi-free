/**
 * OpenCode Free models keep the thinking levels Pi lists for them, and a model
 * with none listed does not offer "minimal".
 *
 * Recurrence this prevents: the capture dropped every model's levels, so a
 * "minimal" carried over from another model reached Iceman, which answered
 * `400 Model 'iceman-free' does not support reasoning_effort='minimal'`.
 */
import { clampThinkingLevel } from "@earendil-works/pi-ai";
import { afterEach, expect, it, vi } from "vitest";
import { bootPiSession, disposePiSession } from "./helpers/pi-session.ts";

afterEach(disposePiSession);

const KNOWN = "deepseek-v4.1-flash-free";
const CATALOG = [KNOWN, "iceman-free", "new-model-free"].map((id) => ({
	id,
	type: "chat",
}));

// What earlier versions saved: no levels. Pi's own list is not captured again
// when this file exists, so the refresh has to read it.
const SAVED = {
	"opencode-catalog-cache.json": {
		savedAt: "2026-12-31T00:00:00.000Z",
		providers: {
			"opencode-free": {
				baseUrl: "https://opencode.ai/inference/v1",
				api: "openai-completions",
				allModels: [
					{
						id: KNOWN,
						name: "DeepSeek V4.1 Flash Free",
						api: "openai-completions",
						baseUrl: "https://opencode.ai/inference/v1",
						reasoning: true,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 1,
						maxTokens: 1,
					},
				],
			},
		},
	},
};

it.each([
	["before the endpoint answers", false, {}],
	["after the endpoint answered", true, {}],
	["over a list an earlier version saved", true, SAVED],
])("keeps Pi's levels and hides an unlisted minimal %s", async (...args) => {
	const [, online, files] = args;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request) =>
			online &&
			String(input instanceof Request ? input.url : input) ===
				"https://opencode.ai/inference/v1/models"
				? Response.json({ data: CATALOG })
				: new Response(null, { status: 503 }),
		),
	);
	const { runtime } = await bootPiSession({
		config: { free_only: true },
		files,
		auth: { opencode: { type: "api_key", key: "k" } },
	});
	const last = online ? "new-model-free" : "iceman-free";
	await vi.waitFor(
		() => expect(runtime.getModel("opencode-free", last)).toBeDefined(),
		8_000,
	);

	const listed = runtime.getModel("opencode", KNOWN)?.thinkingLevelMap;
	expect(listed?.minimal).toBeNull();
	expect(runtime.getModel("opencode-free", KNOWN)?.thinkingLevelMap).toEqual(
		listed,
	);
	for (const id of ["iceman-free", last]) {
		const model = runtime.getModel("opencode-free", id);
		if (!model) throw new Error(`${id} is missing`);
		expect(clampThinkingLevel(model, "minimal")).toBe("low");
		expect(clampThinkingLevel(model, "off")).toBe("off");
		expect(clampThinkingLevel(model, "high")).toBe("high");
	}
});

it("reads Pi's levels again when Pi refreshes after an offline start", async () => {
	const fetchMock = vi.fn(async () => new Response(null, { status: 503 }));
	vi.stubGlobal("fetch", fetchMock);
	const { runtime } = await bootPiSession({
		config: { free_only: true },
		files: SAVED,
		auth: { opencode: { type: "api_key", key: "k" } },
	});
	const levels = (provider: string) =>
		runtime.getModel(provider, KNOWN)?.thinkingLevelMap;
	await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled(), 8_000);
	expect(levels("opencode-free")).toEqual({ minimal: null });

	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request) =>
			String(input instanceof Request ? input.url : input) ===
			"https://opencode.ai/inference/v1/models"
				? Response.json({ data: CATALOG })
				: new Response(null, { status: 503 }),
		),
	);
	await runtime.refresh({
		allowNetwork: true,
		force: true,
		providers: ["opencode-free"],
	});
	expect(levels("opencode-free")).toEqual(levels("opencode"));
});
