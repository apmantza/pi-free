/**
 * Quiet refresh sync policy (lib/refresh-sync.ts), adapted from
 * Coral-Bricks-AI/pi-coralbricks-provider sync-policy.ts.
 *
 * Recurrence: pi-free's session-start nudge revalidated every scoped
 * provider catalog on every session_start — including every child agent
 * a fan-out tool spawns — with no cross-process coordination. The gate
 * below decides fetch-vs-skip from a tiny sidecar + lock file and must
 * fail open (fetch) on any filesystem trouble.
 */
// @ts-nocheck

import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	acquireRefreshSyncLock,
	emptyRefreshSyncState,
	failureBackoffMs,
	planNudgeSync,
	readRefreshSyncState,
	refreshSyncLockPath,
	releaseRefreshSyncLock,
	resolveSyncTtlMs,
	writeRefreshSyncState,
	type RefreshSyncState,
} from "../lib/refresh-sync.ts";

const TTL = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

let dir: string;
let statePath: string;
let lockPath: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-free-refresh-sync-test-"));
	statePath = join(dir, "free-refresh-sync.json");
	lockPath = join(dir, "free-refresh-sync.lock");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

function state(partial: Partial<RefreshSyncState>): RefreshSyncState {
	return { ...emptyRefreshSyncState(), ...partial };
}

describe("planNudgeSync", () => {
	it("fetches with no recorded round", () => {
		expect(planNudgeSync(emptyRefreshSyncState(), NOW, TTL)).toEqual({
			fetch: true,
		});
	});

	it("skips while the last success is within the TTL, fetches past it", () => {
		expect(
			planNudgeSync(state({ lastSuccessAt: NOW - TTL + 1 }), NOW, TTL),
		).toEqual({ fetch: false, reason: "fresh" });
		expect(
			planNudgeSync(state({ lastSuccessAt: NOW - TTL }), NOW, TTL),
		).toEqual({ fetch: true });
	});

	it("TTL=0 always fetches (no freshness, no backoff)", () => {
		expect(planNudgeSync(state({ lastFailureAt: NOW - 1 }), NOW, 0)).toEqual({
			fetch: true,
		});
	});

	it("backs off after a failure newer than the last success", () => {
		const backoff = failureBackoffMs(TTL);
		expect(
			planNudgeSync(
				state({ lastSuccessAt: NOW - TTL * 2, lastFailureAt: NOW - 1 }),
				NOW,
				TTL,
			),
		).toEqual({ fetch: false, reason: "backoff" });
		expect(
			planNudgeSync(
				state({ lastSuccessAt: NOW - TTL * 2, lastFailureAt: NOW - backoff }),
				NOW,
				TTL,
			),
		).toEqual({ fetch: true });
	});

	it("a success after the failure clears the backoff (and can be fresh)", () => {
		expect(
			planNudgeSync(
				state({ lastFailureAt: NOW - TTL * 2, lastSuccessAt: NOW - 1000 }),
				NOW,
				TTL,
			),
		).toEqual({ fetch: false, reason: "fresh" });
	});

	it("failure backoff is min(5min, TTL)", () => {
		expect(failureBackoffMs(TTL)).toBe(5 * 60 * 1000);
		expect(failureBackoffMs(60_000)).toBe(60_000);
		expect(failureBackoffMs(0)).toBe(0);
	});
});

describe("resolveSyncTtlMs", () => {
	it("defaults to 1h, parses env, rejects garbage", () => {
		vi.stubEnv("PI_FREE_SYNC_TTL_MS", "");
		expect(resolveSyncTtlMs()).toBe(TTL);
		vi.stubEnv("PI_FREE_SYNC_TTL_MS", "5000");
		expect(resolveSyncTtlMs()).toBe(5000);
		vi.stubEnv("PI_FREE_SYNC_TTL_MS", "0");
		expect(resolveSyncTtlMs()).toBe(0);
		vi.stubEnv("PI_FREE_SYNC_TTL_MS", "soon");
		expect(resolveSyncTtlMs()).toBe(TTL);
		vi.stubEnv("PI_FREE_SYNC_TTL_MS", "-1");
		expect(resolveSyncTtlMs()).toBe(TTL);
	});
});

describe("state sidecar", () => {
	it("round-trips through write/read", () => {
		const value = state({ lastSuccessAt: NOW, lastFailureAt: NOW - 5 });
		writeRefreshSyncState(value, statePath);
		expect(readRefreshSyncState(statePath)).toEqual(value);
	});

	it("missing, corrupt, or wrong-version state reads empty (fail open)", () => {
		expect(readRefreshSyncState(statePath)).toEqual(emptyRefreshSyncState());
		writeFileSync(statePath, "not json");
		expect(readRefreshSyncState(statePath)).toEqual(emptyRefreshSyncState());
		writeFileSync(
			statePath,
			JSON.stringify({ version: 99, lastSuccessAt: NOW }),
		);
		expect(readRefreshSyncState(statePath)).toEqual(emptyRefreshSyncState());
		writeFileSync(
			statePath,
			JSON.stringify({ version: 1, lastSuccessAt: "yesterday" }),
		);
		expect(readRefreshSyncState(statePath)).toEqual(emptyRefreshSyncState());
	});
});

describe("sync lock", () => {
	it("derives the lock path from the state path", () => {
		expect(refreshSyncLockPath(statePath)).toBe(lockPath);
	});

	it("first acquirer wins; a live peer blocks; release frees it", () => {
		expect(acquireRefreshSyncLock(NOW, lockPath)).toBe(true);
		expect(acquireRefreshSyncLock(NOW + 1000, lockPath)).toBe(false);
		releaseRefreshSyncLock(lockPath);
		expect(existsSync(lockPath)).toBe(false);
		expect(acquireRefreshSyncLock(NOW + 2000, lockPath)).toBe(true);
	});

	it("reclaims a stale lock left by a crashed holder", () => {
		writeFileSync(lockPath, `${NOW - 10 * 60 * 1000}\n`);
		expect(acquireRefreshSyncLock(NOW, lockPath)).toBe(true);
		expect(readFileSync(lockPath, "utf8")).toContain(`${NOW}`);
	});
});
