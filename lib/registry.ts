/**
 * Global Provider Registry for pi-free.
 *
 * Decoupled from index.ts so providers can import toggle logic
 * without creating a circular dependency.
 */

import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { getFreeOnly, getModelViewOverride } from "../config.ts";
import { createLogger } from "./logger.ts";

const _logger = createLogger("pi-free");

// =============================================================================
// Types
// =============================================================================

interface ProviderEntry {
	id: string;
	stored: { free: ProviderModelConfig[]; all: ProviderModelConfig[] };
	reRegister: (models: ProviderModelConfig[]) => void;
	hasKey: boolean;
	/** Native providers keep the complete catalog and filter it in Pi. */
	native?: boolean | undefined;
	/** Re-register the native provider without rebuilding a model array. */
	invalidate?: (() => void) | undefined;
}

// =============================================================================
// State
// =============================================================================

const providerRegistry = new Map<string, ProviderEntry>();
let globalFreeOnly = getFreeOnly();

// =============================================================================
// Free-model detection
// =============================================================================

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
function detectPricingExposed(allModels: ProviderModelConfig[]): boolean {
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
const pricingExposedCache = new WeakMap<ProviderModelConfig[], boolean>();

function isPricingExposedCached(allModels: ProviderModelConfig[]): boolean {
	const cached = pricingExposedCache.get(allModels);
	if (cached !== undefined) return cached;
	const verdict = detectPricingExposed(allModels);
	pricingExposedCache.set(allModels, verdict);
	return verdict;
}

/**
 * Check if a model is free using adaptive Route A/B logic.
 *
 * **Automatic Detection:**
 * The function detects whether the provider exposes pricing by checking if
 * ALL models have cost === 0. If so, it assumes no pricing is exposed and
 * falls back to name-based detection.
 *
 * **Route A (Pricing-Exposed Providers):** Uses ONLY cost-based detection.
 *   - Detected when SOME models have cost > 0
 *   - Free = cost.input === 0 && cost.output === 0
 *   - No fallback to name-based detection
 *
 * **Route B (Non-Pricing-Exposed Providers):** Uses ONLY name-based detection.
 *   - Detected when ALL models have cost === 0 (or no models)
 *   - Free = model name contains "free" (case-insensitive)
 *   - No cost-based detection (avoids marking freemium as free)
 *
 * This automatic detection handles providers without hardcoding - if a provider
 * shows all models as zero cost, we assume pricing isn't exposed and check
 * model names instead.
 *
 * @param model - The model config to check
 * @param allModels - Optional: all models from the same provider for detection
 * @returns true if the model is definitively free per the provider's API
 */
export function isFreeModel(
	model: ProviderModelConfig & {
		// Explicit undefined is tolerated (and pinned by tests): absent
		// and undefined behave identically in the Route A/B checks below.
		provider?: string | undefined;
		_pricingKnown?: boolean | undefined;
		_freeKnown?: boolean | undefined;
		_isFree?: boolean | undefined;
	},
	allModels?: ProviderModelConfig[],
): boolean {
	return isFreeModelInternal(model, allModels);
}

// Internal implementation to work around TypeScript filter callback issues
function isFreeModelInternal(
	model: ProviderModelConfig & {
		provider?: string | undefined;
		_pricingKnown?: boolean | undefined;
		_freeKnown?: boolean | undefined;
		_isFree?: boolean | undefined;
	},
	allModels: ProviderModelConfig[] | undefined,
): boolean {
	// Some gateways expose an authoritative free/paid flag. Prefer it over
	// pricing because a few non-chat or preview models can report zero token
	// prices while still not being offered as free chat models.
	if (model._freeKnown === true) {
		return model._isFree === true;
	}

	// Determine if pricing is exposed. Every model in a catalog-filter pass
	// shares the same `allModels` array reference, and the scan below is
	// O(n) per call — so memoize the verdict per array identity (WeakMap:
	// no retention after the catalog is replaced). Repeated calls with the
	// same array (the common filter path) skip the rescan; behavior is
	// identical, only the redundant O(n) scans disappear.
	let pricingExposed: boolean;

	if (allModels && allModels.length > 0) {
		// Dynamic detection: check if ALL models have cost === 0
		// If all costs are 0, assume pricing is NOT actually exposed
		pricingExposed = isPricingExposedCached(allModels);
	} else {
		// No allModels provided - default to cost-based detection
		// This maintains backward compatibility
		pricingExposed = true;
	}

	// Route A: Pricing-exposed providers
	// Model is free if EITHER cost is zero OR name contains "free".
	// BUT: when _pricingKnown is explicitly false (API returned no pricing data),
	// cost values are untrustworthy defaults — fall back to name-only detection.
	if (pricingExposed) {
		const isZeroCost =
			(model.cost?.input ?? 0) === 0 && (model.cost?.output ?? 0) === 0;
		const hasFreeInName = model.name.toLowerCase().includes("free");

		// Pricing missing for this specific model — only trust name-based signal
		if (model._pricingKnown === false) {
			return hasFreeInName;
		}

		return isZeroCost || hasFreeInName;
	}

	// Route B: Non-pricing-exposed providers - use ONLY name-based detection
	// This handles providers where all costs are defaulted to 0
	return model.name.toLowerCase().includes("free");
}

// =============================================================================
// Registration
// =============================================================================

/** Register a provider with the global free/paid toggle system */
export function registerWithGlobalToggle(
	providerId: string,
	stored: { free: ProviderModelConfig[]; all: ProviderModelConfig[] },
	reRegister: (models: ProviderModelConfig[]) => void,
	hasKey: boolean = false,
	options: { native?: boolean; invalidate?: () => void } = {},
): void {
	providerRegistry.set(providerId, {
		id: providerId,
		stored,
		reRegister,
		hasKey,
		native: options.native,
		invalidate: options.invalidate,
	});
	_logger.info(
		`[pi-free] Registered ${providerId} with global toggle (${stored.free.length} free, ${stored.all.length} total)`,
	);
}

/** Get current global free-only state */
export function getGlobalFreeOnly(): boolean {
	return globalFreeOnly;
}

/**
 * Effective catalog view for a provider — the single rule behind every
 * filter decision (global filter, native filtering, built-in capture):
 * an explicit per-provider choice wins, otherwise the global default
 * applies. No force flags, no preservation branches.
 */
export type ModelView = "free" | "all";

export function resolveModelView(providerId: string): ModelView {
	return (
		getModelViewOverride(providerId) ?? (getGlobalFreeOnly() ? "free" : "all")
	);
}

/** Access the raw registry (used by /free-providers command) */
export function getProviderRegistry(): ReadonlyMap<string, ProviderEntry> {
	return providerRegistry;
}

// =============================================================================
// Global filter application
// =============================================================================

function showAllForProvider(providerId: string, entry: ProviderEntry): void {
	const allModels =
		entry.stored.all.length > 0 ? entry.stored.all : entry.stored.free;
	if (allModels.length > 0) {
		entry.reRegister(allModels);
		_logger.info(
			`[pi-free] ${providerId}: showing all ${allModels.length} models`,
		);
	}
}

/** Bring what the host lists for one provider in line with its view. */
export function applyFilterToProvider(
	providerId: string,
	entry: ProviderEntry,
): void {
	const view = resolveModelView(providerId);
	if (entry.native) {
		// Native providers expose their complete catalog through getModels().
		// Re-register the same object only to invalidate Pi's availability
		// snapshot; the provider's filterModels callback selects the view.
		if (entry.invalidate) {
			entry.invalidate();
		} else {
			entry.reRegister(
				view === "free"
					? entry.stored.free
					: entry.stored.all.length > 0
						? entry.stored.all
						: entry.stored.free,
			);
		}
		_logger.info(
			`[pi-free] ${providerId}: invalidated native model filter (${view})`,
		);
		return;
	}

	if (view === "free") {
		// Strict: register the free list even when it is empty (the provider
		// then hides from the picker) — retaining the previous registration
		// would leak the paid catalog it was meant to hide. An empty free
		// list under free-only is routine for paid-only catalogs, not a
		// warning.
		entry.reRegister(entry.stored.free);
		_logger.info(
			`[pi-free] ${providerId}: filtered to ${entry.stored.free.length} free models`,
		);
	} else {
		showAllForProvider(providerId, entry);
	}
}

/**
 * Set this process's global view and re-apply it to every provider. Never
 * writes config: the in-memory flag may come from PI_FREE_ONLY or predate
 * another process's toggle. Only /toggle-free persists it (saveGlobalFreeOnly).
 */
export function applyGlobalFilter(freeOnly: boolean): void {
	globalFreeOnly = freeOnly;

	for (const [providerId, entry] of providerRegistry) {
		try {
			applyFilterToProvider(providerId, entry);
		} catch (err) {
			_logger.error(
				`[pi-free] Failed to apply filter to ${providerId}`,
				err instanceof Error ? { error: err.message } : { error: String(err) },
			);
		}
	}
}
