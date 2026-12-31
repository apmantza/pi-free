/**
 * What is left of a provider's free use, as its last answer reported it.
 *
 * Where it lives: in memory, in the provider's one server object
 * (`ProviderData`), which every session and page shares and which stays an hour
 * after the last of them left. A restart forgets it and the next answer brings
 * it back. Kept as a thing value instead, each
 * answer would cost a stored write, and a restart would show an old figure.
 *
 * Who writes it: the sessions' workers, which alone see an answer's headers.
 * They read the figures out (`lib/quota-headers.ts`) and send only those: other
 * headers can name an account. The server adds the time.
 *
 * Whose it is: the provider's and its credential's. `authorize` gives each
 * request a ticket made for the credential then stored. A replaced credential
 * takes its figure with it, and a report with another ticket is dropped: an
 * answer to the old key, or to an earlier server.
 *
 * How long it counts: a day's, a month's and a balance for an hour; any other
 * for a minute, the window such a limit usually has. The server then drops it,
 * so no page's clock decides.
 *
 * Who reads it: people with the provider's `look` tick. A page holds the
 * provider as its reader, so without access it gets nothing.
 */

import {
	arr,
	EpochMs,
	nul,
	num,
	obj,
	oneOf,
	opt,
	str,
	union,
	type Static,
} from "@earendil-works/pi-roam/v1";

/** `QuotaFigure` of `lib/quota-headers.ts`. */
export const Figure = obj({
	remaining: num(),
	/** `null`: a balance, an amount without a limit. */
	limit: union([num(), nul()]),
	unit: oneOf("requests", "usd", "diem"),
	/** What `limit` is for; `null`: the provider did not say. */
	window: union([oneOf("day", "month"), nul()]),
});
export type Figure = Static<typeof Figure>;

/** What `reportedFigures` finds: one window, or a balance in one or two units. */
export const Figures = arr(Figure, { min: 1, max: 2 });

/** The figures last reported and when; `null`: none that still counts. */
export const Left = union([obj({ figures: Figures, at: EpochMs }), nul()]);
export type Left = Static<typeof Left>;

/**
 * pi-free's own count of free requests against the known daily limit
 * (`count.ts`), the highest first; empty: none, or the provider's own figure
 * for a day or longer (`isLasting`) still counts. Model "": the limit is for all models together.
 */
export const Used = arr(obj({ model: str(), used: num() }));
export type Used = Static<typeof Used>;

/** What a session's worker reports of an answer, each part if it has one. */
export const Report = obj({
	ticket: str(),
	model: str(),
	figures: opt(Figures),
});

/** The longest a figure counts, and so the object it lives in without a holder. */
export const LONGEST_USE_MS = 60 * 60 * 1000;

/** Whether `figures` are for a day or longer, or a balance; else a minute's. */
export const isLasting = (figures: readonly Figure[]): boolean =>
	!figures.some(({ limit, window }) => limit !== null && window === null);

/** How long `figures` count after their answer. */
export const usefulMs = (figures: readonly Figure[]): number =>
	isLasting(figures) ? LONGEST_USE_MS : 60 * 1000;

/**
 * The request environment entries that carry a report's address. Pi Roam gives
 * request code no thing, only what `authorize` answered.
 */
export const REPORT_THING = "PI_FREE_USAGE_THING";
export const REPORT_TICKET = "PI_FREE_USAGE_TICKET";
