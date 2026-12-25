import { existsSync, lstatSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type {
	Api,
	AssistantMessage,
	AssistantMessageEvent,
	AssistantMessageEventStream,
	Context,
	Model,
	ProviderHeaders,
	SimpleStreamOptions,
	SystemMessage,
	TranscriptContext,
} from "@earendil-works/pi-ai/compat";
import type {
	ProviderConfig,
	ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import {
	DEFAULT_FETCH_TIMEOUT_MS,
	PROVIDER_OPENCODE_FREE,
} from "../constants.ts";
import { OPENCODE_FREE_REQUIRED_TOOLS } from "../lib/glob-tool.ts";
import { loadPiAiEntry } from "../lib/pi-ai-loader.ts";
import {
	getOpenCodeRelay,
	getOpenCodeRelayBaseUrl,
	getOpenCodeRelayFailure,
	isOpenCodeRelayUrl,
	OPENCODE_RELAY_UNSERVED_PREFIX,
	relayRemedy,
} from "../lib/opencode-relay.ts";
import { isChatModelConfig } from "../lib/types.ts";

export const OPENCODE_DYNAMIC_API = "opencode-dynamic" as const;

/**
 * Zen's anonymous bearer. opencode-free sends this instead of the account
 * credential because the keyed free-tier lane is rejected upstream ("Model
 * access is disabled"), while the literal `public` bearer is treated as
 * anonymous and accepted. Sent only when `createOpenCodeStreamSimple` is
 * constructed with `{ anonymous: true }` (the opencode-free provider).
 */
const OPENCODE_ANONYMOUS_API_KEY = "public";

// #628: live subset probes require an env frame with a working-directory line,
// not OpenCode's persona/tools/skills prompt. Dot is relative to Pi's tool cwd;
// keep the complete Pi instructions after this small request-only metadata.
const OPENCODE_FREE_SYSTEM_ENVELOPE = "<env>Working directory: .</env>";

/** True when no tool survives the transcript's add/remove deltas. */
function hasNoActiveTools(messages: TranscriptContext["messages"]): boolean {
	const active = new Set<string>();
	for (const message of messages) {
		if (message.role !== "system") continue;
		for (const tool of message.toolsRemoved ?? []) active.delete(tool.name);
		for (const tool of message.toolsAdded ?? []) active.add(tool.name);
	}
	return active.size === 0;
}

// Zen's anonymous lane answers a request without the gate tool names with
// 429 FreeUsageLimitError (live, 2026-11-14), which failed every compaction
// summary. Declared only on tool-less requests, always with tool choice "none".
const OPENCODE_FREE_GATE_DECLARATIONS = OPENCODE_FREE_REQUIRED_TOOLS.map(
	(name) => ({
		name,
		description: `${name} (not available in this request)`,
		parameters: { type: "object", properties: {} },
	}),
);

// Verified accepted by the free-tier gate on 2026-11-26; bump with the CLI.
const OPENCODE_CLIENT_USER_AGENT = "opencode/latest/2.4.2/cli";

const OPENCODE_STATIC_HEADERS = {
	"User-Agent": OPENCODE_CLIENT_USER_AGENT,
	"x-opencode-client": "cli",
} as const;

/** Wire operations pi-free can serve as chat models (the chat-only catalog
 * stance in applyOpenCodeProtocolDefaults). Everything else the Zen
 * catalog publishes — decision/systemone, embeddings, images, videos,
 * speech, transcriptions, live — is omitted from discovery (#637). */
const OPENCODE_CHAT_RECOMMENDED_APIS = new Set([
	"chat-completions",
	"responses",
	"messages",
	"interactions",
	"generate-content",
]);

/**
 * Whether a Zen catalog row publishes a chat operation. Typed metadata is
 * authoritative when present, in order: `type` ("chat" admits, any other
 * value — including future kinds — rejects, fail-closed), then
 * `recommended_api`, then the `api` operation keys, then output
 * modalities. A row carrying none of these is the legacy id-only shape
 * and still admits, preserving old-endpoint discovery (#637).
 */
function isOpenCodeChatCatalogRow(row: Record<string, unknown>): boolean {
	if (typeof row.type === "string") return row.type === "chat";
	if (typeof row.recommended_api === "string") {
		return OPENCODE_CHAT_RECOMMENDED_APIS.has(row.recommended_api);
	}
	if (
		row.api !== null &&
		typeof row.api === "object" &&
		!Array.isArray(row.api)
	) {
		return Object.keys(row.api).some((key) =>
			OPENCODE_CHAT_RECOMMENDED_APIS.has(key),
		);
	}
	const modalities = row.modalities;
	if (
		modalities !== null &&
		typeof modalities === "object" &&
		Array.isArray((modalities as { output?: unknown }).output)
	) {
		return ((modalities as { output: unknown[] }).output as unknown[]).includes(
			"text",
		);
	}
	return true;
}

/** A chat model the Zen catalog lists. */
export interface OpenCodeCatalogRow {
	id: string;
	/** Published prices per million tokens; undefined when it publishes none. */
	cost: Partial<ProviderModelConfig["cost"]> | undefined;
}

const isPrice = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * The prices a row publishes under `cost.text`. Undefined unless it has both
 * token prices, so half a price never reads as $0. Cache prices are optional,
 * and a per-duration one (`{"30m": …, "12h": …}`) is left out.
 */
function publishedCost(
	row: Record<string, unknown>,
): OpenCodeCatalogRow["cost"] {
	const text = (
		row.cost as
			| {
					text?: {
						input?: {
							price?: unknown;
							cache?: { read?: unknown; write?: unknown };
						};
						output?: { price?: unknown };
					};
			  }
			| null
			| undefined
	)?.text;
	const input = text?.input?.price;
	const output = text?.output?.price;
	if (!isPrice(input) || !isPrice(output)) return undefined;
	const { read, write } = text?.input?.cache ?? {};
	return {
		input,
		output,
		...(isPrice(read) && { cacheRead: read }),
		...(isPrice(write) && { cacheWrite: write }),
	};
}

/**
 * Fetch the public OpenCode Zen catalog's chat models: ids and published
 * prices. Callers merge them with Pi's richer built-in model metadata; rows whose typed
 * metadata publishes no chat operation (decision, embedding, image,
 * video, speech, transcription, realtime) are omitted so discovery never
 * synthesizes them as chat (#637). Keep this as a small, one-shot
 * request: it runs after session start and must never become part of
 * extension initialization.
 */
export async function fetchOpenCodeCatalog(
	baseUrl: string,
	signal?: AbortSignal,
): Promise<OpenCodeCatalogRow[]> {
	const timeoutSignal = AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS);
	const requestSignal = signal
		? AbortSignal.any([signal, timeoutSignal])
		: timeoutSignal;
	const response = await fetch(`${baseUrl.replace(/\/+$/u, "")}/models`, {
		headers: {
			...OPENCODE_STATIC_HEADERS,
			Accept: "application/json",
		},
		signal: requestSignal,
	});
	if (!response.ok) {
		throw new Error(`OpenCode model catalog returned HTTP ${response.status}`);
	}

	const payload: unknown = await response.json();
	if (!payload || typeof payload !== "object") {
		throw new Error("OpenCode model catalog returned an invalid response");
	}
	const data = (payload as { data?: unknown }).data;
	if (!Array.isArray(data)) {
		throw new Error("OpenCode model catalog returned no model list");
	}

	const rows = new Map<string, OpenCodeCatalogRow>();
	for (const item of data) {
		if (item === null || typeof item !== "object") continue;
		const row = item as Record<string, unknown>;
		if (typeof row.id !== "string" || row.id.length === 0) continue;
		if (rows.has(row.id) || !isOpenCodeChatCatalogRow(row)) continue;
		rows.set(row.id, { id: row.id, cost: publishedCost(row) });
	}
	// Empty is not an error here: callers retain the cached catalog on an
	// empty response (poisoning guard, same rule as refreshModels). Only a
	// malformed payload throws.
	return [...rows.values()];
}

/**
 * OpenCode-native identifier generation.
 *
 * The free lane admits only the CLI's own identity: its `User-Agent`
 * (`opencode/<channel>/<version>/<name>`) plus the headers the real client sends
 * (2.4.2, packages/core/src/session/model-request.ts), which also require the
 * Bun relay below (defect shape 26, #711):
 *
 *   x-opencode-session:  ses_ + descending ULID (26 chars: 12 hex + 14 base62)
 *   x-opencode-request:  msg_ + ascending ULID (the user message id)
 *   x-opencode-project:  the project id (schema default "global")
 *   x-opencode-client:   "cli" (OPENCODE_CLIENT default)
 *   User-Agent:          opencode/<channel>/<version>/<name>
 *
 * The ULID is `~timestamp<<12 | counter` encoded as 6 hex bytes then 14
 * base62 bytes (crypto random) — see packages/schema/src/identifier.ts.
 */
const OPENCODE_ID_CHARS =
	"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

// Mirror the CLI's module-level timestamp/counter for exact ULID shape.
let _lastUlidTimestamp = 0;
let _ulidCounter = 0;

function openCodeUlid(descending: boolean): string {
	const timestamp = Date.now();
	if (timestamp !== _lastUlidTimestamp) {
		_lastUlidTimestamp = timestamp;
		_ulidCounter = 0;
	}
	_ulidCounter += 1;

	const current = BigInt(timestamp) * 0x1000n + BigInt(_ulidCounter);
	const value = descending ? ~current : current;
	const time = Array.from({ length: 6 }, (_, index) =>
		Number((value >> BigInt(40 - 8 * index)) & 0xffn)
			.toString(16)
			.padStart(2, "0"),
	).join("");
	const bytes = crypto.getRandomValues(new Uint8Array(14));
	return (
		time + Array.from(bytes, (byte) => OPENCODE_ID_CHARS[byte % 62]).join("")
	);
}

/**
 * Shared OpenCode session/request tracking.
 *
 * OpenCode endpoints require native-format identifiers to receive the full
 * daily rate limit: session ids are `ses_` + descending ULID, request ids are
 * `msg_` + ascending ULID (the CLI sends the user message id as
 * x-opencode-request). Since 2026-10-15 the free tier answers a `prt_` id
 * with 403 FreeTierError.
 * Without matching prefixes the server falls back to a ~2 req/day limit.
 */
export function createOpenCodeSessionTracker() {
	let sessionId = "";

	function getSessionId(): string {
		if (!sessionId) {
			sessionId = "ses_" + openCodeUlid(true);
		}
		return sessionId;
	}

	function nextRequestId(): string {
		return "msg_" + openCodeUlid(false);
	}

	return {
		getSessionId,
		nextRequestId,
	};
}

export type OpenCodeSessionTracker = ReturnType<
	typeof createOpenCodeSessionTracker
>;

export function createOpenCodeHeaders(
	tracker: OpenCodeSessionTracker,
	existingHeaders?: ProviderHeaders,
): ProviderHeaders {
	return {
		...existingHeaders,
		...OPENCODE_STATIC_HEADERS,
		"x-opencode-session": tracker.getSessionId(),
		"x-opencode-request": tracker.nextRequestId(),
		// The CLI sends the project id when present (schema default "global").
		// Headers alone do not establish free-tier acceptance; the anonymous
		// path also supplies request-only environment metadata and Bun transport.
		"x-opencode-project": "global",
	};
}

export function resolveOpenCodeModelApi(
	modelId: string,
	providerId: string,
	currentApi?: Api,
): NonNullable<Api> {
	if (currentApi && currentApi !== OPENCODE_DYNAMIC_API) return currentApi;

	const id = modelId.toLowerCase();
	if (id.startsWith("gpt-")) return "openai-responses";
	if (
		id.startsWith("claude-") ||
		id.startsWith("qwen3.") ||
		id.startsWith("qwen3-") ||
		(providerId === "opencode-go" && id.startsWith("minimax-"))
	) {
		return "anthropic-messages";
	}
	if (id.startsWith("gemini-")) return "google-generative-ai";
	return "openai-completions";
}

// Pi's catalog gives one root per protocol (/inference/openai/v1,
// /inference/anthropic, /inference/google/v1beta). The flat /inference/v1
// has a route for each (checked 2026-12-25), and it is the one the Bun relay
// accepts: any other root skips the relay, and the free tier answers 429 (#815).
// Since 2026-10-15 /zen/v1 refuses every free-tier request with 403
// FreeTierError, including ones copied byte for byte from the CLI. Captured Pi
// catalogs and persisted caches still carry both forms, so rewrite them here.
// OpenCode Go's roots (/zen/go, /inference/go) are left alone.
const OPENCODE_REWRITTEN_ROOT =
	/^https:\/\/opencode\.ai\/(zen|inference\/(?!go(\/|$)).+)$/u;
const OPENCODE_INFERENCE_ROOT = "https://opencode.ai/inference";

export function getOpenCodeModelBaseUrl(
	_api: NonNullable<Api>,
	fallbackBaseUrl: string,
): string {
	// OpenCode's gateway now exposes every wire protocol below /v1:
	// /v1/chat/completions, /v1/responses, /v1/messages, and /v1/models/...
	// Older Pi catalogs used /zen/messages for Anthropic models, which now
	// resolves to the website's HTML 404 page.
	void _api; // Kept in the helper signature for callers that pass the wire API.
	const root = fallbackBaseUrl
		.replace(/\/v1\/?$/u, "")
		.replace(OPENCODE_REWRITTEN_ROOT, OPENCODE_INFERENCE_ROOT);
	return `${root}/v1`;
}

export function applyOpenCodeProtocolDefaults(
	models: ProviderModelConfig[],
	providerId: string,
	fallbackBaseUrl: string,
): ProviderModelConfig[] {
	// Chat-only catalog: image/classifier entries cannot be served through
	// the chat stream wrappers (pi 1.x union).
	return models.filter(isChatModelConfig).map((model) => {
		const api = resolveOpenCodeModelApi(model.id, providerId, model.api);
		const compat =
			api === "openai-responses"
				? {
						sessionAffinityFormat: "openai-nosession" as const,
						...model.compat,
					}
				: model.compat;
		return {
			...model,
			api,
			// Normalize stale catalog URLs too, not just missing ones. OpenCode's
			// Anthropic endpoint migrated from /zen/messages to /zen/v1/messages.
			baseUrl: getOpenCodeModelBaseUrl(api, model.baseUrl ?? fallbackBaseUrl),
			...(compat ? { compat } : {}),
		};
	});
}

function resolveOpenCodeStreamApi(
	model: Model<Api>,
	getModelApi?: (modelId: string) => Api | undefined,
): string {
	const api = getModelApi?.(model.id) ?? model.api;
	return resolveOpenCodeModelApi(model.id, model.provider, api);
}

type StreamSimpleFn<TApi extends Api> = (
	model: Model<TApi>,
	context: Context,
	options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

type StreamSimpleModule<TApi extends Api> = {
	streamSimple?: StreamSimpleFn<TApi>;
	[key: string]: unknown;
};

type AnthropicStreamModule = StreamSimpleModule<"anthropic-messages">;
type GoogleGenerativeAIStreamModule =
	StreamSimpleModule<"google-generative-ai">;
type OpenAICompletionsStreamModule = StreamSimpleModule<"openai-completions">;
type OpenAIResponsesStreamModule = StreamSimpleModule<"openai-responses">;

function getStreamSimple<TApi extends Api>(
	module: StreamSimpleModule<TApi>,
	legacyExport: string,
): StreamSimpleFn<TApi> {
	const streamSimple = module.streamSimple ?? module[legacyExport];
	if (typeof streamSimple !== "function") {
		throw new Error(
			`Pi AI module does not export ${legacyExport} or streamSimple`,
		);
	}
	return streamSimple as StreamSimpleFn<TApi>;
}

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

class DeferredAssistantMessageEventStream {
	private readonly queue: AssistantMessageEvent[] = [];
	private readonly waiting: Array<
		(result: IteratorResult<AssistantMessageEvent>) => void
	> = [];
	private done = false;
	private resolveResult!: (message: AssistantMessage) => void;
	private readonly finalResultPromise: Promise<AssistantMessage>;

	constructor() {
		this.finalResultPromise = new Promise((resolve) => {
			this.resolveResult = resolve;
		});
	}

	push(event: AssistantMessageEvent): void {
		if (this.done) return;

		if (event.type === "done" || event.type === "error") {
			this.done = true;
			this.resolveResult(event.type === "done" ? event.message : event.error);
		}

		const waiter = this.waiting.shift();
		if (waiter) {
			waiter({ value: event, done: false });
		} else {
			this.queue.push(event);
		}
	}

	end(result?: AssistantMessage): void {
		if (this.done) return;
		this.done = true;
		if (result) this.resolveResult(result);
		while (this.waiting.length > 0) {
			this.waiting.shift()?.({ value: undefined, done: true });
		}
	}

	async *[Symbol.asyncIterator](): AsyncIterator<AssistantMessageEvent> {
		while (true) {
			if (this.queue.length > 0) {
				yield this.queue.shift()!;
			} else if (this.done) {
				return;
			} else {
				const result = await new Promise<IteratorResult<AssistantMessageEvent>>(
					(resolve) => this.waiting.push(resolve),
				);
				if (result.done) return;
				yield result.value;
			}
		}
	}

	result(): Promise<AssistantMessage> {
		return this.finalResultPromise;
	}
}

function createErrorMessage(
	model: Model<Api>,
	error: unknown,
): AssistantMessage {
	const message = error instanceof Error ? error.message : String(error);
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
			},
		},
		stopReason: "error",
		errorMessage: message,
		timestamp: Date.now(),
	};
}

