/**
 * Quiet refresh sync — gate for pi-free's own session-start refresh nudge.
 *
 * Adapted from Coral-Bricks-AI/pi-coralbricks-provider `sync-policy.ts`
 * (MIT): every pi process (interactive start, /new, /reload, and every
 * child agent a fan-out tool spawns) fires `session_start`, and naively
 * revalidating every provider catalog on each one spams every provider's
 * /models endpoint. This module decides — without any network I/O, and
 * failing open (fetch) on any filesystem error — whether this process's
 * nudge should hit the network at all:
 *
 *  1. Freshness TTL (default 1h, `PI_FREE_SYNC_TTL_MS`, 0 = always):
 *     skip while the last *successful* catalog round is younger than TTL.
 *  2. Failure backoff: after a failed round, non-forced nudges wait
 *     min(5 min, TTL) so a bad key or an outage is not retried by every
 *     process that starts.
 *  3. Cross-process single-flight: an atomic lock file (`open(…, "wx")`)
 *     next to the state file; whoever creates it fetches, everyone else
 *     skips and keeps serving the restored store. Locks older than the
 *     stale timeout (crashed holder) are reclaimed.
 *
 * Scope is deliberately the pi-free-initiated nudge only. Pi-initiated
 * refreshes (startup, /model, after /login) call `refreshModels`
 * directly and are never gated here — those are user- or Pi-driven, and
 * /login must always be able to force a fresh catalog. Coral's
 * key-fingerprint forced-refetch is therefore unnecessary here: there is
 * no pi-free-initiated path that must react to a key change.
 *
 * State lives in one small pi-free-owned sidecar
 * (`~/.pi/free-refresh-sync.json`, override via `PI_FREE_SYNC_STATE`)
 * recording the last round outcome timestamps — never credentials. Pi's
 * own models store remains the catalog cache; this file only remembers
 * when the network was last asked.
 */
// @ts-nocheck


import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { resolveSafeDataFile } from "./paths.ts";

export const SYNC_TTL_ENV = "PI_FREE_SYNC_TTL_MS";
export const DEFAULT_SYNC_TTL_MS = 60 * 60 * 1000;
export const DEFAULT_LOCK_STALE_MS = 5 * 60 * 1000;
export const FAILURE_BACKOFF_MS = 5 * 60 * 1000;

export type SyncSkipReason = "fresh" | "backoff" | "locked";
export type SyncPlan =
	| { fetch: true }
	| { fetch: false; reason: SyncSkipReason };

export interface RefreshSyncState {
	version: 1;
	/** Epoch ms of the last completed successful catalog round. */
	lastSuccessAt: number | null;
	/** Epoch ms of the last failed round: retries exhausted, a refresh
	 * error, or complete with nothing fetched (`completedRoundOutcome`). */
	lastFailureAt: number | null;
}

export function emptyRefreshSyncState(): RefreshSyncState {
	return { version: 1, lastSuccessAt: null, lastFailureAt: null };
}

export function resolveSyncTtlMs(): number {
	const raw = process.env[SYNC_TTL_ENV];
	if (raw === undefined || raw.trim() === "") return DEFAULT_SYNC_TTL_MS;
	const parsed = Number(raw);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_SYNC_TTL_MS;
}

/** Failure backoff: min(5 min, TTL) — a 0 TTL disables backoff too. */
export function failureBackoffMs(ttlMs: number): number {
	return Math.min(FAILURE_BACKOFF_MS, ttlMs);
}

/**
 * The nudge decision. Pure: same state + now + ttl in, same plan out.
 * A success newer than the last failure wins (the failure is history);
 * a failure newer than the last success backs off from the failure time.
 */
export function planNudgeSync(
	state: RefreshSyncState,
	now: number,
	ttlMs: number,
): SyncPlan {
	if (ttlMs > 0 && state.lastSuccessAt !== null) {
		const successAge = now - state.lastSuccessAt;
		const failureAfterSuccess =
			state.lastFailureAt !== null && state.lastFailureAt > state.lastSuccessAt;
		if (!failureAfterSuccess && successAge >= 0 && successAge < ttlMs) {
			return { fetch: false, reason: "fresh" };
		}
	}
	if (state.lastFailureAt !== null) {
		const failedAfterSuccess =
			state.lastSuccessAt === null || state.lastFailureAt > state.lastSuccessAt;
		if (failedAfterSuccess) {
			const backoff = failureBackoffMs(ttlMs);
			const failureAge = now - state.lastFailureAt;
			if (backoff > 0 && failureAge >= 0 && failureAge < backoff) {
				return { fetch: false, reason: "backoff" };
			}
		}
	}
	return { fetch: true };
}

