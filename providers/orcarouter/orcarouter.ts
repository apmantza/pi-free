/** OrcaRouter's registration with Pi; the provider itself is in orcarouter-models.ts. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { orcarouterDefinition } from "./orcarouter-models.ts";

export { orcarouterDefinition as orcarouterProviderOptions };
export {
	isOrcaRouterFreeModel,
	mapOrcaRouterModel,
} from "./orcarouter-models.ts";

export default function orcarouterProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, orcarouterDefinition);
	return Promise.resolve();
}
