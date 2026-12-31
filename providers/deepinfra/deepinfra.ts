/** DeepInfra's registration with Pi; the provider itself is in deepinfra-models.ts. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createOpenAIAvailabilityProbe } from "../../lib/provider-probe.ts";
import {
	registerNativeAvailabilityProbe,
	registerNativeOpenAIProvider,
} from "../../lib/native-provider.ts";
import { deepinfraDefinition } from "./deepinfra-models.ts";

export { fetchDeepinfraModels } from "./deepinfra-models.ts";

export default function deepinfraProvider(pi: ExtensionAPI): Promise<void> {
	const handle = registerNativeOpenAIProvider(pi, deepinfraDefinition);
	// Registered keyless too: the probe resolves the key when it runs, so a
	// /login during the session is honored (#690).
	registerNativeAvailabilityProbe(pi, {
		providerId: deepinfraDefinition.providerId,
		label: deepinfraDefinition.name,
		probe: createOpenAIAvailabilityProbe(
			deepinfraDefinition.providerId,
			deepinfraDefinition.baseUrl,
		),
		handle,
	});
	return Promise.resolve();
}
