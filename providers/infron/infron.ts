/**
 * Infron AI provider extension.
 *
 * Infron AI (infron.ai) is a unified AI gateway routing to 500+ models
 * across multiple upstream providers with passthrough pricing and pooled
 * uptime. The OpenAI-compatible inference API lives on the OneRouter
 * gateway at `https://llm.onerouter.pro/v1` (chat, vision, tools across
 * ~295 LLM entries; embeddings/image/video entries are filtered out).
 *
 * Endpoint:
 *   Chat:   https://llm.onerouter.pro/v1/chat/completions
 *   Models: https://llm.onerouter.pro/v1/models
 *
 * The model catalog is public (anonymous /models returns 200), but models
 * appear only after login (Pi hides keyless providers); chat requests
 * require an API key from infron.ai.
 *
 * Free models: the catalog's zero-priced LLM entries (one on 2026-11-14,
 * `qwen/qwen3.8-27b:free`) are classified free via Route A pricing
 * detection — no curated list needed.
 *
 * Setup:
 *   INFRON_API_KEY=sk-...
 *   # or add infron_api_key to ~/.pi/free.json
 *
 * Usage:
 *   pi install git:github.com/apmantza/pi-free
 *   # Models appear in /model selector as "infron/deepseek/deepseek-v4-flash:free"
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { registerInfronRateLimitContinuation } from "./infron-continuation.ts";
import { infronDefinition } from "./infron-models.ts";

export { infronDefinition as infronProviderOptions };

export default function infronProvider(pi: ExtensionAPI): Promise<void> {
	registerInfronRateLimitContinuation(pi);
	registerNativeOpenAIProvider(pi, infronDefinition);
	return Promise.resolve();
}
