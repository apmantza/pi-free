/**
 * The OpenCode Zen catalog behind `opencode-free`: which chat models it lists,
 * at which published prices, and the protocol and address of each.
 */

import type { Api } from "@earendil-works/pi-ai/compat";
import {
	DEFAULT_FETCH_TIMEOUT_MS,
	PROVIDER_OPENCODE,
	PROVIDER_OPENCODE_FREE,
} from "../../constants.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { type ChatModelConfig, isChatModelConfig } from "../../lib/types.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";

export const OPENCODE_DYNAMIC_API = "opencode-dynamic" as const;

// Verified accepted by the free-tier gate on 2026-11-26; bump with the CLI.
const OPENCODE_CLIENT_USER_AGENT = "opencode/latest/2.4.2/cli";

export const OPENCODE_STATIC_HEADERS = {
	"User-Agent": OPENCODE_CLIENT_USER_AGENT,
	"x-opencode-client": "cli",
} as const;

/** Wire operations pi-free can serve as chat models (the chat-only catalog
 * stance in applyOpenCodeProtocolDefaults). Everything else the Zen
 * catalog publishes — decision/systemone, embeddings, images, videos,
 * speech, transcriptions, live — is omitted from discovery (#637). */
const OPENCODE_CHAT_RECOMMENDED_APIS = new Set([
	"chat-completions",
	"responses",
	"messages",
	"interactions",
	"generate-content",
]);

/**
 * Whether a Zen catalog row publishes a chat operation. Typed metadata is
 * authoritative when present, in order: `type` ("chat" admits, any other
 * value — including future kinds — rejects, fail-closed), then
 * `recommended_api`, then the `api` operation keys, then output
 * modalities. A row carrying none of these is the legacy id-only shape
 * and still admits, preserving old-endpoint discovery (#637).
 */
function isOpenCodeChatCatalogRow(row: Record<string, unknown>): boolean {
	if (typeof row.type === "string") return row.type === "chat";
	if (typeof row.recommended_api === "string") {
		return OPENCODE_CHAT_RECOMMENDED_APIS.has(row.recommended_api);
	}
	if (
		row.api !== null &&
		typeof row.api === "object" &&
		!Array.isArray(row.api)
	) {
		return Object.keys(row.api).some((key) =>
			OPENCODE_CHAT_RECOMMENDED_APIS.has(key),
		);
	}
	const modalities = row.modalities;
	if (
		modalities !== null &&
		typeof modalities === "object" &&
		Array.isArray((modalities as { output?: unknown }).output)
	) {
		return ((modalities as { output: unknown[] }).output as unknown[]).includes(
			"text",
		);
	}
	return true;
}

/** A chat model the Zen catalog lists. */
export interface OpenCodeCatalogRow {
	id: string;
	/** Published prices per million tokens; undefined when it publishes none. */
	cost: Partial<ChatModelConfig["cost"]> | undefined;
}

const isPrice = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * The prices a row publishes under `cost.text`. Undefined unless it has both
 * token prices, so half a price never reads as $0. Cache prices are optional,
 * and a per-duration one (`{"30m": …, "12h": …}`) is left out.
 */
function publishedCost(
	row: Record<string, unknown>,
): OpenCodeCatalogRow["cost"] {
	const text = (
		row.cost as
			| {
					text?: {
						input?: {
							price?: unknown;
							cache?: { read?: unknown; write?: unknown };
						};
						output?: { price?: unknown };
					};
			  }
			| null
			| undefined
	)?.text;
	const input = text?.input?.price;
	const output = text?.output?.price;
	if (!isPrice(input) || !isPrice(output)) return undefined;
	const { read, write } = text?.input?.cache ?? {};
	return {
		input,
		output,
		...(isPrice(read) && { cacheRead: read }),
		...(isPrice(write) && { cacheWrite: write }),
	};
}

