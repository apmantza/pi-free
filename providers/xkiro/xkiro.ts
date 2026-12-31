/** Xkiro's registration with Pi; the provider itself is in xkiro-models.ts. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { xkiroDefinition } from "./xkiro-models.ts";

export { xkiroDefinition as xkiroProviderOptions };
export { isXkiroFreeModel, mapXkiroModel } from "./xkiro-models.ts";

export default function xkiroProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, xkiroDefinition);
	return Promise.resolve();
}
