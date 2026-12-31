/**
 * Global Provider Registry for pi-free.
 *
 * Decoupled from index.ts so providers can import toggle logic
 * without creating a circular dependency.
 */

import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { getFreeOnly, getModelViewOverride } from "../config.ts";
import { createLogger } from "./logger.ts";

// The verdict itself is host-neutral and lives in free-models.ts, so the Pi
// Roam plugin can use it without this module's Pi config state.
export { isFreeModel } from "./free-models.ts";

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
