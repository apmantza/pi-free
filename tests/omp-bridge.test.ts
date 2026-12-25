/**
 * Legacy-host provider bridge (#543, #557).
 *
 * Recurrence this prevents: the bridge discriminator sniffed
 * `pi.registerProvider.length`, but stock Pi's extension-facing
 * `registerProvider(providerOrName, config)` overload ALSO has `.length 2`
 * (it dispatches on `typeof providerOrName`), so the arity check routed the
 * standard host down the legacy `(id, config)` path — regressing every
 * supported host while trying to fix Oh My Pi. Mocks (`vi.fn()`, length 0)
 * masked it, and the bridge shipped with 0% coverage.
 *
 * The rule is now source-verified instead of sniffed: a host exposing
 * `registerNativeProvider` speaks native objects; otherwise OMP is
 * detected by its own API members (`registerFileWriteFallback`, injected
 * `arktype` shim — both confirmed in can1357/oh-my-pi
 * `packages/coding-agent/src/extensibility/extensions/types.ts` and both
 * absent from the installed stock-Pi bundle). `oh_my_pi_compat` /
 * `OH_MY_PI_COMPAT` remains as a force-legacy override. Stock Pi keeps the
 * native single-arg call byte-for-byte.
 */
import type { Provider } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockIsOhMyPiCompat = vi.hoisted(() => vi.fn(() => false));
const mockKey = vi.hoisted(() =>
	vi.fn((_id: string): string | undefined => "probe-key"),
);

vi.mock("../config.ts", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return {
		...actual,
		isOhMyPiCompat: () => mockIsOhMyPiCompat(),
		getProviderApiKey: (id: string) => mockKey(id),
	};
});

vi.mock("../lib/logger.ts", () => ({
	createLogger: () => ({
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	}),
}));

import { saveConfig } from "../config.ts";
import {
	registerNativeProvider,
	shouldUseLegacyProviderBridge,
} from "../lib/native-provider.ts";

function makeProvider(overrides: object = {}): Provider {
	return {
		id: "probe-provider",
		name: "Probe",
		baseUrl: "https://example.invalid/v1",
		auth: {},
		getModels: () => [
			{ id: "probe-a", name: "Probe A" },
			{ id: "probe-b", name: "Probe B" },
		],
		filterModels: (models: unknown[]) => models,
		refreshModels: async () => {},
		stream: (() => {}) as never,
		streamSimple: (() => {}) as never,
		...overrides,
	} as unknown as Provider;
}

/** Stock-Pi-shaped host: dual (providerOrName, config) overload, length 2. */
function makeStockPi() {
	const registerProvider = vi.fn(
		(_providerOrName: unknown, _config?: unknown) => {},
	);
	return {
		pi: { registerProvider } as unknown as ExtensionAPI,
		registerProvider,
	};
}

/** Legacy-only host: two-arg registration, no native capability. */
function makeLegacyPi() {
	const registerProvider = vi.fn((_id: string, _config: unknown) => {});
	return {
		pi: { registerProvider, on: vi.fn() } as unknown as ExtensionAPI,
		registerProvider,
	};
}

/**
 * OMP-shaped host: legacy-only registration plus the OMP-specific API
 * members the auto-detect keys on (see shouldUseLegacyProviderBridge).
 */
function makeOmpPi() {
	const registerProvider = vi.fn(
		(_id: string, _config: unknown, _sourceId?: unknown) => {},
	);
	const unregisterProvider = vi.fn((_id: string) => {});
	const refreshDiscoverableProviders = vi.fn(
		async (_ids: string[], _strategy: string) => {},
	);
	const listed: { provider: string; id: string; cost: object }[] = [];
	let sessionStart: ((event: unknown, ctx: unknown) => void) | undefined;
	return {
		pi: {
			registerProvider,
			unregisterProvider,
			on: (_event: string, handler: typeof sessionStart) => {
				sessionStart = handler;
			},
			registerFileWriteFallback: vi.fn(),
			arktype: {},
		} as unknown as ExtensionAPI,
		registerProvider,
		unregisterProvider,
		refreshDiscoverableProviders,
		listed,
		startSession: (settled = Promise.resolve()) =>
			sessionStart?.(
				{},
				{
					modelRegistry: {
						refreshDiscoverableProviders,
						getAll: () => listed,
						awaitInitialBackgroundRefresh: () => settled,
					},
				},
			),
	};
}

