import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { BASE_URL_CLINE } from "../../constants.ts";
import { createLogger } from "../../lib/logger.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";
import { getClineProviderHeaders } from "./cline-headers.ts";
import {
	loginClineNative,
	refreshClineCredential,
	toApiKey,
} from "./cline-login.ts";
import { fetchClineCatalog } from "./cline-models.ts";

const _logger = createLogger("cline-provider");

/** Api Cline models used before the OpenAI-compatible migration (#433). */
export const LEGACY_CLINE_API = "cline-xml-tools";

/** Mn2 (#437): warn once per process when legacy-api store entries are normalized. */
let _clineNormalizeWarned = false;

/** Test seam: reset the once-per-process normalize warning (mirrors the compat-loader seam). */
export function __resetClineNormalizeWarnForTests(): void {
	_clineNormalizeWarned = false;
}

/**
 * Normalize models restored from Pi's models store. Until the next successful
 * network refresh, users' stores still contain models with the retired
 * `cline-xml-tools` api; rewrite those to `openai-completions` + the Cline
 * baseUrl so the first session after upgrade dispatches a real api.
 */
export function normalizeStoredClineModels<T extends Model<Api>>(
	models: readonly T[],
): Model<Api>[] {
	return models.map((model) => {
		const api = (model as { api?: string }).api;
		// SAFETY: every other field passes through untouched.
		return {
			...model,
			api: api === LEGACY_CLINE_API ? "openai-completions" : api,
			baseUrl: BASE_URL_CLINE,
			// Re-point at the live shared record: a restored model's serialized
			// headers would be a stale snapshot, and rotation must keep working.
			headers: getClineProviderHeaders(),
		} as unknown as Model<Api>;
	});
}

/** Warn once per process, not once per restore: the store keeps old entries. */
function upgradeStored(models: Model<Api>[]): Model<Api>[] {
	const count = models.filter(
		(model) => (model.api as string) === LEGACY_CLINE_API,
	).length;
	if (count > 0 && !_clineNormalizeWarned) {
		_clineNormalizeWarned = true;
		_logger.warn(
			`Restored ${count} Cline model(s) with retired ${LEGACY_CLINE_API} api; normalized to openai-completions`,
			{ count },
		);
	}
	return normalizeStoredClineModels(models);
}

export const clineDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.cline,
	headers: getClineProviderHeaders(),
	publicCatalog: true,
	fetchModels: async (_apiKey, signal, fetchFn) =>
		(await fetchClineCatalog({ signal, fetchFn })).all,
	upgradeStored,
	oauth: {
		name: "Cline",
		login: loginClineNative,
		refresh: refreshClineCredential,
		toKey: toApiKey,
	},
};
