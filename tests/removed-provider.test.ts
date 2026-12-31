/**
 * What is left of a removed provider (LLM7) does no harm: its settings are
 * ignored, a session saved on its model says that the model is gone, and the
 * other providers work.
 *
 * Recurrence this prevents: Qoder (#689) and LLM7 went while people had their
 * keys, views and sessions; a leftover must not break a start.
 *
 * Drives the real entry, loader, session and session file; only HTTP is
 * stubbed.
 */
import { afterEach, expect, it, vi } from "vitest";
import {
	bootPiSession,
	disposePiSession,
	readConfig,
	readLog,
} from "./helpers/pi-session.ts";

afterEach(disposePiSession);

const leftovers = {
	free_only: true,
	llm7_api_key: "stale-key",
	llm7_show_paid: true,
	hidden_models: ["llm7/pro"],
	model_view_overrides: { llm7: "all" },
};

it("a session saved on an LLM7 model says so, and other providers work", async () => {
	vi.stubGlobal("fetch", async () => new Response("offline", { status: 401 }));
	const { session, runtime, modelFallbackMessage } = await bootPiSession({
		config: leftovers,
		auth: {
			llm7: { type: "api_key", key: "stale-login" },
			anthropic: { type: "api_key", key: "fixture" },
			opengateway: { type: "api_key", key: "fixture" },
		},
		savedModel: { provider: "llm7", modelId: "default" },
	});
	expect(modelFallbackMessage).toContain(
		"Could not restore model llm7/default",
	);
	expect(session.model?.provider).toBe("anthropic");
	const shown = async () =>
		new Set((await runtime.getAvailable()).map(({ provider }) => provider));
	await vi.waitFor(async () =>
		expect([...(await shown())].sort()).toEqual(["anthropic", "opengateway"]),
	);
	expect(runtime.getModels("llm7")).toEqual([]);
	expect(readConfig()).toMatchObject(leftovers);
	expect(await readLog()).not.toMatch(/\[(WARN|ERROR)\].*llm7/i);
});
