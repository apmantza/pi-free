/**
 * StepFun Step Plan native provider.
 *
 * StepFun exposes an OpenAI-compatible Chat Completions API at the supplied
 * `/step_plan/v1` base URL. Pi owns authentication, model-store persistence,
 * refresh scheduling, and request streaming through the native provider
 * lifecycle.
 *
 * Setup:
 *   STEPFUN_API_KEY=...
 *   # or add stepfun_api_key to ~/.pi/free.json
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNativeOpenAIProvider } from "../../lib/native-provider.ts";
import { stepfunDefinition } from "./stepfun-models.ts";

export default function stepfunProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, stepfunDefinition);
	return Promise.resolve();
}
