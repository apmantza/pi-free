/** Sends what an answer's headers say is left to its provider (`usage.ts`). */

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
 * Sends what `response` says is left to the provider the request was
 * authorized for (`usage.ts`). The answer does not wait for it.
 */
function report(
	held: readonly Held[],
	{ headers }: Response,
	env: StreamOptions["env"] = {},
): void {
	const figures = reportedFigures(headers);
	const to = held.find(({ thing }) => thing === env[REPORT_THING]);
	const ticket = env[REPORT_TICKET];
	if (figures.length === 0 || to === undefined || ticket === undefined) return;
	void withTicks(to.ref, "reportLeft")
		?.report({ ticket, figures }, BACKGROUND_CONTEXT)
		.catch((error: unknown) => {
			if (reportFailed) return;
			reportFailed = true;
			reportError(
				"pi-free: what is left of a provider's free use was not reported",
				error,
				BACKGROUND_CONTEXT,
			);
		});
}

/** `streams`, each answer's headers read for what is left. */
export function reporting(
	held: () => readonly Held[],
	streams: ProviderStreams,
): ProviderStreams {
	const heard = <T extends StreamOptions>(options: T | undefined) =>
		({
			...options,
			onResponse: (response, model) => {
				report(held(), response, options?.env);
				return options?.onResponse?.(response, model);
			},
		}) as T;
	return {
		stream: (model, context, options) =>
			streams.stream(model, context, heard(options)),
		streamSimple: (model, context, options) =>
			streams.streamSimple(model, context, heard(options)),
	};
}