/** State-file path, resolved lazily so tests can pin HOME per test. */
export function refreshSyncStatePath(): string {
	return resolveSafeDataFile(
		process.env.PI_FREE_SYNC_STATE,
		"free-refresh-sync.json",
	);
}

/** `free-refresh-sync.json` → `free-refresh-sync.lock` in the same dir. */
export function refreshSyncLockPath(
	statePath = refreshSyncStatePath(),
): string {
	return join(
		dirname(statePath),
		`${basename(statePath).replace(/\.json$/i, "")}.lock`,
	);
}

/**
 * Read the sync state. Unreadable, corrupt, or wrong-shaped state reads
 * as empty (= fetch): a broken sidecar must never suppress refreshes.
 */
export function readRefreshSyncState(
	statePath = refreshSyncStatePath(),
): RefreshSyncState {
	try {
		const parsed: unknown = JSON.parse(readFileSync(statePath, "utf8"));
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			(parsed as { version?: unknown }).version !== 1
		) {
			return emptyRefreshSyncState();
		}
		const candidate = parsed as Partial<RefreshSyncState>;
		const stamp = (value: unknown): number | null =>
			typeof value === "number" && Number.isFinite(value) && value > 0
				? value
				: null;
		return {
			version: 1,
			lastSuccessAt: stamp(candidate.lastSuccessAt),
			lastFailureAt: stamp(candidate.lastFailureAt),
		};
	} catch {
		return emptyRefreshSyncState();
	}
}

/** Persist state best-effort: failures are silent (next start just fetches). */
export function writeRefreshSyncState(
	state: RefreshSyncState,
	statePath = refreshSyncStatePath(),
): void {
	try {
		mkdirSync(dirname(statePath), { recursive: true });
		writeFileSync(statePath, `${JSON.stringify(state)}\n`, "utf8");
	} catch {
		// best-effort by design — see readRefreshSyncState fail-open rule
	}
}

/**
 * Try to become the fetching process. Returns true when the caller owns
 * the round (fresh lock created, stale lock reclaimed, or any filesystem
 * error — fail open to today's behavior); false only when a live peer
 * holds the lock. The lock file carries its creation time so freshness
 * does not depend solely on mtime resolution.
 */
export function acquireRefreshSyncLock(
	now: number,
	lockPath = refreshSyncLockPath(),
	staleMs = DEFAULT_LOCK_STALE_MS,
): boolean {
	try {
		mkdirSync(dirname(lockPath), { recursive: true });
		try {
			writeFileSync(lockPath, `${now}\n`, { flag: "wx" });
			return true;
		} catch {
			// Lock exists (or a write error): judge freshness, reclaim if stale.
			const createdAt = readLockCreatedAt(lockPath);
			if (createdAt === null || now - createdAt < staleMs) {
				// Unreadable content: trust mtime before claiming staleness.
				if (createdAt !== null) return false;
				const mtime = lockMtimeMs(lockPath);
				if (mtime !== null && now - mtime < staleMs) return false;
				if (mtime === null) return false;
			}
			rmSync(lockPath, { force: true });
			try {
				writeFileSync(lockPath, `${now}\n`, { flag: "wx" });
				return true;
			} catch {
				return false;
			}
		}
	} catch {
		return true;
	}
}

function readLockCreatedAt(lockPath: string): number | null {
	try {
		const parsed = Number(readFileSync(lockPath, "utf8").trim());
		return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
	} catch {
		return null;
	}
}

function lockMtimeMs(lockPath: string): number | null {
	try {
		return statSync(lockPath).mtimeMs;
	} catch {
		return null;
	}
}

/** Release the lock if present. Best-effort, never throws. */
export function releaseRefreshSyncLock(lockPath = refreshSyncLockPath()): void {
	try {
		if (existsSync(lockPath)) rmSync(lockPath, { force: true });
	} catch {
		// best-effort: stale reclaim covers a leaked lock
	}
}
