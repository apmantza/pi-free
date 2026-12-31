/**
 * Kilo model fetching and mapping (OpenRouter-compatible format).
 */

import type { ChatModelConfig } from "../../lib/types.ts";
import { PROVIDER_KILO } from "../../constants.ts";
import { isFreeModel } from "../../lib/free-models.ts";
import { fetchOpenRouterCompatibleModels } from "../model-fetcher.ts";

export const KILO_API_BASE = process.env.KILO_API_URL || "https://api.kilo.ai";
export const KILO_GATEWAY_BASE = `${KILO_API_BASE}/api/gateway`;

/**
 * Honest pi-free identity headers, stamped on every Kilo model. pi-ai merges
 * only the MODEL's headers into requests (not provider.headers). The genuine Kilo client
 * sends "Kilo CLI" / "opencode-kilo-provider" — adopting that identity is
 * tracked in the repo issue tracker; the gateway treats these as attribution
 * metadata and accepts requests without them.
 */
export const KILO_IDENTITY_HEADERS: Record<string, string> = Object.freeze({
	"X-KILOCODE-EDITORNAME": "Pi",
	"User-Agent": "pi-free-providers",
});

// =============================================================================
// Compat shaping
// =============================================================================

/** Kilo Gateway compat overrides, borrowed from pi-kilo-provider. */
const KILO_COMPAT = {
	supportsStore: false,
	supportsDeveloperRole: false,
	supportsReasoningEffort: false,
	supportsUsageInStreaming: false,
	supportsStrictMode: false,
	thinkingFormat: "openrouter" as const,
	maxTokensField: "max_tokens" as const,
};

/** Kilo-specific compat overrides under a model's own values. */
export function applyKiloCompat(models: ChatModelConfig[]): ChatModelConfig[] {
	return models.map((model) => ({
		...model,
		compat: { ...KILO_COMPAT, ...model.compat },
	}));
}

// =============================================================================
// Fetch
// =============================================================================

async function fetchKiloModels(options?: {
	token?: string | undefined;
	signal?: AbortSignal | undefined;
	fetchFn?: typeof fetch | undefined;
}): Promise<ChatModelConfig[]> {
	const models = await fetchOpenRouterCompatibleModels({
		providerId: PROVIDER_KILO,
		baseUrl: KILO_GATEWAY_BASE,
		apiKey: options?.token,
		signal: options?.signal,
		fetchFn: options?.fetchFn,
		// Gateways serve image/audio/video generators through the chat surface
		// with "text" beside the media output (gemini-*-image, gpt-5-image,
		// lyria-3-*, gpt-audio, gemini-omni); they are not chat models (#676).
		excludeOutputModalities: ["image", "audio", "video", "speech"],
	});

	// Router rows ("-1" prices) arrive pricing-unknown from the shared mapper;
	// free/paid comes from Kilo's `isFree` flag.
	return models;
}

/**
 * Fetch the full Kilo catalog, split into `{ all, free }` by the shared free
 * detection. Throws when the request fails; the refresh keeps the old list.
 */
export async function fetchKiloCatalog(options?: {
	token?: string | undefined;
	signal?: AbortSignal | undefined;
	fetchFn?: typeof fetch | undefined;
}): Promise<{ all: ChatModelConfig[]; free: ChatModelConfig[] }> {
	const all = await fetchKiloModels(options);
	const free = all.filter((m) =>
		isFreeModel({ ...m, provider: PROVIDER_KILO }, all),
	);
	return { all, free };
}
