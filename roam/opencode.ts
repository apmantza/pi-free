/**
 * OpenCode's free lane on Pi Roam. OpenCode accepts it only from its own
 * client's network stack, so requests go through pi-free's Bun relay
 * (`lib/opencode-relay.ts`). The server owns that one child, for every
 * session: `authorize` starts it and names its port, or why it is not running,
 * in the request's environment, which the session's worker reads.
 */

import type { ProviderStreams } from "@earendil-works/pi-ai";
import type { RequestAuth } from "@earendil-works/pi-roam/v1/providers";
import { openCode, relay } from "./built.ts";

const PORT = "PI_FREE_RELAY_PORT";
const FAILURE = "PI_FREE_RELAY_FAILURE";

/**
 * The server cannot see a request end, so it cannot hold the child through one
 * as Pi's side does. The child stops this long after the last request began.
 */
const IDLE_MS = 60 * 60 * 1000;

export async function relayEnv(baseUrl: string): Promise<RequestAuth["env"]> {
	const route = await relay.openCodeRelayRoute(baseUrl, { idleTtlMs: IDLE_MS });
	route.release?.();
	if (route.relayFailure !== undefined)
		return { [FAILURE]: route.relayFailure };
	// Without a port: PI_FREE_OPENCODE_RELAY=0 turned the relay off.
	const { port } = new URL(route.baseUrl);
	return port === "" ? {} : { [PORT]: port };
}

/** OpenCode's requests in a session's worker, over pi-ai's `protocols`. */
export function openCodeRequests(
	protocols: Record<string, ProviderStreams>,
	normalizeContext: unknown,
): ProviderStreams {
	const send = openCode.createOpenCodeStream(
		{
			name: "Pi Roam",
			streamSimple: async (api) => protocols[api]!.streamSimple,
			normalizeContext: async () => normalizeContext,
			route: async (baseUrl, options) => {
				const { [PORT]: port, [FAILURE]: relayFailure } = options?.env ?? {};
				return {
					baseUrl:
						(port && relay.getOpenCodeRelayBaseUrl(baseUrl, Number(port))) ||
						baseUrl,
					...(relayFailure !== undefined && { relayFailure }),
				};
			},
			declareMissingTools: true,
		},
		openCode.createOpenCodeSessionTracker(),
		{ anonymous: true },
	);
	return { stream: send, streamSimple: send };
}
