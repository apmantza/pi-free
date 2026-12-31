/**
 * The worker's reports of what is left, on their own: Pi Roam's sessions set
 * no `onResponse`, and their reports are not refused, so a turn shows neither.
 * That a turn does report is `providers.test.ts`'s.
 */

import assert from "node:assert/strict";
import { afterEach, it, mock } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import type {
	ProviderStreams,
	StreamOptions,
} from "@earendil-works/pi-roam/v1/worker";
import { type Held, reporting } from "../report.ts";
import { REPORT_THING, REPORT_TICKET } from "../usage.ts";

type Respond = NonNullable<StreamOptions["onResponse"]>;
const RESPONSE = {
	status: 200,
	headers: { "x-ratelimit-limit": "60", "x-ratelimit-remaining": "3" },
};
type Bare = { status: number; headers: Record<string, string> };
const BARE: Bare = { status: 429, headers: {} };
const MODEL = { id: "model" };
const env = { [REPORT_THING]: "thing", [REPORT_TICKET]: "ticket" };

/** Has a request answered while the server refuses reports. */
async function answer(
	onResponse?: Respond,
	{ counted = false, response = RESPONSE as typeof RESPONSE | Bare } = {},
): Promise<unknown[]> {
	const sent: unknown[] = [];
	const report = (args: unknown) => {
		sent.push(args);
		return Promise.reject(new Error("refused"));
	};
	const ref = { granted: new Set(["reportLeft"]), report };
	const held = [{ thing: "thing", ref }] as unknown as readonly Held[];
	let told: unknown;
	const stream = (model: never, _context: never, options?: StreamOptions) => {
		told = options!.onResponse!(response, model);
	};
	const streams = { stream, streamSimple: stream } as unknown;
	const reported = reporting(() => held, counted, streams as ProviderStreams);
	reported.streamSimple(MODEL as never, "context" as never, {
		env,
		...(onResponse && { onResponse }),
	});
	await told;
	await settled();
	return sent;
}

afterEach(() => mock.restoreAll());

// Uncaught, a refused report would end the worker; logged each time, it would
// be one line per answer. First here: the line is one per process.
it("logs one refused report, however many follow", async () => {
	const lines = mock.method(console, "error", () => undefined);
	await answer();
	await answer();
	assert.equal(lines.mock.callCount(), 1);
});

// Dropped, whoever else listens to the answer would hear nothing.
it("leaves the request's own listener in place", async () => {
	const heard = mock.fn<Respond>();
	await answer(heard);
	assert.deepEqual(
		heard.mock.calls.map((call) => call.arguments),
		[[RESPONSE, MODEL]],
	);
});

// A report that says nothing would be a call to the server per answer.
it("reports an answer without figures only where requests are counted", async () => {
	mock.method(console, "error", () => undefined);
	const response = BARE;
	assert.deepEqual(await answer(undefined, { response }), []);
	assert.deepEqual(await answer(undefined, { response, counted: true }), [
		{ ticket: "ticket", model: "model" },
	]);
});
