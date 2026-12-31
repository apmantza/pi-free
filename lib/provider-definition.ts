/**
 * What pi-free knows about one provider, independent of the program using it.
 *
 * Three layers build on this file and import neither Pi, Pi Roam nor
 * `config.ts` (`tests/host-neutral.test.ts`):
 *
 *   1. the definition: `providers/provider-table.ts` (facts) and
 *      `providers/definitions.ts` (facts and code);
 *   2. the catalog: each definition's `fetchModels`;
 *   3. free or paid: `classifyModel` in `lib/free-models.ts`.
 *
 * `lib/native-provider.ts` registers a definition with Pi and Oh My Pi;
 * `roam/` maps it onto Pi Roam's provider kinds.
 */

import type {
	Api,
	AssistantMessage,
	AuthInteraction,
	Model,
	OAuthCredential,
} from "@earendil-works/pi-ai/compat";
import type { ChatModelConfig } from "./types.ts";

/** Limits a provider puts on its free use. Only what a source states. */
export interface UsageRules {
	/** Answers only while the account holds money, whatever the list price. */
	needsBalance?: true;
	/**
	 * Requests per minute; a pair, lowest and highest, where it differs: per
	 * model, unless `allowance` says by what.
	 */
	requestsPerMinute?: number | readonly [number, number];
	requestsPerDay?: number | readonly [number, number];
	/** `requestsPerDay` is for each model, not for all together. */
	perModel?: true;
	/** What the free use is counted against, and when it starts over. */
	allowance?: string;
	resets?: "daily" | "monthly";
	/** When a day starts over, where that is published. */
	resetsAt?: "00:00 UTC";
	/** Where this was read, and the day (YYYY-MM-DD) if one is recorded. */
	source: string;
	checked?: string;
}

/** The facts about a provider: plain data, for pages as well as code. */
export interface ProviderFacts {
	providerId: string;
	name: string;
	baseUrl: string;
	/**
	 * What a chat request needs. `key` (the default): the person's API key.
	 * `account`: a key or `oauth`. `none`: no key is ever used.
	 */
	signIn?: "key" | "account" | "none";
	/** Where a person gets a key. */
	keyUrl?: string;
	tosUrl?: string;
	/** No terms notice for a person who already has a key. */
	suppressTosWhenKey?: boolean;
	usage?: UsageRules;
}

/** Signing in with an account instead of a pasted key. */
export interface OAuthSignIn {
	name: string;
	/** Shows a code to enter on the provider's page; else that page answers. */
	deviceCode?: true;
	login(interaction: AuthInteraction): Promise<OAuthCredential>;
	refresh(
		credential: OAuthCredential,
		signal?: AbortSignal,
	): Promise<OAuthCredential>;
	/** The bearer token requests send for a credential. */
	toKey(credential: OAuthCredential): string;
}

export interface ProviderDefinition extends ProviderFacts {
	/**
	 * The provider's chat models now; throws when it does not answer.
	 * `fetchFn` defaults to the global `fetch`.
	 */
	fetchModels: (
		apiKey: string,
		signal?: AbortSignal,
		fetchFn?: typeof fetch,
		/** The models of `knownModelsFrom`. */
		known?: readonly ChatModelConfig[],
	) => Promise<ChatModelConfig[]>;
	/** Listed until the first fetch. */
	initialModels?: ChatModelConfig[] | undefined;
	/** The pi-ai provider that knows more about these models than the catalog. */
	knownModelsFrom?: string;
	/** `fetchModels` needs no key. */
	publicCatalog?: true;
	/** The key every request sends when `signIn` is `none`. */
	anonymousKey?: string;
	oauth?: OAuthSignIn;
	/**
	 * Sent with every request, in place of pi-free's `User-Agent`. Models hold
	 * this very object: pi-ai sends a model's headers, not its provider's, and
	 * a change to it (Cline's task id) reaches the next request.
	 */
	headers?: Record<string, string>;
	/** A model's wire protocol; Chat Completions unless given. */
	apiForModel?: (modelId: string) => Api;
	/** The base URL of a protocol that does not use `baseUrl`. */
	protocolBaseUrls?: Partial<Record<Api, string>>;
	/** Changes a request's body before anything else sees it. */
	preparePayload?: (payload: unknown, model: Model<Api>) => unknown;
	/**
	 * A finished answer without the provider's own markup; else undefined. On
	 * Pi it runs from `message_end`, which compaction and summaries do not reach.
	 */
	cleanMessage?: (
		message: AssistantMessage,
		modelId: string,
	) => AssistantMessage | undefined;
	/** How long a failed answer says to wait before asking again, if it does. */
	retryAfterMs?: (errorMessage: string | undefined) => number | undefined;
	/**
	 * The client requests must come from, down to its network stack: OpenCode's
	 * CLI (`providers/opencode-free/`, `lib/opencode-relay.ts`).
	 */
	client?: "opencode";
	/** Brings models stored by an earlier version up to date. */
	upgradeStored?: (models: Model<Api>[]) => Model<Api>[];
}

/**
 * Stamp gateway-safe compat on a native model.
 *
 * pi-ai defaults unknown providers to OpenAI's `developer` system-role
 * convention for reasoning models, but the aggregating gateways pi-free
 * registers forward it verbatim to upstreams that reject it — TokenRouter
 * answers with a wrapped `422 openai_error / bad_response_status_code` and
 * ZenMux with `400: developer is not one of ['system'...]` (both reproduced
 * live against Qwen-family models). `system` is universally accepted, so
 * every OpenAI-compatible model pi-free publishes opts out of the developer
 * role. Existing compat overrides are preserved.
 */
export function withGatewayCompat<
	T extends { compat?: ChatModelConfig["compat"] },
>(model: T): T {
	return {
		...model,
		compat: { ...model.compat, supportsDeveloperRole: false },
	};
}

/** A catalog row as the pi-ai model both front ends send requests with. */
export function toModel(
	model: ChatModelConfig,
	{
		providerId,
		baseUrl,
		apiForModel,
		headers,
	}: Pick<
		ProviderDefinition,
		"providerId" | "baseUrl" | "apiForModel" | "headers"
	>,
): Model<Api> {
	// SAFETY: a ChatModelConfig holds every Model field but the three added
	// here; `type` is absent or "chat", which pi-ai reads alike.
	return withGatewayCompat({
		...model,
		api: apiForModel?.(model.id) ?? model.api ?? "openai-completions",
		provider: providerId,
		baseUrl: model.baseUrl ?? baseUrl,
		...(headers && { headers }),
	} as Model<Api>);
}
