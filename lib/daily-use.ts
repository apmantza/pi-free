/**
 * How many free requests a provider allows a day, and from when to count them.
 * Pure: Pi's `/free-usage` (`lib/usage-report.ts`) counts them from the saved
 * sessions, Pi Roam's providers (`roam/data.ts`) from their answers. Both are
 * estimates: neither sees use of the same key elsewhere.
 */

import type { UsageRules } from "./provider-definition.ts";

const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export interface DailyLimit {
	/** The lower one where the provider has two: more is not certain. */
	limit: number;
	/** Some accounts may have more. */
	atLeast: boolean;
	/** Each free model has the limit to itself. */
	perModel: boolean;
	/** It starts over at 00:00 UTC; else that time is not published. */
	utcDay: boolean;
}

/** `undefined`: no daily limit of requests is known. */
export function dailyLimit(
	usage: UsageRules | undefined,
): DailyLimit | undefined {
	const perDay = usage?.requestsPerDay;
	if (perDay === undefined) return undefined;
	return {
		limit: typeof perDay === "number" ? perDay : perDay[0],
		atLeast: typeof perDay !== "number",
		perModel: usage?.perModel === true,
		utcDay: usage?.resetsAt === "00:00 UTC",
	};
}

/** Requests from this time on count at `now`: since the reset, or 24 hours. */
export const countedSince = ({ utcDay }: DailyLimit, now: number): number =>
	utcDay ? Math.floor(now / DAY_MS) * DAY_MS : now - DAY_MS;
