/**
 * Model Telemetry — tracks real-world performance of free models.
 *
 * Hooks into Pi's turn_end event to capture token usage, latency, and
 * success/failure per model. Persists to ~/.pi/free-telemetry.json.
 *
 * Provides a real-world performance signal alongside static CI benchmarks.
 */

import { createLogger } from "./logger.ts";
import { resolveSafeDataFile } from "./paths.ts";
import { createJSONStore } from "./json-persistence.ts";
import type {
	PiAiResolutionEvent,
	PiAiResolutionSnapshot,
} from "./pi-ai-loader.ts";

const _logger = createLogger("telemetry");

// =============================================================================
// Types
// =============================================================================

/** Structured failure classification derived from status codes / error text (M2, #437). */
export type ErrorClass = "401" | "403" | "429" | "5xx" | "network" | "other";

interface TelemetryEntry {
	timestamp: number;
	provider: string;
	model: string;
	success: boolean;
	latencyMs: number;
	/**
	 * True when this row was paired with a `startModelCall` for the same
	 * provider request. An unpaired row is an observation (usage arrived with
	 * no measured call), so it must not be counted as a measured success or
	 * failure (#729). Absent on rows persisted before the field existed.
	 */
	paired?: boolean;
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
	tokensPerSecond: number;
	cost: number;
	stopReason?: string | undefined;
	error?: string;
	/** HTTP status code when the failure came from a provider response. */
	statusCode?: number;
	/** Structured failure classification (derived when not supplied). */
	errorClass?: ErrorClass;
}

export interface ModelTelemetry {
	/** Total calls tracked for this model. */
	totalCalls: number;
	/** Rows observed without a paired start (not measured calls, #729). */
	unpairedCalls: number;
	/** Successful calls. */
	successCalls: number;
	/** Failed calls. */
	errorCalls: number;
	/** Total tokens consumed (input + output). */
	totalTokens: number;
	/** Total prompt (input) tokens. */
	totalPromptTokens: number;
	/** Total completion (output) tokens. */
	totalCompletionTokens: number;
	/** Sum of all latencies in ms (for avg calculation). */
	totalLatencyMs: number;
	/** Sum of all costs. */
	totalCost: number;

	// Derived (computed on read)
	avgLatencyMs: number;
	avgTokensPerSecond: number;
	successRate: number;

	/** Recent calls (last 50). */
	recentCalls: TelemetryEntry[];
}

interface TelemetryStore {
	/** Keyed by "provider/model" */
	models: Record<string, ModelTelemetry>;
	/** When the store was last updated. */
	lastUpdated: number;
	/**
	 * pi-ai resolution diagnostics, one record per session. **Additive and
	 * optional**: a telemetry file written before this existed simply has no
	 * `diagnostics` key, and every reader goes through `?.` — old records keep
	 * parsing with their model data intact.
	 */
	diagnostics?: { piAi?: PiAiDiagnostics };
}

/**
 * Durable half of the pi-ai doctor (#585). One record per session, so a
 * support transcript can show what an install resolved even after the process
 * that hit the problem is gone — the #581 report had none of this.
 *
 * Credential-free by construction: absolute paths, versions, booleans and
 * loader event codes only.
 */
export interface PiAiDiagnostics {
	/** Epoch ms of the recorded snapshot. */
	recordedAt: number;
	/** Bare-specifier copy (the one Node resolves without the entry check). */
	fastPathRoot: string | null;
	fastPathVersion: string | null;
	/** Per allow-listed entry: does the fast-path copy define it? */
	fastPathDefines: Record<string, boolean>;
	/** Fast-path copy exists but cannot serve an entry (#581 shape). */
	shadowed: boolean;
	/** `dist/vendor` bundles present (Bun-compiled hosts need them). */
	vendored: boolean;
	/** Entry-aware resolution per allow-listed entry. */
	entries: Record<string, PiAiEntryDiagnostics>;
	/** Session loads that fell off the fast path (loader-bounded and deduped). */
	events: PiAiResolutionEvent[];
}

