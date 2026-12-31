import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";
import { loginKilo, refreshKiloCredential } from "./kilo-login.ts";
import {
	applyKiloCompat,
	fetchKiloCatalog,
	KILO_GATEWAY_BASE,
	KILO_IDENTITY_HEADERS,
} from "./kilo-models.ts";

export const kiloDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.kilo,
	// `KILO_API_URL` points at another gateway.
	baseUrl: KILO_GATEWAY_BASE,
	headers: KILO_IDENTITY_HEADERS,
	publicCatalog: true,
	fetchModels: async (apiKey, signal, fetchFn) => {
		const { all } = await fetchKiloCatalog({
			token: apiKey || undefined,
			signal,
			fetchFn,
		});
		return applyKiloCompat(all);
	},
	oauth: {
		name: "Kilo",
		deviceCode: true,
		// A host may pass options of its own as a second argument.
		login: (interaction) => loginKilo(interaction),
		refresh: refreshKiloCredential,
		toKey: (credential) => credential.access,
	},
};
