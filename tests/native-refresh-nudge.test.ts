/**
 * Unit tests for the session-start native refresh nudge
 * (registerNativeProviderRefresh in lib/native-provider.ts).
 *
 * The nudge refreshes exactly the opted-in provider ids (never the whole
 * registry), ignores other providers' errors, and retries once when
 * superseded — the race that left fresh installs with an empty catalog.
 * Mocks stop at honest seams (ExtensionAPI surface, modelRegistry.refresh);
 * Pi's refresh orchestration itself is covered by the RPC session check.
 */
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockRefresh = vi.fn();

function mockCtx() {
	return {
		modelRegistry: {
			refresh: (...args: unknown[]) => mockRefresh(...args),
		},
	};
}

function mockPi() {
	const handlers: Record<string, Function> = {};
	return {
		handlers,
		on: vi.fn((event: string, handler: Function) => {
			handlers[event] = handler;
		}),
	};
}

let registerNativeProviderRefresh: (typeof import("../lib/native-provider.ts"))["registerNativeProviderRefresh"];
let recordNativeRefreshOk: (typeof import("../lib/startup-timing.ts"))["recordNativeRefreshOk"];
let recordNetworkFetch: (typeof import("../lib/startup-timing.ts"))["recordNetworkFetch"];

let home: string;

beforeEach(async () => {
	vi.clearAllMocks();
	vi.resetModules();
	vi.useFakeTimers();
	// Pin HOME under a temp dir: the quiet-sync gate (lib/refresh-sync.ts)
	// reads/writes its sidecar under ~/.pi, resolved at import time. Each
	// test starts with no sync state, as on a fresh install.
	home = mkdtempSync(join(tmpdir(), "pi-free-nudge-test-"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	({ registerNativeProviderRefresh } =
		await import("../lib/native-provider.ts"));
	// Same fresh module instance the nudge reads its completion stamps from
	// (a static import would bind the pre-reset copy and be invisible).
	({ recordNativeRefreshOk, recordNetworkFetch } =
		await import("../lib/startup-timing.ts"));
});

afterEach(async () => {
	// The logger opens ~/.pi/free.log asynchronously. Unflushed, it wrote into
	// the home while rmSync deleted it and failed CI with ENOTEMPTY (#746).
	(await import("../lib/logger.ts")).flushLogsSync();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

async function fireSessionStart(pi: ReturnType<typeof mockPi>, ctx: unknown) {
	await pi.handlers["session_start"]!({}, ctx);
	// Flush the detached chain (refresh await + result handling).
	await vi.advanceTimersByTimeAsync(0);
}

describe("native refresh nudge", () => {
	it("refreshes only the opted-in provider ids", async () => {
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "kilo");
		registerNativeProviderRefresh(pi as never, "kilo");
		mockRefresh.mockResolvedValue({ aborted: false, errors: new Map() });

		await fireSessionStart(pi, mockCtx());

		expect(mockRefresh).toHaveBeenCalledTimes(1);
		expect(mockRefresh).toHaveBeenCalledWith({
			allowNetwork: true,
			providers: ["kilo"],
		});
	});

	it("opts in every provider on a shared runner, with one handler (#551)", async () => {
		// Recurrence this prevents: the once-per-runner guard returned before
		// adding the provider id, so only the first registrant (kilo) ever
		// entered the nudge scope and later catalogs (e.g. zenmux) stayed on
		// their pre-fix stale store — non-chat entries survived the #551
		// filter because the refresh that would have dropped them never ran.
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "kilo");
		registerNativeProviderRefresh(pi as never, "zenmux");
		registerNativeProviderRefresh(pi as never, "cline");
		mockRefresh.mockResolvedValue({ aborted: false, errors: new Map() });

		await fireSessionStart(pi, mockCtx());

		expect(mockRefresh).toHaveBeenCalledTimes(1);
		expect(mockRefresh).toHaveBeenCalledWith({
			allowNetwork: true,
			providers: ["kilo", "zenmux", "cline"],
		});
		// One session_start handler per runner — no re-registration storm.
		expect(pi.on).toHaveBeenCalledTimes(1);
	});

	it("ignores other providers' errors (e.g. missing OPENCODE_API_KEY)", async () => {
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "kilo");
		mockRefresh.mockImplementation(async () => {
			// Own provider completed (refresh-ok stamp); foreign errors are noise.
			recordNativeRefreshOk("kilo", 62);
			return {
				aborted: false,
				errors: new Map([
					["opencode-free", new Error("Failed to resolve API key")],
					["opencode-go", new Error("Failed to resolve API key")],
				]),
			};
		});

		await fireSessionStart(pi, mockCtx());
		await vi.advanceTimersByTimeAsync(10_000);

		// No failure, no retry: foreign errors are noise and kilo completed.
		expect(mockRefresh).toHaveBeenCalledTimes(1);
	});

	it("fails loudly on its own providers' errors", async () => {
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "kilo");
		mockRefresh.mockResolvedValue({
			aborted: false,
			errors: new Map([["kilo", new Error("boom")]]),
		});

		await fireSessionStart(pi, mockCtx());
		await vi.advanceTimersByTimeAsync(10_000);

		// Rejected task, and no retry for real errors (only aborts retry).
		expect(mockRefresh).toHaveBeenCalledTimes(1);
	});

	it("retries an aborted refresh with backoff, then stops", async () => {
		// TLC RefreshB: 1 initial + 3 retries against the storm budget;
		// afterwards the catalogs stay as-is until the next refresh.
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "kilo");
		mockRefresh.mockResolvedValue({ aborted: true, errors: new Map() });

		await fireSessionStart(pi, mockCtx());
		expect(mockRefresh).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(5000);
		expect(mockRefresh).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(15_000);
		expect(mockRefresh).toHaveBeenCalledTimes(3);

		await vi.advanceTimersByTimeAsync(30_000);
		expect(mockRefresh).toHaveBeenCalledTimes(4);

		// Attempts exhausted: no fifth attempt even with more time.
		await vi.advanceTimersByTimeAsync(60_000);
		expect(mockRefresh).toHaveBeenCalledTimes(4);
	});

	it("drops a stale retry ctx quietly instead of warning", async () => {
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "kilo");
		mockRefresh.mockResolvedValue({ aborted: true, errors: new Map() });

		let accesses = 0;
		const staleCtx = {
			get modelRegistry(): unknown {
				accesses++;
				if (accesses > 1) {
					throw new Error(
						"This extension ctx is stale after session replacement or reload.",
					);
				}
				return { refresh: (...args: unknown[]) => mockRefresh(...args) };
			},
		};
		await fireSessionStart(pi, staleCtx);
		await vi.advanceTimersByTimeAsync(10_000);

		expect(mockRefresh).toHaveBeenCalledTimes(1);
	});
});

