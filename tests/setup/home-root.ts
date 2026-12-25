// @ts-nocheck
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** One directory for the homes of all test files; removed after the run. */
export default function setup(): () => void {
	const root = mkdtempSync(join(tmpdir(), "pi-free-tests-"));
	process.env.PI_FREE_TEST_HOMES = root;
	return () => rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
