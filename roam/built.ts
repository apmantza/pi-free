/**
 * pi-free's own code, compiled: the provider definitions, the free/paid
 * verdict and the request code both front ends share. The published package
 * holds `dist`, not the source tree, and Pi Roam bundles what a relative path
 * reaches.
 *
 * Pi Roam's build refuses `import()` and `import.meta`, so nothing here may
 * reach `config.ts` or `lib/pi-ai-loader.ts` (`tests/host-neutral.test.ts`).
 */

import type {
	Api,
	AssistantMessage,
	Model,
	OAuthAuth,
	OAuthCredential,
	ProviderStreams,
	SimpleStreamOptions,
} from "@earendil-works/pi-ai";
// @ts-ignore -- compiled output: no declarations, and absent before a build.
import * as free from "../dist/lib/free-models.js";
// @ts-ignore -- as above
import * as coding from "../dist/lib/not-for-coding.js";
// @ts-ignore -- as above
import * as openCodeRelay from "../dist/lib/opencode-relay.js";
// @ts-ignore -- as above
import * as models from "../dist/lib/provider-definition.js";
// @ts-ignore -- as above
import * as streams from "../dist/lib/provider-streams.js";
// @ts-ignore -- as above
import * as quota from "../dist/lib/quota-headers.js";
// @ts-ignore -- as above
import * as definitions from "../dist/providers/definitions.js";
// @ts-ignore -- as above
import * as openCodeStream from "../dist/providers/opencode-free/opencode-stream.js";
import type { RoamProvider } from "./providers.ts";
import type { Figure } from "./usage.ts";

/** A row of a provider's catalog, as pi-free maps it. */
type CatalogRow = { readonly id: string };

/** `ProviderDefinition` of `lib/provider-definition.ts`, as used here. */
export interface Definition extends RoamProvider {
	fetchModels(
		apiKey: string,
		signal?: AbortSignal,
		fetchFn?: typeof fetch,
		known?: readonly Model<Api>[],
	): Promise<CatalogRow[]>;
	readonly knownModelsFrom?: string;
	readonly baseUrl: string;
	readonly client?: "opencode";
	readonly anonymousKey?: string;
	readonly oauth?: Pick<OAuthAuth, "name" | "login" | "refresh"> & {
		readonly deviceCode?: true;
		toKey(credential: OAuthCredential): string;
	};
	readonly headers?: Record<string, string>;
	cleanMessage?(
		message: AssistantMessage,
		modelId: string,
	): AssistantMessage | undefined;
	retryAfterMs?(errorMessage: string | undefined): number | undefined;
}

const DEFINITIONS = new Map(
	(definitions.PROVIDER_DEFINITIONS as Definition[]).map((definition) => [
		definition.providerId,
		definition,
	]),
);

export function definitionOf(id: string): Definition {
	const definition = DEFINITIONS.get(id);
	if (definition === undefined) throw new Error(`pi-free: no provider ${id}`);
	return definition;
}

/** The provider's chat models now, and the ids of those it gives free. */
export async function fetchRoamModels(
	definition: Definition,
	apiKey: string,
	known: readonly Model<Api>[],
	signal?: AbortSignal,
): Promise<{ models: Model<Api>[]; free: string[] }> {
	const all = await definition.fetchModels(apiKey, signal, undefined, known);
	const chat = all.filter((row) => coding.isForCoding(row.id) as boolean);
	return {
		models: chat.map((row) => models.toModel(row, definition) as Model<Api>),
		free: chat
			.filter(
				(row) =>
					free.isFreeModel(
						{ ...row, provider: definition.providerId },
						all,
					) as boolean,
			)
			.map(({ id }) => id),
	};
}

/** Whether a model of OpenRouter's catalog is free (`lib/free-models.ts`). */
export const isOpenRouterFreeModel = free.isOpenRouterFreeModel as (model: {
	id: string;
	name: string;
	cost: { input: number; output: number };
}) => boolean;

export const definitionStreams = streams.definitionStreams as (
	definition: Definition,
	protocols: Record<
		"openai-completions" | "anthropic-messages",
		ProviderStreams
	>,
) => ProviderStreams;

/** What a response's headers say is left (`lib/quota-headers.ts`). */
export const reportedFigures = quota.reportedFigures as (
	headers: Record<string, string>,
) => Figure[];

type RelayRoute = {
	readonly baseUrl: string;
	readonly release?: () => void;
	readonly relayFailure?: string;
};

/** `lib/opencode-relay.ts`, as used here. */
export const relay = openCodeRelay as {
	openCodeRelayRoute(
		baseUrl: string,
		options: { readonly remoteRequests: true },
	): Promise<RelayRoute>;
	retireOpenCodeRelay(): void;
	getOpenCodeRelayBaseUrl(url: string, port: number): string | undefined;
};

/** `providers/opencode-free/opencode-stream.ts`, as used here. */
export const openCode = openCodeStream as {
	createOpenCodeSessionTracker(): object;
	createOpenCodeStream(
		host: {
			readonly name: string;
			streamSimple(api: string): Promise<ProviderStreams["streamSimple"]>;
			normalizeContext(): Promise<unknown>;
			route(
				baseUrl: string,
				options: SimpleStreamOptions | undefined,
			): Promise<RelayRoute>;
			readonly declareMissingTools: true;
		},
		tracker: object,
		settings: { readonly anonymous: true },
	): ProviderStreams["streamSimple"];
};
