// @ts-nocheck
import { createLogger } from "./logger.ts";
import { type NotifyCtxLike, safeNotify } from "./stale-ctx.ts";

const _logger = createLogger("save-or-notify");

export const NOT_SAVED = "the setting could not be saved (see ~/.pi/free.log)";

/**
 * Save a setting for a slash command. On failure the user is told `what` was
 * not changed, the reason is logged, and undefined is returned: the caller
 * must then stop, because views resolve from disk and applying the change
 * would contradict both the file and the message.
 */
export async function saveOrNotify<T>(
	ctx: NotifyCtxLike,
	what: string,
	save: () => Promise<T>,
): Promise<{ saved: T } | undefined> {
	try {
		return { saved: await save() };
	} catch (error) {
		_logger.error(`${what} not saved`, {
			error: error instanceof Error ? error.message : String(error),
		});
		safeNotify(ctx, `${what} not changed: ${NOT_SAVED}`, "error");
		return undefined;
	}
}