/**
 * Fetch the public OpenCode Zen catalog's chat models: ids and published
 * prices. Callers merge them with Pi's richer built-in model metadata; rows whose typed
 * metadata publishes no chat operation (decision, embedding, image,
 * video, speech, transcription, realtime) are omitted so discovery never
 * synthesizes them as chat (#637). Keep this as a small, one-shot
 * request: it runs after session start and must never become part of
 * extension initialization.
 */
export async function fetchOpenCodeCatalog(
	baseUrl: string,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch,
): Promise<OpenCodeCatalogRow[]> {
	const timeoutSignal = AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS);
	const requestSignal = signal
		? AbortSignal.any([signal, timeoutSignal])
		: timeoutSignal;
	const response = await fetchFn(`${baseUrl.replace(/\/+$/u, "")}/models`, {
		headers: {
			...OPENCODE_STATIC_HEADERS,
			Accept: "application/json",
		},
		signal: requestSignal,
	});
	if (!response.ok) {
		throw new Error(`OpenCode model catalog returned HTTP ${response.status}`);
	}

	const payload: unknown = await response.json();
	if (!payload || typeof payload !== "object") {
		throw new Error("OpenCode model catalog returned an invalid response");
	}
	const data = (payload as { data?: unknown }).data;
	if (!Array.isArray(data)) {
		throw new Error("OpenCode model catalog returned no model list");
	}

	const rows = new Map<string, OpenCodeCatalogRow>();
	for (const item of data) {
		if (item === null || typeof item !== "object") continue;
		const row = item as Record<string, unknown>;
		if (typeof row.id !== "string" || row.id.length === 0) continue;
		if (rows.has(row.id) || !isOpenCodeChatCatalogRow(row)) continue;
		rows.set(row.id, { id: row.id, cost: publishedCost(row) });
	}
	// Empty is not an error here: callers retain the cached catalog on an
	// empty response (poisoning guard, same rule as refreshModels). Only a
	// malformed payload throws.
	return [...rows.values()];
}

export function resolveOpenCodeModelApi(
	modelId: string,
	providerId: string,
	currentApi?: Api,
): NonNullable<Api> {
	if (currentApi && currentApi !== OPENCODE_DYNAMIC_API) return currentApi;

	const id = modelId.toLowerCase();
	if (id.startsWith("gpt-")) return "openai-responses";
	if (
		id.startsWith("claude-") ||
		id.startsWith("qwen3.") ||
		id.startsWith("qwen3-") ||
		(providerId === "opencode-go" && id.startsWith("minimax-"))
	) {
		return "anthropic-messages";
	}
	if (id.startsWith("gemini-")) return "google-generative-ai";
	return "openai-completions";
}

// Pi's catalog gives one root per protocol (/inference/openai/v1,
// /inference/anthropic, /inference/google/v1beta). The flat /inference/v1
// has a route for each (checked 2026-12-25), and it is the one the Bun relay
// accepts: any other root skips the relay, and the free tier answers 429 (#815).
// Since 2026-10-15 /zen/v1 refuses every free-tier request with 403
// FreeTierError, including ones copied byte for byte from the CLI. Captured Pi
// catalogs and persisted caches still carry both forms, so rewrite them here.
// OpenCode Go's roots (/zen/go, /inference/go) are left alone.
const OPENCODE_REWRITTEN_ROOT =
	/^https:\/\/opencode\.ai\/(zen|inference\/(?!go(\/|$)).+)$/u;
const OPENCODE_INFERENCE_ROOT = "https://opencode.ai/inference";

export function getOpenCodeModelBaseUrl(
	_api: NonNullable<Api>,
	fallbackBaseUrl: string,
): string {
	// OpenCode's gateway now exposes every wire protocol below /v1:
	// /v1/chat/completions, /v1/responses, /v1/messages, and /v1/models/...
	// Older Pi catalogs used /zen/messages for Anthropic models, which now
	// resolves to the website's HTML 404 page.
	void _api; // Kept in the helper signature for callers that pass the wire API.
	const root = fallbackBaseUrl
		.replace(/\/v1\/?$/u, "")
		.replace(OPENCODE_REWRITTEN_ROOT, OPENCODE_INFERENCE_ROOT);
	return `${root}/v1`;
}

