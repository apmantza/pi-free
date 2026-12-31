/**
 * `opencode-free` requests on Pi: `opencode-free/opencode-stream.ts` over the
 * pi-ai copy this process can load, and Pi's compat registry.
 */

import { existsSync, lstatSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type {
	Api,
	Context,
	Model,
	TranscriptContext,
} from "@earendil-works/pi-ai/compat";
import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import { PROVIDER_OPENCODE_FREE } from "../constants.ts";
import { openCodeRelayRoute } from "../lib/opencode-relay.ts";
import { loadPiAiEntry } from "../lib/pi-ai-loader.ts";
import { OPENCODE_DYNAMIC_API } from "./opencode-free/opencode-free-models.ts";
import {
	createOpenCodeStream,
	type OpenCodeProtocol,
	type OpenCodeSessionTracker,
	type OpenCodeStreamSimple,
} from "./opencode-free/opencode-stream.ts";

const piAiSubpathCache = new Map<string, Promise<unknown>>();

function importPiAiSubpath<T>(subpath: string): Promise<T> {
	const specifier = `@earendil-works/pi-ai/${subpath}`;
	const cached = piAiSubpathCache.get(specifier) as Promise<T> | undefined;
	if (cached) return cached;

	const promise = importPiAiSubpathUncached<T>(specifier);
	piAiSubpathCache.set(specifier, promise);
	return promise;
}

async function importPiAiSubpathUncached<T>(specifier: string): Promise<T> {
	try {
		return (await import(specifier)) as T;
	} catch (directError) {
		const rootFallback = await importPiAiRootFallback<T>(specifier);
		if (rootFallback) return rootFallback;

		const resolved = resolvePiAiSubpathFromPackage(specifier);
		if (!resolved) {
			// Last resort for Bun-compiled pi binaries: no bare specifier
			// resolves from external files there, so reach the vendored
			// bundle's API factories through the shared loader (#502).
			const vendored = await importPiAiVendoredApiStreams<T>(specifier);
			if (vendored) return vendored;
			throw directError;
		}
		try {
			return (await import(pathToFileURL(resolved).href)) as T;
		} catch {
			throw directError;
		}
	}
}

/**
 * Maps the api subpaths this module imports to the API-factory export names
 * shared by pi-ai's real `compat` entry and pi-free's vendored bundle.
 */
const VENDORED_API_FACTORIES: Record<string, string> = {
	"api/anthropic-messages": "anthropicMessagesApi",
	"api/google-generative-ai": "googleGenerativeAIApi",
	"api/openai-completions": "openAICompletionsApi",
	"api/openai-responses": "openAIResponsesApi",
};

/**
 * Builds a streamSimple-carrying module from the loader's compat entry when no
 * importable pi-ai copy exists on disk. Works uniformly for the real compat
 * module and the vendored bundle; the factories are pi-ai's lazy wrappers, so
 * calling them does not load the provider implementation until first use.
 */
async function importPiAiVendoredApiStreams<T>(
	specifier: string,
): Promise<T | undefined> {
	const subpath = specifier.replace("@earendil-works/pi-ai/", "");
	const factoryName = VENDORED_API_FACTORIES[subpath];
	if (!factoryName) return undefined;
	try {
		const compat = await loadPiAiEntry<Record<string, unknown>>("compat");
		const factory = compat[factoryName];
		if (typeof factory !== "function") return undefined;
		const streams = (factory as () => unknown)();
		return streams as T;
	} catch {
		return undefined;
	}
}

async function importPiAiRootFallback<T>(
	specifier: string,
): Promise<T | undefined> {
	const subpath = specifier.replace("@earendil-works/pi-ai/", "");
	const requiredExport: Record<string, string> = {
		"api/anthropic-messages": "streamSimpleAnthropic",
		"api/google-generative-ai": "streamSimpleGoogle",
		"api/openai-completions": "streamSimpleOpenAICompletions",
		"api/openai-responses": "streamSimpleOpenAIResponses",
		// Keep compatibility with pre-0.80 Pi AI packages.
		anthropic: "streamSimpleAnthropic",
		google: "streamSimpleGoogle",
		"openai-completions": "streamSimpleOpenAICompletions",
		"openai-responses": "streamSimpleOpenAIResponses",
	};
	const exportName = requiredExport[subpath];
	if (!exportName) return undefined;

	try {
		// Routed through the shared loader (disk fallback + vendored bundle);
		// compat is a strict superset of the bare pi-ai root, including the
		// legacy streamSimple* aliases. The vendored last-resort bundle does
		// not carry the legacy aliases, so Bun-binary hosts return undefined
		// here and the caller's normal path takes over.
		const rootModule = await loadPiAiEntry<Record<string, unknown>>("compat");
		return typeof rootModule[exportName] === "function"
			? (rootModule as T)
			: undefined;
	} catch {
		return undefined;
	}
}

const PI_AI_DEPENDENCY_CANARY = "openai";
function findPiAiPackageDir(requireBase: string): string | undefined {
	try {
		const require = createRequire(requireBase);
		const resolved = require.resolve(PI_AI_DEPENDENCY_CANARY);
		let dir = dirname(resolved);
		while (dir !== dirname(dir)) {
			if (basename(dir) === "node_modules") {
				const piAiDir = join(dir, "@earendil-works", "pi-ai");
				const pkgJsonPath = join(piAiDir, "package.json");
				if (existsSync(pkgJsonPath) && lstatSync(pkgJsonPath).isFile()) {
					return piAiDir;
				}
			}
			dir = dirname(dir);
		}
	} catch {
		// Resolution failed — try the next base.
	}
	return undefined;
}

function resolvePiAiExportTarget(
	exportsMap: Record<string, unknown> | undefined,
	subpath: string,
): string | undefined {
	if (!exportsMap) return undefined;

	const getTarget = (entry: unknown): string | undefined => {
		if (typeof entry === "string") return entry;
		if (!entry || typeof entry !== "object") return undefined;
		const conditions = entry as Record<string, unknown>;
		const target = conditions.import ?? conditions.default;
		return typeof target === "string" ? target : undefined;
	};

	const exactTarget = getTarget(exportsMap[`./${subpath}`]);
	if (exactTarget) return exactTarget;

	for (const [pattern, entry] of Object.entries(exportsMap)) {
		if (!pattern.endsWith("/*")) continue;
		const prefix = pattern.slice(2, -1);
		if (subpath.startsWith(prefix)) {
			const target = getTarget(entry);
			if (target) {
				return target.replaceAll("*", subpath.slice(prefix.length));
			}
		}
	}

	return undefined;
}

function resolvePiAiSubpathFromPackage(specifier: string): string | undefined {
	const subpath = specifier.replace("@earendil-works/pi-ai/", "");
	const candidates = [process.argv[1], import.meta.url].filter(
		(value): value is string => Boolean(value),
	);

	for (const candidate of candidates) {
		const pkgDir = findPiAiPackageDir(candidate);
		if (!pkgDir) continue;
		try {
			const pkg = JSON.parse(
				readFileSync(join(pkgDir, "package.json"), "utf-8"),
			);
			const targetPath = resolvePiAiExportTarget(pkg.exports, subpath);
			if (targetPath) return join(pkgDir, targetPath);
		} catch {
			// Try the next resolution base.
		}
	}

	return undefined;
}

/** What the modules exported before they all had `streamSimple`. */
const LEGACY_EXPORTS: Record<OpenCodeProtocol, string> = {
	"anthropic-messages": "streamSimpleAnthropic",
	"google-generative-ai": "streamSimpleGoogle",
	"openai-completions": "streamSimpleOpenAICompletions",
	"openai-responses": "streamSimpleOpenAIResponses",
};

/** OpenCode requests on Pi; see `createOpenCodeStream` for the settings. */
export function createOpenCodeStreamSimple(
	tracker: OpenCodeSessionTracker,
	settings?: Parameters<typeof createOpenCodeStream>[2],
): NonNullable<ProviderConfig["streamSimple"]> {
	return createOpenCodeStream(
		{
			name: "Pi",
			streamSimple: async (api) => {
				const module = await importPiAiSubpath<Record<string, unknown>>(
					`api/${api}`,
				);
				const streamSimple = module.streamSimple ?? module[LEGACY_EXPORTS[api]];
				if (typeof streamSimple !== "function") {
					throw new Error(
						`Pi AI module does not export ${LEGACY_EXPORTS[api]} or streamSimple`,
					);
				}
				return streamSimple as OpenCodeStreamSimple;
			},
			normalizeContext: async () =>
				(
					await loadPiAiEntry<{
						normalizeContext(context: Context): TranscriptContext;
					}>("compat")
				).normalizeContext,
			route: (baseUrl) => openCodeRelayRoute(baseUrl),
		},
		tracker,
		settings,
	);
}

// ── Compat API registry safety net ─────────────────────────────────────────
// The opencode-dynamic API is not a pi-ai built-in. If compat.js's
// streamSimple() is ever called directly with a model using this API
// (e.g. as a default-stream fallback after reload), it throws
// "No API provider registered for api: opencode-dynamic".
// Registering the API here ensures the compat path also works.

let _apiProviderRegistrationSourceId: string | undefined;
let _apiProviderRegistrationPromise: Promise<void> | undefined;

/**
 * Pick the stream for a compat-registry call. The registry key is the api id
 * (`opencode-dynamic`), shared by every provider whose models carry it:
 * `opencode-free` models must use the anonymous bearer, anything else keeps
 * the credential. pi-free publishes `opencode-dynamic` only for
 * `opencode-free` (Pi's native `opencode-go` keeps its wire APIs), so the
 * keyed branch is the default for an unrecognized provider, never the
 * anonymous one.
 *
 * Exported so the rule is unit-tested directly.
 */
export function selectOpenCodeCompatStream<T>(
	freeStream: T,
	keyedStream: T,
	providerId: string | undefined,
): T {
	return providerId === PROVIDER_OPENCODE_FREE ? freeStream : keyedStream;
}

/**
 * Stream for the compat registry: one anonymous instance and one keyed
 * instance, dispatched per model. `createStream` is injectable so a test can
 * assert both construction flags without a network or host import.
 */
export function createOpenCodeCompatStream(
	tracker: OpenCodeSessionTracker,
	createStream: typeof createOpenCodeStreamSimple = createOpenCodeStreamSimple,
	getModelApi?: (model: Model<Api>) => Api | undefined,
): NonNullable<ProviderConfig["streamSimple"]> {
	const freeStream = createStream(tracker, { anonymous: true });
	const keyedStream = createStream(tracker);
	return (model, context, options) =>
		selectOpenCodeCompatStream(freeStream, keyedStream, model.provider)(
			{ ...model, api: getModelApi?.(model) ?? model.api },
			context,
			options,
		);
}

/**
 * Register the opencode-dynamic API in compat's global API registry
 * so that fallback code paths (compat streamSimple) can resolve it.
 * Safe to call multiple times — registers once per tracker instance.
 *
 * The registry is only needed after Pi has captured a built-in OpenCode
 * catalog. Defer loading the compatibility entrypoint until this path is
 * actually used; the normal OpenCode stream imports its API subpaths lazily.
 */
export function ensureOpenCodeApiProviderRegistered(
	tracker: OpenCodeSessionTracker,
	getModelApi?: (model: Model<Api>) => Api | undefined,
): void {
	if (_apiProviderRegistrationSourceId || _apiProviderRegistrationPromise)
		return;

	const streamFn = createOpenCodeCompatStream(
		tracker,
		createOpenCodeStreamSimple,
		getModelApi,
	);
	const sourceId = `pi-free-opencode-${randomBytes(4).toString("hex")}`;
	_apiProviderRegistrationPromise = loadPiAiEntry<{
		registerApiProvider?: unknown;
	}>("compat")
		.then(({ registerApiProvider }) => {
			// The vendored last-resort bundle does not carry registerApiProvider:
			// the registry lives in the HOST's compat instance (provider-composer
			// reads it), so a vendored registration would be a silent no-op.
			// Primary dispatch does not need it — the provider config carries
			// streamSimple, which provider-composer prefers over the registry.
			if (typeof registerApiProvider !== "function") return;
			// registerApiProvider expects { api, stream, streamSimple }. Both
			// stream and streamSimple return async-iterable streams; using the
			// same implementation for both is safe — the compat wrappers only
			// validate model.api and forward the call.
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(registerApiProvider as any)(
				{
					api: OPENCODE_DYNAMIC_API,
					stream: streamFn as any,
					streamSimple: streamFn,
				},
				sourceId,
			);
			_apiProviderRegistrationSourceId = sourceId;
		})
		.catch(() => {
			// The normal OpenCode path does not require compat registration, so a
			// failed optional fallback import must not break the built-in toggle.
			_apiProviderRegistrationPromise = undefined;
		});
}
