/**
 * OpenCode chat requests as its own CLI sends them, over the protocol code and
 * the relay a host brings: `providers/opencode-session.ts` on Pi, `roam/` on
 * Pi Roam.
 */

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
import { type RelayRoute, relayRemedy } from "../../lib/opencode-relay.ts";
import {
	getOpenCodeModelBaseUrl,
	OPENCODE_ANONYMOUS_KEY,
	OPENCODE_STATIC_HEADERS,
	resolveOpenCodeModelApi,
} from "./opencode-free-models.ts";

// #628: live subset probes require an env frame with a working-directory line,
// not OpenCode's persona/tools/skills prompt. Dot is relative to Pi's tool cwd;
// keep the complete Pi instructions after this small request-only metadata.
const OPENCODE_FREE_SYSTEM_ENVELOPE = "<env>Working directory: .</env>";

/**
 * Every name the free-tier gate requires in `tools[]`. Requests built outside
 * an agent turn (compaction and branch summaries) carry no tools at all, so the
 * stream declares these itself with tool choice "none".
 */
export const OPENCODE_FREE_REQUIRED_TOOLS = [
	"bash",
	"edit",
	"glob",
	"grep",
	"read",
] as const;

/** The tools that survive the transcript's add/remove deltas. */
function activeTools(messages: TranscriptContext["messages"]): Set<string> {
	const active = new Set<string>();
	for (const message of messages) {
		if (message.role !== "system") continue;
		for (const tool of message.toolsRemoved ?? []) active.delete(tool.name);
		for (const tool of message.toolsAdded ?? []) active.add(tool.name);
	}
	return active;
}

// Zen's anonymous lane answers a request without the gate tool names with
// 429 FreeUsageLimitError (live, 2026-11-14), which failed every compaction
// summary.
const gateDeclaration = (name: string, why: string) => ({
	name,
	description: `${name} (${why})`,
	parameters: { type: "object", properties: {} },
});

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

const OPENCODE_PROTOCOLS = [
	"anthropic-messages",
	"google-generative-ai",
	"openai-completions",
	"openai-responses",
] as const satisfies readonly Api[];

/** A protocol OpenCode's gateway speaks. */
export type OpenCodeProtocol = (typeof OPENCODE_PROTOCOLS)[number];

export type OpenCodeStreamSimple = (
	model: Model<Api>,
	context: Context,
	options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

/** What the stream needs of the program it runs in. */
export interface OpenCodeStreamHost {
	/** Its name, for what a person is told to restart. */
	name: string;
	/** pi-ai's request code of a protocol, loaded at the first request. */
	streamSimple(api: OpenCodeProtocol): Promise<OpenCodeStreamSimple>;
	normalizeContext(): Promise<(context: Context) => TranscriptContext>;
	/** Where an anonymous request for `baseUrl` goes: the Bun relay, or not. */
	route(
		baseUrl: string,
		options: SimpleStreamOptions | undefined,
	): Promise<RelayRoute>;
	/**
	 * Also declare the gate's names an agent turn lacks. Not on Pi, which
	 * offers real tools under them (`lib/glob-tool.ts`).
	 */
	declareMissingTools?: true;
}

function resolveOpenCodeStreamApi(
	model: Model<Api>,
	getModelApi?: (modelId: string) => Api | undefined,
): OpenCodeProtocol {
	const api = resolveOpenCodeModelApi(
		model.id,
		model.provider,
		getModelApi?.(model.id) ?? model.api,
	);
	return (
		OPENCODE_PROTOCOLS.find((each) => each === api) ?? "openai-completions"
	);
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
	host: string,
): AssistantMessage {
	if (!relayFailure || !message.errorMessage?.includes("FreeUsageLimitError")) {
		return message;
	}
	return {
		...message,
		errorMessage: `${message.errorMessage}\n\npi-free: this is probably not your free quota. The Bun relay could not be used (${relayFailure}), so the request used a lane OpenCode rejects from non-Bun clients. ${relayRemedy(relayFailure, host)}`,
	};
}

async function pipeStream(
	stream: DeferredAssistantMessageEventStream,
	upstream: AssistantMessageEventStream,
	relayFailure: string | undefined,
	host: string,
): Promise<void> {
	let finalMessage: AssistantMessage | undefined;
	try {
		for await (const received of upstream) {
			const event =
				received.type === "error"
					? {
							...received,
							error: explainRelayFailure(received.error, relayFailure, host),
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
export function createOpenCodeStream(
	host: OpenCodeStreamHost,
	tracker: OpenCodeSessionTracker,
	settings?: {
		anonymous?: boolean;
		/** Original wire API from the live catalog, before dispatch stamping. */
		getModelApi?: (modelId: string) => Api | undefined;
	},
): OpenCodeStreamSimple {
	// opencode-free must not send the account key: the keyed free-tier lane is
	// disabled upstream, so every keyed request 403s with "Model access is
	// disabled". The anonymous `public` bearer is accepted. A keyed stream
	// (no `anonymous` flag) keeps the credential.
	const anonymous = settings?.anonymous === true;
	return (model, context, options) => {
		const headers = createOpenCodeHeaders(tracker, options?.headers);
		let requestOptions = anonymous
			? { ...options, apiKey: OPENCODE_ANONYMOUS_KEY }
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
					const normalizeContext = await host.normalizeContext();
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
					const active = activeTools(messages);
					const missing =
						active.size === 0 || host.declareMissingTools
							? OPENCODE_FREE_REQUIRED_TOOLS.filter((name) => !active.has(name))
							: [];
					if (missing.length > 0) {
						const why =
							active.size === 0
								? "not available in this request"
								: "not available here: use the other tools";
						const leading = messages[0] as SystemMessage;
						messages[0] = {
							...leading,
							toolsAdded: [
								...(leading.toolsAdded ?? []),
								...missing.map((name) => gateDeclaration(name, why)),
							],
						};
						if (active.size === 0)
							requestOptions = { ...requestOptions, toolChoice: "none" };
					}
					sanitizedContext = { messages };
				}
				const streamApi = resolveOpenCodeStreamApi(
					model,
					settings?.getModelApi,
				);
				const upstreamBaseUrl = getOpenCodeModelBaseUrl(
					streamApi,
					model.baseUrl,
				);
				const relayed: RelayRoute = anonymous
					? await host.route(upstreamBaseUrl, options)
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
				await pipeStream(
					stream,
					(await host.streamSimple(streamApi))(
						{ ...normalizedModel, api: streamApi },
						sanitizedContext,
						{ ...requestOptions, headers },
					),
					relayed.relayFailure,
					host.name,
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
