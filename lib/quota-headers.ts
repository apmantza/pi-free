/**
 * What a provider's response headers say is left of its free use. Pure: Pi's
 * status bar (`lib/quota-monitor.ts`) and Pi Roam's meters (`roam/`) read the
 * same header formats here.
 */

/** What a figure counts: requests, US dollars, or Venice's DIEM. */
export type QuotaUnit = "requests" | "usd" | "diem";

interface QuotaFigure {
	remaining: number;
	/** `null`: an account balance, which has none. */
	limit: number | null;
	unit: QuotaUnit;
	/** The time `limit` is for; `null`: the headers do not say. */
	window: "day" | "month" | null;
}

interface HeaderPair {
	remaining: string;
	limit: string;
	unit?: QuotaUnit;
	window?: "day" | "month";
}

/** Header pairs, in the order Pi's status bar tries them. */
const HEADER_PAIRS: HeaderPair[] = [
	// Per-minute at most providers (SambaNova, Mistral), but none says so.
	{
		remaining: "x-ratelimit-remaining-requests",
		limit: "x-ratelimit-limit-requests",
	},
	{ remaining: "x-ratelimit-remaining", limit: "x-ratelimit-limit" },
	{
		remaining: "ratelimit-remaining-requests",
		limit: "ratelimit-limit-requests",
	},
	{ remaining: "ratelimit-remaining", limit: "ratelimit-limit" },
	{
		remaining: "x-ratelimit-remaining-requests-day",
		limit: "x-ratelimit-limit-requests-day",
		window: "day",
	},
	{
		remaining: "x-ratelimit-remaining-day",
		limit: "x-ratelimit-limit-day",
		window: "day",
	},
	// AMD Token Lab: the monthly budget is the scarce resource; its per-minute
	// cap refills constantly, so it only stands in when no budget is sent.
	{
		remaining: "x-ratelimit-remaining-user-budget-usd",
		limit: "x-ratelimit-limit-user-budget-usd",
		unit: "usd",
		window: "month",
	},
	{
		remaining: "x-ratelimit-remaining-user-rpm",
		limit: "x-ratelimit-limit-user-rpm",
	},
];

/**
 * Balance headers, in display order. Venice documents both as the balance
 * "before the request was processed" on inference responses (docs.venice.ai
 * API reference, Response Headers Reference) and bills in USD or DIEM, so both
 * are read. OpenGateway's x-gateway-balance-usd is not: its docs send it only
 * on non-streaming responses, and every chat request here streams (#690).
 */
const BALANCE_HEADERS: [string, QuotaUnit][] = [
	["x-venice-balance-usd", "usd"],
	["x-venice-balance-diem", "diem"],
];

/** Reads a header's number, whatever casing a proxy gave its name. */
function numbers(headers: Record<string, string>): (name: string) => number {
	const values = new Map(
		Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
	);
	return (name) => Number.parseFloat(values.get(name) ?? "");
}

/** The account balances the headers name, in display order. */
export function balanceFigures(headers: Record<string, string>): QuotaFigure[] {
	const read = numbers(headers);
	return BALANCE_HEADERS.map(([header, unit]) => ({
		remaining: read(header),
		limit: null,
		unit,
		window: null,
	})).filter(({ remaining }) => Number.isFinite(remaining));
}

/** The request windows and budgets the headers name, in `HEADER_PAIRS` order. */
export function windowFigures(
	headers: Record<string, string>,
): (QuotaFigure & { limit: number; source: string })[] {
	const read = numbers(headers);
	return HEADER_PAIRS.map(
		({ remaining, limit, unit = "requests", window = null }) => ({
			remaining: read(remaining),
			limit: read(limit),
			unit,
			window,
			source: remaining,
		}),
	).filter(
		({ remaining, limit }) =>
			Number.isFinite(remaining) && Number.isFinite(limit) && limit > 0,
	);
}

const length = ({ window }: QuotaFigure): number =>
	window === "month" ? 2 : window === "day" ? 1 : 0;

/**
 * The figures that say when the free use ends: the balances if any, else the
 * longest window's, since a shorter one refills by itself.
 */
export function reportedFigures(
	headers: Record<string, string>,
): QuotaFigure[] {
	const balances = balanceFigures(headers);
	if (balances.length > 0) return balances;
	return windowFigures(headers)
		.map(({ source: _source, ...figure }) => figure)
		.sort((a, b) => length(b) - length(a))
		.slice(0, 1);
}
