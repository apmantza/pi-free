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

vi.mock("../config.ts", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return {
		...actual,
		isOhMyPiCompat: () => mockIsOhMyPiCompat(),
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

import {
	registerNativeProvider,
	shouldUseLegacyProviderBridge,
} from "../lib/native-provider.ts";

function makeProvider(): Provider {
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
	const refreshProvider = vi.fn(async (_id: string, _strategy: string) => {});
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
		refreshProvider,
		startSession: () =>
			sessionStart?.({}, { modelRegistry: { refreshProvider } }),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	mockIsOhMyPiCompat.mockReturnValue(false);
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
		// No auth anywhere: inert sentinel satisfies the host's registration
		// gate without putting a real credential anywhere.
		expect(config.apiKey).toBe("placeholder");
		expect(config.oauth).toBeUndefined();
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

	it("has the host drop its rows and its saved list when the view changes (#791)", () => {
		// Recurrence: Oh My Pi ignores a registration without models, so
		// /hide-provider changed nothing, and it reuses a fetched list for two
		// hours, so a restart brought hidden and paid models back.
		const host = makeOmpPi();
		const provider = makeProvider();
		registerNativeProvider(host.pi, provider);
		// While the host loads, a registration is just that.
		registerNativeProvider(host.pi, provider);
		expect(host.unregisterProvider).not.toHaveBeenCalled();
		expect(host.refreshProvider).not.toHaveBeenCalled();

		host.startSession();
		provider.filterModels = () => [];
		registerNativeProvider(host.pi, provider);

		expect(host.unregisterProvider.mock.calls).toEqual([["probe-provider"]]);
		expect(host.refreshProvider.mock.calls).toEqual([
			["probe-provider", "online"],
		]);
		const [dropped] = host.unregisterProvider.mock.invocationCallOrder;
		const added = host.registerProvider.mock.invocationCallOrder[2];
		const [fetched] = host.refreshProvider.mock.invocationCallOrder;
		expect(dropped).toBeLessThan(added!);
		expect(added).toBeLessThan(fetched!);
	});

	it("answers 'nothing to show' only when it knows the catalog (#791)", async () => {
		// The host saves an empty answer for two hours. Offline after a restart
		// pi-free has no catalog: that must not be saved as "no models".
		const { pi, registerProvider } = makeOmpPi();
		const provider = makeProvider();
		provider.filterModels = () => [];
		registerNativeProvider(pi, provider);
		const [, config] = registerProvider.mock.calls[0] as unknown as [
			string,
			{ fetchDynamicModels: () => Promise<unknown[]> },
		];
		await expect(config.fetchDynamicModels()).resolves.toEqual([]);

		provider.getModels = () => [];
		await expect(config.fetchDynamicModels()).rejects.toThrow(
			"probe-provider: no model catalog available",
		);
	});
});