/**
 * Pi offers "minimal" for any reasoning model without listed thinking levels,
 * and a level carries over when the user switches models. Not every model takes
 * it (Iceman answers 400), so hide it when no levels are listed: Pi then uses
 * "low".
 */
export function hideUnlistedMinimal<
	T extends Pick<ChatModelConfig, "reasoning" | "thinkingLevelMap">,
>(model: T): T {
	return model.reasoning && !model.thinkingLevelMap
		? { ...model, thinkingLevelMap: { minimal: null } }
		: model;
}

export function applyOpenCodeProtocolDefaults(
	models: ChatModelConfig[],
	providerId: string,
	fallbackBaseUrl: string,
): ChatModelConfig[] {
	// Chat-only catalog: image/classifier entries cannot be served through
	// the chat stream wrappers (pi 1.x union).
	return models.filter(isChatModelConfig).map((model) => {
		const api = resolveOpenCodeModelApi(model.id, providerId, model.api);
		const compat =
			api === "openai-responses"
				? {
						sessionAffinityFormat: "openai-nosession" as const,
						...model.compat,
					}
				: model.compat;
		return {
			...hideUnlistedMinimal(model),
			api,
			// Normalize stale catalog URLs too, not just missing ones. OpenCode's
			// Anthropic endpoint migrated from /zen/messages to /zen/v1/messages.
			baseUrl: getOpenCodeModelBaseUrl(api, model.baseUrl ?? fallbackBaseUrl),
			...(compat ? { compat } : {}),
		};
	});
}

/** A listed model nothing else is known about. */
function discoveredModel(id: string, baseUrl: string): ChatModelConfig {
	const api = resolveOpenCodeModelApi(id, PROVIDER_OPENCODE_FREE);
	// Placeholder cost, replaced by the published one when there is one.
	const price = id.toLowerCase().includes("free") ? 0 : 1;
	return {
		id,
		name: id,
		api,
		baseUrl: getOpenCodeModelBaseUrl(api, baseUrl),
		reasoning: true,
		input: ["text"],
		cost: { input: price, output: price, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200_000,
		maxTokens: 32_000,
	};
}

/**
 * The catalog's models now. It lists ids and prices only: the rest comes from
 * `known`, the host's own data about OpenCode's models.
 */
export async function fetchOpenCodeModels(
	known: readonly ChatModelConfig[],
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ChatModelConfig[]> {
	const { baseUrl } = opencodeFreeDefinition;
	const rows = await fetchOpenCodeCatalog(baseUrl, signal, fetchFn);
	const knownById = new Map(known.map((model) => [model.id, model]));
	return applyOpenCodeProtocolDefaults(
		rows.map(({ id, cost }) => {
			const model = knownById.get(id) ?? discoveredModel(id, baseUrl);
			// Known models too: an earlier discovery may have cached a placeholder.
			if (!cost) return model;
			return {
				...model,
				cost: { ...model.cost, ...cost },
				// A published price outranks "free" in the name.
				_freeKnown: true,
				_isFree: cost.input === 0 && cost.output === 0,
			};
		}),
		PROVIDER_OPENCODE_FREE,
		baseUrl,
	);
}

/**
 * Zen's anonymous bearer. The account credential is never sent: the keyed
 * free-tier lane is rejected upstream ("Model access is disabled"), while the
 * literal `public` bearer is treated as anonymous and accepted.
 */
export const OPENCODE_ANONYMOUS_KEY = "public";

export const opencodeFreeDefinition: ProviderDefinition = {
	...PROVIDER_TABLE["opencode-free"],
	publicCatalog: true,
	anonymousKey: OPENCODE_ANONYMOUS_KEY,
	client: "opencode",
	knownModelsFrom: PROVIDER_OPENCODE,
	fetchModels: (_apiKey, signal, fetchFn, known = []) =>
		fetchOpenCodeModels(known, signal, fetchFn),
};
