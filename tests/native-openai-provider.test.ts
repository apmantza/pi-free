import type {
	Api,
	Model,
	ModelsStoreEntry,
	ProviderModelsStore,
	RefreshModelsContext,
} from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ChatModelConfig } from "../lib/types.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetGlobalFreeOnly = vi.hoisted(() => vi.fn(() => true));
// Effective-view seam: mirrors the real resolveModelView default (follow the
// global when no test pins a view); individual tests pin "free"/"all".
const mockResolveModelView = vi.hoisted(() =>
	vi.fn((_providerId: string): "free" | "all" =>
		mockGetGlobalFreeOnly() ? "free" : "all",
	),
);
const mockSaveConfig = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("../config.ts", () => ({
	saveConfig: mockSaveConfig,
	isOhMyPiCompat: () => false,
	applyHidden: (models: unknown[]) => models,
}));
vi.mock("../lib/registry.ts", () => ({
	getGlobalFreeOnly: () => mockGetGlobalFreeOnly(),
	resolveModelView: (...args: [string]) => mockResolveModelView(...args),
	isFreeModel: (m: { name: string }) => /free/i.test(m.name),
	registerWithGlobalToggle: vi.fn(),
}));
vi.mock("../provider-helper.ts", () => ({
	enhanceWithScores: (models: ChatModelConfig[]) => models,
}));
const mockLoggerWarn = vi.hoisted(() => vi.fn());
const mockLoggerError = vi.hoisted(() => vi.fn());
vi.mock("../lib/logger.ts", () => ({
	createLogger: () => ({
		info: vi.fn(),
		warn: mockLoggerWarn,
		error: mockLoggerError,
		debug: vi.fn(),
	}),
}));
vi.mock("../lib/session-start-metrics.ts", () => ({
	wrapSessionStartHandler: (_id: string, handler: unknown) => handler,
}));

import {
	createNativeApiKeyAuth,
	createNativeOpenAIProvider,
	registerNativeOpenAIProvider,
	refreshNativeProviderModels,
} from "../lib/native-provider.ts";

function model(id: string, name: string): ChatModelConfig {
	return {
		id,
		name,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 32_000,
		maxTokens: 4_096,
	};
}

function makeStore(seed?: ModelsStoreEntry): {
	store: ProviderModelsStore;
	written: ModelsStoreEntry[];
} {
	let entry = seed;
	const written: ModelsStoreEntry[] = [];
	return {
		store: {
			read: async () => entry,
			write: async (next: ModelsStoreEntry) => {
				entry = next;
				written.push(next);
			},
			delete: async () => {
				entry = undefined;
			},
		},
		written,
	};
}

function context(
	store: ProviderModelsStore,
	overrides: Partial<RefreshModelsContext> = {},
): RefreshModelsContext {
	return { store, allowNetwork: false, ...overrides } as RefreshModelsContext;
}

const options = {
	providerId: "test-native",
	name: "Test Native",
	baseUrl: "https://example.test/v1",
	auth: createNativeApiKeyAuth({
		name: "Test API key",
		prompt: "Test API key",
		source: "TEST_API_KEY",
		getApiKey: () => "ambient-key",
	}),
	getApiKey: () => "ambient-key",
	initialModels: [model("free", "Free model"), model("paid", "Paid model")],
	fetchModels: async (
		_key: string,
		_signal?: AbortSignal,
	): Promise<ChatModelConfig[]> => [],
};

beforeEach(() => {
	vi.clearAllMocks();
	mockGetGlobalFreeOnly.mockReturnValue(true);
	mockResolveModelView.mockImplementation(() =>
		mockGetGlobalFreeOnly() ? "free" : "all",
	);
});

