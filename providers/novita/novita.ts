/** Novita AI's registration with Pi; the provider itself is in novita-models.ts. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createOpenAIAvailabilityProbe } from "../../lib/provider-probe.ts";
import {
	registerNativeAvailabilityProbe,
	registerNativeOpenAIProvider,
} from "../../lib/native-provider.ts";
import { novitaDefinition } from "./novita-models.ts";

export { fetchNovitaModels } from "./novita-models.ts";

export default function novitaProvider(pi: ExtensionAPI): Promise<void> {
	const handle = registerNativeOpenAIProvider(pi, novitaDefinition);
	// Registered keyless too: the probe resolves the key when it runs, so a
	// /login during the session is honored (#690).
	registerNativeAvailabilityProbe(pi, {
		providerId: novitaDefinition.providerId,
		label: novitaDefinition.name,
		probe: createOpenAIAvailabilityProbe(
			novitaDefinition.providerId,
			novitaDefinition.baseUrl,
		),
		handle,
	});
	return Promise.resolve();
}
