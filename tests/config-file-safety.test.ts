/**
 * free.json survives a start or a save that cannot use it, and a start never
 * overwrites another process's save. Real files in a throwaway home.
 *
 * Recurrences this prevents:
 * - An unreadable free.json (left root-owned by one `sudo pi`, say) was read
 *   as "no file yet" and replaced by the template: every key was lost, with no
 *   backup (#753).
 * - Startup wrote free.json without the lock, over a save that another
 *   process had just made (#755).
 */
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SETTINGS = { free_only: false, kilo_api_key: "SECRET" };
let home: string;
const file = () => resolve(home, ".pi/free.json");
const onDisk = () => JSON.parse(readFileSync(file(), "utf8"));
const rawFile = () =>
	existsSync(file()) ? readFileSync(file(), "utf8") : undefined;
const backups = () =>
	readdirSync(resolve(home, ".pi")).filter((name) => name.includes(".bak-"));

/** Load config.ts as a newly started Pi process does. */
async function start() {
	vi.resetModules();
	return import("../config.ts");
}

async function readLog(): Promise<string> {
	(await import("../lib/logger.ts")).flushLogsSync();
	return readFileSync(resolve(home, ".pi/free.log"), "utf8");
}

beforeEach(() => {
	mkdirSync(resolve(".smoke-artifacts"), { recursive: true });
	home = mkdtempSync(resolve(".smoke-artifacts", "config-safety-"));
	mkdirSync(resolve(home, ".pi"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("PI_FREE_ONLY", undefined);
	vi.stubEnv("KILO_API_KEY", undefined);
	writeFileSync(file(), JSON.stringify(SETTINGS));
});

afterEach(async () => {
	(await import("../lib/logger.ts")).flushLogsSync();
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

// Windows has no read bit, and root reads everything.
describe.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
	"an unreadable free.json",
	() => {
		it("survives a start, which uses the defaults and says why", async () => {
			chmodSync(file(), 0o000);
			const config = await start();
			for (let i = 0; i < 5; i++) {
				expect(config.getFreeOnly()).toBe(true);
				expect(config.getKiloApiKey()).toBeUndefined();
			}
			const failures = (await readLog()).match(/Could not read config file/gu);
			expect(failures).toHaveLength(1);
			chmodSync(file(), 0o600);
			expect(onDisk()).toEqual(SETTINGS);
			// Readable again, with the same mtime: no restart needed.
			expect(config.getKiloApiKey()).toBe("SECRET");
		});

		it("survives a save, which is refused", async () => {
			const config = await start();
			const before = onDisk();
			chmodSync(file(), 0o000);
			await expect(config.saveConfig({ free_only: true })).rejects.toThrow(
				/EACCES/u,
			);
			chmodSync(file(), 0o600);
			expect(onDisk()).toEqual(before);
		});
	},
);

describe("a corrupt free.json", () => {
	it("is backed up once and reset at startup", async () => {
		writeFileSync(file(), '{"kilo_api_key": "SECRET"');
		const config = await start();
		expect(config.getFreeOnly()).toBe(true);
		expect(onDisk().free_only).toBe(true);
		expect(backups()).toHaveLength(1);
		expect(
			readFileSync(resolve(home, ".pi", backups()[0] ?? ""), "utf8"),
		).toContain("SECRET");
	});

	it("is backed up once when it becomes corrupt while Pi runs", async () => {
		const config = await start();
		writeFileSync(file(), '{"kilo_api_key": SECRET}');
		// Recurrence: reads backed the file up too, so each start and each
		// save added another copy of the user's keys.
		for (let i = 0; i < 5; i++) expect(config.getFreeOnly()).toBe(true);
		expect(backups()).toEqual([]);
		// The parser's message quotes the text around the mistake: a key.
		const log = await readLog();
		expect(log).toContain("not valid JSON");
		expect(log).not.toContain("SECRET");
		await config.saveConfig({ free_only: false });
		expect(backups()).toHaveLength(1);
		expect(onDisk().free_only).toBe(false);
	});
});

describe("a start while another process is saving", () => {
	it.each([
		["a file from an older version", () => {}],
		["no file yet", () => rmSync(file())],
		["a corrupt file", () => writeFileSync(file(), "{")],
	])("leaves %s to the lock holder", async (_label, prepare) => {
		prepare();
		const { withFileLock } = await import("../lib/atomic-file.ts");
		await withFileLock(file(), async () => {
			const before = rawFile();
			const config = await start();
			expect(rawFile()).toBe(before);
			// Keys the file lacks still have their defaults.
			expect(config.loadConfigFile().fallback_restore).toBe("manual");
		});
	});

	it("keeps a save made between its first read and its lock", async () => {
		// Recurrence: moving the read out of the lock passes every other test
		// here, and real processes then lose saves again (review of #758).
		vi.doMock("node:fs", async (importOriginal) => {
			const fs = await importOriginal<typeof import("node:fs")>();
			return {
				...fs,
				mkdirSync: (path: string, options?: object) => {
					if (path === `${file()}.lock`) {
						fs.writeFileSync(file(), JSON.stringify({ free_only: true }));
					}
					return fs.mkdirSync(path, options);
				},
			};
		});
		try {
			await start();
		} finally {
			vi.doUnmock("node:fs");
		}
		expect(onDisk()).toMatchObject({
			free_only: true,
			fallback_restore: "manual",
		});
	});

	it("adds the missing keys at a start that gets the lock", async () => {
		await start();
		expect(onDisk()).toMatchObject({ ...SETTINGS, fallback_restore: "manual" });
	});
});

it("reads its own save even when the modification time did not change", async () => {
	// Recurrence (#780): a save in the same clock tick as the write before it
	// kept the time, so this process went on with the old settings.
	const config = await start();
	utimesSync(file(), 1_000, 1_000);
	expect(config.getKiloApiKey()).toBe("SECRET");
	await config.saveConfig({ kilo_api_key: "NEW" });
	utimesSync(file(), 1_000, 1_000);
	expect(config.getKiloApiKey()).toBe("NEW");
});

it.each(["stepfun", "gmi"])(
	"/toggle-free leaves %s, shown by default, to the global mode",
	async (provider) => {
		// Recurrence: erasing the key let the default `true` come back, which
		// counts as an explicit "all", so free-only kept showing paid models.
		const config = await start();
		expect(config.getModelViewOverride(provider)).toBe("all");
		await config.saveGlobalFreeOnly(true);
		expect(config.getModelViewOverride(provider)).toBeUndefined();
		const restarted = await start();
		expect(restarted.getModelViewOverride(provider)).toBeUndefined();
	},
);
