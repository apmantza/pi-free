/** Kilo on Pi. */

import { getKiloApiKey, getKiloFreeOnly } from "../../config.ts";
import {
	createNativeOpenAIProvider,
	type NativeOpenAIProviderHandle,
} from "../../lib/native-provider.ts";
import { kiloAuth } from "./kilo-auth.ts";
import { kiloDefinition } from "./kilo-definition.ts";

export function createKiloProvider(): NativeOpenAIProviderHandle {
	return createNativeOpenAIProvider({
		...kiloDefinition,
		auth: kiloAuth,
		getApiKey: getKiloApiKey,
		forceFree: getKiloFreeOnly,
	});
}
