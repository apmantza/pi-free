/**
 * Nodecode provider extension.
 *
 * Nodecode (https://nodecode.ai/docs/cyber) provides the pay-as-you-go
 * `nodecode-cyber-v1` OpenAI-compatible security and coding model at
 * `https://api.nodecode.ai/v1` with zero data retention.
 *
 * Keys (`sk-nc-...`) come from https://nodecode.ai/account/keys and resolve
 * from `NODECODE_API_KEY`, `nodecode_api_key` in `~/.pi/free.json`, or
 * `/login nodecode`. Without a key, Pi keeps the provider hidden (#697).
 *
 * Nodecode has no free tier, so its free view is empty; toggle with
 * `/toggle-nodecode` or `/toggle-free` to show the paid catalog.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getNodecodeApiKey, getNodecodeShowPaid } from "../../config.ts";
import { BASE_URL_NODECODE, PROVIDER_NODECODE } from "../../constants.ts";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { nodecodeAuth } from "./nodecode-auth.ts";
import { fetchNodecodeModels } from "./nodecode-models.ts";

/** Everything Pi registers for Nodecode; tests drive the same object. */
export const nodecodeProviderOptions = {
	providerId: PROVIDER_NODECODE,
	name: "Nodecode",
	baseUrl: BASE_URL_NODECODE,
	auth: nodecodeAuth,
	getApiKey: getNodecodeApiKey,
	getShowPaid: getNodecodeShowPaid,
	fetchModels: (apiKey: string, signal?: AbortSignal) =>
		fetchNodecodeModels(apiKey, signal),
};

export default function nodecodeProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, nodecodeProviderOptions);
	return Promise.resolve();
}
