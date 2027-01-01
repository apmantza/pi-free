/**
 * A limit the provider's API declares wins over models.dev.
 *
 * Recurrence: placeholders were recognized by value, so a declared 128,000,
 * 16,384 or 4,096 was taken for one and overwritten. Kilo's qwen/qwen3-32b
 * declares 128,000 and was published with another host's 40,960.
 *
 * Only HTTP is stubbed: every row goes through the provider's real fetcher.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearModelsDevMetaCache } from "../lib/model-metadata.ts";
import { PROVIDER_DEFINITIONS } from "../providers/definitions.ts";

const ID = "vendor/some-model";
const text = { input_modalities: ["text"], output_modalities: ["text"] };

interface Case {
	provider: string;
	/** A chat row that declares no limits. */
	row: Record<string, unknown>;
	/** The same limits in the provider's own field names. */
	declare: (context: number, output: number) => Record<string, unknown>;
	/** Routeway publishes no output limit. */
	declaresOutput?: false;
	/** Cline and ZenMux have an estimate of their own instead. */
	fillsOutput?: false;
}

const openRouterLimits = (context: number, output: number) => ({
	context_length: context,
	top_provider: { max_completion_tokens: output },
});

const CASES: Case[] = [
	{
		provider: "kilo",
		row: {
			architecture: text,
			supported_parameters: ["tools"],
			pricing: { prompt: "0", completion: "0" },
		},
		declare: openRouterLimits,
	},
	// Its adapter wrote the placeholders into the row, where they read as
	// declared: 33 live models lost their output limit that way.
	{
		provider: "trustedrouter",
		row: { architecture: text },
		declare: openRouterLimits,
	},
	{
		provider: "cline",
		row: { architecture: text, supported_parameters: ["tools"] },
		declare: openRouterLimits,
		fillsOutput: false,
	},
	{
		provider: "orcarouter",
		row: { architecture: text, supported_parameters: ["tools"] },
		declare: openRouterLimits,
	},
	{
		provider: "gmi",
		row: {},
		declare: (context_length, max_completion_tokens) => ({
			context_length,
			max_completion_tokens,
		}),
	},
	{
		provider: "xkiro",
		row: { capabilities: { tools: true } },
		declare: (context_length, max_output_tokens) => ({
			context_length,
			max_output_tokens,
		}),
	},
	{
		provider: "novita",
		row: { status: 1, model_type: "chat", features: ["function-calling"] },
		declare: (context_size, max_output_tokens) => ({
			context_size,
			max_output_tokens,
		}),
	},
	{
		provider: "deepinfra",
		row: {},
		declare: (context_length, max_tokens) => ({
			metadata: { context_length, max_tokens, tags: ["chat"] },
		}),
	},
	{
		provider: "zenmux",
		row: { input_modalities: ["text"], output_modalities: ["text"] },
		declare: (context_length, max_tokens) => ({ context_length, max_tokens }),
		fillsOutput: false,
	},
	{
		provider: "routeway",
		row: { type: "chat.completions", capabilities: { function_call: true } },
		declare: (context_length) => ({ context_length }),
		declaresOutput: false,
	},
];

// Listed by another host only, so the wider lookup is covered too.
const MODELS_DEV = {
	other: {
		id: "other",
		models: {
			[ID]: { id: ID, name: ID, limit: { context: 777_777, output: 77_777 } },
		},
	},
};

async function fetched(provider: string, row: Record<string, unknown>) {
	const definition = PROVIDER_DEFINITIONS.find(
		(d) => d.providerId === provider,
	)!;
	const catalog = async (input: string | URL | Request) =>
		String(input).includes("recommended-models")
			? Response.json({ free: [] })
			: Response.json({ data: [{ id: ID, name: ID, ...row }] });
	const models = await definition.fetchModels("key", undefined, catalog);
	return models.find((m) => m.id === ID)!;
}

describe.each(CASES)("$provider limits", (c) => {
	beforeEach(() => {
		clearModelsDevMetaCache();
		vi.stubGlobal("fetch", async () => Response.json(MODELS_DEV));
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		clearModelsDevMetaCache();
	});

	it.each([
		[128_000, 16_384],
		[4_096, 4_096],
	])("keeps a declared %i context and %i output", async (context, output) => {
		const row = { ...c.row, ...c.declare(context, output) };
		const model = await fetched(c.provider, row);
		expect(model.contextWindow).toBe(context);
		if (c.declaresOutput !== false) expect(model.maxTokens).toBe(output);
	});

	// 0 is how OrcaRouter, FastRouter and Requesty say "not published".
	it.each([
		["missing", undefined],
		["0", 0],
	])("takes a %s context from models.dev", async (_name, context) => {
		const declared = c.declare(context as number, 9_000);
		const model = await fetched(c.provider, { ...c.row, ...declared });
		expect(model.contextWindow).toBe(777_777);
	});

	if (c.fillsOutput !== false)
		it("takes a missing output limit from models.dev", async () => {
			const declared = c.declare(9_000, undefined as never);
			const model = await fetched(c.provider, { ...c.row, ...declared });
			expect(model.maxTokens).toBe(77_777);
		});
});
