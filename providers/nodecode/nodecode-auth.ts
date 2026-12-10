import { getNodecodeApiKey } from "../../config.ts";
import { createNativeApiKeyAuth } from "../../lib/native-provider.ts";

export const nodecodeAuth = createNativeApiKeyAuth({
	name: "Nodecode API key",
	prompt: "Nodecode API key",
	source: "NODECODE_API_KEY",
	getApiKey: getNodecodeApiKey,
});
