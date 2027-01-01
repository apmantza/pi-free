import { describe, expect, it, vi } from "vitest";
import {
	enhanceModelNameWithIntelligenceIndex,
	findHardcodedBenchmark,
	getHardcodedScore,
} from "../provider-failover/benchmark-lookup.ts";

// The shipped catalog holds whatever Artificial Analysis scores this month, so
// these cases run on fixed entries: a refresh that drops a model is not a bug.
vi.mock("../provider-failover/hardcoded-benchmarks.ts", () => ({
	HARDCODED_BENCHMARKS: Object.fromEntries(
		(
			[
				["gemini-2.5-pro", "Gemini 2.5 Pro", 30],
				["kimi-k2.6", "Kimi K2.6", 28],
				["glm-5.4-low", "GLM-5.4 (Low)", 27],
				["glm-5.4-max", "GLM-5.4 (Max)", 37],
				["qwen4-max", "Qwen4 Max", 39],
				["mimo-v2.6-pro", "MiMo-V2.6-Pro", 27],
				["tencent-hy4", "Tencent Hy4", 32],
				["command-a+", "Command A+", 6],
				["deepseek-v4.1-flash-1214-max", "DeepSeek V4.1 Flash 1214 (Max)", 40],
				["deepseek-v4.1-flash-1017-max", "DeepSeek V4.1 Flash 1017 (Max)", 31],
			] as const
		).map(([key, originalModel, intelligenceIndex]) => [
			key,
			{ intelligenceIndex, originalModel, lastUpdated: "2027-01-01" },
		]),
	),
}));

