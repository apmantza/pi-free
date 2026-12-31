/**
 * LLM7 on Pi. Its catalog is three fixed routing selectors, so a refresh makes
 * no request, and its auth always resolves (see llm7-auth.ts).
 */

import { getLlm7ApiKey } from "../../config.ts";
import {
	createNativeOpenAIProvider,
	type NativeOpenAIProviderHandle,
} from "../../lib/native-provider.ts";
import { llm7Auth } from "./llm7-auth.ts";
import { llm7Definition } from "./llm7-models.ts";

export function createLlm7Provider(): NativeOpenAIProviderHandle {
	return createNativeOpenAIProvider({
		...llm7Definition,
		auth: llm7Auth,
		getApiKey: getLlm7ApiKey,
	});
}
