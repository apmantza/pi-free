import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { applyHidden, getOllamaApiKey } from "../../config.ts";
import { PROVIDER_OLLAMA } from "../../constants.ts";
import {
	createNativeOpenAIProvider,
	type NativeOpenAIProviderHandle,
	registerNativeProvider,
	registerNativeProviderRefresh,
	registerNativeProviderToggle,
} from "../../lib/native-provider.ts";
import { areAllModelsFresh } from "../../lib/probe-cache.ts";
import {
	loadProviderCache,
	saveProviderCacheGuarded,
} from "../../lib/provider-cache.ts";
import {
	notifyProbeSummary,
	type ProbeSummary,
} from "../../lib/provider-probe.ts";
import { registerWithGlobalToggle } from "../../lib/registry.ts";
import {
	trackDetachedSessionStart,
	wrapSessionStartHandler,
} from "../../lib/session-start-metrics.ts";
import { type ChatModelConfig, isChatModelConfig } from "../../lib/types.ts";
import { ollamaAuth } from "./ollama-auth.ts";
import { ollamaDefinition } from "./ollama-models.ts";
import {
	fetchUsage,
	formatUsage,
	formatUsageStatusColored,
} from "./ollama-usage.ts";

export interface OllamaProviderDeps {
	fallbackModels: ChatModelConfig[];
	fetchModels: (
		apiKey: string,
		cachedModels?: ChatModelConfig[],
		signal?: AbortSignal,
	) => Promise<ChatModelConfig[]>;
	probeModels: (
		apiKey: string,
		models: ChatModelConfig[],
		applyModels: (models: ChatModelConfig[]) => void,
		options?: { useCache?: boolean; onHidden?: () => void },
	) => Promise<ProbeSummary>;
}

export function createOllamaProvider(
	deps: OllamaProviderDeps,
	initialModels: ChatModelConfig[] = deps.fallbackModels,
): NativeOpenAIProviderHandle {
	return createNativeOpenAIProvider({
		...ollamaDefinition,
		initialModels,
		auth: ollamaAuth,
		getApiKey: getOllamaApiKey,
		fetchModels: async (apiKey, signal) => {
			const fresh = await deps.fetchModels(
				apiKey,
				loadProviderCache(PROVIDER_OLLAMA),
				signal,
			);
			// An empty fetch must not overwrite the capability cache; the shared
			// refresh keeps the previous catalog.
			if (fresh.length > 0) {
				await saveProviderCacheGuarded(PROVIDER_OLLAMA, fresh);
			}
			return fresh;
		},
	});
}