describe("Benchmark Lookup", () => {
	describe("enhanceModelNameWithIntelligenceIndex", () => {
		it("should not throw for models with NVIDIA prefixes", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Meta Llama 3 70B",
					"meta/llama-3-70b",
					"nvidia",
				),
			).not.toThrow();
		});

		it("should not throw for models with Cloudflare @cf prefix", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Llama 3 8B",
					"@cf/meta/llama-3-8b",
					"cloudflare",
				),
			).not.toThrow();
		});

		it("should not throw for OpenRouter :free suffix", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"GPT-4o",
					"openai/gpt-4o:free",
					"openrouter",
				),
			).not.toThrow();
		});

		it("should not throw for Ollama colon format", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Llama 3",
					"llama3:latest",
					"ollama",
				),
			).not.toThrow();
		});

		it("should not throw for Groq numeric suffix", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Mixtral 8x7B",
					"mixtral-8x7b-32768",
					"groq",
				),
			).not.toThrow();
		});

		it("should not throw for Groq -versatile suffix", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Llama 3.1 70B",
					"llama-3.1-70b-versatile",
					"groq",
				),
			).not.toThrow();
		});

		it("should not throw for Cerebras llama format", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Llama 3.1 8B",
					"llama3.1-8b",
					"cerebras",
				),
			).not.toThrow();
		});

		it("should not throw for Mistral -latest suffix", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Mistral Large",
					"mistral-large-latest",
					"mistral",
				),
			).not.toThrow();
		});

		it("should not throw for models with date suffixes", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"GPT-4o",
					"gpt-4o-20250514",
					"openai",
				),
			).not.toThrow();
		});

		it("should not throw for models with version suffixes", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Claude 3.5",
					"claude-3-5-sonnet-v1.1",
					"anthropic",
				),
			).not.toThrow();
		});

		it("should not throw for models with fp/bf suffixes", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Llama 3 70B",
					"llama-3-70b-fp16",
					"nvidia",
				),
			).not.toThrow();
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Llama 3 70B",
					"llama-3-70b-bf16",
					"nvidia",
				),
			).not.toThrow();
		});

		it("should not throw for models with -it suffix", () => {
			expect(() =>
				enhanceModelNameWithIntelligenceIndex(
					"Gemma 2 9B",
					"gemma-2-9b-it",
					"google",
				),
			).not.toThrow();
		});

		it("should return enhanced name with Intelligence Index score when matched", () => {
			const result = enhanceModelNameWithIntelligenceIndex(
				"Gemini 2.5 Pro",
				"gemini-2.5-pro",
				"google",
			);
			expect(result).toMatch(/\[II:\s*\d+(\.\d+)?\]/);
		});

		it("should return original name when no match", () => {
			const result = enhanceModelNameWithIntelligenceIndex(
				"Some Unknown Model",
				"unknown-model-xyz",
				"test",
			);
			expect(result).toBe("Some Unknown Model");
		});
	});

	describe("findHardcodedBenchmark", () => {
		it("should find benchmark for exact model name", () => {
			const result = findHardcodedBenchmark(
				"Gemini 2.5 Pro",
				"gemini-2.5-pro",
				"google",
			);
			expect(result).not.toBeNull();
			expect(typeof result?.intelligenceIndex).toBe("number");
			expect(result!.intelligenceIndex).toBeGreaterThan(0);
			expect(result!.intelligenceIndex).toBeLessThanOrEqual(100);
		});

		it("should return null for unknown models", () => {
			const result = findHardcodedBenchmark(
				"Unknown Model",
				"unknown-model",
				"test",
			);
			expect(result).toBeNull();
		});

		it("should use models.dev hints for opaque gateway IDs", () => {
			expect(
				findHardcodedBenchmark("Opaque Gateway Model", "opaque-id", "gateway"),
			).toBeNull();

			const result = findHardcodedBenchmark(
				"Opaque Gateway Model",
				"opaque-id",
				"gateway",
				{
					id: "moonshotai/Kimi-K2.6",
					name: "Kimi K2.6",
					family: "kimi-k2",
					provider: "moonshotai",
				},
			);

			expect(result).not.toBeNull();
			expect(typeof result!.intelligenceIndex).toBe("number");
			expect(result!.intelligenceIndex).toBeGreaterThan(0);
			expect(result!.intelligenceIndex).toBeLessThanOrEqual(100);
			expect(result?.originalModel).toBe("Kimi K2.6");
		});

		it("should ignore non-matching family-only hints in prefix fallback", () => {
			const result = findHardcodedBenchmark(
				"Opaque Gateway Model",
				"opaque-id",
				"gateway",
				{ family: "this-fam-does-not-exist-12345" },
			);

			expect(result).toBeNull();
		});
	});

	describe("getHardcodedScore", () => {
		it("should return a score for known models", () => {
			const score = getHardcodedScore(
				"Gemini 2.5 Pro",
				"gemini-2.5-pro",
				"google",
			);
			expect(score).not.toBeNull();
			expect(typeof score).toBe("number");
		});

		it("should return null for unknown models", () => {
			const score = getHardcodedScore("Unknown", "unknown", "test");
			expect(score).toBeNull();
		});

		it("should return a score from models.dev hints", () => {
			const score = getHardcodedScore(
				"Opaque Gateway Model",
				"opaque-id",
				"gateway",
				{ id: "moonshotai/Kimi-K2.6" },
			);
			expect(typeof score).toBe("number");
			expect(score).toBeGreaterThan(0);
			expect(score).toBeLessThanOrEqual(100);
		});
	});

	// Recurrence: on the 123-model catalog of 2027-01-01, DeepSeek V3.2 took
	// V4.1's score, MiMo V2.5 took V2.6's and the 1017 build took the 1214
	// build's; "GLM-5.4" skipped its "(Max)" score for the low-effort one.
	describe("which score a model gets", () => {
		it.each([
			["z-ai/glm-5.4", 37],
			["deepseek/deepseek-v4.1-flash", 40],
			["deepseek/deepseek-v4.1-flash-1017", 31],
			["deepseek-v4.1-flash-1214-free", 40],
			["deepseek-v4.1-flash-1017:free", 31],
			["deepseek-v4.1-flash:1017", 31],
			["xiaomi/mimo-v2.6-pro", 27],
		])("%s scores %d", (id, score) => {
			expect(getHardcodedScore("", id, "gateway")).toBe(score);
		});

		// The catalog spells these as their display names, not as their ids.
		it.each([
			["tencent/hy4", "Tencent Hy4", 32],
			["tencent/hy4:free", "Tencent: Hy4 (free)", 32],
			["cohere/command-a-plus", "Cohere: Command A+", 6],
			["tencent/hy4.1-flash", "Tencent Hy4.1 Flash", null],
		])("%s named %s scores %s", (id, name, score) => {
			expect(getHardcodedScore(name, id, "gateway")).toBe(score);
		});

		// Auto-fallback ranks the stored names, which already carry the label.
		// Without this a model scored by its name ranked as unscored.
		it.each([
			["tencent/hy4", "Tencent Hy4"],
			["tencent/hy4:free", "Tencent: Hy4 (free)"],
		])("%s keeps its score once its name is labelled", (id, name) => {
			const labelled = enhanceModelNameWithIntelligenceIndex(
				name,
				id,
				"gateway",
			);
			expect(labelled).toBe(`${name} [II: 32.0]`);
			expect(getHardcodedScore(labelled, id, "gateway")).toBe(32);
		});

		it.each(["deepseek/deepseek-v3.2", "xiaomi/mimo-v2.5-free", "qwen/qwen4"])(
			"%s has no score of its own and borrows none",
			(id) => {
				expect(getHardcodedScore("", id, "gateway")).toBeNull();
			},
		);
	});

	describe("models.dev match hints", () => {
		it("should enhance names using models.dev hints", () => {
			const name = enhanceModelNameWithIntelligenceIndex(
				"Opaque Gateway Model",
				"opaque-id",
				"gateway",
				{ id: "moonshotai/Kimi-K2.6" },
			);
			expect(name).toMatch(/Opaque Gateway Model \[II:\s*\d+(\.\d+)?\]/);
		});

		it("should enhance names using models.dev name-only hints", () => {
			const name = enhanceModelNameWithIntelligenceIndex(
				"Opaque Gateway Model",
				"opaque-id",
				"gateway",
				{ name: "Kimi K2.6" },
			);
			expect(name).toMatch(/Opaque Gateway Model \[II:\s*\d+(\.\d+)?\]/);
		});

		it("should leave names unchanged when hints do not match", () => {
			const name = enhanceModelNameWithIntelligenceIndex(
				"Opaque Gateway Model",
				"opaque-id",
				"gateway",
				{ id: "unknown-canonical-model" },
			);
			expect(name).toBe("Opaque Gateway Model");
		});
	});

	describe("replaceAll regex global flag", () => {
		it("should not use replaceAll with non-global RegExp in benchmark-lookup.ts", () => {
			// This test prevents regression of the TypeError:
			// "String.prototype.replaceAll called with a non-global RegExp argument"
			const fs = require("node:fs");
			const path = require("node:path");
			const filePath = path.join(
				__dirname,
				"..",
				"provider-failover",
				"benchmark-lookup.ts",
			);
			const content = fs.readFileSync(filePath, "utf-8");

			// Find all replaceAll calls with regex literals
			const replaceAllRegex = /\.replaceAll\(\/[^/]+\/[^g,]*,/g;
			const matches = content.match(replaceAllRegex) || [];

			// Filter out false positives where 'g' might be present but not captured
			const nonGlobalMatches = matches.filter(
				(m: string) => !m.includes("/g,"),
			);

			if (nonGlobalMatches.length > 0) {
				throw new Error(
					`Found replaceAll calls with non-global RegExp in benchmark-lookup.ts:\n${nonGlobalMatches.join("\n")}`,
				);
			}

			expect(nonGlobalMatches).toHaveLength(0);
		});
	});
});