/** One entry's resolved source, as persisted. */
export interface PiAiEntryDiagnostics {
	root: string | null;
	version: string | null;
	file: string | null;
	source: "on-disk" | "vendored" | null;
	via: string | null;
}

// =============================================================================
// Constants
// =============================================================================

const TELEMETRY_FILE = resolveSafeDataFile(
	process.env.PI_FREE_TELEMETRY_FILE,
	"free-telemetry.json",
);
const MAX_RECENT_CALLS = 50;

/** Latency samples above this threshold are discarded as implausible. */
const MAX_SANE_LATENCY_MS = 10 * 60 * 1000; // 10 minutes

// In-flight tracking: keyed by a unique call id, value is
// { key: "provider/model", startTime: timestamp }.
// Entries are reaped after 1 hour (the matching recordModelCall never fired,
// e.g. the agent was killed mid-call).
interface InFlightEntry {
	key: string;
	startTime: number;
}
const _inFlight = new Map<string, InFlightEntry>();
const _IN_FLIGHT_TTL_MS = 60 * 60 * 1000;

let _callIdCounter = 0;

function reapStaleInFlight(now: number): void {
	for (const [id, entry] of _inFlight) {
		if (now - entry.startTime > _IN_FLIGHT_TTL_MS) {
			_logger.info("Reaped stale in-flight telemetry entry", {
				callId: id,
				key: entry.key,
				ageMs: Math.round(now - entry.startTime),
			});
			_inFlight.delete(id);
		}
	}
}

// =============================================================================
// Key construction — single source of truth for provider/model keys
// =============================================================================

function telemetryKey(provider: string, model: string): string {
	return `${provider}/${model}`;
}

// =============================================================================
// Storage
// =============================================================================

// Debounce disk writes so a chatty session does not perform one synchronous
// writeFileSync per turn_end. The in-memory cache stays fresh (load() returns
// the latest state immediately), so /free-telemetry always shows current data;
// only the disk flush is coalesced, and flushTelemetry() ends the wait when the
// session does. clearTelemetry() calls flush() to make the explicit user action
// durable right away.
const TELEMETRY_WRITE_DEBOUNCE_MS = 1500;
/** The longest a stuck lock may delay quitting, /new or /reload. */
const TELEMETRY_LOCK_TIMEOUT_MS = 1500;
const _store = createJSONStore<TelemetryStore>(
	TELEMETRY_FILE,
	{ models: {}, lastUpdated: Date.now() },
	{
		debounceMs: TELEMETRY_WRITE_DEBOUNCE_MS,
		lockTimeoutMs: TELEMETRY_LOCK_TIMEOUT_MS,
		isValid: (data) => {
			const models = (data as Partial<TelemetryStore> | null)?.models;
			return typeof models === "object" && models !== null;
		},
	},
);

// =============================================================================
// Entry management
// =============================================================================

