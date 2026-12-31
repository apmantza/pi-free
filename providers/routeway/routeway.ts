/** Routeway's registration with Pi; the provider itself is in routeway-models.ts. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createOpenAIAvailabilityProbe } from "../../lib/provider-probe.ts";
import {
	registerNativeAvailabilityProbe,
	registerNativeOpenAIProvider,
} from "../../lib/native-provider.ts";
import { routewayDefinition } from "./routeway-models.ts";

export { fetchRoutewayModels } from "./routeway-models.ts";

export default function routewayProvider(pi: ExtensionAPI): Promise<void> {
	const handle = registerNativeOpenAIProvider(pi, routewayDefinition);
	// Registered keyless too: the probe resolves the key when it runs, so a
	// /login during the session is honored (#690).
	registerNativeAvailabilityProbe(pi, {
		providerId: routewayDefinition.providerId,
		label: routewayDefinition.name,
		probe: createOpenAIAvailabilityProbe(
			routewayDefinition.providerId,
			routewayDefinition.baseUrl,
		),
		handle,
	});
	return Promise.resolve();
}
