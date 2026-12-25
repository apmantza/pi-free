// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import {
	cleanModelName,
	computeRetryBackoffMs,
	fetchWithRetry,
	fetchWithTimeout,
	isUsableModel,
	logWarning,
	mapOpenRouterModel,
	MAX_RETRY_BACKOFF_MS,
	parseModelResponse,
	withFetchDeadline,
	withSignal,
} from "../lib/util.ts";

describe("Utility Functions", () => {
	describe("logWarning", () => {
		it("should log warning with provider and message", () => {
			// logWarning now uses lib/logger.ts internally
			// This test verifies it doesn't throw
			expect(() =>
				logWarning("test-provider", "Test warning message"),
			).not.toThrow();
		});

		it("should include error details when provided", () => {
			const testError = new Error("Test error");
			expect(() =>
				logWarning("test-provider", "Test warning", testError),
			).not.toThrow();
		});
	});

	describe("isUsableModel", () => {
		it("should return true for normal model IDs", () => {
			expect(isUsableModel("gpt-4")).toBe(true);
			expect(isUsableModel("claude-3-opus")).toBe(true);
			expect(isUsableModel("llama-3-70b")).toBe(true);
		});

		it("should return false for test models", () => {
			expect(isUsableModel("gpt-4-test")).toBe(false);
			expect(isUsableModel("test-model")).toBe(false);
		});

		it("should return false for debug models", () => {
			expect(isUsableModel("gpt-4-debug")).toBe(false);
			expect(isUsableModel("debug-llama")).toBe(false);
		});

		it("should handle case variations", () => {
			expect(isUsableModel("GPT-4-Test")).toBe(true); // Case sensitive check
			expect(isUsableModel("model-TEST")).toBe(true);
		});

		it("should filter by minimum size", () => {
			// 70b model should pass 70B minimum
			expect(isUsableModel("llama-3-70b", 70)).toBe(true);
			// 8b model should fail 70B minimum
			expect(isUsableModel("llama-3-8b", 70)).toBe(false);
			// 405b model should pass
			expect(isUsableModel("llama-3-405b", 70)).toBe(true);
		});

		it("should handle MoE model sizes", () => {
			// 8x22b = 176b total, should pass 70B
			expect(isUsableModel("mixtral-8x22b", 70)).toBe(true);
			// 8x7b = 56b total, should fail 70B
			expect(isUsableModel("mixtral-8x7b", 70)).toBe(false);
		});

		it("should skip size filter when minSizeB not provided", () => {
			expect(isUsableModel("tiny-llama")).toBe(true);
			expect(isUsableModel("llama-3-8b")).toBe(true);
		});
	});

	describe("cleanModelName", () => {
		it("should strip provider prefix with colon", () => {
			expect(cleanModelName("QWEN : Qwen2.5 72B Instruct")).toBe(
				"Qwen2.5 72B Instruct",
			);
			expect(cleanModelName("OpenAI : GPT-4")).toBe("GPT-4");
			expect(cleanModelName("Anthropic : Claude 3 Opus")).toBe("Claude 3 Opus");
		});

		it("should strip provider prefix with slash", () => {
			expect(cleanModelName("QWEN / Qwen2.5 Coder 32B Instruct")).toBe(
				"Qwen2.5 Coder 32B Instruct",
			);
			expect(cleanModelName("Meta / Llama 3 70B")).toBe("Llama 3 70B");
		});

		it("should handle varying whitespace around separator", () => {
			expect(cleanModelName("Provider:Model")).toBe("Model");
			expect(cleanModelName("Provider: Model")).toBe("Model");
			expect(cleanModelName("Provider :Model")).toBe("Model");
			expect(cleanModelName("Provider  :  Model")).toBe("Model");
		});

		it("should return original name when no separator", () => {
			expect(cleanModelName("GPT-4")).toBe("GPT-4");
			expect(cleanModelName("Claude 3 Opus")).toBe("Claude 3 Opus");
		});

		it("should trim whitespace", () => {
			expect(cleanModelName("  Model Name  ")).toBe("Model Name");
		});
	});

	describe("mapOpenRouterModel", () => {
		it("should map basic OpenRouter model", () => {
			const input = {
				id: "openai/gpt-4",
				name: "GPT-4",
				context_length: 8192,
				max_completion_tokens: 4096,
				pricing: {
					prompt: "0.03",
					completion: "0.06",
				},
				architecture: {
					input_modalities: ["text"],
					output_modalities: ["text"],
				},
			};

			const result = mapOpenRouterModel(input);

			expect(result.id).toBe("openai/gpt-4");
			expect(result.name).toBe("GPT-4");
			// USD per token in, USD per million tokens out (#678).
			expect(result.cost.input).toBe(30_000);
			expect(result.cost.output).toBe(60_000);
			expect(result.cost.cacheRead).toBe(0);
			expect(result.cost.cacheWrite).toBe(0);
			expect(result.contextWindow).toBe(8192);
			expect(result.maxTokens).toBe(4096);
			expect(result.reasoning).toBe(false);
			expect(result.input).toEqual(["text"]);
		});

		it("should clean provider prefix from model name", () => {
			const input = {
				id: "qwen/qwen-2.5-72b-instruct",
				name: "QWEN : Qwen2.5 72B Instruct",
				context_length: 128000,
				pricing: {
					prompt: "0",
					completion: "0",
				},
				architecture: {
					input_modalities: ["text"],
					output_modalities: ["text"],
				},
			};

			const result = mapOpenRouterModel(input);

			expect(result.id).toBe("qwen/qwen-2.5-72b-instruct");
			expect(result.name).toBe("Qwen2.5 72B Instruct");
		});

		it("should detect image input capability", () => {
			const input = {
				id: "openai/gpt-4-vision",
				name: "GPT-4 Vision",
				context_length: 128000,
				pricing: {
					prompt: "0.01",
					completion: "0.03",
				},
				architecture: {
					input_modalities: ["text", "image"],
					output_modalities: ["text"],
				},
			};

			const result = mapOpenRouterModel(input);

			expect(result.input).toEqual(["text", "image"]);
		});

		it("should handle free models (zero pricing)", () => {
			const input = {
				id: "meta-llama/llama-3.1-8b",
				name: "Llama 3.1 8B",
				context_length: 128000,
				pricing: {
					prompt: "0",
					completion: "0",
				},
				architecture: {
					input_modalities: ["text"],
					output_modalities: ["text"],
				},
			};

			const result = mapOpenRouterModel(input);

			expect(result.cost.input).toBe(0);
			expect(result.cost.output).toBe(0);
		});

		it("should preserve provider free flags when present", () => {
			const result = mapOpenRouterModel({
				id: "kilo-auto/free",
				name: "Auto Free",
				pricing: { prompt: "0", completion: "0" },
				isFree: true,
			});

			expect(
				(result as typeof result & { _freeKnown?: boolean })._freeKnown,
			).toBe(true);
			expect((result as typeof result & { _isFree?: boolean })._isFree).toBe(
				true,
			);
		});

		// #675: the live NaN costs came from `Number.parseFloat("")`; a
		// non-numeric price is the same unrecognized form and must read as
		// unknown pricing, not a NaN cost Pi multiplies into usage.
		it("treats a non-numeric price as unknown, never NaN", () => {
			const result = mapOpenRouterModel({
				id: "provider/model",
				name: "Model",
				pricing: { prompt: "n/a", completion: "0.000002" },
			});

			expect(result.cost.input).toBe(0);
			expect(
				(result as typeof result & { _pricingKnown?: boolean })._pricingKnown,
			).toBe(false);
		});

		it("should use default values when fields are missing", () => {
			const input = {
				id: "unknown/model",
				name: "Unknown Model",
			};

			const result = mapOpenRouterModel(
				input as unknown as Parameters<typeof mapOpenRouterModel>[0],
			);

			expect(result.contextWindow).toBe(4096);
			expect(result.maxTokens).toBe(4096);
			expect(result.cost.input).toBe(0);
			expect(result.cost.output).toBe(0);
		});

		it("should use top_provider max tokens when available", () => {
			const input = {
				id: "anthropic/claude-3-opus",
				name: "Claude 3 Opus",
				context_length: 200000,
				max_completion_tokens: null,
				top_provider: {
					max_completion_tokens: 4096,
				},
				pricing: {
					prompt: "0.015",
					completion: "0.075",
				},
				architecture: {
					input_modalities: ["text"],
					output_modalities: ["text"],
				},
			};

			const result = mapOpenRouterModel(input);

			expect(result.maxTokens).toBe(4096);
		});
	});

	describe("parseModelResponse", () => {
		it("should parse valid model response", async () => {
			const mockResponse = {
				ok: true,
				json: async () => ({ data: [{ id: "model-1" }, { id: "model-2" }] }),
			} as Response;

			const result = await parseModelResponse<{ id: string }>(
				mockResponse,
				"test-provider",
			);

			expect(result.data).toHaveLength(2);
			expect(result.data[0]!.id).toBe("model-1");
		});

		it("should throw on non-ok response", async () => {
			const mockResponse = {
				ok: false,
				status: 500,
				statusText: "Internal Server Error",
			} as Response;

			await expect(
				parseModelResponse(mockResponse, "test-provider"),
			).rejects.toThrow(
				"Failed to fetch test-provider models: 500 Internal Server Error",
			);
		});

		it("should throw on missing data array", async () => {
			const mockResponse = {
				ok: true,
				json: async () => ({ models: [] }), // Wrong property name
			} as Response;

			await expect(
				parseModelResponse(mockResponse, "test-provider"),
			).rejects.toThrow(
				"Invalid test-provider models response: missing data array",
			);
		});

		it("should throw on non-array data", async () => {
			const mockResponse = {
				ok: true,
				json: async () => ({ data: "not-an-array" }),
			} as Response;

			await expect(
				parseModelResponse(mockResponse, "test-provider"),
			).rejects.toThrow(
				"Invalid test-provider models response: missing data array",
			);
		});
	});

	describe("fetchWithTimeout", () => {
		it("should fetch successfully within timeout", async () => {
			// Mock fetch to return immediately
			globalThis.fetch = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
			} as Response);

			const result = await fetchWithTimeout(
				"https://api.example.com/data",
				{},
				5000,
			);

			expect(result.ok).toBe(true);
		});

		it("should pass headers and options to fetch", async () => {
			const fetchMock = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
			} as Response);
			globalThis.fetch = fetchMock;

			await fetchWithTimeout(
				"https://api.example.com/data",
				{
					headers: { Authorization: "Bearer token" },
					method: "POST",
				},
				5000,
			);

			expect(fetchMock).toHaveBeenCalledWith(
				"https://api.example.com/data",
				expect.objectContaining({
					headers: { Authorization: "Bearer token" },
					method: "POST",
					signal: expect.any(AbortSignal),
				}),
			);
		});

		it("propagates an upstream abort signal", async () => {
			const controller = new AbortController();
			const fetchMock = vi.fn(
				(_url: string | Request | URL, options?: RequestInit) =>
					new Promise<Response>((_resolve, reject) => {
						options?.signal?.addEventListener("abort", () =>
							reject(new Error("aborted")),
						);
					}),
			);
			globalThis.fetch = fetchMock;

			const request = fetchWithTimeout(
				"https://api.example.com/data",
				{ signal: controller.signal },
				5000,
			);
			controller.abort();

			await expect(request).rejects.toThrow("aborted");
		});
	});

	describe("fetchWithRetry", () => {
		it("should succeed on first attempt", async () => {
			globalThis.fetch = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
			} as Response);

			const result = await fetchWithRetry("https://api.example.com/data", {});

			expect(result.ok).toBe(true);
			expect(globalThis.fetch).toHaveBeenCalledTimes(1);
		});

		it("should retry on server error (5xx)", async () => {
			globalThis.fetch = vi
				.fn()
				.mockResolvedValueOnce({
					ok: false,
					status: 503,
				} as Response)
				.mockResolvedValueOnce({
					ok: true,
					status: 200,
				} as Response);

			const result = await fetchWithRetry(
				"https://api.example.com/data",
				{},
				3,
				100,
			);

			expect(result.ok).toBe(true);
			expect(globalThis.fetch).toHaveBeenCalledTimes(2);
		});

		it("should throw immediately on 429 rate limit", async () => {
			globalThis.fetch = vi.fn().mockResolvedValue({
				ok: false,
				status: 429,
			} as Response);

			await expect(
				fetchWithRetry("https://api.example.com/data", {}),
			).rejects.toThrow("Rate limited (429)");
		});

		it("should throw after max retries", async () => {
			globalThis.fetch = vi.fn().mockResolvedValue({
				ok: false,
				status: 500,
			} as Response);

			await expect(
				fetchWithRetry("https://api.example.com/data", {}, 2, 50),
			).rejects.toThrow();

			expect(globalThis.fetch).toHaveBeenCalledTimes(2);
		});

		it("should return non-retryable error response", async () => {
			// 400 Bad Request - should not retry
			globalThis.fetch = vi.fn().mockResolvedValue({
				ok: false,
				status: 400,
			} as Response);

			const result = await fetchWithRetry("https://api.example.com/data", {});

			expect(result.ok).toBe(false);
			expect(result.status).toBe(400);
			expect(globalThis.fetch).toHaveBeenCalledTimes(1);
		});
	});

	describe("computeRetryBackoffMs", () => {
		it("scales exponentially with the attempt and stays under the window", () => {
			const alwaysMax = () => 0.999999;
			expect(
				computeRetryBackoffMs(0, 1000, { random: alwaysMax }),
			).toBeLessThanOrEqual(1000);
			expect(
				computeRetryBackoffMs(1, 1000, { random: alwaysMax }),
			).toBeLessThanOrEqual(2000);
			expect(
				computeRetryBackoffMs(2, 1000, { random: alwaysMax }),
			).toBeLessThanOrEqual(4000);
		});

		it("caps the exponential growth at the configured maximum", () => {
			const alwaysMax = () => 0.999999;
			expect(
				computeRetryBackoffMs(20, 1000, { random: alwaysMax }),
			).toBeLessThanOrEqual(MAX_RETRY_BACKOFF_MS);
			expect(computeRetryBackoffMs(20, 1000, { random: () => 1 })).toBe(
				MAX_RETRY_BACKOFF_MS,
			);
			expect(
				computeRetryBackoffMs(0, 1000, { capMs: 500, random: () => 1 }),
			).toBe(500);
		});

		it("decorrelates concurrent retries via jitter", () => {
			const samples = new Set(
				Array.from({ length: 20 }, () => computeRetryBackoffMs(2, 1000)),
			);
			// 20 full-jitter draws colliding would be a ~0-probability event.
			expect(samples.size).toBeGreaterThan(1);
		});

		it("treats non-positive inputs as no backoff", () => {
			const alwaysMax = () => 0.999999;
			expect(
				computeRetryBackoffMs(-1, 1000, { random: alwaysMax }),
			).toBeLessThanOrEqual(1000);
			expect(computeRetryBackoffMs(0, 0, { random: alwaysMax })).toBe(0);
			expect(computeRetryBackoffMs(0, -50, { random: alwaysMax })).toBe(0);
		});
	});

	describe("withFetchDeadline", () => {
		it("resolves with the wrapped value when it settles before the deadline", async () => {
			await expect(
				withFetchDeadline(Promise.resolve("ok"), 1_000, "test"),
			).resolves.toBe("ok");
		});

		it("rejects with a timeout error when the deadline fires first", async () => {
			const never = new Promise<void>(() => {});
			await expect(withFetchDeadline(never, 20, "test")).rejects.toThrow(
				"test timed out after 20ms",
			);
		});

		it("propagates the wrapped rejection when it settles before the deadline", async () => {
			await expect(
				withFetchDeadline(Promise.reject(new Error("boom")), 1_000, "test"),
			).rejects.toThrow("boom");
		});

		it("is a passthrough when the deadline is non-positive", async () => {
			const p = Promise.resolve("passthrough");
			expect(withFetchDeadline(p, 0, "test")).toBe(p);
			await expect(withFetchDeadline(p, -1, "test")).resolves.toBe(
				"passthrough",
			);
		});
	});

	describe("withSignal", () => {
		// Pins the exactOptional contract: RequestInit is lib.dom (no
		// undefined members), so a missing signal is omitted, not assigned.
		it("omits the signal key when undefined", () => {
			const init = withSignal({ method: "GET" }, undefined);
			expect("signal" in init).toBe(false);
		});

		it("attaches a defined signal and returns the same object", () => {
			const controller = new AbortController();
			const init: RequestInit = { method: "GET" };
			expect(withSignal(init, controller.signal)).toBe(init);
			expect(init.signal).toBe(controller.signal);
		});
	});
});
