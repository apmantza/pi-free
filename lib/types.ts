/**
 * Shared types for pi-free-providers.
 * Interfaces duplicated across providers consolidated here.
 */

import type { AnyModel, Api, Model } from "@earendil-works/pi-ai/compat";

// =============================================================================
// Pi 1.x model-config union
// =============================================================================

/**
 * One chat model of a provider's catalog. The same fields as the chat member
 * of Pi's `ProviderModelConfig`, from pi-ai's types alone, so that catalogs
 * stay usable outside Pi (`tests/host-neutral.test.ts`).
 */
export interface ChatModelConfig {
	type?: "chat";
	id: string;
	name: string;
	api?: Api;
	baseUrl?: string;
	reasoning: boolean;
	input: ("text" | "image")[];
	cost: Model<Api>["cost"];
	contextWindow: number;
	maxTokens: number;
	headers?: Record<string, string>;
	thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
	promptCache?: Model<Api>["promptCache"];
	samplingParams?: Model<Api>["samplingParams"];
	samplingParamsByThinkingLevel?: Model<Api>["samplingParamsByThinkingLevel"];
	compat?: Model<Api>["compat"];
}

/**
 * Pi 1.x split ProviderModelConfig into a chat/image/classifier union.
 * pi-free manages chat models; use this guard wherever a catalog entry's
 * chat-only fields (reasoning, contextWindow, maxTokens, compat,
 * thinkingLevelMap) are read. Chat entries carry `type: "chat"` or omit
 * `type` entirely, so untagged entries count as chat.
 */
export function isChatModelConfig(model: {
	type?: string;
}): model is ChatModelConfig {
	return model.type === undefined || model.type === "chat";
}

/**
 * Chat narrow for pi-ai runtime models (AnyModel union). Mirrors pi-ai's
 * own isModelType(model, "chat") without a static value import: eager
 * pi-ai/compat value imports cost ~1s of startup (#423), and this is one
 * line (untagged models are chat, per pi-ai's documented default).
 */
export function isChatModel(model: AnyModel): boolean {
	return (model.type ?? "chat") === "chat";
}

// =============================================================================
// Provider model configuration (matches Pi's ProviderModelConfig)
// =============================================================================

export interface CostConfig {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

export interface ModelIdentity {
	id: string;
	name?: string | undefined;
	family?: string | undefined;
	provider?: string | undefined;
}

export type ModelMatchHints = Partial<ModelIdentity>;

/**
 * Which limits the provider's API declared, stamped by `catalogLimits`
 * (`lib/model-map.ts`). models.dev fills the others, never these.
 */
export interface DeclaredLimits {
	_declaredLimits?: { contextWindow: boolean; maxTokens: boolean };
}

export interface ModelsDevEnrichedMetadata {
	modelsDev?: ModelMatchHints;
}

export interface ProviderModelConfig {
	id: string;
	name: string;
	reasoning: boolean;
	input: ("text" | "image")[];
	cost: CostConfig;
	contextWindow: number;
	maxTokens: number;
}

// =============================================================================
// models.dev schema types
// =============================================================================

interface ModelsDevCost {
	input: number;
	output: number;
	cache_read?: number;
	cache_write?: number;
}

interface ModelsDevReasoningOption {
	type: "effort" | "toggle" | "budget_tokens";
	values?: string[];
	min?: number;
	max?: number;
}

interface ModelsDevLimit {
	context: number;
	output: number;
}

interface ModelsDevModalities {
	input?: string[];
	output?: string[];
}

export interface ModelsDevModel extends ModelIdentity {
	name: string;
	reasoning: boolean;
	reasoning_options?: ModelsDevReasoningOption[];
	cost?: ModelsDevCost;
	limit: ModelsDevLimit;
	modalities?: ModelsDevModalities;
}

export interface ModelsDevProvider {
	id: string;
	api: string;
	models: Record<string, ModelsDevModel>;
}
