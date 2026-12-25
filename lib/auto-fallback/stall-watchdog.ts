/**
 * Stream idle watchdog for auto-fallback (#728).
 *
 * A provider stream can go completely silent mid-response: the first tokens
 * arrive, then nothing for minutes, and the run ends as a bare `aborted` with
 * no classifiable error. Auto-fallback reads that shape as a user cancel and
 * stands down, so the turn is lost and the wedged route is retried next time.
 *
 * This watchdog gives the silence its own identity. It arms when a provider
 * request starts, restarts on every streamed delta, and — when the stream has
 * been idle for the whole window — aborts the run itself and records that the
 * abort was a stall. Classification then treats that abort as recoverable,
 * while a genuine user cancel (no trip) keeps returning null.
 *
 * The window is a product decision, not a constant: a thinking model can
 * legitimately be quiet for a while, so the default is deliberately generous
 * (3 minutes) and `0` disables the watchdog entirely.
 */
// @ts-nocheck


/** Default idle window: 3 minutes. */
export const DEFAULT_STALL_TIMEOUT_MS = 180_000;

export interface StallWatchdogOptions {
	/** Idle window in ms. `0` (or negative) disables the watchdog. */
	timeoutMs: number;
	/** Called once when the window elapses with no delta. */
	onStall: () => void;
}

export interface StallWatchdog {
	/** A provider request started: begin watching for the first delta.
	 *  `timeoutMs` overrides the factory window (live config reads). */
	arm(timeoutMs?: number): void;
	/** A streamed delta arrived: restart the idle window. */
	touch(): void;
	/** The turn ended or the run settled: stop watching. */
	disarm(): void;
	/** A new run started: clear a previous trip and stop watching. */
	reset(): void;
	/** True when this run was aborted by the watchdog, not by the user. */
	tripped(): boolean;
}

export function createStallWatchdog(
	options: StallWatchdogOptions,
): StallWatchdog {
	let timeoutMs = options.timeoutMs;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let tripped = false;

	function clear(): void {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
	}

	function start(): void {
		clear();
		if (timeoutMs <= 0) return;
		timer = setTimeout(() => {
			timer = undefined;
			// One trip per run: a late delta must not re-arm a run the
			// watchdog already aborted, and the callback fires exactly once.
			if (tripped) return;
			tripped = true;
			options.onStall();
		}, timeoutMs);
		// The watchdog must never hold the process open on its own.
		(timer as { unref?: () => void }).unref?.();
	}

	return {
		arm(nextTimeoutMs?: number) {
			if (nextTimeoutMs !== undefined) timeoutMs = nextTimeoutMs;
			if (tripped) return;
			start();
		},
		touch() {
			if (tripped) return;
			start();
		},
		disarm() {
			clear();
		},
		reset() {
			clear();
			tripped = false;
		},
		tripped() {
			return tripped;
		},
	};
}
