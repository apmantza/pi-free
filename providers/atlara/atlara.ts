/**
 * Atlara native provider.
 *
 * Atlara (`https://api.atlara.ai/v1`) is a local-first, OpenAI-compatible AI
 * API. The Atlara desktop app runs open models on your own computer, and the
 * same API serves them in the cloud; one key covers open models (DeepSeek,
 * GLM, Qwen) plus Claude, GPT and Gemini, billed from prepaid credits.
 *
 * The factory is synchronous and network-free. Pi restores the catalog from
 * its native models store and nudges asynchronous refresh at session start.
 * Both `/v1/models` and chat require a key, so without a stored credential or
 * `ATLARA_API_KEY` (or `atlara_api_key` in `~/.pi/free.json`) auth does not
 * resolve and Pi hides the provider (#697). The catalog publishes no prices,
 * so no model classifies as free and `/toggle-atlara` reveals the catalog.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAtlaraApiKey, getAtlaraShowPaid } from "../../config.ts";
import { BASE_URL_ATLARA, PROVIDER_ATLARA } from "../../constants.ts";
import {
	type NativeOpenAIProviderOptions,
	registerNativeOpenAIProvider,
} from "../../lib/native-provider.ts";
import { atlaraAuth } from "./atlara-auth.ts";
import { fetchAtlaraModels } from "./atlara-models.ts";

/** Everything Pi registers for Atlara; tests drive the same object. */
export const atlaraProviderOptions: NativeOpenAIProviderOptions = {
	providerId: PROVIDER_ATLARA,
	name: "Atlara",
	baseUrl: BASE_URL_ATLARA,
	auth: atlaraAuth,
	getApiKey: getAtlaraApiKey,
	getShowPaid: getAtlaraShowPaid,
	fetchModels: (apiKey, signal, keySource) =>
		fetchAtlaraModels(apiKey, signal, keySource),
};

export default function atlaraProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, atlaraProviderOptions);
	return Promise.resolve();
}