describe("gateway compat (developer role)", () => {
	const compatOf = (m: unknown) =>
		(m as { compat?: unknown }).compat as {
			supportsStore?: boolean;
			supportsDeveloperRole?: boolean;
		};

	it("stamps supportsDeveloperRole:false on ingested models", () => {
		const handle = createNativeOpenAIProvider(options);
		handle.ingest([model("m1", "M1")], [model("m1", "M1")]);

		expect(compatOf(handle.stored.all[0]!).supportsDeveloperRole).toBe(false);
	});

	it("preserves existing compat while forcing the role flag off", () => {
		const handle = createNativeOpenAIProvider(options);
		const withCompat = {
			...model("m1", "M1"),
			compat: { supportsStore: false, supportsDeveloperRole: true },
		} as ChatModelConfig;
		handle.ingest([withCompat], [withCompat]);

		expect(compatOf(handle.stored.all[0]!).supportsStore).toBe(false);
		expect(compatOf(handle.stored.all[0]!).supportsDeveloperRole).toBe(false);
	});

	it("re-stamps models restored from a pre-fix store entry", async () => {
		const { store } = makeStore({
			models: [
				{
					...model("legacy", "Legacy"),
					provider: "test-native",
					api: "openai-completions",
					baseUrl: "https://example.test/v1",
				},
			],
			checkedAt: Date.now(),
		} as unknown as ModelsStoreEntry);
		const handle = createNativeOpenAIProvider(options);

		await handle.provider.refreshModels?.(context(store));

		expect(
			compatOf(handle.provider.getModels()[0]!).supportsDeveloperRole,
		).toBe(false);
	});
});

describe("createNativeApiKeyAuth", () => {
	it("prefers stored keys and supports native login", async () => {
		const prompt = vi.fn(async () => "prompted-key");
		const auth = createNativeApiKeyAuth({
			name: "Test API key",
			prompt: "Enter test key",
			source: "TEST_API_KEY",
			getApiKey: () => "ambient-key",
		});

		expect(
			await auth.apiKey?.resolve({
				ctx: {} as never,
				credential: { type: "api_key", key: "stored-key" },
				signal: new AbortController().signal,
			} as never),
		).toMatchObject({ auth: { apiKey: "stored-key" } });
		const apiKeyAuth = auth.apiKey;
		if (!apiKeyAuth?.login) throw new Error("API-key login was not created");
		expect(await apiKeyAuth.login({ prompt } as never)).toEqual({
			type: "api_key",
			key: "prompted-key",
		});
	});
});

