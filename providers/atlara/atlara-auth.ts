import { getAtlaraApiKey } from "../../config.ts";
import { createNativeApiKeyAuth } from "../../lib/native-provider.ts";

/**
 * Atlara native authentication. Both `/v1/models` and chat requests require
 * an API key: without a stored credential or ATLARA_API_KEY resolve()
 * returns undefined and Pi hides the provider (#697).
 */
export const atlaraAuth = createNativeApiKeyAuth({
	name: "Atlara API key",
	prompt: "Atlara API key",
	source: "ATLARA_API_KEY",
	getApiKey: getAtlaraApiKey,
});