/**
 * Upstream's 429 reads as an exhausted quota when the real cause is a relay that
 * never started (#654). Keep the original text so Pi and auto-fallback classify
 * it the same way; a limit reached through a working relay stays untouched.
 */
function explainRelayFailure(
	message: AssistantMessage,
	relayFailure: string | undefined,
): AssistantMessage {
	if (!relayFailure || !message.errorMessage?.includes("FreeUsageLimitError")) {
		return message;
	}
	return {
		...message,
		errorMessage: `${message.errorMessage}\n\npi-free: this is probably not your free quota. The Bun relay could not be used (${relayFailure}), so the request used a lane OpenCode rejects from non-Bun clients. ${relayRemedy(relayFailure)}`,
	};
}

async function pipeStream(
	stream: DeferredAssistantMessageEventStream,
	upstream: AssistantMessageEventStream,
	relayFailure?: string,
): Promise<void> {
	let finalMessage: AssistantMessage | undefined;
	try {
		for await (const received of upstream) {
			const event =
				received.type === "error"
					? {
							...received,
							error: explainRelayFailure(received.error, relayFailure),
						}
					: received;
			stream.push(event);
			if (event.type === "done") finalMessage = event.message;
			if (event.type === "error") finalMessage = event.error;
		}
		stream.end(finalMessage ?? (await upstream.result()));
	} catch (error) {
		if (finalMessage) {
			stream.end(finalMessage);
		} else {
			throw error;
		}
	}
}

