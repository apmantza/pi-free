/** Cline on Pi. */

import { getClineApiKey } from "../../config.ts";
import {
	createNativeOpenAIProvider,
	type NativeOpenAIProviderHandle,
} from "../../lib/native-provider.ts";
import { clineAuth } from "./cline-auth.ts";
import { clineDefinition } from "./cline-definition.ts";
import { buildClineHeaders, rotateClineTaskId } from "./cline-headers.ts";

export {
	__resetClineNormalizeWarnForTests,
	LEGACY_CLINE_API,
	normalizeStoredClineModels,
} from "./cline-definition.ts";
export { buildClineHeaders, rotateClineTaskId };

export function createClineProvider(): NativeOpenAIProviderHandle {
	return createNativeOpenAIProvider({
		...clineDefinition,
		auth: clineAuth,
		getApiKey: getClineApiKey,
	});
}
