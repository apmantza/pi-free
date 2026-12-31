/**
 * TokenRouter request shaping through the real path: the native provider's
 * catalog refresh (fetchTokenRouterModels + createNativeOpenAIProvider),
 * pi-ai's real Chat Completions request builder, and the
 * `before_provider_request` handler the extension registers, wired through
 * pi-ai's `onPayload` the way Pi's runner wires it. Only HTTP is stubbed.
 *
 * Catalog rows follow TokenRouter's `/v1/models` shape (id, object, created,
 * owned_by, supported_endpoint_types); the catalog needs a key, so they are
 * not a live capture.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { describe, expect, it, vi } from "vitest";
import {
	refreshNativeCatalog,
	sentRequestBody,
	useCatalogHttp,
} from "./helpers/native-catalog.ts";

const row = (id: string) => ({
	id,
	object: "model",
	created: 0,
	owned_by: "tokenrouter",
	supported_endpoint_types: ["openai"],
});

const CATALOG = {
	data: [row("MiniMax-M3"), row("deepseek-v4-flash")],
};

const http = useCatalogHttp("api.tokenrouter.com", () => CATALOG, [
	"TOKENROUTER_API_KEY",
]);

type Handler = (event: unknown, ctx: unknown) => unknown;

async function registerExtension() {
	const mod = await import("../providers/tokenrouter/tokenrouter.ts");
	const handlers = new Map<string, Handler>();
	const pi = {
		registerProvider: vi.fn(),
		registerCommand: vi.fn(),
		on: (event: string, handler: Handler) => handlers.set(event, handler),
	} as unknown as ExtensionAPI;
	await mod.default(pi);
	return { mod, handlers };
}

async function setup(): Promise<{
	send: (id: string, reasoning?: string) => Promise<Record<string, unknown>>;
}> {
	const { mod, handlers } = await registerExtension();
	const onRequest = handlers.get("before_provider_request");
	expect(onRequest).toBeDefined();
	const { all } = await refreshNativeCatalog(mod.tokenRouterProviderOptions);
	const models = new Map<string, Model<Api>>(all.map((m) => [m.id, m]));
	const send = (id: string, reasoning?: string) => {
		const model = models.get(id)!;
		return sentRequestBody(http, model, reasoning, (payload) =>
			onRequest!({ type: "before_provider_request", payload }, { model }),
		);
	};
	return { send };
}

describe("TokenRouter wire payloads", () => {
	// Evidence for #690: MiniMax-M3 carries no proxy compat, so pi-ai's
	// builder never emits a `thinking` object for it and the former
	// `enabled -> adaptive` rewrite (#229) could not fire; it was removed.
	// MiniMax still reasons by default (its inline <think> output is
	// extracted on message_end) and its effort is clamped.
	it("sends MiniMax-M3 no thinking object and a clamped effort", async () => {
		const { send } = await setup();
		const body = await send("MiniMax-M3", "high");
		expect(body).not.toHaveProperty("thinking");
		expect(body.reasoning_effort).toBe("xhigh");
	});

	// Recurrence (#824): TokenRouter validates strictly now and answered every
	// request with `400: Unsupported parameter(s): reasoning_split`.
	it("sends no reasoning_split, which the gateway rejects", async () => {
		const { send } = await setup();
		for (const id of ["MiniMax-M3", "deepseek-v4-flash"])
			expect(await send(id, "high")).not.toHaveProperty("reasoning_split");
	});

	// Pins the compat strip: DeepSeek-style proxy compat sends pi-ai's
	// `thinking` object and, with `supportsReasoningEffort` off, no effort.
	it("sends DeepSeek models thinking and no reasoning_effort", async () => {
		const { send } = await setup();
		const body = await send("deepseek-v4-flash", "high");
		expect(body.thinking).toEqual({ type: "enabled" });
		expect(body).not.toHaveProperty("reasoning_effort");
	});

	// Recurrence (e71be8f, 2026-08-21): pi-ai sent effort values the route
	// rejects (`400: reasoning_effort must be low, medium, or xhigh`).
	it("clamps every Pi level onto the gateway's accepted efforts", async () => {
		const { send } = await setup();
		const sent: Record<string, unknown> = {};
		for (const level of ["minimal", "low", "medium", "high", "xhigh"]) {
			sent[level] = (await send("MiniMax-M3", level)).reasoning_effort;
		}
		expect(sent).toEqual({
			minimal: "low",
			low: "low",
			medium: "medium",
			high: "xhigh",
			xhigh: "xhigh",
		});
	});
});

/**
 * Replacement content the registered `message_end` hook returns for a reply,
 * or undefined when it leaves the message alone.
 */
