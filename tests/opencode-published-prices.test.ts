/**
 * opencode-free shows the prices its endpoint publishes, and its free view
 * follows them. Real entry, session and registry; only HTTP is stubbed.
 *
 * Recurrence this prevents (#776): models Pi's bundle lacks got an invented
 * 1/1 cost, and only "free" in the id made one of them free.
 */
import { afterEach, expect, it, vi } from "vitest";
import { bootPiSession, disposePiSession } from "./helpers/pi-session.ts";

afterEach(disposePiSession);

const priced = (id: string, input: number, output: number) => ({
	id,
	type: "chat",
	cost: { text: { input: { price: input }, output: { price: output } } },
});

const CATALOG = [
	// In Pi's bundle at 0/0: the endpoint's price wins.
	priced("big-pickle", 3, 9),
	priced("new-paid", 2, 8),
	priced("new-zero", 0, 0),
	priced("paid-despite-free-name", 2, 8),
	{ id: "new-unpriced", type: "chat" },
	{ id: "new-model-free", type: "chat" },
];

async function shown(freeOnly: boolean) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request) =>
			String(input instanceof Request ? input.url : input) ===
			"https://opencode.ai/inference/v1/models"
				? Response.json({ data: CATALOG })
				: new Response(null, { status: 503 }),
		),
	);
	const { runtime } = await bootPiSession({
		config: { free_only: freeOnly },
		auth: { opencode: { type: "api_key", key: "k" } },
	});
	await vi.waitFor(
		() => expect(runtime.getModel("opencode-free", "new-zero")).toBeDefined(),
		8_000,
	);
	return runtime.getModels("opencode-free");
}

it("shows published prices, also for a model it already knew", async () => {
	const costs = Object.fromEntries(
		(await shown(false)).map((model) => [
			model.id,
			[model.cost.input, model.cost.output],
		]),
	);
	expect(costs).toMatchObject({
		"big-pickle": [3, 9],
		"new-paid": [2, 8],
		"new-zero": [0, 0],
	});
});

it("lists as free what is published at $0, or unpriced and named free", async () => {
	expect((await shown(true)).map((model) => model.id).sort()).toEqual([
		"new-model-free",
		"new-zero",
	]);
});