describe("quiet sync gate (lib/refresh-sync.ts)", () => {
	function seedSyncFile(name: string, content: string): void {
		mkdirSync(join(home, ".pi"), { recursive: true });
		writeFileSync(join(home, ".pi", name), content);
	}

	it("skips the nudge while the last successful round is within the TTL", async () => {
		// Recurrence: every session_start (incl. each fan-out child process)
		// revalidated every catalog against every provider /models endpoint.
		// A round that completed < TTL ago must stand down; past TTL it runs.
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "kilo");
		mockRefresh.mockImplementation(async () => {
			recordNativeRefreshOk("kilo", 3);
			return { aborted: false, errors: new Map() };
		});

		await fireSessionStart(pi, mockCtx());
		expect(mockRefresh).toHaveBeenCalledTimes(1);

		await fireSessionStart(pi, mockCtx());
		expect(mockRefresh).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(61 * 60 * 1000);
		await fireSessionStart(pi, mockCtx());
		expect(mockRefresh).toHaveBeenCalledTimes(2);
	});

	it("skips the nudge while a peer process holds the sync lock", async () => {
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "kilo");
		mockRefresh.mockResolvedValue({ aborted: false, errors: new Map() });
		seedSyncFile("free-refresh-sync.lock", `${Date.now()}\n`);

		await fireSessionStart(pi, mockCtx());
		expect(mockRefresh).not.toHaveBeenCalled();
	});

	it("backs off after a failed round instead of re-hammering providers", async () => {
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "kilo");
		mockRefresh.mockResolvedValue({ aborted: false, errors: new Map() });
		seedSyncFile(
			"free-refresh-sync.json",
			JSON.stringify({
				version: 1,
				lastSuccessAt: null,
				lastFailureAt: Date.now(),
			}),
		);

		await fireSessionStart(pi, mockCtx());
		expect(mockRefresh).not.toHaveBeenCalled();
	});
});