async function replacedContent(modelId: string, ...texts: string[]) {
	const { handlers } = await registerExtension();
	const result = handlers.get("message_end")!(
		{
			type: "message_end",
			message: {
				role: "assistant",
				provider: "tokenrouter",
				model: modelId,
				content: texts.map((text) => ({ type: "text", text })),
			},
		},
		{ model: { provider: "tokenrouter", id: modelId } },
	) as { message: { content: unknown[] } } | undefined;
	return result?.message.content;
}

const CODE =
	"Use this:\n\n```py\ndef f():\n    if x:\n\treturn  1\n\n\n\ndef g(): ...\n```\n";

describe("TokenRouter message_end", () => {
	// Recurrence (#243 onwards): the MiniMax cleanup ran on every TokenRouter
	// model, so a DeepSeek or Claude reply lost its code indentation.
	it("leaves non-MiniMax replies alone, tags included", async () => {
		expect(await replacedContent("deepseek-v4-flash", CODE)).toBeUndefined();
		expect(
			await replacedContent(
				"deepseek-v4-flash",
				"<think>shown by the model on purpose</think>ok",
			),
		).toBeUndefined();
	});

	// Recurrence (#243 onwards): runs of spaces and tabs were collapsed even
	// in replies that carried no reasoning tag.
	it("leaves untagged MiniMax replies alone", async () => {
		expect(await replacedContent("MiniMax-M3", CODE)).toBeUndefined();
	});

	// Recurrence (654d579): a " thinking"/" response" tag pair matched ordinary
	// English and moved the rest of the reply into a thinking block.
	it("keeps prose containing 'thinking' visible", async () => {
		for (const text of [
			"I was thinking about it. The fix is below.",
			"I was thinking of a response that works.",
			" thinking about the response time, use a cache.",
		]) {
			expect(await replacedContent("MiniMax-M3", text)).toBeUndefined();
		}
	});

	// Recurrence (#243): MiniMax-M3 reasoning leaked into the visible reply as
	// inline <think> tags; extraction must not reformat the code around them.
	it("extracts MiniMax <think> tags and preserves visible whitespace", async () => {
		expect(
			await replacedContent(
				"MiniMax-M3",
				`<think>\nLet me explore.\n</think>\n\n${CODE}`,
			),
		).toEqual([
			{ type: "text", text: CODE },
			{ type: "thinking", thinking: "Let me explore." },
		]);
		// The first visible line keeps its own indentation.
		expect(
			await replacedContent("MiniMax-M3", "<think>a</think>\n    indented\n"),
		).toEqual([
			{ type: "text", text: "    indented\n" },
			{ type: "thinking", thinking: "a" },
		]);
	});

	// Recurrence: one tagged block must not reformat its untagged siblings,
	// which the pre-fix rewrite collapsed along with it.
	it("leaves untagged blocks of a tagged MiniMax reply alone", async () => {
		expect(
			await replacedContent("MiniMax-M3", "\n\n  kept", "<think>a</think>b"),
		).toEqual([
			{ type: "text", text: "\n\n  kept" },
			{ type: "text", text: "b" },
			{ type: "thinking", thinking: "a" },
		]);
	});

	// Recurrence (#243): several blocks, an unclosed tag, and an empty pair all
	// reached the user as raw tags.
	it("handles multiple, unclosed and empty MiniMax think tags", async () => {
		expect(
			await replacedContent(
				"MiniMax-M3",
				"<think>first</think>text<think>second</think>",
			),
		).toEqual([
			{ type: "text", text: "text" },
			{ type: "thinking", thinking: "first\n\nsecond" },
		]);
		expect(await replacedContent("MiniMax-M3", "<think>dangling")).toEqual([
			{ type: "thinking", thinking: "dangling" },
		]);
		expect(
			await replacedContent("MiniMax-M3", "<think>\n</think>\n\nHi"),
		).toEqual([{ type: "text", text: "Hi" }]);
	});
});
