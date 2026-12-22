/**
 * Config Tests
 *
 * Covers key resolution priority (env var > file), show-paid flags,
 * hidden model filtering, and config persistence.
 *
 * Mocks node:fs to avoid touching real ~/.pi/free.json.
 * The mock uses __mockData (a Map) as the virtual filesystem:
 *  - existsSync checks if path exists in the map
 *  - readFileSync reads from the map
 *  - writeFileSync writes to the map
 * Tests configure the initial state via __mockData.set().
 */

import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock fs before importing config module
vi.mock("node:fs", () => {
	const mockData = new Map<string, string>();
	return {
		appendFileSync: vi.fn(),
		chmodSync: vi.fn(),
		// Minimal no-op append stream so the (buffered) logger can open a stream
		// without touching the real filesystem during config tests.
		createWriteStream: vi.fn(() => ({
			write: vi.fn(),
			on: vi.fn(),
			end: vi.fn(),
		})),
		copyFileSync: vi.fn((src: string, dest: string) => {
			mockData.set(dest, mockData.get(src) ?? "");
		}),
		existsSync: vi.fn((path: string) => mockData.has(path)),
		fsyncSync: vi.fn(),
		closeSync: vi.fn(),
		mkdirSync: vi.fn(),
		openSync: vi.fn(() => 999),
		readFileSync: vi.fn((path: string) => mockData.get(path) ?? ""),
		writeFileSync: vi.fn((path: string, content: string) => {
			mockData.set(path, content);
		}),
		renameSync: vi.fn((src: string, dest: string) => {
			// Atomic-write seam: the tmp write lands in the map, the rename
			// publishes it — mirrors the real tmp+rename contract.
			mockData.set(dest, mockData.get(src) ?? "");
			mockData.delete(src);
		}),
		rmSync: vi.fn((path: string) => {
			mockData.delete(path);
			for (const key of mockData.keys()) {
				if (key === path || key.startsWith(`${path}/`)) mockData.delete(key);
			}
		}),
		__mockData: mockData,
	};
});

function configPath(): string {
	const home = process.env.HOME || process.env.USERPROFILE || "";
	return join(home, ".pi", "free.json");
}

