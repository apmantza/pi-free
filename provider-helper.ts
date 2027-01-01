/**
 * Shared provider helpers for pi-free.
 * Native providers use lib/native-provider.ts; this module keeps the shared
 * model-store types and score name enhancement.
 */

import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import type { ModelsDevEnrichedMetadata } from "./lib/types.ts";
import { enhanceModelNameWithIntelligenceIndex } from "./provider-failover/benchmark-lookup.ts";

interface ContextWithOAuthStatus {
	model?: unknown;
	modelRegistry?: {
		isUsingOAuth?: (model: unknown) => boolean;
	};
}

/**
 * Check OAuth status through Pi's ModelRegistry compatibility facade.
 * Newer Pi versions no longer expose authStorage on the context.
 */
export function isCurrentModelOAuth(ctx: unknown): boolean {
	if (!ctx || typeof ctx !== "object") return false;
	const context = ctx as ContextWithOAuthStatus;
	return Boolean(
		context.model && context.modelRegistry?.isUsingOAuth?.(context.model),
	);
}

// =============================================================================
// Types
// =============================================================================

export interface StoredModels {
	free: ProviderModelConfig[];
	all: ProviderModelConfig[];
	/**
	 * True only once a network generation has published the complete
	 * catalog into this object this process. A session restore loads the
	 * persisted (possibly free-view-only) subset into BOTH slots, so
	 * absent/false means stored.all may be a subset, never the catalog.
	 * Consumers (e.g. the free/all toggle notify) must not present
	 * subset counts as catalog totals while this is not true.
	 */
	complete?: boolean;
}

// =============================================================================
// Provider Registration Helpers
// =============================================================================

/**
 * Enhance all model names with Intelligence Index scores
 * Use this for direct provider registration (not through setupProvider)
 */
export function enhanceWithScores<
	T extends { id: string; name: string } & ModelsDevEnrichedMetadata,
>(models: T[], providerId?: string): T[] {
	return models.map((m) => ({
		...m,
		name: enhanceModelNameWithIntelligenceIndex(
			m.name,
			m.id,
			providerId,
			m.modelsDev,
		),
	}));
}