export function registerOllamaProvider(
	pi: ExtensionAPI,
	deps: OllamaProviderDeps,
): void {
	const cachedModels = loadProviderCache(PROVIDER_OLLAMA);
	const { provider, stored, ingest } = createOllamaProvider(
		deps,
		cachedModels?.length ? cachedModels : undefined,
	);
	registerNativeProvider(pi, provider);

	const reRegister = () => {
		registerNativeProvider(pi, provider);
	};
	const applyModelList = (models: ChatModelConfig[]) => {
		ingest(models);
		registerNativeProvider(pi, provider);
	};
	const currentModels = () =>
		applyHidden(stored.all, PROVIDER_OLLAMA).filter(isChatModelConfig);

	registerWithGlobalToggle(
		PROVIDER_OLLAMA,
		stored,
		reRegister,
		Boolean(getOllamaApiKey()),
		{ native: true, invalidate: reRegister },
	);
	registerNativeProviderToggle(pi, {
		providerId: PROVIDER_OLLAMA,
		stored,
		reRegister,
	});

	// =========================================================================
	// Usage integration (undocumented /api/usage endpoint)
	// =========================================================================

	const USAGE_STATUS_KEY = "ollama-usage";
	const USAGE_REFRESH_MS = 5 * 60_000;
	let usageTimer: ReturnType<typeof setInterval> | null = null;
	let lastUsageRefreshAt = 0;

	async function refreshUsageStatus(ctx: {
		ui: ExtensionCommandContext["ui"];
	}): Promise<void> {
		const apiKey = getOllamaApiKey();
		if (!apiKey) return;
		try {
			const data = await fetchUsage(apiKey);
			lastUsageRefreshAt = Date.now();
			const formatted = formatUsageStatusColored(ctx.ui.theme, data);
			ctx.ui.setStatus(USAGE_STATUS_KEY, formatted);
		} catch {
			// Silent: the endpoint is undocumented and may change; failed fetches
			// must not degrade the user experience.
		}
	}

	pi.registerCommand("ollama-cloud-usage", {
		description: "Show Ollama Cloud session and weekly usage limits",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			const apiKey = getOllamaApiKey();
			if (!apiKey) {
				ctx.ui.notify("OLLAMA_API_KEY not set", "error");
				return;
			}
			try {
				const data = await fetchUsage(apiKey);
				ctx.ui.notify(formatUsage(data), "info");
			} catch (error) {
				ctx.ui.notify(
					`Usage fetch failed: ${error instanceof Error ? error.message : String(error)}`,
					"error",
				);
			}
		},
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (ctx.model?.provider !== PROVIDER_OLLAMA) return;
		if (Date.now() - lastUsageRefreshAt < USAGE_REFRESH_MS) return;
		await refreshUsageStatus(ctx);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (usageTimer) {
			clearInterval(usageTimer);
			usageTimer = null;
		}
		ctx.ui.setStatus(USAGE_STATUS_KEY, "");
	});

	pi.registerCommand("ollama-cloud-refresh", {
		description:
			"Re-fetch Ollama Cloud models from the API and update the provider live",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			const apiKey = getOllamaApiKey();
			if (!apiKey) {
				ctx.ui.notify("OLLAMA_API_KEY not set", "error");
				return;
			}
			ctx.ui.notify("Refreshing Ollama Cloud models…", "info");
			try {
				const fresh = await deps.fetchModels(
					apiKey,
					loadProviderCache(PROVIDER_OLLAMA),
				);
				// Never persist (or apply) a degenerate fetch: a transient
				// shrink or empty response keeps the previous cache AND the
				// live list (#607).
				if (!(await saveProviderCacheGuarded(PROVIDER_OLLAMA, fresh))) {
					ctx.ui.notify(
						`Ollama Cloud refresh returned ${fresh.length} models; keeping the cached list.`,
						"warning",
					);
					return;
				}
				applyModelList(fresh);
				ctx.ui.notify(
					`Registered ${currentModels().length} Ollama Cloud models (refresh complete)`,
					"info",
				);
			} catch (error) {
				ctx.ui.notify(
					`Refresh failed: ${error instanceof Error ? error.message : String(error)}`,
					"error",
				);
			}
		},
	});

	pi.registerCommand("probe-ollama", {
		description: "Test all Ollama Cloud models for 403 'access denied' errors",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			const apiKey = getOllamaApiKey();
			if (!apiKey) {
				ctx.ui.notify("OLLAMA_API_KEY not set", "error");
				return;
			}

			const modelsToTest = currentModels();
			ctx.ui.notify(`Probing ${modelsToTest.length} Ollama models…`, "info");
			const summary = await deps.probeModels(
				apiKey,
				modelsToTest,
				applyModelList,
				{ onHidden: reRegister },
			);

			notifyProbeSummary(ctx, "Ollama", summary);
		},
	});

	const runProbeInBackground = (
		models: ChatModelConfig[],
	): Promise<ProbeSummary> | undefined => {
		if (
			areAllModelsFresh(
				PROVIDER_OLLAMA,
				models.map((model) => model.id),
			)
		) {
			return;
		}
		const apiKey = getOllamaApiKey();
		if (!apiKey) return;
		return deps.probeModels(apiKey, models, applyModelList, {
			useCache: true,
			onHidden: reRegister,
		});
	};

	// Pi owns the native model refresh; this handler preserves Ollama's
	// background accessibility probe without reintroducing a second catalog fetch.
	pi.on(
		"session_start",
		wrapSessionStartHandler("ollama-cloud", () => {
			const task = runProbeInBackground(currentModels());
			if (task) {
				trackDetachedSessionStart("ollama-cloud-probe", task);
			}
		}),
	);
	registerNativeProviderRefresh(pi, PROVIDER_OLLAMA);
}
