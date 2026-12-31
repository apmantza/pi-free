/** ZenMux on Pi. */

import { getZenmuxApiKey } from "../../config.ts";
import {
	createNativeOpenAIProvider,
	type NativeOpenAIProviderHandle,
} from "../../lib/native-provider.ts";
import { zenmuxAuth } from "./zenmux-auth.ts";
import { zenmuxDefinition } from "./zenmux-models.ts";

export function createZenmuxProvider(): NativeOpenAIProviderHandle {
	return createNativeOpenAIProvider({
		...zenmuxDefinition,
		auth: zenmuxAuth,
		getApiKey: getZenmuxApiKey,
	});
}
