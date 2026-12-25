/**
 * Shared JSON persistence utilities.
 * Consolidated file I/O patterns from usage-store.ts and free-tier-limits.ts
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { withFileLock, writeFileAtomicSync } from "./atomic-file.ts";
import { createLogger } from "./logger.ts";
import { ensureDir } from "./paths.ts";

const _logger = createLogger("json-persistence");

/**
 * JSON.parse reviver that strips prototype-pollution payloads.
 * Filters out `__proto__` and `constructor` keys at every level of the
 * parsed object, preventing attackers from polluting Object.prototype
 * through crafted config/cache files.
 *
 * The value type mirrors config.ts: a real JSON shape, not a bare unknown
 * alias — the reviver contract only ever passes JSON-representable values.
 */
type JsonReviverValue =
	| string
	| number
	| boolean
	| null
	| { [key: string]: unknown }
	| unknown[]
	| undefined;

function safeJsonReviver(
	_key: string,
	value: JsonReviverValue,
): JsonReviverValue {
	if (_key === "__proto__" || _key === "constructor") {
		return undefined;
	}
	return value;
}

export interface JSONStore<T> {
	load(): T;
	save(data: T): void;
	/**
	 * Read-modify-write. A debounced store applies `updater` twice, to memory
	 * and later to the file's then current content, so it must not mutate its
	 * argument or depend on having run before.
	 */
	update(updater: (data: T) => T): Promise<T>;
	/**
	 * Write the pending debounced updates now. No-op when there are none, as
	 * always with the default (synchronous) write mode. False when the file
	 * could not be read or written: the updates then wait for the next flush.
	 */
	flush(): Promise<boolean>;
}

export interface JSONStoreOptions {
	/** False for JSON of the wrong shape, which then counts as damaged. */
	isValid?: (data: unknown) => boolean;
	/** The longest a flush waits for the file lock before it rejects. */
	lockTimeoutMs?: number;
	/**
	 * Debounce disk writes by this many milliseconds, coalescing rapid
	 * successive updates into a single write. The in-memory cache is always
	 * updated immediately so `load()` returns fresh data right away; only the
	 * disk flush is deferred, and it adds the updates to whatever other
	 * processes wrote meanwhile. `0` (default) writes synchronously on every
	 * save, preserving the historical behavior. A positive value schedules a
	 * single coalesced write after the burst settles — ideal for hot paths
	 * like telemetry that would otherwise do one sync `writeFileSync` per turn.
	 */
	debounceMs?: number;
}

/**
 * Read the current disk state, bypassing the in-memory memo. Update paths
 * must use this inside the file lock: `load()` serves the memoized parse,
 * which is stale when another process wrote since this process last read.
 * Corrupt-file warnings fire once per path per session (update paths read
 * on every call; a corrupt file must not spam the log on hot stores).
 */
const _readWarned = new Set<string>();

/** Parse a store's content. Throws when it is damaged. */
function parseStore<T>(
	content: string,
	isValid?: (data: unknown) => boolean,
): T {
	const data: unknown = JSON.parse(content, safeJsonReviver);
	if (isValid?.(data) === false) throw new Error("unexpected content");
	return data as T;
}

function readFresh<T extends object>(
	filepath: string,
	defaultValue: T,
	isValid?: (data: unknown) => boolean,
): T {
	try {
		if (existsSync(filepath)) {
			return parseStore<T>(readFileSync(filepath, "utf-8"), isValid);
		}
	} catch (err) {
		if (!_readWarned.has(filepath)) {
			_readWarned.add(filepath);
			_logger.warn("Failed to load JSON store, using default", {
				filepath,
				error: err,
			});
		}
	}
	return defaultValue;
}

/**
 * Create a JSON file store with automatic directory creation and error handling.
 */
