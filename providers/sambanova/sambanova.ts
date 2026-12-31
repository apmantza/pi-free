/**
 * SambaNova Provider Extension
 *
 * SambaNova Cloud offers fast inference on custom RDU hardware with an
 * OpenAI-compatible API. Known for running Llama 3.3 70B faster than
 * competitors.
 *
 * No free tier: every account needs a linked payment method and purchased
 * credits, and is limited per model and to 20M tokens per day
 * (https://docs.sambanova.ai/docs/en/models/rate-limits, 2026-12-31).
 *
 * Endpoint:
 *   Chat: https://api.sambanova.ai/v1/chat/completions
 *
 * Setup:
 *   1. Sign up at https://cloud.sambanova.ai/
 *   2. Get API key from https://cloud.sambanova.ai/apis
 *   3. Set SAMBANOVA_API_KEY env var (or add to ~/.pi/free.json)
 *
 * Usage:
 *   pi install git:github.com/apmantza/pi-free
 *   # Set SAMBANOVA_API_KEY env var
 *   # Models appear in /model selector as "sambanova/Meta-Llama-3.3-70B-Instruct"
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createOpenAIAvailabilityProbe } from "../../lib/provider-probe.ts";
import {
	registerNativeAvailabilityProbe,
	registerNativeOpenAIProvider,
} from "../../lib/native-provider.ts";
import { sambanovaDefinition } from "./sambanova-models.ts";

export default function sambanovaProvider(pi: ExtensionAPI): Promise<void> {
	const handle = registerNativeOpenAIProvider(pi, sambanovaDefinition);
	// Registered keyless too: the probe resolves the key when it runs, so a
	// /login during the session is honored (#690).
	registerNativeAvailabilityProbe(pi, {
		providerId: sambanovaDefinition.providerId,
		label: sambanovaDefinition.name,
		probe: createOpenAIAvailabilityProbe(
			sambanovaDefinition.providerId,
			sambanovaDefinition.baseUrl,
		),
		handle,
	});
	return Promise.resolve();
}
