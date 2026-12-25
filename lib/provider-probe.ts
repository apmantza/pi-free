/**
 * Generic Provider Probe Helper
 *
 * Provides a reusable auto-probe factory for providers whose free model
 * availability may change over time (expired promotions, rate limits,
 * server spin-down).
 *
 * Usage:
 *   const probe = createProviderProbe({
 *     providerId: "deepinfra",
 *     probeModel: async (apiKey, modelId) => { ... return "ok"|"broken"|"unknown"; },
 *   });
 *   const summary = await probe.run(apiKey, models);
 *   notifyProbeSummary(ctx, "DeepInfra", summary);
 *
 * The helper handles:
 *   - Batching probe requests (default batchSize=5)
 *   - Probe-cache integration (skip recently-probed models, persist results)
 *   - Auto-hiding broken models in config (provider-scoped)
 *   - Re-registration after hiding
 */
// @ts-nocheck


import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { applyHidden, hideModels } from "../config.ts";
import { createLogger } from "./logger.ts";
import { NOT_SAVED } from "./save-or-notify.ts";
import {
	isStaleContextError,
	type NotifyCtxLike,
	safeNotify,
} from "./stale-ctx.ts";
import { fetchWithTimeout } from "./util.ts";
import {
	areAllModelsFresh,
	getModelsDueForProbe,
	recordModelProbeResults,
	type ModelProbeResult,
} from "./probe-cache.ts";

const _logger = createLogger("provider-probe");

// =============================================================================
// Types
// =============================================================================

type ProbeModelFn = (
	apiKey: string,
	modelId: string,
) => Promise<"ok" | "broken" | "unknown">;

export interface ProviderProbeOptions {
	/** Provider identifier (used for probe-cache key and config hiding). */
	providerId: string;
	/** Provider-specific probe function. */
	probeModel: ProbeModelFn;
	/** Max concurrent probes per batch (default: 5). */
	batchSize?: number;
}

/** What one probe run established. Every probed model is in one count. */
export interface ProbeSummary {
	accessible: number;
	/** Models proven gone. */
	broken: string[];
	/** Models the probe could not judge (5xx, timeout, network): never hidden. */
	inconclusive: number;
	/** The part of `broken` that could not be saved as hidden. */
	notHidden: string[];
}

export interface ProviderProbe {
	/**
	 * Run the probe against the given models.
	 *
	 * @param apiKey - The provider's API key
	 * @param models - Models to test (typically free models)
	 * @param options.useCache - When true, skip models with fresh probe-cache entries
	 * @param options.onHidden - Called once the broken models are saved as hidden
	 */
	run: (
		apiKey: string,
		models: ProviderModelConfig[],
		options?: {
			useCache?: boolean;
			onHidden?: (() => void) | undefined;
		},
	) => Promise<ProbeSummary>;

	/**
	 * Convenience: wire lazy async auto-probe into session_start.
	 * Returns a handler whose promise represents the probe; callers that must
	 * keep session_start non-blocking should pass it through the detached
	 * session-start metrics wrapper.
	 */
	autoProbeHandler: (
		apiKey: string,
		models: ProviderModelConfig[],
		onHidden?: () => void,
	) => () => void | Promise<void>;
}

// =============================================================================
// Factory
// =============================================================================

/** Build the standard one-token probe used by OpenAI-compatible gateways. */
export function createOpenAIAvailabilityProbe(
	providerId: string,
	baseUrl: string,
): ProviderProbe {
	return createProviderProbe({
		providerId,
		probeModel: async (apiKey, modelId) => {
			try {
				const response = await fetchWithTimeout(
					`${baseUrl}/chat/completions`,
					{
						method: "POST",
						headers: {
							Authorization: `Bearer ${apiKey}`,
							"Content-Type": "application/json",
							"User-Agent": "pi-free-providers",
						},
						body: JSON.stringify({
							model: modelId,
							messages: [{ role: "user", content: "hi" }],
							max_tokens: 1,
						}),
					},
					10_000,
				);
				// 5xx is the gateway failing, not proof the model is gone: a
				// "broken" verdict here hides the model until the user unhides it.
				if (response.status >= 500) return "unknown";
				return response.status === 404 ? "broken" : "ok";
			} catch {
				return "unknown";
			}
		},
	});
}

