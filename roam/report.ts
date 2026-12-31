/**
 * Tells a provider of each answer to its requests: what the headers say is left
 * (`usage.ts`), and that there was one, where requests are counted (`count.ts`).
 */

import {
	BACKGROUND_CONTEXT,
	reportError,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type {
	ProviderStreams,
	StreamOptions,
} from "@earendil-works/pi-roam/v1/worker";
import type { HeldThing } from "@earendil-works/pi-roam/v1/worker/harness";
import { reportedFigures } from "./built.ts";
import type { ProviderKind } from "./contract.ts";
import { REPORT_THING, REPORT_TICKET } from "./usage.ts";

export type Held = HeldThing<ProviderKind>;
type Response = Parameters<NonNullable<StreamOptions["onResponse"]>>[0];

/** Whether a report failed already: one is logged per worker. */
let reportFailed = false;

/**
 * Sends an answer of `model` to the provider the request was authorized for.
 * The answer does not wait for it.
 */
function report(
	held: readonly Held[],
	counted: boolean,
	model: string,
	{ headers }: Response,
	env: StreamOptions["env"] = {},
): void {
	const figures = reportedFigures(headers);
	const to = held.find(({ thing }) => thing === env[REPORT_THING]);
	const ticket = env[REPORT_TICKET];
	if (to === undefined || ticket === undefined) return;
	if (figures.length === 0 && !counted) return;
	const told = figures.length === 0 ? {} : { figures };
	void withTicks(to.ref, "reportLeft")
		?.report({ ticket, model, ...told }, BACKGROUND_CONTEXT)
		.catch((error: unknown) => {
			if (reportFailed) return;
			reportFailed = true;
			reportError(
				"pi-free: an answer was not reported to its provider",
				error,
				BACKGROUND_CONTEXT,
			);
		});
}

/** `streams`, each answer reported; `counted`: also one that says nothing. */
export function reporting(
	held: () => readonly Held[],
	counted: boolean,
	streams: ProviderStreams,
): ProviderStreams {
	const heard = <T extends StreamOptions>(id: string, options: T | undefined) =>
		({
			...options,
			onResponse: (response, model) => {
				report(held(), counted, id, response, options?.env);
				return options?.onResponse?.(response, model);
			},
		}) as T;
	return {
		stream: (model, context, options) =>
			streams.stream(model, context, heard(model.id, options)),
		streamSimple: (model, context, options) =>
			streams.streamSimple(model, context, heard(model.id, options)),
	};
}
