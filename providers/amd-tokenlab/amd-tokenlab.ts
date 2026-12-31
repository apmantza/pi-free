/**
 * AMD Token Lab provider extension.
 *
 * AMD Token Lab (`https://api.tokenlab.amd.com/v1`) serves open models on AMD
 * Instinct GPUs through an OpenAI-compatible surface (it also speaks
 * Anthropic `/v1/messages`; pi-free uses chat completions). Keys come from
 * https://notebooks.amd.com/tokenlab after signing in with the AMD AI
 * Developer Program, and resolve from `AMD_TOKENLAB_API_KEY` or
 * `amd_tokenlab_api_key` in `~/.pi/free.json`. The catalog is keyed, so
 * models appear only once a key resolves.
 *
 * Every model is free: usage draws on a monthly budget AMD grants each user.
 * See [amd-tokenlab-models.ts](./amd-tokenlab-models.ts).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { amdTokenlabDefinition } from "./amd-tokenlab-models.ts";

export { amdTokenlabDefinition as amdTokenlabProviderOptions };

export default function amdTokenlabProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, amdTokenlabDefinition);
	return Promise.resolve();
}
