/** What is kept of the count of free requests (`count.ts`), on its own. */

import assert from "node:assert/strict";
import { it } from "node:test";
import { counted, NO_COUNT, usedOf } from "../count.ts";
import { dailyLimit, ROAM_PROVIDERS } from "../providers.ts";

const HOUR = 60 * 60 * 1000;
const dailyOf = (id: string) =>
	dailyLimit(ROAM_PROVIDERS.find((each) => each.providerId === id)!.usage)!;

// Only read past, old entries would make the stored value grow by one an hour
// or a day for as long as the provider is used, and each write with it.
for (const [id, entries, used] of [
	["requesty", 25, 25],
	["orcarouter", 1, 4],
] as const) {
	it(`keeps no entry of ${id} that no longer counts`, () => {
		const daily = dailyOf(id);
		let counts = NO_COUNT.counts;
		// The last of these 100 hours is 03:00 UTC on the fifth day.
		for (let hour = 0; hour < 100; hour += 1)
			counts = counted(counts, "model", daily, hour * HOUR);
		assert.equal(counts.length, entries);
		assert.deepEqual(usedOf(counts, daily, 99 * HOUR), [{ model: "", used }]);
	});
}