/** The list callback of the host's nth registration. */
function fetcherOf(host: ReturnType<typeof makeOmpPi>, nth: number) {
	const [, config] = host.registerProvider.mock.calls[nth] as unknown as [
		string,
		{ fetchDynamicModels: () => Promise<unknown[]> },
	];
	return config.fetchDynamicModels;
}

beforeEach(() => {
	vi.clearAllMocks();
	mockIsOhMyPiCompat.mockReturnValue(false);
	mockKey.mockReturnValue("probe-key");
});

describe("shouldUseLegacyProviderBridge (#557)", () => {
	it("is false on a stock-shaped host even though registerProvider.length is 2", () => {
		const { pi, registerProvider } = makeStockPi();
		// The production path this guards: the dual overload has length 2.
		expect(registerProvider.length).toBe(2);
		expect(shouldUseLegacyProviderBridge(pi)).toBe(false);
	});

	it("is false on a legacy host unless the compat flag opts in", () => {
		const { pi } = makeLegacyPi();
		expect(shouldUseLegacyProviderBridge(pi)).toBe(false);
	});

	it("auto-detects an OMP-shaped host with no flag set", () => {
		// No opt-in: the OMP API markers alone select the bridge.
		const { pi } = makeOmpPi();
		expect(shouldUseLegacyProviderBridge(pi)).toBe(true);
	});

	it("needs both OMP markers — one alone stays native (unknown-host default)", () => {
		const oneMarker = {
			registerProvider: vi.fn(),
			registerFileWriteFallback: vi.fn(),
		} as unknown as ExtensionAPI;
		expect(shouldUseLegacyProviderBridge(oneMarker)).toBe(false);
	});

	it("is true on a legacy host once the compat flag opts in", () => {
		mockIsOhMyPiCompat.mockReturnValue(true);
		const { pi } = makeLegacyPi();
		expect(shouldUseLegacyProviderBridge(pi)).toBe(true);
	});

	it("is false when the host exposes registerNativeProvider and no flag is set", () => {
		const pi = {
			registerProvider: vi.fn(),
			registerNativeProvider: vi.fn(),
		} as unknown as ExtensionAPI;
		expect(shouldUseLegacyProviderBridge(pi)).toBe(false);
	});

	it("prefers native capability over OMP markers", () => {
		// A future OMP that gains native registration must take the native
		// path even though the legacy markers are still present.
		const pi = {
			registerProvider: vi.fn(),
			registerNativeProvider: vi.fn(),
			registerFileWriteFallback: vi.fn(),
			arktype: {},
		} as unknown as ExtensionAPI;
		expect(shouldUseLegacyProviderBridge(pi)).toBe(false);
	});
});

