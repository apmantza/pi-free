/**
 * Pi's build-time models.dev snapshot as a metadata fallback.
 *
 * Apart from `lib/model-metadata.ts` because it loads pi-ai at runtime
 * (`lib/pi-ai-loader.ts`): the Pi Roam plugin bundles the models.dev
 * enrichment, and its build refuses `import()` and `import.meta`.
 */

import { loadPiAiEntry } from "./pi-ai-loader.ts";
import {
	isChatModelConfig,
	type ChatModelConfig,
	type CostConfig,
} from "./types.ts";

type NativeCatalogModel = Pick<
	ChatModelConfig,
	"id" | "api" | "baseUrl" | "compat" | "contextWindow" | "maxTokens" | "cost"
>;

type PiAiProvidersAll = typeof import("@earendil-works/pi-ai/providers/all");

let builtinModelsModulePromise: Promise<PiAiProvidersAll> | undefined;

/**
 * Single-flight cached dynamic import of Pi's build-time native catalog.
 * The module is heavy and only needed on the models.dev enrichment fallback
 * paths, so it must never be imported eagerly at startup.
 */
function loadBuiltinModelsModule(): Promise<PiAiProvidersAll> {
	if (!builtinModelsModulePromise) {
		builtinModelsModulePromise = loadPiAiEntry<PiAiProvidersAll>(
			"providers/all",
		).catch((error) => {
			// Do not cache failures: a transient load error must not break
			// every later fallback lookup.
			builtinModelsModulePromise = undefined;
			throw error;
		});
	}
	return builtinModelsModulePromise;
}

function getNativeCatalogModels(
	providerId: string,
): Promise<NativeCatalogModel[]> {
	return loadBuiltinModelsModule()
		.then(({ getBuiltinModels }) => {
			return getBuiltinModels(
				providerId as Parameters<typeof getBuiltinModels>[0],
			) as NativeCatalogModel[];
		})
		.catch(() => []);
}

function hasZeroTokenCost(cost: CostConfig): boolean {
	return (
		cost.input === 0 &&
		cost.output === 0 &&
		cost.cacheRead === 0 &&
		cost.cacheWrite === 0
	);
}

/**
 * Mark dynamic models whose IDs are known to be free in Pi's native catalog.
 * Some OpenCode endpoints omit pricing, but `big-pickle` is free without a
 * `-free` suffix. Preserve that authoritative native signal for dynamic
 * discovery while leaving unknown models on the normal name-based path.
 */
export async function applyNativeFreeMetadata<T extends ChatModelConfig>(
	models: T[],
	providerId: string,
): Promise<Array<T & { _freeKnown?: boolean; _isFree?: boolean }>> {
	const nativeById = new Map(
		(await getNativeCatalogModels(providerId)).map((model) => [
			model.id,
			model,
		]),
	);

	return models.map((model) => {
		const native = nativeById.get(model.id);
		if (!native || !hasZeroTokenCost(native.cost)) return model;
		return { ...model, _freeKnown: true, _isFree: true };
	});
}

/**
 * Preserve Pi's per-model protocol metadata when a dynamic endpoint only
 * returns model IDs. This prevents a live catalog refresh from flattening
 * Anthropic, Responses, and Google models into one OpenAI-compatible route.
 */
export async function applyNativeProtocolMetadata<T extends ChatModelConfig>(
	models: T[],
	providerId: string,
): Promise<T[]> {
	const nativeById = new Map(
		(await getNativeCatalogModels(providerId)).map((model) => [
			model.id,
			model,
		]),
	);

	return models.map((model) => {
		const native = nativeById.get(model.id);
		if (!native || !isChatModelConfig(model)) return model;

		const compat =
			native.compat || model.compat
				? { ...native.compat, ...model.compat }
				: undefined;
		return {
			...model,
			...(native.api ? { api: native.api } : {}),
			...(native.baseUrl ? { baseUrl: native.baseUrl } : {}),
			...(compat ? { compat } : {}),
		};
	});
}
