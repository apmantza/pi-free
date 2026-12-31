/** B.AI's registration with Pi; the provider itself is in bai-models.ts. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { baiDefinition } from "./bai-models.ts";

export { baiDefinition as baiProviderOptions };

export default function baiProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, baiDefinition);
	return Promise.resolve();
}
