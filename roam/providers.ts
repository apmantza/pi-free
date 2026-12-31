/**
 * The providers the Pi Roam plugin offers: pi-free's table, compiled. Plain
 * data that every facet, the page included, reads; the code belonging to it
 * is in `built.ts`.
 */

// @ts-ignore -- compiled output: no declarations, and absent before a build.
import * as dailyUse from "../dist/lib/daily-use.js";
// @ts-ignore -- as above
import { PROVIDER_TABLE } from "../dist/providers/provider-table.js";

/** `ProviderFacts` of `lib/provider-definition.ts`, as far as it is used here. */
export interface RoamProvider {
	/** pi-free's provider id, also the kind's name; never renamed. */
	readonly providerId: string;
	readonly name: string;
	/** What it needs: a key (absent), a key or an account, or nothing. */
	readonly signIn?: "key" | "account" | "none";
	/** Where a person gets a key. */
	readonly keyUrl?: string;
	/** `UsageRules`: the limits this repository states. */
	readonly usage?: {
		readonly needsBalance?: true;
		readonly requestsPerMinute?: number | readonly [number, number];
		readonly requestsPerDay?: number | readonly [number, number];
		readonly allowance?: string;
		readonly perModel?: true;
		readonly resets?: "daily" | "monthly";
		readonly resetsAt?: "00:00 UTC";
	};
}

export const ROAM_PROVIDERS: readonly RoamProvider[] =
	Object.values<RoamProvider>(PROVIDER_TABLE);

/** `lib/daily-use.ts`, as used here. */
export interface DailyLimit {
	readonly limit: number;
	readonly atLeast: boolean;
	readonly perModel: boolean;
	readonly utcDay: boolean;
}
export const DAY_MS = dailyUse.DAY_MS as number;
export const dailyLimit = dailyUse.dailyLimit as (
	usage: RoamProvider["usage"],
) => DailyLimit | undefined;
export const countedSince = dailyUse.countedSince as (
	daily: DailyLimit,
	now: number,
) => number;