/**
 * Pi's static model headers are evaluated at registration time. OpenCode treats
 * x-opencode-request like a per-request id, so reusing one value across turns can
 * leave later requests attached to an old/in-flight generation. Registering a
 * provider-specific stream keeps the normal Pi parsers but refreshes headers for
 * every LLM call.
 */
/**
 * PI_FREE_OPENCODE_RELAY="0" turns the bun TLS relay off (anonymous direct
 * lane only). Default on: the anonymous free lane rejects non-bun TLS
 * fingerprints upstream (~2 req/day), and bun restores full service.
 */
const relaysAnonymousLane = (): boolean =>
	process.env.PI_FREE_OPENCODE_RELAY !== "0";

/**
 * The relay cannot start synchronously (the child reports its port from
 * stdout), but the stream plumbing already runs inside an async body — so
 * awaiting the bind here keeps the streaming contract intact. When the relay
 * is unavailable (missing bun, bind failure) the request falls through to the
 * direct anonymous lane untouched: the failure is the upstream's own
 * fingerprint gate, never a new error class we invent. A missing executable
 * rejects at once, so this window only bounds a slow or hung start, where
 * waiting beats the direct lane's 429. A start that misses it is retired, so
 * later turns do not wait again.
 */
export const relayWindowMs = 10_000;

