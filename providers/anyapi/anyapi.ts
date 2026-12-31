/** AnyAPI's registration with Pi; the provider itself is in anyapi-models.ts. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { anyapiDefinition } from "./anyapi-models.ts";

export { anyapiDefinition as anyapiProviderOptions };
export { isAnyApiFreeModel, mapAnyApiModel } from "./anyapi-models.ts";

export default function anyapiProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, anyapiDefinition);
	return Promise.resolve();
}