describe("nudge completion check (TLC RefreshB)", () => {
	it("retries a clean refresh when scoped providers recorded no completion", async () => {
		// Recurrence this prevents: Pi swallows per-provider aborts, so
		// refresh() returns clean with 0 models published (the infron
		// 2-aborts signature, 2026-09-26). A clean result with no completion
		// stamp must retry, never log clean.
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "nudge-incomplete");
		// Clean result, but no provider recorded refresh-ok or empty-retain.
		mockRefresh.mockResolvedValue({ aborted: false, errors: new Map() });

		await fireSessionStart(pi, mockCtx());
		expect(mockRefresh).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(5000);
		expect(mockRefresh).toHaveBeenCalledTimes(2);
	});

	it("does not retry a clean refresh when providers completed", async () => {
		// Guard: a healthy refresh must not burn backoff attempts. Passes on
		// the pre-fix code too (which never retried on clean); it pins the
		// no-over-retry direction of the completion check.
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "nudge-complete");
		mockRefresh.mockImplementation(async () => {
			recordNativeRefreshOk("nudge-complete", 7);
			return { aborted: false, errors: new Map() };
		});

		await fireSessionStart(pi, mockCtx());
		await vi.advanceTimersByTimeAsync(60_000);
		expect(mockRefresh).toHaveBeenCalledTimes(1);
	});

	it("does not retry when the provider completed with a recorded network failure (#708)", async () => {
		// Recurrence (#708 minor): an all-401 round recorded neither a
		// refresh-ok nor an empty-retain, so the nudge retried the whole
		// scoped list through every backoff delay, re-401ing each time. A
		// completed generation that failed is still an answer: its
		// recorded network failure moves the completion stamp.
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "nudge-failed");
		mockRefresh.mockImplementation(async () => {
			recordNetworkFetch("nudge-failed", undefined, false);
			return { aborted: false, errors: new Map() };
		});

		await fireSessionStart(pi, mockCtx());
		await vi.advanceTimersByTimeAsync(60_000);
		expect(mockRefresh).toHaveBeenCalledTimes(1);
	});

	it("retries when Pi cannot say whether a silent provider has auth", async () => {
		// Guard (#749): only a clean "does not resolve" ends the wait. A throw
		// (e.g. a runtime disposed under us) must not record an outcome.
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "nudge-auth-throws");
		mockRefresh.mockResolvedValue({ aborted: false, errors: new Map() });
		const ctx = {
			modelRegistry: {
				...mockCtx().modelRegistry,
				getProviderAuthStatus: () => ({ configured: false }),
				getProviderAuth: async () => {
					throw new Error("auth store unreadable");
				},
			},
		};

		await fireSessionStart(pi, ctx);
		await vi.advanceTimersByTimeAsync(5000);
		expect(mockRefresh).toHaveBeenCalledTimes(2);
	});

	it("drops an obsolete retry when a newer session started", async () => {
		// Recurrence this prevents: a reload creates a new runner while the
		// old retry timer is still in flight (same process, ctx still
		// valid); both scoped refreshes then abort each other. The older
		// epoch must stand down.
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "nudge-epoch");
		mockRefresh.mockResolvedValue({ aborted: true, errors: new Map() });

		await fireSessionStart(pi, mockCtx()); // epoch 1, refresh #1
		await fireSessionStart(pi, mockCtx()); // epoch 2, refresh #2
		expect(mockRefresh).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(5000);
		// Only epoch 2's retry fires; epoch 1's is obsolete.
		expect(mockRefresh).toHaveBeenCalledTimes(3);
	});

	it("records nothing for a round superseded during its auth check", async () => {
		// Drift this prevents: testing the epoch before awaiting the auth
		// check (#749) lets an obsolete round record an hour of quiet while
		// the newer session's round is still in flight.
		const pi = mockPi();
		registerNativeProviderRefresh(pi as never, "fetched");
		registerNativeProviderRefresh(pi as never, "silent");
		let answerAuth = (_auth: undefined) => {};
		const getProviderAuth = vi.fn(
			() =>
				new Promise<undefined>((resolve) => {
					answerAuth = resolve;
				}),
		);
		const ctx = {
			modelRegistry: {
				...mockCtx().modelRegistry,
				getProviderAuthStatus: () => ({ configured: false }),
				getProviderAuth,
			},
		};
		mockRefresh.mockImplementationOnce(async () => {
			recordNativeRefreshOk("fetched", 1);
			return { aborted: false, errors: new Map() };
		});
		mockRefresh.mockReturnValueOnce(new Promise(() => {}));

		await fireSessionStart(pi, ctx);
		expect(getProviderAuth).toHaveBeenCalledTimes(1);
		await fireSessionStart(pi, ctx);
		expect(mockRefresh).toHaveBeenCalledTimes(2);
		answerAuth(undefined);
		await vi.advanceTimersByTimeAsync(0);

		expect(existsSync(join(home, ".pi", "free-refresh-sync.json"))).toBe(false);
	});
});