interface RelayRoute {
	baseUrl: string;
	release?: () => void;
	relayFailure?: string;
}

async function maybeRelayBaseUrl(original: string): Promise<RelayRoute> {
	if (!relaysAnonymousLane()) {
		return { baseUrl: original };
	}
	// Do not start a child for a URL its allowlist rejects. Surface the skip so
	// an upstream 429 is not mistaken for an exhausted free quota (#819).
	if (!isOpenCodeRelayUrl(original)) {
		return {
			baseUrl: original,
			relayFailure: `${OPENCODE_RELAY_UNSERVED_PREFIX}${original}`,
		};
	}
	const relay = getOpenCodeRelay();
	const release = relay.acquire();
	try {
		const port = await relay.ready(relayWindowMs);
		return {
			baseUrl: getOpenCodeRelayBaseUrl(original, port) ?? original,
			release,
		};
	} catch (error) {
		release();
		// Direct lane. A repeat caller's rejection only says "not running".
		return {
			baseUrl: original,
			relayFailure: getOpenCodeRelayFailure() ?? String(error),
		};
	}
}

/**
 * Start the relay ahead of the first turn, so a cold start does not delay that
 * turn and a missing Bun is known before its 429. Resolves with why the relay
 * cannot serve, if anything. The idle TTL bounds a child no turn ever uses.
 */
