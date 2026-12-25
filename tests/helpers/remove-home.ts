import { rm } from "node:fs/promises";

/**
 * Delete a temp home the extension logged into.
 *
 * `rmSync` blocks the event loop, so a log stream with a write in flight
 * cannot close its handle until the delete is over. Windows keeps a
 * deleted file in its directory until then, and every sync retry failed with
 * ENOTEMPTY (CI on #788). An awaited delete lets the handle close.
 */
export async function removeHome(home: string | undefined): Promise<void> {
	(await import("../../lib/logger.ts")).flushLogsSync();
	if (!home) return;
	await rm(home, { recursive: true, force: true, maxRetries: 3 });
}