describe("a round superseded by a newer session (#757)", () => {
	// Recurrence: the old round deleted the lock the new one runs under, so
	// another process could fetch every catalog at the same time.
	type Deferred = {
		promise: Promise<unknown>;
		resolve: (value: unknown) => void;
		reject: (error: Error) => void;
	};
	function deferred(): Deferred {
		const settle = {} as Omit<Deferred, "promise">;
		const promise = new Promise((resolve, reject) => {
			Object.assign(settle, { resolve, reject });
		});
		return { promise, ...settle };
	}
	const lock = () => existsSync(join(home, ".pi", "free-refresh-sync.lock"));
	const state = () => existsSync(join(home, ".pi", "free-refresh-sync.json"));

	it.each([
		[
			"finishes",
			(old: Deferred) => old.resolve({ aborted: true, errors: new Map() }),
		],
		["fails", (old: Deferred) => old.reject(new Error("offline"))],
		[
			"finds its session replaced",
			(old: Deferred) =>
				old.reject(
					new Error(
						"This extension ctx is stale after session replacement or reload.",
					),
				),
		],
	])(
		"leaves the lock and the outcome to it when it %s",
		async (_label, end) => {
			const pi = mockPi();
			registerNativeProviderRefresh(pi as never, "kilo");
			const [older, newer] = [deferred(), deferred()];
			mockRefresh.mockReturnValueOnce(older.promise);
			mockRefresh.mockReturnValueOnce(newer.promise);
			await fireSessionStart(pi, mockCtx());
			await fireSessionStart(pi, mockCtx());
			expect(mockRefresh).toHaveBeenCalledTimes(2);

			end(older);
			await vi.advanceTimersByTimeAsync(0);
			expect({ lock: lock(), state: state() }).toEqual({
				lock: true,
				state: false,
			});

			recordNativeRefreshOk("kilo", 1);
			newer.resolve({ aborted: false, errors: new Map() });
			await vi.advanceTimersByTimeAsync(0);
			expect({ lock: lock(), state: state() }).toEqual({
				lock: false,
				state: true,
			});
		},
	);

	it.each([
		["fails", "offline", true],
		[
			"finds its session replaced",
			"This extension ctx is stale after session replacement or reload.",
			false,
		],
	])(
		"a round nothing superseded gives up the lock when it %s",
		async (_label, message, recorded) => {
			// Recurrence this would catch: a leaked lock stops every pi window
			// from refreshing until it goes stale.
			const pi = mockPi();
			registerNativeProviderRefresh(pi as never, "kilo");
			mockRefresh.mockRejectedValueOnce(new Error(message));
			await fireSessionStart(pi, mockCtx());
			await vi.advanceTimersByTimeAsync(0);
			expect({ lock: lock(), state: state() }).toEqual({
				lock: false,
				state: recorded,
			});
		},
	);
});

