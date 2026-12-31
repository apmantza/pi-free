/** TokenRouter's registration with Pi; see tokenrouter-models.ts. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PROVIDER_TOKENROUTER } from "../../constants.ts";
import {
	createNativeOpenAIProvider,
	registerNativeOpenAIProvider,
} from "../../lib/native-provider.ts";
import type { ChatModelConfig } from "../../lib/types.ts";
import {
	normalizeTokenRouterRequestPayload,
	tokenrouterDefinition,
} from "./tokenrouter-models.ts";

export * from "./tokenrouter-models.ts";
export { tokenrouterDefinition as tokenRouterProviderOptions };

export function createTokenRouterProvider(initialModels?: ChatModelConfig[]) {
	return createNativeOpenAIProvider({
		...tokenrouterDefinition,
		initialModels,
	});
}

export default function tokenRouterProvider(pi: ExtensionAPI): Promise<void> {
	registerNativeOpenAIProvider(pi, tokenrouterDefinition);

	// The stream prepares every payload already. Oh My Pi does not use
	// pi-free's streams, so the hook prepares its requests; doing it twice
	// changes nothing. Its RETURN value replaces the payload in the runner (a
	// hook that only patches in place is a silent no-op).
	pi.on("before_provider_request", (event, ctx) => {
		if (ctx.model?.provider !== PROVIDER_TOKENROUTER) return;
		return normalizeTokenRouterRequestPayload(event.payload);
	});

	// Extract MiniMax inline `<think> … </think>` tags into thinking blocks.
	pi.on("message_end", (event, ctx) => {
		if (ctx.model?.provider !== PROVIDER_TOKENROUTER) return;
		if (event.message.role !== "assistant") return;
		const message = tokenrouterDefinition.cleanMessage?.(
			event.message,
			ctx.model.id,
		);
		return message && { message };
	});

	return Promise.resolve();
}
