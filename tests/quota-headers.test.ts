import { describe, expect, it } from "vitest";
import { reportedFigures } from "../lib/quota-headers.ts";

// The shapes providers were seen to send (`tests/quota-monitor.test.ts`).
const AMD = {
	"x-ratelimit-limit-user-budget-usd": "10.000000",
	"x-ratelimit-remaining-user-budget-usd": "2.500000",
	"x-ratelimit-limit-user-rpm": "20",
	"x-ratelimit-remaining-user-rpm": "19",
};
const SAMBANOVA = {
	"x-ratelimit-limit-requests": "20",
	"x-ratelimit-remaining-requests": "19",
	"x-ratelimit-limit-requests-day": "400",
	"x-ratelimit-remaining-requests-day": "30",
};

describe("the figure a response reports (reportedFigures)", () => {
	// A minute's window refills by itself: a meter of it would read "full"
	// while the day or the month runs out.
	it("is the longest window's", () => {
		expect(reportedFigures(AMD)).toEqual([
			{ remaining: 2.5, limit: 10, unit: "usd", window: "month" },
		]);
		expect(reportedFigures(SAMBANOVA)).toEqual([
			{ remaining: 30, limit: 400, unit: "requests", window: "day" },
		]);
	});

	// `x-ratelimit-remaining` alone does not say of what; naming a minute
	// would be a guess.
	it("has a window only where the header names one", () => {
		expect(reportedFigures({ "X-RateLimit-Limit": "60" })).toEqual([]);
		expect(
			reportedFigures({
				"X-RateLimit-Limit": "60",
				"X-RateLimit-Remaining": "12",
			}),
		).toEqual([{ remaining: 12, limit: 60, unit: "requests", window: null }]);
	});

	// Venice answers 402 at a balance of zero, whatever its request window.
	it("is the balance where one is sent, as amounts without a limit", () => {
		expect(
			reportedFigures({
				"x-ratelimit-limit-requests": "500",
				"x-ratelimit-remaining-requests": "499",
				"X-Venice-Balance-USD": "4.2061",
				"X-Venice-Balance-DIEM": "12.5",
			}),
		).toEqual([
			{ remaining: 4.2061, limit: null, unit: "usd", window: null },
			{ remaining: 12.5, limit: null, unit: "diem", window: null },
		]);
	});

	it("is none for anything unreadable, or an unlimited window", () => {
		expect(
			reportedFigures({
				"x-ratelimit-limit-requests": "0",
				"x-ratelimit-remaining-requests": "0",
				"x-ratelimit-limit-day": "soon",
				"x-ratelimit-remaining-day": "5",
				"x-venice-balance-usd": "n/a",
			}),
		).toEqual([]);
	});
});
