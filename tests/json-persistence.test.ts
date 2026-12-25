/**
 * JSON Persistence Tests
 */

import fs, {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmdirSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJSONLStore, createJSONStore } from "../lib/json-persistence.ts";

const TEST_DIR = join(
	process.env.HOME || process.env.USERPROFILE || "",
	".pi-test",
);

describe("JSON Persistence", () => {
	describe("createJSONStore", () => {
		const testFile = join(TEST_DIR, "test-store.json");

		beforeEach(() => {
			// Clean up
			try {
				if (existsSync(testFile)) unlinkSync(testFile);
			} catch {}
		});

		afterEach(() => {
			try {
				if (existsSync(testFile)) unlinkSync(testFile);
				if (existsSync(TEST_DIR)) rmdirSync(TEST_DIR);
			} catch {}
		});

		it("should return default value when file doesn't exist", () => {
			const store = createJSONStore(testFile, { default: true });
			const data = store.load();
			expect(data).toEqual({ default: true });
		});

		it("should persist and load data", () => {
			const store = createJSONStore(testFile, { count: 0 });
			store.save({ count: 42 });

			// Create new store instance to test loading from disk
			const store2 = createJSONStore(testFile, { count: 0 });
			const data = store2.load();
			expect(data.count).toBe(42);
		});

		it("should cache data after first load", () => {
			const store = createJSONStore(testFile, { value: "initial" });
			store.save({ value: "updated" });

			// First load reads from disk
			const data1 = store.load();
			expect(data1.value).toBe("updated");

			// Second load should return cached value
			const data2 = store.load();
			expect(data2.value).toBe("updated");
		});

		it("should support atomic read-modify-write via update", async () => {
			const store = createJSONStore<{ count: number }>(testFile, {
				count: 0,
			});
			await store.update((data) => ({ ...data, count: data.count + 1 }));
			await store.update((data) => ({ ...data, count: data.count + 1 }));
			expect(store.load().count).toBe(2);

			const store2 = createJSONStore<{ count: number }>(testFile, {
				count: 0,
			});
			expect(store2.load().count).toBe(2);
		});

		it("update sees writes made by another process (#611)", async () => {
			const store = createJSONStore<{ n: number }>(testFile, { n: 0 });
			await store.update((data) => ({ n: data.n + 1 }));
			expect(store.load().n).toBe(1);

			// Another OS process writes directly: same bytes on disk, no
			// shared memory. Building the next update on the memoized load
			// would replay the stale base and lose this write.
			writeFileSync(testFile, JSON.stringify({ n: 100 }));
			await store.update((data) => ({ n: data.n + 1 }));
			expect(store.load().n).toBe(101);
		});

		describe("debounced", () => {
			// A store has no memory in common with another one, so two of
			// them on one file behave as two Pi processes do.
			type Counts = Record<string, number>;
			const open = () =>
				createJSONStore<Counts>(testFile, {}, { debounceMs: 60_000 });
			const add = (key: string) => (data: Counts) => ({
				...data,
				[key]: (data[key] ?? 0) + 1,
			});
			const onDisk = () => JSON.parse(readFileSync(testFile, "utf-8"));

			it("a flush adds to what another process saved meanwhile", async () => {
				// Recurrence this prevents: the flush wrote this process's whole
				// in-memory copy, so the last Pi window to write erased every
				// telemetry record of the others.
				const [a, b] = [open(), open()];
				await a.update(add("shared"));
				await b.update(add("shared"));
				await b.update(add("onlyB"));
				await a.flush();
				await b.flush();
				await a.update(add("onlyA"));
				await a.flush();
				expect(onDisk()).toEqual({ shared: 2, onlyB: 1, onlyA: 1 });
				expect(a.load()).toEqual(onDisk());
			});

			it("answers at once, and applies each update to disk once", async () => {
				const store = open();
				await store.update(add("n"));
				expect(store.load()).toEqual({ n: 1 });
				expect(existsSync(testFile)).toBe(false);
				await Promise.all([store.flush(), store.flush()]);
				await store.flush();
				expect(onDisk()).toEqual({ n: 1 });
			});

			it("keeps the updates of a failed write for the next flush", async () => {
				const store = open();
				await store.update(add("n"));
				mkdirSync(testFile, { recursive: true });
				await store.flush();
				expect(store.load()).toEqual({ n: 1 });
				rmSync(testFile, { recursive: true });
				await store.flush();
				expect(onDisk()).toEqual({ n: 1 });
			});

			// The next three prevent one recurrence: a file that could not be
			// read at flush time counted as empty, which erased its history.
			const seed = (content: string) => {
				mkdirSync(TEST_DIR, { recursive: true });
				writeFileSync(testFile, content);
			};
			it("leaves an unreadable file alone and keeps the updates", async () => {
				seed('{"history":500}');
				const store = open();
				await store.update(add("n"));
				const read = vi.spyOn(fs, "readFileSync").mockImplementation(() => {
					throw new Error("EACCES");
				});
				syncBuiltinESMExports();
				try {
					expect(await store.flush()).toBe(false);
				} finally {
					read.mockRestore();
					syncBuiltinESMExports();
				}
				expect(onDisk()).toEqual({ history: 500 });
				expect(await store.flush()).toBe(true);
				expect(onDisk()).toEqual({ history: 500, n: 1 });
			});

			it.each(["{broken", "null"])(
				"rewrites a file damaged to %s from memory",
				async (damage) => {
					seed('{"history":500}');
					const store = open();
					await store.update((data) => ({
						...data,
						n: (data.n ?? 0) + 1,
					}));
					writeFileSync(testFile, damage);
					await store.flush();
					expect(onDisk()).toEqual({ history: 500, n: 1 });
					expect(store.load()).toEqual({ history: 500, n: 1 });
				},
			);

			it("waits for the file lock, once however many flushes ask", async () => {
				// Recurrence this prevents: each delayed save queued its own
				// 15-second wait on a stuck lock, and quitting sat behind all.
				const store = open();
				const lock = `${testFile}.lock`;
				mkdirSync(lock, { recursive: true });
				await store.update(add("n"));
				const first = store.flush();
				await store.update(add("n"));
				expect(store.flush()).toBe(first);
				await new Promise((resolve) => setTimeout(resolve, 50));
				expect(existsSync(testFile)).toBe(false);
				rmSync(lock, { recursive: true });
				await first;
				expect(onDisk()).toEqual({ n: 2 });
			});

			it("logs a stuck lock once, with its reason", async () => {
				// Recurrence (#786): one warning per model call, each `"error":{}`.
				const { flushLogsSync, getLogPath } = await import("../lib/logger.ts");
				const store = createJSONStore<Counts>(
					testFile,
					{},
					{ debounceMs: 1, lockTimeoutMs: 1 },
				);
				const lock = `${testFile}.lock`;
				mkdirSync(lock, { recursive: true });
				for (let i = 0; i < 3; i += 1) {
					await store.update(add("n"));
					await new Promise((resolve) => setTimeout(resolve, 60));
				}
				rmSync(lock, { recursive: true });
				flushLogsSync();
				const lines = readFileSync(getLogPath(), "utf-8")
					.split("\n")
					.filter(
						(line) =>
							line.includes("Failed to flush") &&
							line.includes(JSON.stringify(testFile)),
					);
				expect(lines).toHaveLength(1);
				expect(lines[0]).toContain("Timed out acquiring file lock");
			});

			it("saves by itself once the updates settle", async () => {
				const store = createJSONStore<Counts>(testFile, {}, { debounceMs: 5 });
				await store.update(add("n"));
				await vi.waitFor(() => expect(onDisk()).toEqual({ n: 1 }));
			});
		});

		it("save leaves no tmp files behind", () => {
			const store = createJSONStore<{ n: number }>(testFile, { n: 0 });
			store.save({ n: 1 });
			store.save({ n: 2 });
			const residue = readdirSync(TEST_DIR).filter((entry) =>
				entry.includes(".tmp."),
			);
			expect(residue).toEqual([]);
			expect(store.load().n).toBe(2);
		});
	});

	describe("createJSONLStore", () => {
		const testFile = join(TEST_DIR, "test-log.jsonl");

		beforeEach(() => {
			try {
				if (existsSync(testFile)) unlinkSync(testFile);
				if (!existsSync(TEST_DIR)) mkdirSync(TEST_DIR, { recursive: true });
			} catch {}
		});

		afterEach(() => {
			try {
				if (existsSync(testFile)) unlinkSync(testFile);
				if (existsSync(TEST_DIR)) rmdirSync(TEST_DIR);
			} catch {}
		});

		it("should return empty array when file doesn't exist", () => {
			const store = createJSONLStore<{ msg: string }>(testFile);
			const data = store.load();
			expect(data).toEqual([]);
		});

		it("strips __proto__ payloads to prevent prototype pollution", () => {
			// Simulate a poisoned cache file
			const poisoned = JSON.stringify({
				providers: {},
				__proto__: { isAdmin: true },
			});
			writeFileSync(testFile, poisoned, "utf-8");

			const store = createJSONStore<{
				providers: Record<string, unknown>;
			}>(testFile, { providers: {} });
			const data = store.load();
			expect(data).toBeDefined();
			// ({} as any).isAdmin must not be true after parse
			expect(({} as { isAdmin?: boolean }).isAdmin).toBeUndefined();
		});

		it("strips constructor payloads to prevent prototype pollution", () => {
			const poisoned = JSON.stringify({
				providers: {},
				constructor: { prototype: { isAdmin: true } },
			});
			writeFileSync(testFile, poisoned, "utf-8");

			const store = createJSONStore<{
				providers: Record<string, unknown>;
			}>(testFile, { providers: {} });
			store.load();
			expect(({} as { isAdmin?: boolean }).isAdmin).toBeUndefined();
		});

		it("should append entries", async () => {
			const store = createJSONLStore<{ event: string }>(testFile);
			await store.append({ event: "first" });
			await store.append({ event: "second" });

			const data = store.load();
			expect(data).toHaveLength(2);
			expect(data[0]!.event).toBe("first");
			expect(data[1]!.event).toBe("second");
		});

		it("should clear entries", () => {
			const store = createJSONLStore<{ event: string }>(testFile);
			store.append({ event: "test" });
			store.clear();

			const data = store.load();
			expect(data).toEqual([]);
		});

		it("should skip malformed JSONL lines and keep valid ones", () => {
			const store = createJSONLStore<{ event: string }>(testFile);
			writeFileSync(
				testFile,
				'{"event":"first"}\nnot json\n{"event":"third"}\n',
				"utf-8",
			);

			const data = store.load();
			expect(data).toHaveLength(2);
			expect(data[0]!.event).toBe("first");
			expect(data[1]!.event).toBe("third");
		});
	});
});
