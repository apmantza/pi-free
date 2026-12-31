/** OpenGateway's registration with Pi; the provider itself is in opengateway-models.ts. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { opengatewayDefinition } from "./opengateway-models.ts";

export { opengatewayDefinition as createOpengatewayProviderOptions };
export {
	mapOpenGatewayModel,
	getInitialOpenGatewayModels,
	fetchOpenGatewayModels,
} from "./opengateway-models.ts";

export default function opengatewayProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, opengatewayDefinition());
	return Promise.resolve();
}