describe("round outcome shared across processes (lib/refresh-sync.ts)", () => {
	function syncState(): { lastSuccessAt: unknown; lastFailureAt: unknown } {
		return JSON.parse(
			readFileSync(join(home, ".pi", "free-refresh-sync.json"), "utf8"),
		);
	}

	/** One round in which each provider ends with the given ledger record. */
	async function runRound(
		outcomes: Record<string, "ok" | "empty" | "failed">,
	): Promise<ReturnType<typeof mockPi>> {
		const { recordNativeEmptyRetain } =
			await import("../lib/startup-timing.ts");
		const record = {
			ok: (id: string) => recordNativeRefreshOk(id, 3),
			empty: (id: string) => recordNativeEmptyRetain(id),
			failed: (id: string) => recordNetworkFetch(id, undefined, false),
		};
		const pi = mockPi();
		for (const id of Object.keys(outcomes)) {
			registerNativeProviderRefresh(pi as never, id);
		}
		mockRefresh.mockImplementation(async () => {
			for (const [id, outcome] of Object.entries(outcomes)) record[outcome](id);
			return { aborted: false, errors: new Map() };
		});
		await fireSessionStart(pi, mockCtx());
		return pi;
	}

	// Recurrence: a swallowed network failure completes its provider (#708),
	// and a completed round was always recorded as a success, so one start
	// without network silenced refreshes in every process for an hour.
	it("records failure when no provider fetched a catalog and one failed", async () => {
		// An empty retain (no credential) says nothing about the network.
		const pi = await runRound({ "round-a": "failed", "round-b": "empty" });
		expect(syncState()).toMatchObject({
			lastSuccessAt: null,
			lastFailureAt: expect.any(Number),
		});

		// #708 still holds: no retry inside the round.
		await vi.advanceTimersByTimeAsync(60_000);
		expect(mockRefresh).toHaveBeenCalledTimes(1);
		// Documented 5-minute backoff, not the 1-hour TTL.
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		await fireSessionStart(pi, mockCtx());
		expect(mockRefresh).toHaveBeenCalledTimes(2);
	});

	it("records success for a mixed round", async () => {
		// Guards the other direction: one provider with a dead key must not
		// make every process refetch every catalog each 5 minutes.
		await runRound({ "round-a": "failed", "round-b": "ok" });
		expect(syncState()).toMatchObject({
			lastSuccessAt: expect.any(Number),
			lastFailureAt: null,
		});
	});

	it("records success when nothing failed", async () => {
		// No credentials anywhere: nothing to retry in five minutes.
		await runRound({ "round-a": "empty", "round-b": "empty" });
		expect(syncState()).toMatchObject({ lastFailureAt: null });
	});

	// Recurrence: with the real providers the ledger itself hid the outage.
	// These fetchers answer [] for a failed request, which was recorded only
	// as an empty retain, and LLM7 publishes a static catalog, which was
	// recorded as a good refresh while the machine was offline.
	it("records failure for a real offline start", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("fetch failed");
			}),
		);
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const providers = new Map<
			string,
			{ refreshModels: (context: unknown) => Promise<void> }
		>();
		const pi = {
			...mockPi(),
			registerCommand: vi.fn(),
			registerProvider: (provider: { id: string }) =>
				providers.set(provider.id, provider as never),
		};
		const sessionStarts: Function[] = [];
		pi.on = vi.fn((event: string, handler: Function) => {
			if (event === "session_start") sessionStarts.push(handler);
		});
		for (const { default: register } of [
			await import("../providers/kilo/kilo.ts"),
			await import("../providers/cline/cline.ts"),
			await import("../providers/zenmux/zenmux.ts"),
			await import("../providers/llm7/llm7.ts"),
			await import("../providers/routeway/routeway.ts"),
			await import("../providers/novita/novita.ts"),
			await import("../providers/bai/bai.ts"),
			await import("../providers/sambanova/sambanova.ts"),
		]) {
			await register(pi as never);
		}
		mockRefresh.mockImplementation(async ({ providers: ids }) => {
			await Promise.all(
				(ids as string[]).map((id) =>
					providers.get(id)?.refreshModels({
						allowNetwork: true,
						credential: { type: "api_key", key: "test" },
						signal: new AbortController().signal,
						publish: async ({ update }: { update?: () => void }) => {
							update?.();
							return true;
						},
					}),
				),
			);
			return { aborted: false, errors: new Map() };
		});

		for (const handler of sessionStarts) await handler({}, mockCtx());
		await vi.advanceTimersByTimeAsync(60_000);

		const { getStartupSummary } = await import("../lib/startup-timing.ts");
		const unrecorded = getStartupSummary()
			.cacheNetwork.filter((entry) => entry.networkFailures === 0)
			.map((entry) => entry.provider);
		expect(unrecorded).toEqual(["llm7"]);
		expect(syncState()).toMatchObject({
			lastSuccessAt: null,
			lastFailureAt: expect.any(Number),
		});
	});
});

describe("registration forwarding (re-publish contract)", () => {
	it("always republishes, even for the same provider object", async () => {
		// Pi's registerNativeProvider wrapper does more than setProvider:
		// it syncs the /model snapshot from live getModels() and runs an
		// offline refresh. Skipping identical references was investigated
		// and reverted — re-publish is load-bearing (see the kilo/cline/llm7
		// reRegister wiring tests). The abort storm it contributes is
		// absorbed by the nudge's bounded backoff instead (TLC RefreshB).
		const { registerNativeProvider } =
			await import("../lib/native-provider.ts");
		const pi = { registerProvider: vi.fn() };
		const provider = { id: "nudge-same", getModels: () => [] };
		registerNativeProvider(pi as never, provider as never);
		registerNativeProvider(pi as never, provider as never);
		expect(pi.registerProvider).toHaveBeenCalledTimes(2);
	});

	it("still registers a rebuilt provider object for the same id", async () => {
		// Guard: the skip is reference-identity only. A rebuilt object may
		// carry new models and must always reach Pi.
		const { registerNativeProvider } =
			await import("../lib/native-provider.ts");
		const pi = { registerProvider: vi.fn() };
		registerNativeProvider(
			pi as never,
			{
				id: "nudge-rebuilt",
				getModels: () => [],
			} as never,
		);
		registerNativeProvider(
			pi as never,
			{
				id: "nudge-rebuilt",
				getModels: () => [],
			} as never,
		);
		expect(pi.registerProvider).toHaveBeenCalledTimes(2);
	});
});