export function createProviderProbe(
	options: ProviderProbeOptions,
): ProviderProbe {
	const { providerId, probeModel, batchSize = 5 } = options;

	const run: ProviderProbe["run"] = async (
		apiKey,
		models,
		opts = {},
	): Promise<ProbeSummary> => {
		const { useCache = false, onHidden } = opts;

		// Determine which models need probing
		const modelIdsToProbe = useCache
			? new Set(
					getModelsDueForProbe(
						providerId,
						models.map((m) => m.id),
					),
				)
			: undefined;
		const probeCandidates = modelIdsToProbe
			? models.filter((m) => modelIdsToProbe.has(m.id))
			: models;

		if (probeCandidates.length === 0) {
			_logger.info(`[probe] ${providerId}: probe cache is fresh`);
			return { accessible: 0, broken: [], inconclusive: 0, notHidden: [] };
		}

		_logger.info(
			`[probe] ${providerId}: probing ${probeCandidates.length} models (batch ${batchSize})`,
		);

		// Batch probes
		const broken: string[] = [];
		const cacheableResults: ModelProbeResult[] = [];

		for (let i = 0; i < probeCandidates.length; i += batchSize) {
			const batch = probeCandidates.slice(i, i + batchSize);
			const results = await Promise.all(
				batch.map(async (m) => {
					const status = await probeModel(apiKey, m.id);
					return { id: m.id, status };
				}),
			);
			for (const r of results) {
				if (r.status === "broken") broken.push(r.id);
				if (r.status !== "unknown") {
					cacheableResults.push({ modelId: r.id, status: r.status });
				}
			}
		}

		// The cache only saves later probes; losing it must not lose the verdicts.
		try {
			await recordModelProbeResults(providerId, cacheableResults);
		} catch (error) {
			_logger.warn(`[probe] ${providerId}: results not cached`, {
				error: error instanceof Error ? error.message : String(error),
			});
		}

		let notHidden: string[] = [];
		if (broken.length > 0) {
			try {
				await hideModels(providerId, broken);
			} catch (error) {
				// Models hidden before this run are still hidden.
				notHidden = applyHidden(
					broken.map((id) => ({ id })),
					providerId,
				).map((model) => model.id);
				_logger.error(`[probe] ${providerId}: broken models not hidden`, {
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}

		if (broken.length > 0 && notHidden.length === 0) {
			try {
				onHidden?.();
			} catch (error) {
				// The session was replaced mid-probe: the hide is saved, and the
				// new session reads it. Not a failed probe.
				if (!isStaleContextError(error)) throw error;
				_logger.info(`[probe] ${providerId}: session ended before re-register`);
			}
		}

		const summary: ProbeSummary = {
			accessible: cacheableResults.length - broken.length,
			broken,
			inconclusive: probeCandidates.length - cacheableResults.length,
			notHidden,
		};
		_logger.info(`[probe] ${providerId}: finished`, { ...summary });
		return summary;
	};

	const autoProbeHandler: ProviderProbe["autoProbeHandler"] = (
		apiKey,
		models,
		onHidden,
	) => {
		let done = false;
		return () => {
			if (done) return;
			done = true;

			// Skip scheduling entirely if every model was probed recently.
			// Without this check the handler fires on every session_start and
			// only then discovers the cache is fresh inside run().
			if (
				areAllModelsFresh(
					providerId,
					models.map((m) => m.id),
				)
			) {
				_logger.info(`[probe] ${providerId}: auto-probe cache is fresh`);
				return;
			}

			_logger.info(`[probe] Starting lazy auto-probe for ${providerId}...`);
			return run(apiKey, models, { useCache: true, onHidden })
				.then(() => undefined)
				.catch((err) => {
					_logger.warn(`[probe] ${providerId}: auto-probe failed`, {
						error: err instanceof Error ? err.message : String(err),
					});
					throw err;
				});
		};
	};

	return { run, autoProbeHandler };
}

/** Tell the user what a `/probe-<provider>` run established. */
export function notifyProbeSummary(
	ctx: NotifyCtxLike,
	label: string,
	summary: ProbeSummary,
): void {
	const { accessible, broken, inconclusive, notHidden } = summary;
	const hidden = broken.filter((id) => !notHidden.includes(id));
	if (accessible > 0 && broken.length === 0 && inconclusive === 0) {
		safeNotify(ctx, `All ${label} models are accessible ✅`, "info");
		return;
	}
	const lines = [
		`${label} probe: ${accessible} accessible, ${hidden.length} hidden, ${inconclusive} inconclusive`,
	];
	if (hidden.length > 0) lines.push("Hidden:", ...hidden);
	if (notHidden.length > 0) {
		lines.push(`Not hidden: ${NOT_SAVED}:`, ...notHidden);
	}
	if (inconclusive > 0) {
		lines.push(
			"Inconclusive models were left unchanged: the server did not give a usable answer.",
		);
	}
	safeNotify(ctx, lines.join("\n"), notHidden.length > 0 ? "error" : "warning");
}
