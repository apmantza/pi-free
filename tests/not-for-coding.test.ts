/**
 * Models no gateway field marks as unusable for a coding agent (#774, #775).
 *
 * Recurrences this prevents: `scaledown/toolcall:free`, which never returns
 * text, sat in the free view of Kilo, Cline and OpenRouter, and safety
 * classifiers in the full view of six gateways. Ids are as published by the
 * live catalogs on 2026-12-25.
 */
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { expect, it } from "vitest";
import { filterNativeModels } from "../lib/native-provider.ts";
import { isOpenRouterFreeModel } from "../lib/openrouter-free-view.ts";

const UNUSABLE = [
	"scaledown/toolcall:free",
	"scaledown/toolcall",
	"scaledown/toolcall-fast",
	"meta-llama/Llama-Guard-4-12B",
	"meta-llama/llama-guard-4-12b",
	"openai/gpt-oss-safeguard-20b",
	"openai/gpt-oss-safeguard-120b",
	"bedrock/gpt-oss-safeguard-120b@us-east-1",
	"nvidia/nemotron-3.5-content-safety",
	"qwen/qwen3guard-gen-0.6b",
	"qwen/qwen3guard-gen-4b",
	"qwen/qwen3guard-gen-8b",
	"qwen/qwen-mt-plus",
	"qwen/qwen-mt-lite",
	"qwen/qwen-mt-flash",
	"google/gemini-2.5-flash-image",
	"cohere/command-a-translate",
	"cohere/command-a-translate-08-2025",
	"scaledown/summarize",
	"scaledown/scaledown-extract-1",
	"nvidia/nemotron-3.5-decision",
	"qwen/qwen-vl-ocr",
	"meta/muse-voice-transcribe-1.0",
	"google/gemini-2.5-flash-image-preview",
];
const USABLE = [
	"openai/gpt-oss-120b:free",
	"nvidia/nemotron-3-super-120b-a12b",
	"google/gemini-2.5-flash",
	"meta-llama/llama-4-scout",
];
const model = (id: string) =>
	({ id, name: id, cost: { input: 0, output: 0 } }) as Model<Api>;

it.each(UNUSABLE)("no native provider lists %s", (id) => {
	const models = [model(id), ...USABLE.map(model)];
	expect(
		filterNativeModels("kilo", models, {
			freeModels: models as never,
			forceFree: true,
		}).map((m) => m.id),
	).toEqual(USABLE);
});

it("OpenRouter's free view leaves out the $0 model that returns no text", () => {
	const row = { cost: { input: 0, output: 0 } };
	expect(
		isOpenRouterFreeModel({
			...row,
			id: "scaledown/toolcall:free",
			name: "ScaleDown: Toolcall (free)",
		}),
	).toBe(false);
	expect(
		isOpenRouterFreeModel({
			...row,
			id: "openai/gpt-oss-120b:free",
			name: "OpenAI: gpt-oss-120b (free)",
		}),
	).toBe(true);
});
