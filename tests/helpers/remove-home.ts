import { rm } from "node:fs/promises";

/**
 * Delete a temp home the extension logged into.
 *
 * `rmSync` blocks the event loop, so a log stream with a write in flight
 * cannot close its handle until the delete is over. That is the likely cause
 * of the ENOTEMPTY failures on Windows CI (#792): an awaited delete lets the
 * handle close, also between retries.
 */
export async function removeHome(home: string | undefined): Promise<void> {
	(await import("../../lib/logger.ts")).flushLogsSync();
	if (!home) return;
	await rm(home, { recursive: true, force: true, maxRetries: 3 });
}