function parseMockJson(value: unknown): Record<string, unknown> {
	try {
		if (typeof value !== "string") {
			throw new TypeError("mock JSON value is not a string");
		}
		const parsed: unknown = JSON.parse(value);
		if (
			parsed === null ||
			typeof parsed !== "object" ||
			Array.isArray(parsed)
		) {
			throw new TypeError("mock JSON value is not an object");
		}
		return parsed as Record<string, unknown>;
	} catch (error) {
		throw new Error(
			`Invalid mock JSON: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
}

// Fresh modules, env, and mock fs state for each test
beforeEach(async () => {
	vi.unstubAllEnvs();
	vi.resetModules();
	// Clear the mock filesystem to prevent cross-contamination
	const fs = await import("node:fs");
	const { __mockData } = fs as any;
	__mockData.clear();
});

// =============================================================================
// applyHidden
// =============================================================================

describe("applyHidden", () => {
	it("returns all models when no hidden models configured", async () => {
		const { applyHidden } = await import("../config.ts");
		const models = [{ id: "gpt-4" }, { id: "claude-3" }];
		expect(applyHidden(models)).toEqual(models);
	});

	it("filters out globally hidden model IDs", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ hidden_models: ["gpt-4-bad"] }),
		);

		const { applyHidden } = await import("../config.ts");
		const models = [{ id: "gpt-4" }, { id: "gpt-4-bad" }, { id: "claude-3" }];
		expect(applyHidden(models)).toEqual([{ id: "gpt-4" }, { id: "claude-3" }]);
	});

	it("filters out provider-scoped hidden model IDs", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ hidden_models: ["nvidia/gpt-4-bad"] }),
		);

		const { applyHidden } = await import("../config.ts");
		const models = [{ id: "gpt-4-bad" }, { id: "gpt-4-ok" }];

		// NOT hidden globally (only scoped to nvidia)
		expect(applyHidden(models)).toHaveLength(2);

		// Hidden when scoped to nvidia
		expect(applyHidden(models, "nvidia")).toEqual([{ id: "gpt-4-ok" }]);
	});

	it("handles empty hidden_models gracefully", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ hidden_models: [] }));

		const { applyHidden } = await import("../config.ts");
		const models = [{ id: "a" }, { id: "b" }];
		expect(applyHidden(models)).toEqual(models);
	});
});

// =============================================================================
// Config getters — boolean show-paid flags
// =============================================================================

describe("show-paid getters", () => {
	it("getFreeOnly returns default from template (true)", async () => {
		vi.stubEnv("HOME", "/tmp");
		const { getFreeOnly } = await import("../config.ts");
		expect(getFreeOnly()).toBe(true);
	});

	it("getFreeOnly prefers env var over file value", async () => {
		vi.stubEnv("PI_FREE_ONLY", "false");
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ free_only: true }));

		const { getFreeOnly } = await import("../config.ts");
		expect(getFreeOnly()).toBe(false);
	});

	it("getKiloShowPaid defaults to false", async () => {
		vi.stubEnv("HOME", "/tmp");
		const { getKiloShowPaid } = await import("../config.ts");
		expect(getKiloShowPaid()).toBe(false);
	});

	it("getStepfunShowPaid defaults to true for the paid-only catalog", async () => {
		vi.stubEnv("HOME", "/tmp");
		const { getStepfunShowPaid } = await import("../config.ts");
		expect(getStepfunShowPaid()).toBe(true);
	});

	it("getStepfunShowPaid respects an explicit false setting", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ stepfun_show_paid: false }));

		const { getStepfunShowPaid } = await import("../config.ts");
		expect(getStepfunShowPaid()).toBe(false);
	});

	it("getKiloShowPaid reads from file", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ kilo_show_paid: true }));

		const { getKiloShowPaid } = await import("../config.ts");
		expect(getKiloShowPaid()).toBe(true);
	});

	it("getKiloShowPaid prefers env var over file", async () => {
		vi.stubEnv("KILO_SHOW_PAID", "false");
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ kilo_show_paid: true }));

		const { getKiloShowPaid } = await import("../config.ts");
		expect(getKiloShowPaid()).toBe(false);
	});

	// Recurrence: pi-free stopped overriding Pi's native opencode-go provider
	// and dropped its show_paid key, then removed the Qoder provider (#689)
	// with its qoder_show_paid key. Existing ~/.pi/free.json files still
	// carry them (plus a `qoder` entry in model_view_overrides); loading such
	// a file must not throw, warn, drop the user's bytes, or let a dead key
	// drive any view. `openrouter_show_paid` is live again as the legacy
	// explicit-"all" read of Pi's OpenRouter free view (2.8.x users who chose
	// all keep it); it is not in CONFIG_TEMPLATE.
	it("loads a file still carrying 2.8.x provider keys (openrouter, opencode-go, qoder)", async () => {
		vi.stubEnv("HOME", "/tmp");
		// Route the real logger's warnings to the console so the spy sees them.
		vi.stubEnv("LOG_LEVEL", "warn");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({
				openrouter_show_paid: true,
				opencode_go_show_paid: true,
				opencode_free_show_paid: true,
				qoder_show_paid: true,
				model_view_overrides: { qoder: "all", kilo: "all" },
			}),
		);

		try {
			const cfg = await import("../config.ts");
			expect(cfg.getOpencodeFreeShowPaid()).toBe(true);
			expect(cfg.getProviderShowPaid("openrouter")).toBe(true);
			expect(cfg.getProviderShowPaid("opencode-go")).toBe(false);
			expect(cfg.getModelViewOverride("openrouter")).toBe("all");
			expect(cfg.getModelViewOverride("opencode-go")).toBeUndefined();
			expect(cfg.getProviderShowPaid("qoder")).toBe(false);
			// Other providers' explicit choices beside the dead entry survive.
			expect(cfg.getModelViewOverride("kilo")).toBe("all");
			const written = parseMockJson(__mockData.get(configPath()));
			expect(written.openrouter_show_paid).toBe(true);
			expect(written.opencode_go_show_paid).toBe(true);
			expect(written.qoder_show_paid).toBe(true);
			expect(written.model_view_overrides).toEqual({
				qoder: "all",
				kilo: "all",
			});
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});

	it("getOpencodeFreeShowPaid reads its own key, not the shared opencode key", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({
				opencode_show_paid: true,
				opencode_free_show_paid: false,
			}),
		);

		const { getOpencodeFreeShowPaid } = await import("../config.ts");
		expect(getOpencodeFreeShowPaid()).toBe(false);
	});

	it("getProviderShowPaid maps provider ids to persisted flags", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ zenmux_show_paid: true }));

		const { getProviderShowPaid } = await import("../config.ts");
		expect(getProviderShowPaid("zenmux")).toBe(true);
		expect(getProviderShowPaid("unknown-provider")).toBe(false);
	});

	it("getRoutewayShowPaid reads from file", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ routeway_show_paid: true }));

		const { getProviderShowPaid, getRoutewayShowPaid } =
			await import("../config.ts");
		expect(getRoutewayShowPaid()).toBe(true);
		expect(getProviderShowPaid("routeway")).toBe(true);
	});

	it("getOpengatewayShowPaid reads from file", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ opengateway_show_paid: true }),
		);

		const { getOpengatewayShowPaid, getProviderShowPaid } =
			await import("../config.ts");
		expect(getOpengatewayShowPaid()).toBe(true);
		expect(getProviderShowPaid("opengateway")).toBe(true);
	});

	it("getTrustedrouterShowPaid reads from file", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ trustedrouter_show_paid: true }),
		);

		const { getProviderShowPaid, getTrustedrouterShowPaid } =
			await import("../config.ts");
		expect(getTrustedrouterShowPaid()).toBe(true);
		expect(getProviderShowPaid("trustedrouter")).toBe(true);
	});

	it("getAtlaraShowPaid reads from file", async () => {
		vi.stubEnv("HOME", "/tmp");
		vi.stubEnv("ATLARA_SHOW_PAID", undefined);
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ atlara_show_paid: true }));

		const { getAtlaraShowPaid, getProviderShowPaid } =
			await import("../config.ts");
		expect(getAtlaraShowPaid()).toBe(true);
		expect(getProviderShowPaid("atlara")).toBe(true);
	});
});

// =============================================================================
// API key getters
// =============================================================================

describe("API key getters", () => {
	it("getNvidiaApiKey reads from env var over file", async () => {
		vi.stubEnv("NVIDIA_API_KEY", "nv-env-key");
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ nvidia_api_key: "nv-file-key" }),
		);

		const { getNvidiaApiKey } = await import("../config.ts");
		expect(getNvidiaApiKey()).toBe("nv-env-key");
	});

	it("getNvidiaApiKey falls back to file value", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ nvidia_api_key: "nv-file-key" }),
		);

		const { getNvidiaApiKey } = await import("../config.ts");
		expect(getNvidiaApiKey()).toBe("nv-file-key");
	});

	it("getNvidiaApiKey returns undefined when not set anywhere", async () => {
		vi.stubEnv("HOME", "/tmp");
		const { getNvidiaApiKey } = await import("../config.ts");
		expect(getNvidiaApiKey()).toBeUndefined();
	});

	it("getOpengatewayApiKey prefers the environment", async () => {
		vi.stubEnv("OPENGATEWAY_API_KEY", "env-key");
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ opengateway_api_key: "file-key" }),
		);

		const { getOpengatewayApiKey } = await import("../config.ts");
		expect(getOpengatewayApiKey()).toBe("env-key");
	});

	it("getTrustedrouterApiKey prefers the environment over file", async () => {
		vi.stubEnv("TRUSTEDROUTER_API_KEY", "tr-env-key");
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ trustedrouter_api_key: "tr-file-key" }),
		);

		const { getTrustedrouterApiKey } = await import("../config.ts");
		expect(getTrustedrouterApiKey()).toBe("tr-env-key");
	});

	it("getTrustedrouterApiKey falls back to file value", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ trustedrouter_api_key: "tr-file-key" }),
		);

		const { getTrustedrouterApiKey } = await import("../config.ts");
		expect(getTrustedrouterApiKey()).toBe("tr-file-key");
	});

	it("getAtlaraApiKey prefers the environment over file", async () => {
		vi.stubEnv("ATLARA_API_KEY", "atlara-env-key");
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ atlara_api_key: "atlara-file-key" }),
		);

		const { getAtlaraApiKey } = await import("../config.ts");
		expect(getAtlaraApiKey()).toBe("atlara-env-key");
	});

	it("getAtlaraApiKey falls back to file value", async () => {
		vi.stubEnv("HOME", "/tmp");
		vi.stubEnv("ATLARA_API_KEY", undefined);
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ atlara_api_key: "atlara-file-key" }),
		);

		const { getAtlaraApiKey } = await import("../config.ts");
		expect(getAtlaraApiKey()).toBe("atlara-file-key");
	});
});

// =============================================================================
// saveConfig / loadConfigFile
// =============================================================================

describe("config persistence", () => {
	it("saveConfig writes merged updates to file", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData, writeFileSync } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ free_only: true, nvidia_api_key: "existing" }),
		);

		const { saveConfig } = await import("../config.ts");
		await saveConfig({ free_only: false });

		const lastCall =
			writeFileSync.mock.calls[writeFileSync.mock.calls.length - 1];
		const written = parseMockJson(lastCall[1]);
		expect(written.free_only).toBe(false);
		expect(written.nvidia_api_key).toBe("existing");
	});

	it("saveConfig adds new fields while keeping existing", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData, writeFileSync } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ free_only: true }));

		const { saveConfig } = await import("../config.ts");
		await saveConfig({ nvidia_api_key: "new-key" });

		const lastCall =
			writeFileSync.mock.calls[writeFileSync.mock.calls.length - 1];
		const written = parseMockJson(lastCall[1]);
		expect(written.free_only).toBe(true);
		expect(written.nvidia_api_key).toBe("new-key");
	});
});

describe("updateConfig", () => {
	it("applies the updater to the current config and writes the merge", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData, writeFileSync } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ hidden_models: ["a/b"], nvidia_api_key: "keep" }),
		);

		const { updateConfig } = await import("../config.ts");
		await updateConfig((cfg) => ({
			hidden_models: [...(cfg.hidden_models ?? []), "c/d"],
		}));

		const lastCall =
			writeFileSync.mock.calls[writeFileSync.mock.calls.length - 1];
		const written = parseMockJson(lastCall[1]);
		expect(written.hidden_models).toEqual(["a/b", "c/d"]);
		expect(written.nvidia_api_key).toBe("keep");
	});

	it("serialises concurrent updates so they don't clobber each other", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ hidden_models: ["initial"] }),
		);

		const { updateConfig } = await import("../config.ts");
		// Simulate two providers' probes updating hidden_models concurrently
		await Promise.all([
			updateConfig((cfg) => ({
				hidden_models: [...(cfg.hidden_models ?? []), "deepinfra/x"],
			})),
			updateConfig((cfg) => ({
				hidden_models: [...(cfg.hidden_models ?? []), "novita/y"],
			})),
		]);

		// Read the final state of the file
		const finalRaw = __mockData.get(configPath());
		const final = parseMockJson(finalRaw);
		// Both updates must be present, in some order
		expect(final.hidden_models).toContain("initial");
		expect(final.hidden_models).toContain("deepinfra/x");
		expect(final.hidden_models).toContain("novita/y");
		expect(final.hidden_models).toHaveLength(3);
	});

	it("backs up a corrupt config file and applies the update to a fresh template", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData, copyFileSync } = fs as any;
		__mockData.set(configPath(), "not json {{{");

		const { updateConfig } = await import("../config.ts");
		await updateConfig(() => ({ nvidia_api_key: "recovered-write" }));

		// Original bytes preserved in a timestamped backup
		const backupCall = copyFileSync.mock.calls.at(-1);
		expect(backupCall).toBeDefined();
		expect(backupCall[0]).toBe(configPath());
		expect(String(backupCall[1])).toContain(".bak-");
		expect(__mockData.get(backupCall[1])).toBe("not json {{{");

		// The update proceeds against a fresh template
		const written = parseMockJson(__mockData.get(configPath()));
		expect(written.nvidia_api_key).toBe("recovered-write");
	});
});

// =============================================================================
// Re-exports
// =============================================================================

describe("config re-exports", () => {
	it("exports PROVIDER constants", async () => {
		const cfg = await import("../config.ts");
		expect(cfg.PROVIDER_KILO).toBe("kilo");
		expect(cfg.PROVIDER_CLINE).toBe("cline");
	});

	it("exports all getter functions", async () => {
		const cfg = await import("../config.ts");
		const getters = [
			"getFreeOnly",
			"getKiloShowPaid",
			"getClineShowPaid",
			"getZenmuxShowPaid",
			"getOllamaShowPaid",
			"getOpencodeShowPaid",
			"getOpencodeFreeShowPaid",
			"getProviderShowPaid",
			"getZenmuxApiKey",
			"getOllamaApiKey",
			"saveConfig",
			"updateConfig",
			"applyHidden",
		];
		for (const name of getters) {
			expect(typeof (cfg as any)[name]).toBe("function");
		}
	});
});

// =============================================================================
// Per-provider view overrides (explicit choice vs follow-global)
// =============================================================================

describe("model view overrides", () => {
	it("getModelViewOverride is undefined with no explicit choice", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ free_only: true }));

		const { getModelViewOverride } = await import("../config.ts");
		expect(getModelViewOverride("kilo")).toBeUndefined();
		expect(getModelViewOverride("no-such-provider")).toBeUndefined();
	});

	it("getModelViewOverride returns the sparse-map choice", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({ model_view_overrides: { kilo: "all" } }),
		);

		const { getModelViewOverride } = await import("../config.ts");
		expect(getModelViewOverride("kilo")).toBe("all");
		expect(getModelViewOverride("cline")).toBeUndefined();
	});

	it("getModelViewOverride honors a legacy explicit true", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		// Template-materialized `false` keys must NOT count (they cannot be
		// told apart from "never touched"); only legacy `true` upgrades.
		__mockData.set(
			configPath(),
			JSON.stringify({ kilo_show_paid: true, cline_show_paid: false }),
		);

		const { getModelViewOverride } = await import("../config.ts");
		expect(getModelViewOverride("kilo")).toBe("all");
		expect(getModelViewOverride("cline")).toBeUndefined();
	});

	it("getModelViewOverride counts a set env var as explicit", async () => {
		vi.stubEnv("KILO_SHOW_PAID", "false");
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData } = fs as any;
		__mockData.set(configPath(), JSON.stringify({ free_only: true }));

		const { getModelViewOverride } = await import("../config.ts");
		expect(getModelViewOverride("kilo")).toBe("free");
	});

	it("setModelViewOverride merges the map and drops the legacy key", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData, writeFileSync } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({
				free_only: true,
				kilo_show_paid: true,
				model_view_overrides: { cline: "free" },
			}),
		);

		const { setModelViewOverride } = await import("../config.ts");
		await setModelViewOverride("kilo", "all");

		const lastCall =
			writeFileSync.mock.calls[writeFileSync.mock.calls.length - 1];
		const written = parseMockJson(lastCall[1]);
		expect(written.free_only).toBe(true);
		expect(written.model_view_overrides).toEqual({
			cline: "free",
			kilo: "all",
		});
		expect("kilo_show_paid" in written).toBe(false);
	});

	// #603: read -> compute -> await write let two rapid toggles read the
	// same pre-write state and collapse to one net flip. The fix resolves
	// the flip INSIDE the locked read-modify-write.
	describe("atomic toggle (#603)", () => {
		it("two rapid toggles flip twice instead of collapsing", async () => {
			vi.stubEnv("HOME", "/tmp");
			const fs = await import("node:fs");
			const { __mockData, writeFileSync } = fs as any;
			__mockData.set(configPath(), JSON.stringify({ free_only: true }));

			const { toggleModelViewOverride } = await import("../config.ts");
			const applied = await Promise.all([
				toggleModelViewOverride("kilo"),
				toggleModelViewOverride("kilo"),
			]);
			// Two toggles must produce two DIFFERENT flips: all then free.
			expect([...applied].sort()).toEqual(["all", "free"]);
			const lastCall =
				writeFileSync.mock.calls[writeFileSync.mock.calls.length - 1];
			const written = parseMockJson(lastCall[1]);
			expect(written.model_view_overrides).toEqual({ kilo: "free" });
		});

		it("pins the pre-fix collapse shape (read-then-write)", async () => {
			// The shipped pre-fix call pattern, using the same primitives: both
			// handlers resolve the flip before either awaits its write, so the
			// second flip is computed from stale state.
			vi.stubEnv("HOME", "/tmp");
			const fs = await import("node:fs");
			const { __mockData, writeFileSync } = fs as any;
			__mockData.set(configPath(), JSON.stringify({ free_only: true }));

			const { getModelViewOverride, getFreeOnly, setModelViewOverride } =
				await import("../config.ts");
			const readFlip = () =>
				(getModelViewOverride("kilo") ?? (getFreeOnly() ? "free" : "all")) ===
				"free"
					? "all"
					: "free";
			const first = readFlip();
			const second = readFlip();
			await Promise.all([
				setModelViewOverride("kilo", first),
				setModelViewOverride("kilo", second),
			]);
			// Both read the same stale state: one net flip for two toggles.
			expect(first).toBe(second);
			const lastCall =
				writeFileSync.mock.calls[writeFileSync.mock.calls.length - 1];
			const written = parseMockJson(lastCall[1]);
			expect(written.model_view_overrides).toEqual({ kilo: "all" });
		});
	});

	it("clearModelViewOverrides removes the map and every legacy key", async () => {
		vi.stubEnv("HOME", "/tmp");
		const fs = await import("node:fs");
		const { __mockData, writeFileSync } = fs as any;
		__mockData.set(
			configPath(),
			JSON.stringify({
				free_only: true,
				kilo_show_paid: true,
				opencode_free_show_paid: false,
				model_view_overrides: { cline: "all" },
				nvidia_api_key: "keep-me",
			}),
		);

		const { clearModelViewOverrides } = await import("../config.ts");
		await clearModelViewOverrides();

		const lastCall =
			writeFileSync.mock.calls[writeFileSync.mock.calls.length - 1];
		const written = parseMockJson(lastCall[1]);
		expect(written.free_only).toBe(true);
		expect(written.nvidia_api_key).toBe("keep-me");
		expect("model_view_overrides" in written).toBe(false);
		expect("kilo_show_paid" in written).toBe(false);
		expect("opencode_free_show_paid" in written).toBe(false);
	});
});
