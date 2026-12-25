/**
 * Merge Gateway API-key authentication.
 *
 * The native model catalog (api-gateway.merge.dev/v1/models) is KEYED —
 * anonymous requests return HTTP 401 (verified live) — so without a stored
 * credential or ambient key, `resolve()` returns undefined and Pi hides
 * the provider until login/key setup. Chat requests use the same key.
 * Merge keys are issued at merge.dev.
 */
// @ts-nocheck


import { getMergeApiKey } from "../../config.ts";
import { createNativeApiKeyAuth } from "../../lib/native-provider.ts";

/** Merge Gateway API-key authentication for both catalog refresh and chat requests. */
export const mergeAuth = createNativeApiKeyAuth({
	name: "Merge API key",
	prompt: "Merge API key",
	source: "MERGE_API_KEY",
	getApiKey: getMergeApiKey,
});
