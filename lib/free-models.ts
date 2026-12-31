/**
 * Free-model detection.
 *
 * Host-neutral: a pure function of the catalog, with no pi-free config, so
 * both front ends share it (the Pi extension through `lib/registry.ts`, the Pi
 * Roam plugin through `roam/built.ts`).
 */

import { isForCoding } from "./not-for-coding.ts";

/** What a catalog says about a model's price. */
export interface PricedModel {
	id?: string;
	provider?: string | undefined;
	name: string;
	cost?: { input: number; output: number };
	// Explicit undefined is tolerated (and pinned by tests): absent and
	// undefined behave identically below.
	/** False: the provider listed no price, so `cost` is a default. */
	_pricingKnown?: boolean | undefined;
	/** The provider itself says whether the model is free: `_isFree`. */
	_freeKnown?: boolean | undefined;
	_isFree?: boolean | undefined;
}

export interface FreeVerdict {
	verdict: "free" | "paid" | "unknown";
	reason: string;
}

/**
 * Detect if a provider exposes actual per-model pricing.
 *
 * Heuristic: If ALL models have cost === 0, the provider likely doesn't expose
 * real pricing (cost was defaulted to 0). If SOME models have cost > 0, the
 * provider definitely exposes pricing.
 *
 * @param allModels - All models from the provider to check
 * @returns true if pricing appears to be exposed (some costs > 0)
 */
function detectPricingExposed(allModels: readonly PricedModel[]): boolean {
	if (allModels.length === 0) return false;

	// If ANY model has cost > 0, pricing is definitely exposed
	return allModels.some(
		(m) => (m.cost?.input ?? 0) > 0 || (m.cost?.output ?? 0) > 0,
	);
}

/**
 * Memoized pricing-exposure verdicts keyed by catalog array identity.
 * WeakMap so replaced catalogs are collectable; safe because the verdict
 * is a pure function of the array contents and update paths replace the
 * catalog reference instead of mutating it in place.
 */
const pricingExposedCache = new WeakMap<readonly PricedModel[], boolean>();

function isPricingExposedCached(allModels: readonly PricedModel[]): boolean {
	const cached = pricingExposedCache.get(allModels);
	if (cached !== undefined) return cached;
	const verdict = detectPricingExposed(allModels);
	pricingExposedCache.set(allModels, verdict);
	return verdict;
}

/**
 * Whether a model is free, paid or not known to be either, and why.
 *
 * In order:
 *   1. the provider's own free/paid flag, over its prices: some preview or
 *      non-chat models list a zero price without being offered free;
 *   2. "free" in the model's name;
 *   3. its price, where the provider lists prices.
 *
 * A provider whose models all cost 0 is taken not to list prices (its costs
 * are defaults), so there, as for a model without a price of its own, a zero
 * proves nothing.
 *
 * @param allModels - The provider's whole catalog. Without it, or with an
 *   empty one, prices are trusted. Pass the same array for every model of a
 *   catalog: the scan for prices is remembered per array.
 */
export function classifyModel(
	model: PricedModel,
	allModels?: readonly PricedModel[],
): FreeVerdict {
	if (model._freeKnown === true) {
		return model._isFree === true
			? { verdict: "free", reason: "the provider lists it as free" }
			: { verdict: "paid", reason: "the provider lists it as paid" };
	}
	if (model.name.toLowerCase().includes("free")) {
		return { verdict: "free", reason: "its name says free" };
	}
	if (model._pricingKnown === false) {
		return { verdict: "unknown", reason: "the provider lists no price for it" };
	}
	if (allModels && allModels.length > 0 && !isPricingExposedCached(allModels)) {
		return { verdict: "unknown", reason: "the provider lists no prices" };
	}
	return (model.cost?.input ?? 0) === 0 && (model.cost?.output ?? 0) === 0
		? { verdict: "free", reason: "its list price is 0" }
		: { verdict: "paid", reason: "it has a list price" };
}

export function isFreeModel(
	model: PricedModel,
	allModels?: readonly PricedModel[],
): boolean {
	return classifyModel(model, allModels).verdict === "free";
}

/**
 * Free on OpenRouter = zero prompt AND completion price AND published as
 * free (`:free` id, or "free" in the name, e.g. `openrouter/free`).
 * Zero cost alone is not enough: OpenRouter lists routers
 * (`openrouter/auto`, `openrouter/fusion`, …) at $0 that bill the model
 * they route to. Judged per model, never against the list it sits in, so a
 * free-only list cannot be re-judged into a different answer (the Route B
 * trap of `isFreeModel`). A free model that cannot drive a coding agent is
 * left out too.
 */
export function isOpenRouterFreeModel(model: {
	id: string;
	name: string;
	cost: { input: number; output: number };
}): boolean {
	return (
		model.cost.input === 0 &&
		model.cost.output === 0 &&
		(model.id.endsWith(":free") || model.name.toLowerCase().includes("free")) &&
		isForCoding(model.id)
	);
}
