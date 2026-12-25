import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	registerNativeOpenAIProvider: vi.fn(),
}));

vi.mock("../lib/native-provider.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../lib/native-provider.ts")>()),
	registerNativeOpenAIProvider: (...args: unknown[]) =>
		mocks.registerNativeOpenAIProvider(...args),
}));

import fastrouterProvider from "../providers/fastrouter/fastrouter.ts";

beforeEach(() => {
	vi.clearAllMocks();
});

describe("FastRouter native provider", () => {
	it("registers one native provider", () => {
		const pi = {} as ExtensionAPI;
		fastrouterProvider(pi);

		expect(mocks.registerNativeOpenAIProvider).toHaveBeenCalledWith(
			pi,
			expect.objectContaining({
				providerId: "fastrouter",
				baseUrl: "https://api.fastrouter.ai/api/v1",
			}),
		);
	});
});