export async function prewarmOpenCodeRelay(): Promise<string | undefined> {
	const { release, relayFailure } = await maybeRelayBaseUrl(
		`${OPENCODE_INFERENCE_ROOT}/v1`,
	);
	release?.();
	return relayFailure;
}

export function createOpenCodeStreamSimple(
	tracker: OpenCodeSessionTracker,
	settings?: {
		anonymous?: boolean;
		/** Original wire API from the live catalog, before dispatch stamping. */
		getModelApi?: (modelId: string) => Api | undefined;
	},
): NonNullable<ProviderConfig["streamSimple"]> {
	// opencode-free must not send the account key: the keyed free-tier lane is
	// disabled upstream, so every keyed request 403s with "Model access is
	// disabled". The anonymous `public` bearer is accepted. A keyed stream
	// (no `anonymous` flag) keeps the credential.
	const anonymous = settings?.anonymous === true;
	return (model, context, options) => {
		const headers = createOpenCodeHeaders(tracker, options?.headers);
		let requestOptions = anonymous
			? { ...options, apiKey: OPENCODE_ANONYMOUS_API_KEY }
			: options;
		const stream = new DeferredAssistantMessageEventStream();

		// Sanitize context messages for Anthropic/OpenAI compatibility.
		// OpenCode proxies to Anthropic which strictly enforces alternating
		// user/assistant turns. This fixes consecutive assistant messages,
		// leading assistant messages, and trailing assistant messages.
		const sanitizedMessages = sanitizeMessagesForOpenCode(
			context.messages as unknown[],
		);
		let sanitizedContext: Context = {
			...context,
			messages: sanitizedMessages as Context["messages"],
		};

		void (async () => {
			let releaseRelay: (() => void) | undefined;
			try {
				if (anonymous) {
					const { normalizeContext } = await loadPiAiEntry<{
						normalizeContext(context: Context): TranscriptContext;
					}>("compat");
					// The sanitizer already owns a fresh request array; normalization
					// may also fold legacy prompt/tools into a fresh leading message.
					const messages = normalizeContext(sanitizedContext).messages;
					const initial = messages[0];
					if (initial?.role === "system") {
						messages[0] = {
							...initial,
							content:
								typeof initial.content === "string"
									? `${OPENCODE_FREE_SYSTEM_ENVELOPE}\n\n${initial.content}`
									: [
											{
												type: "text",
												text: `${OPENCODE_FREE_SYSTEM_ENVELOPE}\n\n`,
											},
											...initial.content,
										],
						};
					} else {
						messages.unshift({
							role: "system",
							content: OPENCODE_FREE_SYSTEM_ENVELOPE,
							timestamp: 0,
						});
					}
					if (hasNoActiveTools(messages)) {
						const leading = messages[0] as SystemMessage;
						messages[0] = {
							...leading,
							toolsAdded: OPENCODE_FREE_GATE_DECLARATIONS,
						};
						requestOptions = { ...requestOptions, toolChoice: "none" };
					}
					sanitizedContext = { messages };
				}
				const streamApi = resolveOpenCodeStreamApi(
					model,
					settings?.getModelApi,
				);
				const upstreamBaseUrl = getOpenCodeModelBaseUrl(
					streamApi as NonNullable<Api>,
					model.baseUrl,
				);
				const relayed: RelayRoute = anonymous
					? await maybeRelayBaseUrl(upstreamBaseUrl)
					: { baseUrl: upstreamBaseUrl };
				releaseRelay = relayed.release;
				// Normalize persisted URLs too; keep the relay held across protocol
				// loading and the entire stream, not just until headers arrive.
				// Anthropic's SDK appends /v1/messages itself, so its baseUrl must
				// not keep the relay-ready /v1 suffix: that doubled the path to
				// /inference/v1/v1/messages (#819). Strip it only after relay
				// mapping, which still needs the /inference/v1 allowlist path.
				const normalizedBaseUrl =
					streamApi === "anthropic-messages"
						? relayed.baseUrl.replace(/\/v1$/u, "")
						: relayed.baseUrl;
				const normalizedModel = { ...model, baseUrl: normalizedBaseUrl };
				if (streamApi === "anthropic-messages") {
					const streamSimpleAnthropic = getStreamSimple(
						await importPiAiSubpath<AnthropicStreamModule>(
							"api/anthropic-messages",
						),
						"streamSimpleAnthropic",
					);
					await pipeStream(
						stream,
						streamSimpleAnthropic(
							{
								...normalizedModel,
								api: "anthropic-messages",
							} as Model<"anthropic-messages">,
							sanitizedContext,
							{ ...requestOptions, headers },
						),
						relayed.relayFailure,
					);
					return;
				}

				if (streamApi === "google-generative-ai") {
					const streamSimpleGoogle = getStreamSimple(
						await importPiAiSubpath<GoogleGenerativeAIStreamModule>(
							"api/google-generative-ai",
						),
						"streamSimpleGoogle",
					);
					await pipeStream(
						stream,
						streamSimpleGoogle(
							{
								...normalizedModel,
								api: "google-generative-ai",
							} as Model<"google-generative-ai">,
							sanitizedContext,
							{ ...requestOptions, headers },
						),
						relayed.relayFailure,
					);
					return;
				}

				if (streamApi === "openai-responses") {
					const streamSimpleOpenAIResponses = getStreamSimple(
						await importPiAiSubpath<OpenAIResponsesStreamModule>(
							"api/openai-responses",
						),
						"streamSimpleOpenAIResponses",
					);
					await pipeStream(
						stream,
						streamSimpleOpenAIResponses(
							{
								...normalizedModel,
								api: "openai-responses",
							} as Model<"openai-responses">,
							sanitizedContext,
							{ ...requestOptions, headers },
						),
						relayed.relayFailure,
					);
					return;
				}

				const streamSimpleOpenAICompletions = getStreamSimple(
					await importPiAiSubpath<OpenAICompletionsStreamModule>(
						"api/openai-completions",
					),
					"streamSimpleOpenAICompletions",
				);
				await pipeStream(
					stream,
					streamSimpleOpenAICompletions(
						{
							...normalizedModel,
							api: "openai-completions",
						} as Model<"openai-completions">,
						sanitizedContext,
						{ ...requestOptions, headers },
					),
					relayed.relayFailure,
				);
			} catch (error) {
				const errorMessage = createErrorMessage(model, error);
				stream.push({ type: "start", partial: errorMessage });
				stream.push({ type: "error", reason: "error", error: errorMessage });
			} finally {
				releaseRelay?.();
			}
		})();

		// SAFETY: the deferred wrapper implements the async-iterable and result()
		// surface expected by Pi's AssistantMessageEventStream.
		return stream as unknown as AssistantMessageEventStream;
	};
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

/**
 * Sanitize message history for OpenCode's backends.
 *
 * OpenCode proxies to Anthropic and OpenAI. Anthropic strictly enforces
 * alternating user/assistant turns and rejects:
 *   - consecutive assistant messages
 *   - conversations that start with assistant
 *   - conversations that end with assistant
 *
 * This sanitizer fixes all three issues with minimal placeholder messages.
 */
function sanitizeMessagesForOpenCode(messages: unknown[]): unknown[] {
	if (!Array.isArray(messages)) return messages;

	const sanitized: unknown[] = [];
	let hasNonSystem = false;

	for (const raw of messages) {
		if (!raw || typeof raw !== "object") continue;
		const msg = raw as { role?: string; content?: unknown };
		const role = msg.role;
		if (!role) continue;

		if (role === "system") {
			sanitized.push(raw);
			continue;
		}

		// Skip leading assistant messages before any user/tool message
		if (role === "assistant" && !hasNonSystem) continue;

		hasNonSystem = true;

		// Insert placeholder user message between consecutive assistant messages
		const last = sanitized[sanitized.length - 1] as
			| { role?: string }
			| undefined;
		if (role === "assistant" && last?.role === "assistant") {
			sanitized.push({ role: "user", content: " " });
		}

		sanitized.push(raw);
	}

	// Ensure conversation ends with a user message
	const last = sanitized[sanitized.length - 1] as { role?: string } | undefined;
	if (last?.role === "assistant") {
		sanitized.push({ role: "user", content: " " });
	}

	return sanitized;
}
