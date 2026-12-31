/**
 * OpenCode's free lane on Pi Roam. OpenCode accepts it only from its own
 * client's network stack, so requests go through pi-free's Bun relay
 * (`lib/opencode-relay.ts`). The server owns that one child, for every
 * session: `authorize` starts it and names its port, or why it is not running,
 * in the request's environment, which the session's worker reads.
 *
 * The server never learns that a worker's request ended, so the child tells it
 * how many are open (`remoteRequests`):
 *
 * | Event                               | Relay                             |
 * | ----------------------------------- | --------------------------------- |
 * | request authorized                  | started if none runs; idle time 0 |
 * | request open                        | held: no idle stop                |
 * | answer ended, stopped, worker died  | its connection closed: released   |
 * | none open for 5 minutes             | stopped; the next request's anew  |
 * | plugin reloaded, off or removed     | stopped once none is open         |
 * | start failed                        | that request goes without; the    |
 * |                                     | next one tries again              |
 * | child died                          | the next request starts another   |
 * | server ended                        | ends by itself (its stdin closes) |
 *
 * A request authorized but not yet connected when its relay stops is refused
 * a connection; Pi Roam's retry authorizes again and gets the next relay.
 */

import type { ProviderStreams } from "@earendil-works/pi-ai";
import {
	type FacetHost,
	map,
	method,
	obj,
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import { openCode, relay } from "./built.ts";
import { piFreePlugin } from "./plugin.ts";

const PORT = "PI_FREE_RELAY_PORT";
const FAILURE = "PI_FREE_RELAY_FAILURE";

export const OpenCodeRelay = piFreePlugin.local("opencode-relay", {
	version: 1,
	params: {},
	members: {
		/** The environment of a request to `baseUrl`. */
		route: method(obj({ baseUrl: str() }), map(str())),
	},
});

export function serveOpenCodeRelay(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(OpenCodeRelay, (_params, object) => {
		// Started by the first request; ended with this object.
		object.open(
			async () => undefined,
			() => relay.retireOpenCodeRelay(),
		);
		return { route: ({ baseUrl }) => relayEnv(baseUrl) };
	});
}

async function relayEnv(baseUrl: string): Promise<Record<string, string>> {
	const route = await relay.openCodeRelayRoute(baseUrl, {
		remoteRequests: true,
	});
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