function deriveModelTelemetry(entries: TelemetryEntry[]): ModelTelemetry {
	const recent = entries.slice(-MAX_RECENT_CALLS);

	let successCalls = 0;
	let totalTokensFromSuccessful = 0;
	let totalLatencyFromSuccessful = 0;
	let totalTokens = 0;
	let totalPromptTokens = 0;
	let totalCompletionTokens = 0;
	let totalLatencyMs = 0;
	let totalCost = 0;
	let pairedCalls = 0;

	for (const e of entries) {
		totalTokens += e.totalTokens;
		totalPromptTokens += e.promptTokens;
		totalCompletionTokens += e.completionTokens;
		totalCost += e.cost;
		// An unpaired row never measured a call: its latency is a placeholder
		// and its success verdict is not a provider verdict (#729).
		// Rows persisted before `paired` existed carry no flag; back then a
		// measured call is exactly one with a non-zero latency.
		if (!(e.paired ?? e.latencyMs > 0)) continue;
		pairedCalls++;
		totalLatencyMs += e.latencyMs;
		if (e.success) {
			successCalls++;
			totalTokensFromSuccessful += e.totalTokens;
			totalLatencyFromSuccessful += e.latencyMs;
		}
	}

	const totalCalls = pairedCalls;

	return {
		totalCalls,
		unpairedCalls: entries.length - pairedCalls,
		successCalls,
		errorCalls: totalCalls - successCalls,
		totalTokens,
		totalPromptTokens,
		totalCompletionTokens,
		totalLatencyMs,
		totalCost,
		avgLatencyMs:
			successCalls > 0
				? Math.round(totalLatencyFromSuccessful / successCalls)
				: 0,
		avgTokensPerSecond:
			totalLatencyFromSuccessful > 0
				? Number.parseFloat(
						(
							totalTokensFromSuccessful /
							(totalLatencyFromSuccessful / 1000)
						).toFixed(1),
					)
				: 0,
		successRate:
			totalCalls > 0
				? Number.parseFloat(((successCalls / totalCalls) * 100).toFixed(1))
				: 0,
		recentCalls: recent,
	};
}

async function addEntry(entry: TelemetryEntry): Promise<void> {
	await _store.update((store) => {
		const modelKey = telemetryKey(entry.provider, entry.model);

		const existing: TelemetryEntry[] = [
			...(store.models[modelKey]?.recentCalls ?? []),
			entry,
		];

		// Keep only last MAX_RECENT_CALLS * 2 in raw storage (we derive stats from these)
		const pruned = existing.slice(-MAX_RECENT_CALLS * 2);

		return {
			...store,
			models: {
				...store.models,
				[modelKey]: deriveModelTelemetry(pruned),
			},
			lastUpdated: Date.now(),
		};
	});
}

// =============================================================================
// Public API
// =============================================================================

/**
 * Get telemetry for all tracked models.
 */
export function getAllTelemetry(): Record<string, ModelTelemetry> {
	return _store.load().models;
}

/**
 * Get telemetry for a specific provider/model combination.
 */
export function getModelTelemetry(
	provider: string,
	model: string,
): ModelTelemetry | null {
	return _store.load().models[telemetryKey(provider, model)] ?? null;
}

/**
 * Persist one pi-ai resolution snapshot into the telemetry file.
 *
 * The durable counterpart of `/pi-free-health`'s live section: the health
 * report is only visible while the process lives, and the #581 report arrived
 * with nothing but a stack trace. Overwrites the previous record (one per
 * session) rather than appending, so the file cannot grow with every reload.
 */
export async function recordPiAiDiagnostics(
	snapshot: PiAiResolutionSnapshot,
): Promise<void> {
	const entries: Record<string, PiAiEntryDiagnostics> = {};
	for (const [entry, resolution] of Object.entries(snapshot.entries)) {
		entries[entry] = {
			root: resolution.root,
			version: resolution.version,
			file: resolution.file,
			source: resolution.source,
			via: resolution.via,
		};
	}
	const piAi: PiAiDiagnostics = {
		recordedAt: Date.now(),
		fastPathRoot: snapshot.fastPath.root,
		fastPathVersion: snapshot.fastPath.version,
		fastPathDefines: { ...snapshot.fastPath.defines },
		shadowed: snapshot.shadowed,
		vendored: snapshot.vendored,
		entries,
		events: snapshot.events,
	};
	await _store.update((store) => ({
		...store,
		diagnostics: { ...store.diagnostics, piAi },
		lastUpdated: Date.now(),
	}));
	// Flush immediately. Telemetry writes are debounced (1500ms) to coalesce
	// chatty per-turn call records, but this record is written once per session
	// and Pi calls process.exit(0) right after extension startup (see
	// lib/logger.ts): a debounced diagnostics write would routinely vanish with
	// the exact process that needed to record it. Same rationale as
	// clearTelemetry, and bounded to one flush per session.
	await _store.flush();
}

