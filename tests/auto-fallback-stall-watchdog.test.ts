/**
 * Unit tests for the stream idle watchdog (#728).
 *
 * A provider stream can go silent mid-response: tokens arrive, then nothing
 * for minutes, and the run ends as a bare `aborted` — indistinguishable from
 * a user cancel, so auto-fallback stands down and the turn is lost. The
 * watchdog gives that silence its own identity: it aborts the run itself and
 * records that the abort was a stall, so classification can treat it as
 * recoverable while a genuine cancel stays silent.
 *
 * Timers are fake so the test asserts the exact idle boundary instead of
 * sleeping.
 */
// @ts-nocheck


import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStallWatchdog } from "../lib/auto-fallback/stall-watchdog.ts";

const TIMEOUT_MS = 180_000;

describe("createStallWatchdog", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("does not trip while the stream keeps producing deltas", () => {
		const onStall = vi.fn();
		const watchdog = createStallWatchdog({ timeoutMs: TIMEOUT_MS, onStall });

		watchdog.arm();
		// A delta every 30s for 10 minutes: never idle for the full window.
		for (let i = 0; i < 20; i++) {
			vi.advanceTimersByTime(30_000);
			watchdog.touch();
		}

		expect(onStall).not.toHaveBeenCalled();
		expect(watchdog.tripped()).toBe(false);
	});

	it("trips once after the idle window with no delta", () => {
		const onStall = vi.fn();
		const watchdog = createStallWatchdog({ timeoutMs: TIMEOUT_MS, onStall });

		watchdog.arm();
		vi.advanceTimersByTime(TIMEOUT_MS - 1);
		expect(onStall).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1);
		expect(onStall).toHaveBeenCalledTimes(1);
		expect(watchdog.tripped()).toBe(true);

		// A late delta must not re-arm a run the watchdog already aborted.
		watchdog.touch();
		vi.advanceTimersByTime(TIMEOUT_MS * 2);
		expect(onStall).toHaveBeenCalledTimes(1);
	});

	it("measures the idle window from the last delta, not from arm()", () => {
		const onStall = vi.fn();
		const watchdog = createStallWatchdog({ timeoutMs: TIMEOUT_MS, onStall });

		watchdog.arm();
		vi.advanceTimersByTime(TIMEOUT_MS - 10_000);
		watchdog.touch();
		vi.advanceTimersByTime(TIMEOUT_MS - 1);
		expect(onStall).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1);
		expect(onStall).toHaveBeenCalledTimes(1);
	});

	it("does not trip after disarm()", () => {
		const onStall = vi.fn();
		const watchdog = createStallWatchdog({ timeoutMs: TIMEOUT_MS, onStall });

		watchdog.arm();
		watchdog.disarm();
		vi.advanceTimersByTime(TIMEOUT_MS * 2);

		expect(onStall).not.toHaveBeenCalled();
		expect(watchdog.tripped()).toBe(false);
	});

	it("reset() clears a trip so the next run starts clean", () => {
		const onStall = vi.fn();
		const watchdog = createStallWatchdog({ timeoutMs: TIMEOUT_MS, onStall });

		watchdog.arm();
		vi.advanceTimersByTime(TIMEOUT_MS);
		expect(watchdog.tripped()).toBe(true);

		watchdog.reset();
		expect(watchdog.tripped()).toBe(false);

		watchdog.arm();
		vi.advanceTimersByTime(TIMEOUT_MS - 1);
		expect(onStall).toHaveBeenCalledTimes(1);
	});

	it("is inert when disabled with a zero timeout", () => {
		const onStall = vi.fn();
		const watchdog = createStallWatchdog({ timeoutMs: 0, onStall });

		watchdog.arm();
		vi.advanceTimersByTime(TIMEOUT_MS * 10);

		expect(onStall).not.toHaveBeenCalled();
		expect(watchdog.tripped()).toBe(false);
	});
});
