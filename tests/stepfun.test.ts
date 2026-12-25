import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	fetchModels: vi.fn(async (_args: unknown) => [{ id: "step-3.7-flash" }]),
	registerNativeOpenAIProvider: vi.fn(),
}));

vi.mock("../lib/util.ts", () => ({
	fetchOpenAICompatibleModels: (...args: unknown[]) => mocks.fetchModels(args),
}));
vi.mock("../lib/native-provider.ts", () => ({
	registerNativeOpenAIProvider: (...args: unknown[]) =>
		mocks.registerNativeOpenAIProvider(...args),
}));

import stepfunProvider from "../providers/stepfun/stepfun.ts";
import { fetchStepfunModels } from "../providers/stepfun/stepfun-models.ts";

beforeEach(() => {
	vi.clearAllMocks();
});

describe("StepFun native provider", () => {
	it("registers StepFun through the native OpenAI lifecycle", () => {
		const pi = {} as ExtensionAPI;
		stepfunProvider(pi);

		expect(mocks.registerNativeOpenAIProvider).toHaveBeenCalledWith(
			pi,
			expect.objectContaining({
				providerId: "stepfun",
				name: "StepFun",
				baseUrl: "https://api.stepfun.ai/step_plan/v1",
			}),
		);
	});

	it("fetches models using Pi's native refresh inputs", async () => {
		const signal = new AbortController().signal;
		await fetchStepfunModels("test-key", signal);

		expect(mocks.fetchModels).toHaveBeenCalledWith([
			"stepfun",
			"https://api.stepfun.ai/step_plan/v1",
			"test-key",
			expect.objectContaining({ contextWindow: 128_000, maxTokens: 16_384 }),
			undefined,
			signal,
			undefined, // keySource (#708): absent outside the native refresh closure
		]);
	});
});
