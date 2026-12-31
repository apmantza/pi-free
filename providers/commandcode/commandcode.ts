/**
 * CommandCode provider extension.
 *
 * CommandCode (commandcode.ai) is an AI subscription gateway routing to ~60
 * models across OpenAI, Anthropic, Google, xAI, Moonshot, Qwen, GLM, MiniMax,
 * DeepSeek, Meta, and more through one Provider API.
 *
 * Endpoints:
 *   Chat:    https://api.commandcode.ai/provider/v1/chat/completions
 *            https://api.commandcode.ai/provider/v1/messages (claude-*)
 *   Models:  https://api.commandcode.ai/provider/v1/models (public)
 *
 * The catalog endpoint is public, but models appear only once a key resolves
 * (#697): chat requires an account whose plan includes Provider API access
 * (Go plans answer `upgrade_required`).
 *
 * Dual-transport wire: claude-* models are served over Anthropic Messages,
 * everything else over OpenAI Chat Completions. The provider publishes each
 * model with the right `api` (via `apiForModel`) and overrides the shared
 * streams so the transport dispatches on the runtime model api. The
 * Anthropic SDK appends `/v1/messages` to the base URL, so claude-* streams
 * get the base without `/v1` (`.../provider/v1/v1/messages` is a 404).
 *
 * Pricing: curated USD-per-M table ported from patlux/pi-commandcode-provider
 * (MIT), verified against CommandCode's official pricing page 2026-08-25;
 * published unchanged (`Model.cost` is USD per million tokens).
 *
 * Setup:
 *   COMMAND_CODE_API_KEY=user_...
 *   # or add commandcode_api_key to ~/.pi/free.json
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { commandcodeDefinition } from "./commandcode-models.ts";

export default function commandCodeProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, commandcodeDefinition);
	return Promise.resolve();
}
