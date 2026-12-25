/** Pins the setup in vitest.config.ts: without it tests use the real ~/.pi (#762). */
// @ts-nocheck

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { getStepfunApiKey } from "../config.ts";
import { PI_DATA_DIR } from "../lib/paths.ts";

afterEach(() => vi.unstubAllEnvs());

it("runs in an empty home of its own, without provider keys", () => {
	const homes = `${process.env.PI_FREE_TEST_HOMES}${sep}`;
	expect(process.env.PI_FREE_TEST_HOMES).toBeTruthy();
	expect(homedir().startsWith(homes)).toBe(true);
	expect(PI_DATA_DIR.startsWith(homes)).toBe(true);
	expect(existsSync(join(PI_DATA_DIR, "free-refresh-sync.lock"))).toBe(false);
	expect(getStepfunApiKey()).toBeUndefined();
});

it("drops the developer's settings and keeps the live-test switch", async () => {
	const settings = [
		"STEPFUN_API_KEY",
		"KILO_SHOW_PAID",
		"PI_FREE_ONLY",
		"PI_FREE_FILE_LOG",
		"PI_FREE_OPENCODE_RELAY",
		"KILO_API_URL",
		"LOG_LEVEL",
	];
	vi.stubEnv("HOME", process.env.HOME);
	vi.stubEnv("USERPROFILE", process.env.USERPROFILE);
	for (const name of [...settings, "PI_FREE_LIVE_TESTS"]) vi.stubEnv(name, "0");
	vi.resetModules();
	await import("./setup/isolated-home.ts");
	expect(settings.filter((name) => name in process.env)).toEqual([]);
	expect(process.env.PI_FREE_LIVE_TESTS).toBe("0");
});
