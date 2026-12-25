/** Pins the setup in vitest.config.ts: without it tests use the real ~/.pi (#762). */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { expect, it } from "vitest";
import { getStepfunApiKey } from "../config.ts";
import { PI_DATA_DIR } from "../lib/paths.ts";

it("runs in an empty home of its own, without provider keys", () => {
	const homes = `${process.env.PI_FREE_TEST_HOMES}${sep}`;
	expect(process.env.PI_FREE_TEST_HOMES).toBeTruthy();
	expect(homedir().startsWith(homes)).toBe(true);
	expect(PI_DATA_DIR.startsWith(homes)).toBe(true);
	expect(existsSync(join(PI_DATA_DIR, "free-refresh-sync.lock"))).toBe(false);
	expect(getStepfunApiKey()).toBeUndefined();
});
