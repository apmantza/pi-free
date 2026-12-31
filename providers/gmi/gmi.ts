/**
 * GMI Cloud native provider.
 *
 * GMI Cloud exposes a single OpenAI-compatible Inference API at
 * `https://api.gmi-serving.com/v1` covering chat, vision, tools, and
 * reasoning across 200+ open and frontier models. Pi owns authentication,
 * model-store persistence, refresh scheduling, and request streaming through
 * the native provider lifecycle.
 *
 * Setup:
 *   GMI_API_KEY=...
 *   # or add gmi_api_key to ~/.pi/free.json
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { gmiDefinition } from "./gmi-models.ts";

export { gmiDefinition as gmiProviderOptions };

export default function gmiProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, gmiDefinition);
	return Promise.resolve();
}
