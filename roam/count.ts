/**
 * pi-free's own count of a provider's free requests, against the daily limit
 * it publishes (`lib/daily-use.ts`), for when the provider does not report it.
 *
 * When it shows: always, unless the provider's own figure is for a day or
 * longer, or a balance. A figure for a minute says nothing of the day and comes
 * back with every answer. The settings then show both. The chat has one line,
 * and shows the count: a used-up day ends the work, a used-up minute passes.
 *
 * Where a request is counted: when a session's worker reports its answer
 * (`report.ts`), not in `authorize`. That runs before anything is sent, also
 * for each refresh of the model list, and is not told the model, so a free
 * request cannot be told from a paid one there. The price: a request that got
 * no answer at all is missed. The day is the one in which the answer begins.
 *
 * What counts: each answer to a model that is free now, a refusal and each
 * retry of Pi Roam's too. Providers do not say whether they count those; too
 * high a count promises nothing, too low a one does.
 *
 * Whose it is: the credential's, by the name of its stored secret, so signing
 * in again starts over. A report whose ticket is an older one is dropped.
 *
 * What it costs: one small stored write per counted answer, about 110 bytes
 * for one count, about 1.2 kB for Requesty's 25 hours. It is its own value because the provider's other one
 * (`data.ts`) holds the whole model list and would be written again each time.
 */

import {
	arr,
	EpochMs,
	epochOf,
	num,
	obj,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { countedSince, DAY_MS, type DailyLimit } from "./providers.ts";
import type { Used } from "./usage.ts";

const HOUR_MS = 60 * 60 * 1000;

/** The answers of one model within one span; model "": of all together. */
const Count = obj({ from: EpochMs, model: str(), used: num() });
type Count = Static<typeof Count>;

/** What is kept, as a thing value. */
export const StoredCount = obj({ token: str(), counts: arr(Count) });
export const NO_COUNT: Static<typeof StoredCount> = { token: "", counts: [] };

/** A whole day where it ends at a known time; else hours, which age singly. */
const spanOf = ({ utcDay }: DailyLimit) => (utcDay ? DAY_MS : HOUR_MS);

/** When a span ends next, and with it perhaps a count. */
export const nextSpan = (daily: DailyLimit, now: number): number =>
	(Math.floor(now / spanOf(daily)) + 1) * spanOf(daily);

/** A span counts until all of it is too old: rather too many than too few. */
const current = (counts: readonly Count[], daily: DailyLimit, now: number) =>
	counts.filter(({ from }) => from + spanOf(daily) > countedSince(daily, now));

/** `counts` with one more answer of `id`, and without what is too old. */
export function counted(
	counts: readonly Count[],
	id: string,
	daily: DailyLimit,
	now: number,
): Count[] {
	const from = epochOf(nextSpan(daily, now) - spanOf(daily));
	const model = daily.perModel ? id : "";
	const kept = current(counts, daily, now);
	const same = (each: Count) => each.from === from && each.model === model;
	const used = (kept.find(same)?.used ?? 0) + 1;
	return [...kept.filter((each) => !same(each)), { from, model, used }];
}

/** The sums that count at `now`, the highest first. */
export function usedOf(
	counts: readonly Count[],
	daily: DailyLimit,
	now: number,
): Used {
	const sums = new Map<string, number>();
	for (const { model, used } of current(counts, daily, now))
		sums.set(model, (sums.get(model) ?? 0) + used);
	return [...sums]
		.map(([model, used]) => ({ model, used }))
		.sort((a, b) => b.used - a.used);
}