/**
 * The persisted pi-ai diagnostics, or undefined for a telemetry file written
 * before the record existed (or one that has not seen a session yet).
 */
export function getPiAiDiagnostics(): PiAiDiagnostics | undefined {
	return _store.load().diagnostics?.piAi;
}

/**
 * Mark a model call as started and return a unique call id.
 * Pass this id to {@link recordModelCall} to pair the start/end correctly.
 */
export function startModelCall(provider: string, model: string): string {
	// Monotonic clock for latency measurement (immune to NTP skew / system
	// suspend); wall clock only for the human-readable call id correlation tag.
	const start = performance.now();
	const ts = Date.now();
	reapStaleInFlight(start);
	const callId = `${telemetryKey(provider, model)}:${ts}:${++_callIdCounter}`;
	_inFlight.set(callId, {
		key: telemetryKey(provider, model),
		startTime: start,
	});
	return callId;
}

/** Options for {@link recordModelCall} */
export interface RecordModelCallOptions {
	success: boolean;
	stopReason?: string | undefined;
	errorMessage?: string | undefined;
	/** HTTP status code observed on the provider response. */
	statusCode?: number;
	/** Structured failure class; derived from the message when omitted. */
	errorClass?: ErrorClass;
}

/**
 * Derive a structured {@link ErrorClass} from a status code and/or error
 * message. Best-effort classification used to turn opaque "failed" telemetry
 * entries into incident-relevant buckets (Cline workos: 401 vs 403-vs-headers
 * vs gateway 5xx). Numeric status codes win when present; otherwise the error
 * text is scanned for embedded statuses or network-failure fingerprints.
 */
export function classifyError(
	message: string | undefined,
	statusCode?: number,
): ErrorClass | undefined {
	if (!message && statusCode === undefined) return undefined;
	if (statusCode !== undefined) {
		if (statusCode === 401) return "401";
		if (statusCode === 403) return "403";
		if (statusCode === 429) return "429";
		if (statusCode >= 500 && statusCode < 600) return "5xx";
		// A non-failure status (e.g. 200) carries no class unless the message
		// itself describes a failure.
		if (!message) return undefined;
	}
	if (message) {
		// A fetch-level network failure (TypeError in browsers, node-style
		// undici/fetch errors) is distinct from an HTTP status failure.
		if (
			/Failed to fetch|fetch failed|network error|ECONN|ENOTFOUND|EHOST|EAI_AGAIN|ETIMEDOUT|socket hang up|underlying connection|unexpected end of file/i.test(
				message,
			)
		) {
			return "network";
		}
		if (/\b401\b/.test(message)) return "401";
		if (/\b403\b/.test(message)) return "403";
		if (/\b429\b/.test(message)) return "429";
		if (/\b5\d\d\b/.test(message)) return "5xx";
	}
	return "other";
}

/**
 * Record a completed model call with its usage data.
 * Call this from turn_end when the message is an AssistantMessage.
 *
 * @param callId - The call id returned by {@link startModelCall}, or undefined
 *   if no matching start was recorded.
 * @param provider - The provider ID
 * @param model - The model ID
 * @param usage - Token usage { input, output, totalTokens }
 * @param cost - Cost in USD
 * @param options - Options object ({@link RecordModelCallOptions})
 */
