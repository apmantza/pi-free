// @ts-nocheck
import { mkdtempSync } from "node:fs";
import { join } from "node:path";

/**
 * Give each test file its own empty home and none of the developer's provider
 * settings. Runs before the file's imports, because PI_DATA_DIR and free.json
 * are resolved when their modules load.
 *
 * Recurrence this prevents (#762): a run rewrote the developer's real
 * ~/.pi/free.json and left a refresh lock that failed the next run.
 */
const homes = process.env.PI_FREE_TEST_HOMES;
if (!homes) throw new Error("tests/setup/home-root.ts did not run");
const home = mkdtempSync(join(homes, "home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;

const PROVIDER_SETTING =
	/_(?:API_KEY|SHOW_PAID)$|^PI_FREE_(?!LIVE_TESTS$|TEST_HOMES$)|^(?:DEEPINFRA_TOKEN|KILO_API_URL|LOG_LEVEL|OH_MY_PI_COMPAT|PI_CODING_AGENT_DIR)$|^(?:AUTO_)?FALLBACK/u;
for (const name of Object.keys(process.env)) {
	if (PROVIDER_SETTING.test(name)) delete process.env[name];
}
