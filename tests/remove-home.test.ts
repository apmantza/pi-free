import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { removeHome } from "./helpers/remove-home.ts";

function openHandlesUnder(dir: string): string[] {
	return readdirSync("/proc/self/fd").flatMap((fd) => {
		try {
			const target = readlinkSync(`/proc/self/fd/${fd}`);
			return target.startsWith(dir) ? [target] : [];
		} catch {
			return []; // closed while listing
		}
	});
}

// Recurrence: a home deleted while the log handle was open failed Windows CI
// with ENOTEMPTY (#788). Linux shows the open handle without the failure.
it.runIf(process.platform === "linux")(
	"removes a home only once its log file is closed",
	async () => {
		const home = mkdtempSync(join(tmpdir(), "pi-free-remove-home-"));
		vi.stubEnv("HOME", home);
		vi.resetModules();
		const { createLogger, getLogPath } = await import("../lib/logger.ts");
		const logger = createLogger("test");
		logger.info("opens the log");
		await vi.waitFor(() =>
			expect(readFileSync(getLogPath(), "utf8")).toContain("opens the log"),
		);
		expect(openHandlesUnder(home)).toHaveLength(1);

		// A write in flight keeps the handle open until the event loop runs.
		logger.info("still being written");
		await removeHome(home);

		expect(openHandlesUnder(home)).toEqual([]);
		expect(existsSync(home)).toBe(false);
	},
);
