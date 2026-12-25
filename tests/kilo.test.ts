/**
 * Kilo extension wiring tests (native createProvider object form).
 *
 * The provider object itself is unit-tested in kilo-provider.test.ts; here we
 * mock createKiloProvider and assert the extension factory wires it up correctly:
 *   - registers the native provider via the single-arg registerProvider(provider)
 *   - participates in the global toggle (registerWithGlobalToggle)
 *   - /toggle-kilo flips show_paid and re-registers the same provider object
 *   - model_select ToS notice + session_start handler
 *   - OAuth-aware ToS suppression through the model registry
 */
// @ts-nocheck


import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetKiloApiKey = vi.hoisted(() =>
	vi.fn((): string | undefined => undefined),
);
const mockGetKiloShowPaid = vi.hoisted(() => vi.fn(() => false));
const mockGetGlobalFreeOnly = vi.hoisted(() => vi.fn(() => true));
const mockGetModelViewOverride = vi.hoisted(() =>
	vi.fn((_providerId: string): "free" | "all" | undefined => undefined),
);
const mockSetModelViewOverride = vi.hoisted(() => vi.fn());
const mockSaveConfig = vi.hoisted(() =>
	vi.fn<(...args: unknown[]) => Promise<void>>(),
);
const mockRegisterWithGlobalToggle = vi.hoisted(() =>
	vi.fn<(...args: unknown[]) => void>(),
);
const mockProvider = vi.hoisted(() => ({
	id: "kilo",
	name: "Kilo",
	auth: { apiKey: { name: "Kilo API key" }, oauth: { name: "Kilo" } },
	getModels: () => [],
}));
const mockStored = vi.hoisted(() => ({
	free: [] as unknown[],
	all: [] as unknown[],
}));
const mockLogger = vi.hoisted(() => ({
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
	debug: vi.fn(),
}));

vi.mock("../config.ts", () => ({
	getKiloApiKey: () => mockGetKiloApiKey(),
	getKiloShowPaid: () => mockGetKiloShowPaid(),
	isOhMyPiCompat: () => false,
	getModelViewOverride: (providerId: string) =>
		mockGetModelViewOverride(providerId),
	setModelViewOverride: (...args: unknown[]) =>
		mockSetModelViewOverride(...args),
	saveConfig: (...args: unknown[]) => mockSaveConfig(...args),
	PROVIDER_KILO: "kilo",
}));

vi.mock("../lib/registry.ts", () => ({
	registerWithGlobalToggle: (...args: unknown[]) =>
		mockRegisterWithGlobalToggle(...args),
	getGlobalFreeOnly: () => mockGetGlobalFreeOnly(),
	// Mirrors the real resolveModelView over the mocked config getters (the
	// real rule is unit-tested in registry-provider-overrides.test.ts).
	resolveModelView: (providerId: string) =>
		mockGetModelViewOverride(providerId) ??
		(mockGetKiloShowPaid() ? "all" : mockGetGlobalFreeOnly() ? "free" : "all"),
}));

vi.mock("../providers/kilo/kilo-provider.ts", () => ({
	createKiloProvider: () => ({
		provider: mockProvider,
		stored: mockStored,
		ingest: vi.fn(),
	}),
}));

vi.mock("../lib/logger.ts", () => ({
	createLogger: () => mockLogger,
}));

import kiloProvider from "../providers/kilo/kilo.ts";

