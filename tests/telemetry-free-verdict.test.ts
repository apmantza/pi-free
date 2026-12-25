/**
 * Telemetry counts a call as free usage only when the free view would list the
 * model. Real entry, session and catalogs; HTTP fails.
 *
 * Recurrence this prevents (#777): the verdict was taken without the
 * provider's catalog, so Ollama Cloud, which publishes no prices, and
 * OpenRouter's $0 routers, which bill the model they pick, counted as free.
 * So did plans pi-free does not manage, because Pi lists them at $0 (#785).
 */
import { afterEach, expect, it, vi } from "vitest";
import { bootPiSession, disposePiSession } from "./helpers/pi-session.ts";

afterEach(disposePiSession);

it.each([
	["ollama-cloud", undefined, 0],
	["openrouter", "openrouter/auto", 0],
	["openrouter", "openrouter/free", 1],
	["qwen-token-plan", undefined, 0],
])("records %s %s %i time(s)", async (provider, id, calls) => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(null, { status: 503 })),
	);
	const { session, runtime } = await bootPiSession({
		config: { free_only: false },
		auth: {
			"ollama-cloud": { type: "api_key", key: "k" },
			openrouter: { type: "api_key", key: "k" },
			"qwen-token-plan": { type: "api_key", key: "k" },
		},
	});
	const model = id
		? runtime.getModel(provider, id)
		: runtime.getModels(provider)[0];
	expect(model).toBeDefined();
	await session.setModel(model!);
	const runner = session.extensionRunner;
	await runner.emitBeforeProviderRequest({});
	await runner.emit({
		type: "turn_end",
		turnIndex: 0,
		message: { role: "assistant", model: model!.id, content: [] },
		toolResults: [],
	} as never);
	const { getAllTelemetry } = await import("../lib/telemetry.ts");
	// Not even an unpaired row from the end of the turn.
	expect(Object.keys(getAllTelemetry())).toHaveLength(calls);
	const total = Object.values(getAllTelemetry()).reduce(
		(sum, entry) => sum + entry.totalCalls,
		0,
	);
	expect(total).toBe(calls);
});