describe("createNativeOpenAIProvider", () => {
	it("restores offline and exposes the selected free view", async () => {
		const { store } = makeStore({
			models: [
				{
					...model("stored-free", "Stored free"),
					provider: "test-native",
					api: "openai-completions",
					baseUrl: "https://example.test/v1",
				},
			],
			checkedAt: Date.now(),
		} as unknown as ModelsStoreEntry);
		const handle = createNativeOpenAIProvider(options);

		await handle.provider.refreshModels?.(context(store));

		expect(handle.provider.getModels().map((item) => item.id)).toEqual([
			"stored-free",
		]);
		expect(handle.provider.getModels()[0]!.provider).toBe("test-native");
	});

	it("supports native-store-only initialization without a legacy cache", () => {
		const handle = createNativeOpenAIProvider({
			...options,
			initialModels: undefined,
		});

		expect(handle.provider.getModels()).toEqual([]);
	});

	// Recurrence: a fresh install has an empty store, and an unreadable one
	// looks the same; either must not empty the list the picker starts with.
	it("keeps its initial models when the store is empty or cannot be read", async () => {
		const broken = {
			read: async () => {
				throw new Error("disk on fire");
			},
		} as unknown as ProviderModelsStore;
		for (const store of [makeStore().store, broken]) {
			const { provider } = createNativeOpenAIProvider(options);
			await provider.refreshModels?.(context(store));
			expect(provider.getModels().map(({ id }) => id)).toEqual([
				"free",
				"paid",
			]);
		}
	});

	// NOTE (RPC migration): filter-view behavior (free/all/persisted
	// views is proven live by rpc-session-check; restart isolation needs
	// no test (per-instance closure variable). View resolution itself is
	// pinned in registry-provider-overrides.test.ts.

	// NOTE (RPC migration): filter-view behavior is proven live by
	// rpc-session-check (managed zero-paid + toggle phases incl.
	// persistence). View resolution itself is pinned in
	// registry-provider-overrides.test.ts against the real resolver.
	describe("persist filtered views (#519)", () => {
		const freeOnly = { id: "f", name: "free stuff" };
		const paidOnly = { id: "p", name: "paid stuff" };

		async function runPersist(view: "free" | "all") {
			mockResolveModelView.mockReturnValue(view);
			const persisted: Array<{
				persist?: { models: readonly unknown[] };
			}> = [];
			const published: unknown[][] = [];
			const publish = vi.fn(
				async (publication: {
					persist?: { models: readonly unknown[] };
					update?: () => void;
				}) => {
					persisted.push(publication);
					publication.update?.();
					return true;
				},
			);
			await refreshNativeProviderModels(
				"test-native",
				{
					allowNetwork: true,
					credential: { type: "api_key", key: "stored-key" },
					publish,
					signal: new AbortController().signal,
				} as unknown as RefreshModelsContext,
				() => {},
				async () => [freeOnly, paidOnly] as never[],
				(models: unknown[]) => {
					published.push(models);
				},
			);
			return { persisted, published };
		}

		it("persists only free models under a free view", async () => {
			const { persisted, published } = await runPersist("free");
			// Disk stays small (the #519 structuredClone sink scales with
			// this list); memory still takes the complete catalog.
			expect(persisted).toHaveLength(1);
			// Each record carries its verdict judged against the complete
			// catalog, so a restore never re-judges the subset alone (#672).
			expect(persisted[0]!.persist?.models).toEqual([
				{ ...freeOnly, _freeKnown: true, _isFree: true },
			]);
			expect(published).toEqual([[freeOnly, paidOnly]]);
		});

		it("persists the complete catalog under an all view", async () => {
			const { persisted, published } = await runPersist("all");
			expect(persisted).toHaveLength(1);
			expect(persisted[0]!.persist?.models).toEqual([
				{ ...freeOnly, _freeKnown: true, _isFree: true },
				{ ...paidOnly, _freeKnown: true, _isFree: false },
			]);
			expect(published).toEqual([[freeOnly, paidOnly]]);
		});
	});

	it("supports Pi 0.84 stored/publish model lifecycle", async () => {
		// All-view: this pins publish mechanics, not view filtering (pinned
		// in the persist-filtered-views block above).
		mockResolveModelView.mockReturnValue("all");
		const controller = new AbortController();
		const publish = vi.fn(
			async (publication: {
				persist?: { models: readonly unknown[]; checkedAt: number };
				update?: () => void;
			}) => {
				publication.update?.();
				return true;
			},
		);
		const handle = createNativeOpenAIProvider({
			...options,
			fetchModels: async () => [model("modern", "Modern model")],
		});

		await handle.provider.refreshModels?.({
			allowNetwork: true,
			credential: { type: "api_key", key: "stored-key" },
			stored: undefined,
			publish,
			signal: controller.signal,
		} as unknown as RefreshModelsContext);

		expect(publish).toHaveBeenCalledOnce();
		expect(publish.mock.calls[0]![0].persist?.models[0]).toMatchObject({
			id: "modern",
		});
		expect(handle.provider.getModels()[0]!.id).toBe("modern");
	});

	it("does not apply a stale Pi 0.84 publication", async () => {
		const publish = vi.fn(async () => false);
		const handle = createNativeOpenAIProvider({
			...options,
			fetchModels: async () => [model("stale", "Stale model")],
		});

		await handle.provider.refreshModels?.({
			allowNetwork: true,
			credential: { type: "api_key", key: "stored-key" },
			stored: undefined,
			publish,
			signal: new AbortController().signal,
		} as unknown as RefreshModelsContext);

		expect(publish).toHaveBeenCalledOnce();
		expect(handle.provider.getModels().map((item) => item.id)).toEqual([
			"free",
			"paid",
		]);
	});

	it("fetches with the effective key and persists native models", async () => {
		const controller = new AbortController();
		const fetchModels = vi.fn(async (key: string, signal?: AbortSignal) => {
			expect(key).toBe("stored-key");
			expect(signal).toBe(controller.signal);
			return [model("fresh-free", "Fresh free")];
		});
		const { store, written } = makeStore();
		const handle = createNativeOpenAIProvider({
			...options,
			fetchModels,
		});

		await handle.provider.refreshModels?.(
			context(store, {
				allowNetwork: true,
				credential: { type: "api_key", key: "stored-key" },
				signal: controller.signal,
			}),
		);

		expect(fetchModels).toHaveBeenCalledOnce();
		expect(written).toHaveLength(1);
		expect(written[0]!.models[0]!).toMatchObject({
			id: "fresh-free",
			provider: "test-native",
			api: "openai-completions",
		});
	});

	it("registers one stable provider object and shared lifecycle hooks", async () => {
		const registerProvider = vi.fn();
		const registerCommand = vi.fn();
		const on = vi.fn();
		const pi = {
			registerProvider,
			registerCommand,
			on,
		} as unknown as ExtensionAPI;

		registerNativeOpenAIProvider(pi, options);
		registerNativeOpenAIProvider(pi, options);

		expect(registerProvider).toHaveBeenCalledTimes(2);
		expect(registerProvider.mock.calls[0]![0].id).toBe("test-native");
		expect(registerCommand).toHaveBeenCalledWith(
			"toggle-test-native",
			expect.any(Object),
		);
		expect(on).toHaveBeenCalledOnce();
		expect(on).toHaveBeenCalledWith("session_start", expect.any(Function));

		const refresh = vi.fn(async () => ({ errors: new Map() }));
		const sessionHandler = on.mock.calls[0]![1] as (
			event: unknown,
			context: { modelRegistry: { refresh: typeof refresh } },
		) => Promise<void>;
		await sessionHandler({}, { modelRegistry: { refresh } });
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("suppresses expected abort errors without logging a failure (#419)", async () => {
		// Pi 0.84 aborts a superseded refresh; cancellation must not surface as
		// a visible provider failure. fetchModels rejects mid-flight while the
		// signal is already aborted.
		const controller = new AbortController();
		const { store, written } = makeStore({
			models: [
				{
					...model("stored", "Stored"),
					provider: "test-native",
					api: "openai-completions",
					baseUrl: "https://example.test/v1",
				},
			],
			checkedAt: 123,
		} as unknown as ModelsStoreEntry);
		const onRestore = vi.fn();
		const onFetched = vi.fn();
		const fetchModels = vi.fn(async () => {
			controller.abort();
			throw new Error("This operation was aborted");
		});

		await refreshNativeProviderModels(
			"test-native",
			context(store, {
				allowNetwork: true,
				signal: controller.signal,
			}),
			onRestore,
			fetchModels,
			onFetched,
		);

		expect(fetchModels).toHaveBeenCalledOnce();
		// No failure was logged at warn or error level.
		expect(mockLoggerWarn).not.toHaveBeenCalledWith(
			expect.stringContaining("Failed to refresh"),
			expect.anything(),
		);
		// The previous catalog is retained: nothing was persisted over it.
		expect(onFetched).not.toHaveBeenCalled();
		expect(written).toHaveLength(0);
		// Offline restore still served the stored snapshot.
		expect(onRestore).toHaveBeenCalledWith(
			expect.arrayContaining([expect.objectContaining({ id: "stored" })]),
		);
	});

	it("still logs a real fetch failure when the signal is not aborted", async () => {
		// The guard must be narrow: a genuine provider/network failure (signal
		// live) IS logged so it isn't hidden behind a cancelled-signal heuristic.
		const { store } = makeStore();
		const fetchModels = vi.fn(async () => {
			throw new Error("boom: network unreachable");
		});

		await refreshNativeProviderModels(
			"test-native",
			context(store, {
				allowNetwork: true,
				signal: new AbortController().signal,
			}),
			vi.fn(),
			fetchModels,
			vi.fn(),
		);

		expect(mockLoggerWarn).toHaveBeenCalledWith(
			expect.stringContaining("Failed to refresh"),
			expect.objectContaining({ error: expect.stringContaining("boom") }),
		);
	});

	it("records abort/empty-retain/ok refresh outcomes in startup timing (M1)", async () => {
		const startup = await import("../lib/startup-timing.ts");
		startup.beginStartup();

		// Abort: signal aborted before the fetch — counted, never logged.
		const controller = new AbortController();
		controller.abort();
		await refreshNativeProviderModels(
			"test-native",
			context(makeStore().store, {
				allowNetwork: true,
				signal: controller.signal,
			}),
			vi.fn(),
			vi.fn(
				async () =>
					[
						{
							...model("m", "M"),
							provider: "test-native",
							api: "openai-completions",
							baseUrl: "https://example.test/v1",
						},
					] as Model<Api>[],
			),
			vi.fn(),
		);

		// Empty retain: fetch returns 0 models — previous list retained.
		await refreshNativeProviderModels(
			"test-native",
			context(makeStore().store, { allowNetwork: true }),
			vi.fn(),
			vi.fn(async () => []),
			vi.fn(),
		);

		// Ok: fetch publishes 2 models.
		await refreshNativeProviderModels(
			"test-native",
			context(makeStore().store, { allowNetwork: true }),
			vi.fn(),
			vi.fn(
				async () =>
					[
						{
							...model("m1", "M1"),
							provider: "test-native",
							api: "openai-completions",
							baseUrl: "https://example.test/v1",
						},
						{
							...model("m2", "M2"),
							provider: "test-native",
							api: "openai-completions",
							baseUrl: "https://example.test/v1",
						},
					] as Model<Api>[],
			),
			vi.fn(),
		);

		const summary = startup.getStartupSummary();
		const entry = summary.cacheNetwork.find(
			(e) => e.provider === "test-native",
		);
		expect(entry).toMatchObject({
			aborts: 1,
			emptyRetains: 1,
			refreshOks: 1,
			lastRefreshModelCount: 2,
		});
		// Aborts are expected — the abort path must not log as a failure.
		expect(mockLoggerWarn).not.toHaveBeenCalledWith(
			expect.stringContaining("Failed to refresh"),
			expect.anything(),
		);
	});

	it("records a store restore with checkedAt age (M1) and flags stale stores (Mn2)", async () => {
		const startup = await import("../lib/startup-timing.ts");
		startup.beginStartup();

		const { store } = makeStore({
			models: [
				{
					...model("stored", "Stored"),
					provider: "test-native",
					api: "openai-completions",
					baseUrl: "https://example.test/v1",
				},
			],
			checkedAt: Date.now() - 2 * 60 * 60 * 1000, // 2h old
		} as unknown as ModelsStoreEntry);

		await refreshNativeProviderModels(
			"test-native",
			context(store, { allowNetwork: false }),
			vi.fn(),
			vi.fn(async () => []),
			vi.fn(),
		);

		const entry = startup
			.getStartupSummary()
			.cacheNetwork.find((e) => e.provider === "test-native");
		expect(entry?.restoredCount).toBe(1);
		expect(entry?.storeAgeMs).toBeLessThan(3 * 60 * 60 * 1000);
		expect(entry?.storeAgeMs).toBeGreaterThan(60 * 60 * 1000);
	});
});

// Recurrence (#708): a stale stored credential silently shadowed the
// config-file key and every refresh 401'd with a log line that did not say
// which key produced the token. The shared refresh-failure log must carry
// the key source (stored / env / config-file), and a failed generation
// must stamp completion so the refresh nudge stops retrying it (#708 minor).
describe("refresh failure key source (#708)", () => {
	async function runThrowingRefresh(
		extra: Partial<RefreshModelsContext>,
		providerOptions: Partial<typeof options> = {},
	) {
		const { store } = makeStore();
		const handle = createNativeOpenAIProvider({
			...options,
			...providerOptions,
			fetchModels: async () => {
				throw new Error("test-native API error: 401");
			},
		});
		await handle.provider.refreshModels?.(
			context(store, {
				allowNetwork: true,
				signal: new AbortController().signal,
				...extra,
			}),
		);
		const failureCall = mockLoggerWarn.mock.calls.find(
			([msg]) => typeof msg === "string" && msg.includes("Failed to refresh"),
		);
		return failureCall?.[1] as
			| { error?: string; keySource?: string }
			| undefined;
	}

	it("names a stored credential as the key source", async () => {
		const meta = await runThrowingRefresh({
			credential: { type: "api_key", key: "stored-key" },
		});
		expect(meta?.keySource).toBe("stored");
	});

	it("names the env var when the ambient key comes from it", async () => {
		vi.stubEnv("TEST_API_KEY", "env-key");
		try {
			const meta = await runThrowingRefresh({}, { getApiKey: () => "env-key" });
			expect(meta?.keySource).toBe("env");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("names the config file when no env var is set", async () => {
		vi.stubEnv("TEST_API_KEY", "");
		try {
			const meta = await runThrowingRefresh(
				{},
				{ getApiKey: () => "file-key" },
			);
			expect(meta?.keySource).toBe("config-file");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("records a network failure for a throwing fetch (nudge completion stamp)", async () => {
		const startup = await import("../lib/startup-timing.ts");
		startup.beginStartup();
		await runThrowingRefresh({
			credential: { type: "api_key", key: "stored-key" },
		});
		const entry = startup
			.getStartupSummary()
			.cacheNetwork.find((e) => e.provider === "test-native");
		expect(entry?.networkFailures).toBeGreaterThanOrEqual(1);
	});
});
