/** The model provider kinds, one per entry of `ROAM_PROVIDERS`. */

import {
	arr,
	editor,
	method,
	nul,
	obj,
	oneOf,
	str,
	type Static,
	viewer,
} from "@earendil-works/pi-roam/v1";
import {
	builtInKindOf,
	ModelProvider,
	ModelProviderInput,
	ProviderId,
	messages as providersMessages,
} from "@earendil-works/pi-roam/v1/providers";
import { messages } from "./messages.ts";
import { piFreePlugin } from "./plugin.ts";
import { ROAM_PROVIDERS } from "./providers.ts";
import { Figure, Left } from "./usage.ts";

/** Which of its models a provider offers: `free` only, or `all`. */
export const CatalogView = oneOf("free", "all");
export type CatalogView = Static<typeof CatalogView>;

function providerKind(id: string) {
	return piFreePlugin.thing(id, {
		implements: ModelProvider,
		version: 1,
		make: { atLeast: editor, for: "people" },
		state: { view: CatalogView, left: Left },
		methods: {
			setView: method(obj({ view: CatalogView })),
			/** What an answer to the request with `ticket` said is left. */
			report: method(obj({ ticket: str(), figures: arr(Figure) }), nul()),
		},
		ticks: {
			configure: {
				label: providersMessages.message("tickConfigure"),
				gives: ["setView"],
			},
			look: {
				label: messages.message("tickLook"),
				gives: ["view", "left"],
				atLeast: viewer,
			},
			// As the agents' `use`, which an implementing kind cannot extend.
			reportLeft: {
				label: messages.message("tickReport"),
				for: "agents",
				gives: ["report"],
				atLeast: viewer,
			},
		},
		// The finished sign-in; none for a provider used without a key.
		input: ModelProviderInput,
	});
}

export type ProviderKind = ReturnType<typeof providerKind>;

export const PROVIDER_KINDS = ROAM_PROVIDERS.map((provider) => ({
	provider,
	Kind: providerKind(provider.providerId),
}));

/** Pi Roam's own OpenRouter provider. */
export const OpenRouter = builtInKindOf("openrouter")!;

/** The free models of one of those (`roam/openrouter.ts`). */
export const OpenRouterFree = piFreePlugin.thing("openrouter-free", {
	implements: ModelProvider,
	version: 1,
	make: { atLeast: editor, for: "people" },
	ticks: {},
	input: obj({ provider: ProviderId }),
});