describe("registerNativeProvider (#557)", () => {
	it("registers the native Provider (single arg) on stock Pi (flag off)", () => {
		const { pi, registerProvider } = makeStockPi();
		const provider = makeProvider();

		registerNativeProvider(pi, provider);

		// Native form: one Provider argument carrying the provider's own
		// auth and lifecycle; only getModels is the visible view (#672).
		expect(registerProvider).toHaveBeenCalledTimes(1);
		expect(registerProvider.mock.calls[0]).toHaveLength(1);
		expect(registerProvider).toHaveBeenCalledWith(
			expect.objectContaining({
				id: provider.id,
				auth: provider.auth,
				refreshModels: provider.refreshModels,
			}),
		);
	});

	it("registers the native Provider on a legacy host with the flag off (status quo: native default)", () => {
		const { pi, registerProvider } = makeLegacyPi();
		const provider = makeProvider();

		registerNativeProvider(pi, provider);

		expect(registerProvider).toHaveBeenCalledTimes(1);
		expect(registerProvider.mock.calls[0]).toHaveLength(1);
		expect(registerProvider).toHaveBeenCalledWith(
			expect.objectContaining({
				id: provider.id,
				auth: provider.auth,
				refreshModels: provider.refreshModels,
			}),
		);
	});

	it("bridges an OMP-shaped host with no flag set (auto-detect)", () => {
		const { pi, registerProvider } = makeOmpPi();

		registerNativeProvider(pi, makeProvider());

		expect(registerProvider).toHaveBeenCalledTimes(1);
		const [id, config] = registerProvider.mock.calls[0] as [
			string,
			Record<string, unknown>,
		];
		expect(id).toBe("probe-provider");
		expect(config.api).toBe("openai-completions");
		expect(config.models).toHaveLength(2);
	});

	it("bridges to (id, config) on a legacy host with the flag on", () => {
		mockIsOhMyPiCompat.mockReturnValue(true);
		const { pi, registerProvider } = makeLegacyPi();

		registerNativeProvider(pi, makeProvider());

		expect(registerProvider).toHaveBeenCalledTimes(1);
		const [id, config] = registerProvider.mock.calls[0] as [
			string,
			Record<string, unknown>,
		];
		expect(id).toBe("probe-provider");
		expect(config.api).toBe("openai-completions");
		expect(config.baseUrl).toBe("https://example.invalid/v1");
		expect(config.models).toHaveLength(2);
		expect(config.apiKey).toBe("probe-key");
		expect(config.oauth).toBeUndefined();
	});

	it("registers the models of a provider with only a browser login (#770)", () => {
		// The host accepts models with a login instead of a key; without them
		// a logged-in user would see none until the first refresh.
		mockKey.mockReturnValueOnce(undefined);
		const { pi, registerProvider } = makeOmpPi();
		const provider = makeProvider();
		registerNativeProvider(pi, {
			...provider,
			auth: { oauth: { name: "Probe", login: async () => ({}) } },
		} as unknown as Provider);
		const config = registerProvider.mock.calls[0]![1] as Record<
			string,
			unknown
		>;
		expect(config.apiKey).toBeUndefined();
		expect(config.oauth).toBeDefined();
		expect(config.models).toHaveLength(2);
	});

	it("never hands the host a key nobody configured (#770)", () => {
		// Recurrence: Oh My Pi got the text "placeholder" as the key, even with a
		// real one configured, and sent it with every chat request.
		mockKey.mockReturnValue(undefined);
		const { pi, registerProvider } = makeOmpPi();

		registerNativeProvider(pi, makeProvider());
		registerNativeProvider(pi, makeProvider({ id: "llm7" }));

		const [keyed, llm7] = registerProvider.mock.calls.map(
			([, config]) => config as { apiKey?: string; models: unknown[] },
		);
		// The host refuses models without a key; it asks for them later.
		expect([keyed?.apiKey, keyed?.models.length]).toEqual([undefined, 0]);
		// LLM7 serves chat to any key.
		expect([llm7?.apiKey, llm7?.models.length]).toEqual(["unused", 2]);
	});

	it("fetches the list with the key the host will chat with (#770)", async () => {
		// Recurrence: a key saved in Oh My Pi was ignored, so a provider with a
		// keyed catalog listed nothing.
		const { pi, registerProvider } = makeOmpPi();
		const refreshModels = vi.fn(async (_context: unknown) => {});
		registerNativeProvider(pi, makeProvider({ refreshModels }));
		const [, config] = registerProvider.mock.calls[0] as unknown as [
			string,
			{ fetchDynamicModels: (key?: string) => Promise<unknown[]> },
		];

		await config.fetchDynamicModels("saved-in-omp");
		await config.fetchDynamicModels(undefined);

		expect(
			refreshModels.mock.calls.map(
				([context]) => (context as { credential?: unknown }).credential,
			),
		).toEqual([{ type: "api_key", key: "saved-in-omp" }, undefined]);
	});

	it("fetchDynamicModels delegates to refreshModels and retains on failure", async () => {
		mockIsOhMyPiCompat.mockReturnValue(true);
		const { pi, registerProvider } = makeLegacyPi();
		const provider = makeProvider();
		const refreshModels = vi.fn(async () => {});
		provider.refreshModels = refreshModels as never;

		registerNativeProvider(pi, provider);

		const [, config] = registerProvider.mock.calls[0] as [
			string,
			{ fetchDynamicModels: () => Promise<unknown[]> },
		];
		await expect(config.fetchDynamicModels()).resolves.toHaveLength(2);
		expect(refreshModels).toHaveBeenCalledTimes(1);

		refreshModels.mockRejectedValueOnce(new Error("network down"));
		await expect(config.fetchDynamicModels()).resolves.toHaveLength(2);
	});

	it("hands the legacy host the narrowed view, at load and on fetch (#766)", async () => {
		// Recurrence: the bridge read the complete catalog, so hidden models
		// (once the fetchers stopped dropping them) and paid models in the
		// free view both reached Oh My Pi.
		const { pi, registerProvider } = makeOmpPi();
		const provider = makeProvider();
		provider.filterModels = (models) =>
			models.filter((model) => model.id !== "probe-b");

		registerNativeProvider(pi, provider);

		const [, config] = registerProvider.mock.calls[0] as unknown as [
			string,
			{
				models: { id: string }[];
				fetchDynamicModels: () => Promise<{ id: string }[]>;
			},
		];
		expect(config.models.map((model) => model.id)).toEqual(["probe-a"]);
		const fetched = await config.fetchDynamicModels();
		expect(fetched.map((model) => model.id)).toEqual(["probe-a"]);
	});

	it("has the host drop its rows and its saved list when the view changes (#791)", async () => {
		// Recurrence: Oh My Pi ignores a registration without models, so
		// /hide-provider changed nothing, and it reuses a saved list for two
		// hours, so a restart brought hidden and paid models back.
		const host = makeOmpPi();
		const refreshModels = vi.fn(async () => {});
		const provider = makeProvider({ refreshModels });
		registerNativeProvider(host.pi, provider);
		// While the host loads, a registration is just that.
		registerNativeProvider(host.pi, provider);
		expect(host.unregisterProvider).not.toHaveBeenCalled();
		expect(host.refreshDiscoverableProviders).not.toHaveBeenCalled();

		host.startSession();
		provider.filterModels = () => [];
		registerNativeProvider(host.pi, provider);

		expect(host.unregisterProvider.mock.calls).toEqual([["probe-provider"]]);
		expect(host.refreshDiscoverableProviders.mock.calls).toEqual([
			[["probe-provider"], "online"],
		]);
		const [dropped] = host.unregisterProvider.mock.invocationCallOrder;
		const added = host.registerProvider.mock.invocationCallOrder[2];
		const [asked] = host.refreshDiscoverableProviders.mock.invocationCallOrder;
		expect(dropped).toBeLessThan(added!);
		expect(added).toBeLessThan(asked!);

		// The catalog did not change: /toggle-free would send 27 requests.
		const fetchList = fetcherOf(host, 2);
		expect(await fetchList()).toEqual([]);
		expect(refreshModels).not.toHaveBeenCalled();
		await fetchList();
		expect(refreshModels).toHaveBeenCalledTimes(1);
	});

	it("fetches on a changed view when it holds no catalog yet (#791)", async () => {
		// After a restart the host shows its saved list and never asked pi-free.
		const host = makeOmpPi();
		const refreshModels = vi.fn(async () => {});
		const provider = makeProvider({ refreshModels, getModels: () => [] });
		registerNativeProvider(host.pi, provider);
		host.startSession();
		registerNativeProvider(host.pi, provider);
		await fetcherOf(host, 1)();
		expect(refreshModels).toHaveBeenCalledTimes(1);
	});

	it("answers an unknown catalog with an empty list", async () => {
		// Recurrence: failing here instead left Oh My Pi's own rows in the free
		// view (217 for Venice) at every start without a working connection.
		const host = makeOmpPi();
		registerNativeProvider(host.pi, makeProvider({ getModels: () => [] }));
		await expect(fetcherOf(host, 0)()).resolves.toEqual([]);
	});

	it.each([
		["a priced model the view leaves out", 1, "x", ["probe-provider"]],
		["only its own $0 models", 0, "x", []],
		["a hidden $0 model", 0, "hidden-one", ["probe-provider"]],
	])(
		"after a restart, asks again when the host lists %s (#791)",
		async (_label, price, id, asked) => {
			// Recurrence: Oh My Pi ships rows for some of our ids and forgets an
			// empty answer at a restart: hide Kilo, restart, and 823 models were back.
			await saveConfig({ hidden_models: ["probe-provider/hidden-one"] });
			const host = makeOmpPi();
			const provider = makeProvider();
			provider.filterModels = () => [];
			registerNativeProvider(host.pi, provider);
			let settle = () => {};
			host.startSession(new Promise<void>((resolve) => (settle = resolve)));
			host.listed.push(
				{ provider: "probe-provider", id, cost: { input: price, output: 0 } },
				{ provider: "other", id: "y", cost: { input: 9, output: 9 } },
			);
			await new Promise((resolve) => setTimeout(resolve, 0));
			// The host's own refresh may still replace its rows.
			expect(host.refreshDiscoverableProviders).not.toHaveBeenCalled();
			settle();
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(
				host.refreshDiscoverableProviders.mock.calls.flatMap(([ids]) => ids),
			).toEqual(asked);
		},
	);
});
