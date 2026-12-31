/**
 * GMI Cloud's OpenAI-compatible model catalog.
 *
 * GMI Cloud's Inference API follows the OpenAI model-list shape and exposes
 * per-model pricing (`pricing.prompt`/`pricing.completion`), which the shared
 * mapper reads so pi-free's Route A cost-based free-detector is active. The
 * shared mapper preserves pricing/capability metadata and applies models.dev
 * enrichment without introducing a second cache or freshness policy.
 *
 * Promotional free models: GMI runs time-limited "free week" promotions
 * (e.g. MiniMax Week) where specific models are free to use at the billing
 * layer. GMI publishes each promotional model TWICE in `/v1/models`:
 *
 *   1. The normal priced SKU (nonzero `pricing.prompt`/`pricing.completion`).
 *   2. A duplicate id with `pricing` zeroed and an authoritative
 *      `is_free: true` flag — the promotional SKU.
 *
 * The shared `fetchOpenAICompatibleModels` mapper stamps the `is_free: true`
 * rows as `_freeKnown: true, _isFree: true`. Pi keys models by id, and the
 * free view selects by id, so the two rows are folded into one model per id:
 * the free row when GMI lists one (wherever it appears), otherwise the priced
 * row. The promotion auto-expires when GMI stops publishing the
 * `is_free: true` row; no hardcoded date windows to maintain.
 */

import type { ChatModelConfig } from "../../lib/types.ts";
import { BASE_URL_GMI, PROVIDER_GMI } from "../../constants.ts";
import { fetchOpenAICompatibleModels } from "../../lib/util.ts";
import type { ProviderDefinition } from "../../lib/provider-definition.ts";
import { PROVIDER_TABLE } from "../provider-table.ts";

type GmiModel = ChatModelConfig & {
	_freeKnown?: boolean;
	_isFree?: boolean;
	_pricingKnown?: boolean;
};

/**
 * One model per id: a row GMI stamps `is_free` replaces any other row with
 * that id, keeping the first row's position; otherwise the first row wins.
 */
function oneModelPerId(models: readonly GmiModel[]): GmiModel[] {
	const byId = new Map<string, GmiModel>();
	for (const model of models) {
		const kept = byId.get(model.id);
		if (!kept || (model._isFree === true && kept._isFree !== true)) {
			byId.set(model.id, model);
		}
	}
	return [...byId.values()];
}

/**
 * A $0 row GMI does not flag `is_free` is not a free model (#704):
 * Ripple-65B-Preview published zeroed pricing while actually costing
 * $0.20/$0.60 per M (402 `no_entitlement` live). Demote unflagged $0 rows
 * to pricing-unknown so only the authoritative flag (or a "free" name)
 * can admit them to the free view. Promotional rows carry the flag and
 * keep their verdict via `_freeKnown`.
 */
function distrustUnflaggedZero(models: readonly GmiModel[]): GmiModel[] {
	return models.map((model) =>
		model.cost.input === 0 && model.cost.output === 0 && model._isFree !== true
			? { ...model, _pricingKnown: false }
			: model,
	);
}

/**
 * Fetch GMI Cloud's authenticated `/v1/models` catalog and fold the priced
 * and promotional rows of each id into one model (see the module comment).
 * Hidden models in `~/.pi/free.json` are still filtered.
 */
export async function fetchGmiModels(
	apiKey: string,
	signal?: AbortSignal,
	fetchFn?: typeof fetch,
): Promise<ChatModelConfig[]> {
	const models = await fetchOpenAICompatibleModels(
		PROVIDER_GMI,
		BASE_URL_GMI,
		apiKey,
		{
			contextWindow: 128_000,
			maxTokens: 16_384,
		},
		undefined,
		signal,
		fetchFn,
	);

	return oneModelPerId(distrustUnflaggedZero(models));
}

export const gmiDefinition: ProviderDefinition = {
	...PROVIDER_TABLE.gmi,
	fetchModels: fetchGmiModels,
};
