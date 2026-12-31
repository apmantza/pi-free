/**
 * A definition's chat requests, over the protocol code its front end brings:
 * Pi's lazily loaded pi-ai (`lib/lazy-compat.ts`) or Pi Roam's worker.
 */

import type {
	Api,
	Model,
	ProviderStreams,
	StreamOptions,
} from "@earendil-works/pi-ai/compat";
import type { ProviderDefinition } from "./provider-definition.ts";

/** The protocols a definition can name (`apiForModel`). */
export interface Protocols {
	"openai-completions": ProviderStreams;
	"anthropic-messages": ProviderStreams;
}

export function definitionStreams(
	definition: Pick<ProviderDefinition, "protocolBaseUrls" | "preparePayload">,
	protocols: Protocols,
): ProviderStreams {
	const { protocolBaseUrls, preparePayload } = definition;
	/**
	 * Every caller passes through here (agent turns, compaction, branch
	 * summaries; defect shape 25). The payload is prepared before the
	 * caller's own `onPayload` (Pi's `before_provider_request`), which can
	 * still override it.
	 */
	const prepared = <T extends StreamOptions>(options: T | undefined) =>
		preparePayload === undefined
			? options
			: ({
					...options,
					onPayload: async (payload: unknown, model: Model<Api>) => {
						const next = preparePayload(payload, model);
						const replaced = await options?.onPayload?.(next, model);
						return replaced === undefined ? next : replaced;
					},
				} as T);
	/**
	 * By the model's own protocol. Its base URL is swapped here, not in the
	 * catalog, so models restored from a store are routed correctly too.
	 */
	const route = (model: Model<Api>) => {
		const baseUrl = protocolBaseUrls?.[model.api];
		return {
			streams:
				protocols[model.api as keyof Protocols] ??
				protocols["openai-completions"],
			model: baseUrl === undefined ? model : { ...model, baseUrl },
		};
	};
	return {
		stream: (model, context, options) => {
			const to = route(model);
			return to.streams.stream(to.model, context, prepared(options));
		},
		streamSimple: (model, context, options) => {
			const to = route(model);
			return to.streams.streamSimple(to.model, context, prepared(options));
		},
	};
}