export async function recordModelCall(
	callId: string | undefined,
	provider: string,
	model: string,
	usage: { input: number; output: number; totalTokens: number },
	cost: number,
	options: RecordModelCallOptions,
): Promise<void> {
	const { success, stopReason, errorMessage, statusCode, errorClass } = options;
	// Wall clock for the stored entry timestamp; monotonic clock for the
	// elapsed-latency measurement so NTP adjustments or system suspend cannot
	// corrupt the recorded duration.
	const now = Date.now();
	const end = performance.now();

	let latencyMs: number;
	let paired = false;
	if (callId && _inFlight.has(callId)) {
		const entry = _inFlight.get(callId)!;
		latencyMs = Math.round(end - entry.startTime);
		_inFlight.delete(callId);
		paired = true;
	} else {
		// No matching start — record 0 latency rather than a bogus value.
		latencyMs = 0;
		_logger.info("recordModelCall: no matching startModelCall", {
			callId: callId ?? "(none)",
			provider,
			model,
		});
	}

	// Discard implausibly long latency samples (e.g. system was suspended).
	if (latencyMs > MAX_SANE_LATENCY_MS) {
		_logger.info("Discarding implausible latency sample", {
			callId,
			provider,
			model,
			latencyMs,
			thresholdMs: MAX_SANE_LATENCY_MS,
		});
		latencyMs = 0;
	}

	const totalTokens = usage.totalTokens || usage.input + usage.output;
	const tokensPerSecond =
		latencyMs > 0
			? Number.parseFloat((totalTokens / (latencyMs / 1000)).toFixed(1))
			: 0;
	const derivedErrorClass =
		errorClass ??
		(errorMessage ? classifyError(errorMessage, statusCode) : undefined);

	const entry: TelemetryEntry = {
		timestamp: now,
		provider,
		model,
		success,
		latencyMs,
		paired,
		promptTokens: usage.input,
		completionTokens: usage.output,
		totalTokens,
		tokensPerSecond,
		cost,
		stopReason,
		...(errorMessage ? { error: errorMessage } : {}),
		...(statusCode === undefined ? {} : { statusCode }),
		...(derivedErrorClass ? { errorClass: derivedErrorClass } : {}),
	};

	await addEntry(entry);

	_logger.info(`Telemetry: ${telemetryKey(provider, model)}`, {
		latencyMs,
		totalTokens,
		tokensPerSecond,
		success,
		paired,
		cost,
	});
}

/** Write the calls still waiting for the debounce, before the process exits. */
export async function flushTelemetry(): Promise<void> {
	await _store.flush();
}

/**
 * Clear all telemetry data. False when the file still holds it: the clear then
 * waits for the next write.
 */
export async function clearTelemetry(): Promise<boolean> {
	await _store.update(() => ({
		models: {},
		lastUpdated: Date.now(),
	}));
	// Explicit user action (/clear-free-telemetry) — flush the debounced
	// write so the clear is durable immediately rather than after the debounce.
	return _store.flush().catch((error: unknown) => {
		_logger.warn("Could not clear the telemetry file", { error });
		return false;
	});
}

/**
 * Get the path to the telemetry file.
 */
export function getTelemetryPath(): string {
	return TELEMETRY_FILE;
}

/** Per-provider aggregation of telemetry failure classes (M2, #437). */
export interface ProviderErrorCounts {
	/** 401 + 403 (auth failures). */
	authFailures: number;
	"401": number;
	"403": number;
	"429": number;
	"5xx": number;
	network: number;
	other: number;
}

/**
 * Aggregate failure classes per provider from recorded telemetry entries.
 * Status codes/classes only — never error bodies or messages.
 */
export function getProviderErrorCounts(): ReadonlyMap<
	string,
	ProviderErrorCounts
> {
	const counts = new Map<string, ProviderErrorCounts>();
	const bump = (provider: string, errorClass: ErrorClass): void => {
		let entry = counts.get(provider);
		if (!entry) {
			entry = {
				authFailures: 0,
				"401": 0,
				"403": 0,
				"429": 0,
				"5xx": 0,
				network: 0,
				other: 0,
			};
			counts.set(provider, entry);
		}
		entry[errorClass] += 1;
		if (errorClass === "401" || errorClass === "403") entry.authFailures += 1;
	};

	for (const telemetry of Object.values(_store.load().models)) {
		for (const entry of telemetry.recentCalls) {
			if (entry.errorClass) bump(entry.provider, entry.errorClass);
		}
	}
	return counts;
}