export function createJSONStore<T extends object>(
	filepath: string,
	defaultValue: T,
	options: JSONStoreOptions = {},
): JSONStore<T> {
	let cached: T | null = null;
	const debounceMs = options.debounceMs ?? 0;
	let flushTimer: ReturnType<typeof setTimeout> | undefined;

	function load(): T {
		if (cached) return cached;
		cached = readFresh(filepath, defaultValue, options.isValid);
		return cached;
	}

	/** Updates applied in memory but not yet to the file, oldest first. */
	const pending: ((data: T) => T)[] = [];
	/** The flush now waiting for the file lock or writing. */
	let waitingFlush: Promise<boolean> | undefined;
	let flushFailureLogged = false;

	/** False, and logged, when the write failed. */
	function writeDisk(data: T): boolean {
		try {
			writeFileAtomicSync(filepath, `${JSON.stringify(data, null, 2)}\n`);
			return true;
		} catch (err) {
			_logger.warn("Failed to save JSON store", { filepath, error: err });
			return false;
		}
	}

	/** Apply `updater` in memory now and to the file at the next flush. */
	function defer(updater: (data: T) => T): T {
		cached = updater(load());
		pending.push(updater);
		// Coalesce rapid successive updates: reset the timer so the file is
		// written once, after the burst settles.
		if (flushTimer !== undefined) clearTimeout(flushTimer);
		flushTimer = setTimeout(() => {
			flush().catch((err) => {
				// A stuck lock fails every save until it is gone: log it once.
				if (flushFailureLogged) return;
				flushFailureLogged = true;
				_logger.warn("Failed to flush JSON store", { filepath, error: err });
			});
		}, debounceMs);
		return cached;
	}

	function save(data: T): void {
		if (debounceMs > 0) {
			defer(() => data);
			return;
		}
		cached = data;
		writeDisk(data);
	}

	/**
	 * Add the pending updates to what the file holds now. Writing the in-memory
	 * copy instead would undo every write another process made since this one
	 * last read the file. Runs inside the file lock.
	 */
	function flushPending(): void {
		if (pending.length === 0) return;
		let content: string | undefined;
		try {
			if (existsSync(filepath)) content = readFileSync(filepath, "utf-8");
		} catch (err) {
			// The file has content we cannot see: writing now would erase it.
			_logger.warn("Failed to read JSON store, not saving over it", {
				filepath,
				error: err,
			});
			return;
		}
		let merged: T;
		try {
			merged = pending.reduce(
				(data, updater) => updater(data),
				content === undefined
					? defaultValue
					: parseStore<T>(content, options.isValid),
			);
		} catch (err) {
			// The file is damaged. Memory holds what it last contained, and the
			// pending updates too.
			_logger.warn("Replacing a damaged JSON store from memory", {
				filepath,
				error: err,
			});
			merged = load();
		}
		// After a failed write the updates wait for the next flush.
		if (!writeDisk(merged)) return;
		pending.length = 0;
		cached = merged;
	}

	function flush(): Promise<boolean> {
		if (flushTimer !== undefined) {
			clearTimeout(flushTimer);
			flushTimer = undefined;
		}
		if (pending.length === 0) return Promise.resolve(true);
		// One flush waits for the lock at a time: it writes every update pending
		// when it gets the lock, and queued ones would add up their timeouts.
		waitingFlush ??= withFileLock(
			filepath,
			() => {
				flushPending();
				return pending.length === 0;
			},
			options.lockTimeoutMs === undefined
				? {}
				: { timeoutMs: options.lockTimeoutMs },
		).finally(() => {
			waitingFlush = undefined;
		});
		return waitingFlush;
	}

	async function update(updater: (data: T) => T): Promise<T> {
		if (debounceMs > 0) return defer(updater);
		// Fresh disk read inside the cross-process lock: building on the
		// memoized `load()` here replays a possibly stale base and loses
		// another process's updates even with the lock held (#611).
		return withFileLock(filepath, () => {
			const updated = updater(
				readFresh(filepath, defaultValue, options.isValid),
			);
			save(updated);
			return updated;
		});
	}

	return { load, save, update, flush };
}

/**
 * Create a JSONL (newline-delimited JSON) store for append-only logs.
 *
 * `append` and `clear` are async and serialised by an internal lock to
 * prevent interleaved writes (e.g. `clear` truncating the file while
 * `append` is mid-write).
 */
export function createJSONLStore<T extends object>(
	filepath: string,
): {
	load(): T[];
	append(entry: T): Promise<void>;
	clear(): Promise<void>;
} {
	function load(): T[] {
		try {
			if (existsSync(filepath)) {
				const content = readFileSync(filepath, "utf-8");
				const lines = content.split("\n").filter((line) => line.trim());
				const entries: T[] = [];
				for (const [index, line] of lines.entries()) {
					try {
						entries.push(JSON.parse(line, safeJsonReviver) as T);
					} catch (err) {
						_logger.warn("Malformed JSONL line skipped", {
							filepath,
							line: index + 1,
							error: err,
						});
					}
				}
				return entries;
			}
		} catch (err) {
			_logger.warn("Failed to load JSONL store, using empty array", {
				filepath,
				error: err,
			});
		}
		return [];
	}

	async function append(entry: T): Promise<void> {
		return withFileLock(filepath, () => {
			try {
				ensureDir(dirname(filepath));
				const line = JSON.stringify(entry);
				writeFileSync(filepath, `${line}\n`, {
					flag: "a",
					encoding: "utf-8",
				});
			} catch (err) {
				_logger.warn("Failed to append to JSONL store", {
					filepath,
					error: err,
				});
			}
		});
	}

	async function clear(): Promise<void> {
		return withFileLock(filepath, () => {
			try {
				writeFileAtomicSync(filepath, "");
			} catch (err) {
				_logger.warn("Failed to clear JSONL store", {
					filepath,
					error: err,
				});
			}
		});
	}

	return { load, append, clear };
}