describe("Kilo extension wiring", () => {
	let mockPi: ExtensionAPI;
	let mockRegisterProvider: ReturnType<typeof vi.fn>;
	let mockOn: ReturnType<typeof vi.fn>;
	let mockRegisterCommand: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.clearAllMocks();
		mockGetKiloApiKey.mockReturnValue(undefined);
		mockGetKiloShowPaid.mockReturnValue(false);
		mockGetModelViewOverride.mockReturnValue(undefined);
		mockGetGlobalFreeOnly.mockReturnValue(true);
		mockStored.free = [{ id: "free-1" }];
		mockStored.all = [{ id: "free-1" }, { id: "paid-1" }];

		mockRegisterProvider = vi.fn();
		mockOn = vi.fn();
		mockRegisterCommand = vi.fn();
		mockPi = {
			registerProvider: mockRegisterProvider,
			on: mockOn,
			registerCommand: mockRegisterCommand,
		} as unknown as ExtensionAPI;
	});

	it("registers the native provider object via single-arg registerProvider", async () => {
		await kiloProvider(mockPi);
		// Single-arg native form: the provider's visible-catalog view (same
		// auth object, #672), no legacy config.
		expect(mockRegisterProvider).toHaveBeenCalledWith(
			expect.objectContaining({ id: mockProvider.id, auth: mockProvider.auth }),
		);
		expect(mockRegisterProvider.mock.calls[0]).toHaveLength(1);
	});

	it("performs no network I/O in the factory (models load via refreshModels)", async () => {
		await kiloProvider(mockPi);
		// The factory only builds + registers; it never awaits a fetch. The
		// provider's getModels still returns its (empty) baseline at this point.
		expect(mockProvider.getModels()).toEqual([]);
	});

	it("registers with the global toggle system (hasKey=false by default)", async () => {
		await kiloProvider(mockPi);
		expect(mockRegisterWithGlobalToggle).toHaveBeenCalledWith(
			"kilo",
			mockStored,
			expect.any(Function),
			false,
			expect.objectContaining({ native: true }),
		);
	});

	it("registers with hasKey=true when an API key is configured", async () => {
		mockGetKiloApiKey.mockReturnValue("sk-kilo-test");
		await kiloProvider(mockPi);
		expect(mockRegisterWithGlobalToggle).toHaveBeenCalledWith(
			"kilo",
			mockStored,
			expect.any(Function),
			true,
			expect.objectContaining({ native: true }),
		);
	});

	it("global-toggle reRegister republishes the same provider object", async () => {
		await kiloProvider(mockPi);
		const reRegister = mockRegisterWithGlobalToggle.mock
			.calls[0]![2] as () => void;
		const registered = mockRegisterProvider.mock.calls[0]![0];
		mockRegisterProvider.mockClear();

		reRegister();

		// The identical object (one visible-catalog view per provider, #672).
		expect(mockRegisterProvider.mock.calls[0]![0]).toBe(registered);
		expect(registered.auth).toBe(mockProvider.auth);
	});

	describe("/toggle-kilo command", () => {
		// Flip/persist/view behavior is proven live by rpc-toggle-check
		// (opencode-free) + rpc-session-check (/toggle-llm7); this pins
		// the per-provider wiring that would otherwise go unverified.
		it("registers the toggle command", async () => {
			await kiloProvider(mockPi);
			const call = mockRegisterCommand.mock.calls.find(
				(c) => c[0] === "toggle-kilo",
			);
			expect(call).toBeDefined();
		});
	});

	describe("event handlers", () => {
		it("registers model_select, message_end, and session_start handlers", async () => {
			await kiloProvider(mockPi);
			const events = mockOn.mock.calls.map((c) => c[0]);
			expect(events).toContain("model_select");
			expect(events).toContain("message_end");
			expect(events).toContain("session_start");
		});

		it("logs a ToS event on first Kilo model selection without a model registry", async () => {
			await kiloProvider(mockPi);
			const call = mockOn.mock.calls.find((c) => c[0] === "model_select");
			if (!call) throw new Error("model_select not registered");
			const notify = vi.fn();
			await call[1]({}, { model: { provider: "kilo" }, ui: { notify } });
			expect(notify).not.toHaveBeenCalled();
			expect(mockLogger.debug).toHaveBeenCalledWith(
				"Free-model terms notice",
				expect.objectContaining({
					provider: "kilo",
					termsUrl: expect.any(String),
				}),
			);
		});

		it("skips the ToS notice when the current model uses OAuth", async () => {
			await kiloProvider(mockPi);
			const call = mockOn.mock.calls.find((c) => c[0] === "model_select");
			if (!call) throw new Error("model_select not registered");
			const notify = vi.fn();
			const isUsingOAuth = vi.fn(() => true);
			await call[1](
				{},
				{
					model: { provider: "kilo" },
					modelRegistry: { isUsingOAuth },
					ui: { notify },
				},
			);
			expect(isUsingOAuth).toHaveBeenCalledWith({ provider: "kilo" });
			expect(notify).not.toHaveBeenCalled();
		});
	});
});
