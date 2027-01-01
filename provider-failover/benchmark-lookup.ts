/**
 * Benchmark lookup logic — extracted from hardcoded-benchmarks.ts
 * for maintainability (the data file is ~10k lines of JSON-like entries).
 *
 * This module re-exports everything consumers currently import from
 * hardcoded-benchmarks, so you can switch imports to this file without
 * breaking anything.
 *
 * ENHANCED: Added debug logging and provider-specific normalizers
 */

import { createLogger } from "../lib/logger.ts";
import type { ModelMatchHints } from "../lib/types.ts";

const _logger = createLogger("benchmark-lookup");
import {
	HARDCODED_BENCHMARKS,
	type HardcodedBenchmark,
} from "./hardcoded-benchmarks.ts";

// Re-export the type and data so callers can migrate imports here
type BenchmarkEntry = [string, HardcodedBenchmark];

type BenchmarkIndex = {
	exact: Map<string, HardcodedBenchmark>;
	variants: Map<string, BenchmarkEntry[]>;
};

let benchmarkEntries: BenchmarkEntry[] | undefined;
let benchmarkIndex: BenchmarkIndex | undefined;

function getBenchmarkEntries(): BenchmarkEntry[] {
	return (benchmarkEntries ??= Object.entries(
		HARDCODED_BENCHMARKS,
	) as BenchmarkEntry[]);
}

/**
 * Build the prefix index once, after the lazy benchmark catalog is first
 * needed. Every model prefix is indexed so a lookup only visits variants of
 * that base model instead of the whole catalog.
 */
function getBenchmarkIndex(): BenchmarkIndex {
	if (benchmarkIndex) return benchmarkIndex;

	const exact = new Map<string, HardcodedBenchmark>();
	const variants = new Map<string, BenchmarkEntry[]>();
	for (const entry of getBenchmarkEntries()) {
		const [key, data] = entry;
		exact.set(key, data);

		const segments = key.split("-");
		for (let end = 1; end < segments.length; end++) {
			const prefix = segments.slice(0, end).join("-");
			const candidates = variants.get(prefix);
			if (candidates) {
				candidates.push(entry);
			} else {
				variants.set(prefix, [entry]);
			}
		}
	}

	benchmarkIndex = { exact, variants };
	return benchmarkIndex;
}

// =============================================================================
// Debug Logging
// =============================================================================

// Debug logging is opt-in because it emits one line per model per match
// attempt (hundreds–thousands at startup). When enabled, entries flow through
// the structured logger (namespace "benchmark-lookup") to ~/.pi/free.log via
// the buffered async stream — no per-model synchronous file writes.
let debugEnabled = process.env.PI_FREE_BENCHMARK_DEBUG === "1";

/**
 * Emit a structured debug line for a benchmark match attempt/match/miss.
 * Routed through the shared logger so it lands in ~/.pi/free.log under the
 * "benchmark-lookup" namespace, using the buffered stream (no sync I/O).
 */
function logDebug(entry: {
	provider?: string | undefined;
	modelId: string;
	modelName: string;
	action: "attempt" | "match" | "miss" | "normalized";
	strategy?: string;
	normalizedId?: string;
	matchKey?: string;
	intelligenceIndex?: number | undefined;
	details?: string;
}): void {
	if (!debugEnabled) return;
	_logger.debug(entry.action, {
		provider: entry.provider ?? "unknown",
		modelId: entry.modelId,
		modelName: entry.modelName,
		...(entry.strategy ? { strategy: entry.strategy } : {}),
		...(entry.normalizedId ? { normalizedId: entry.normalizedId } : {}),
		...(entry.matchKey ? { matchKey: entry.matchKey } : {}),
		...(entry.intelligenceIndex !== undefined
			? { intelligenceIndex: entry.intelligenceIndex }
			: {}),
		...(entry.details ? { details: entry.details } : {}),
	});
}

// =============================================================================
// Provider-Specific Normalizers
// =============================================================================

const COMMON_SUFFIX_PATTERNS = [
	/-\d{8}$/g, // Date suffixes like -20250514
	/-v\d+(\.\d+)?$/g, // Version suffixes like -v1.1
	/-\d{3,}$/g, // Numeric suffixes like -001, -2603
	/-it$/g, // -it (Gemma convention)
	/-fp\d+$/g, // -fp8, -fp16
	/-bf\d+$/g, // -bf16
	/-preview$/g, // -preview
	/-exp$/g, // -exp (experimental)
	/-turbo$/g, // -turbo (Together AI suffix)
	/-instant$/g, // -instant (Groq suffix for fast-response models)
	/-instruct-0\.\d+$/g, // HuggingFace revision tags
];

const DATE_QUALIFIER_PATTERN = /^\d{4,8}$/;
const MONTH_QUALIFIER_SEGMENTS = new Set([
	"jan",
	"feb",
	"mar",
	"apr",
	"may",
	"jun",
	"jul",
	"aug",
	"sep",
	"oct",
	"nov",
	"dec",
]);
const SIZE_QUALIFIER_PATTERN = /^a?\d+(\.\d+)?b$/i;
const YEAR_QUALIFIER_PATTERN = /^\d{2}$/;

/**
 * Apply provider-specific ID normalization to handle naming conventions
 */
/** Normalize NVIDIA model IDs by stripping org prefixes like meta/, mistralai/ */
function normalizeNvidia(ctx: {
	normalized: string;
	strategies: string[];
}): void {
	const prefixMatch = ctx.normalized.match(
		/^(meta|mistralai|microsoft|qwen|nvidia|ibm|google|ai21labs|bigcode|databricks|deepseek-ai|01-ai|adept|aisingapore|baai|bytedance|luma|stabilityai|fireworks|upstage|voyage|snowflake|recursal|kdan|unity|cloudflare|fblgit|nttdata|dito|nousresearch|espressomodels|ftmsh|huggingface|isolationai|pinglab|functionnetwork|huggingfaceh4|mcw|shutterstock)[^/]*\//,
	);
	if (prefixMatch) {
		ctx.normalized = ctx.normalized.replaceAll(/^[^/]+\//g, "");
		ctx.strategies.push("strip-nvidia-prefix");
	}
}

/** Normalize Cloudflare model IDs by stripping @cf/namespace/ prefix */
function normalizeCloudflare(ctx: {
	normalized: string;
	strategies: string[];
}): void {
	if (ctx.normalized.startsWith("@cf/")) {
		ctx.normalized = ctx.normalized.replaceAll(/^@cf\/[^/]+\//g, "");
		ctx.strategies.push("strip-cf-namespace");
	}
}

/** Strip OpenRouter's :free suffix from model IDs */
function normalizeFreeSuffix(ctx: {
	normalized: string;
	strategies: string[];
}): void {
	if (ctx.normalized.includes(":free")) {
		ctx.normalized = ctx.normalized.replaceAll(/:free$/g, "");
		ctx.strategies.push("strip-free-suffix");
	}
}

/** Handle Ollama model:tag format by replacing colons with dashes */
function normalizeOllama(ctx: {
	normalized: string;
	strategies: string[];
}): void {
	if (ctx.normalized.includes(":")) {
		ctx.normalized = ctx.normalized.replaceAll(/:/g, "-");
		ctx.strategies.push("ollama-colon-to-dash");
	}
}

/** Strip Groq-specific numeric suffixes (-32768) and -versatile */
function normalizeGroq(ctx: {
	normalized: string;
	strategies: string[];
}): void {
	if (/-\d+$/.test(ctx.normalized)) {
		ctx.normalized = ctx.normalized.replaceAll(/-\d+$/g, "");
		ctx.strategies.push("strip-groq-numeric-suffix");
	}
	if (ctx.normalized.includes("-versatile")) {
		ctx.normalized = ctx.normalized.replaceAll(/-versatile$/g, "");
		ctx.strategies.push("strip-groq-versatile");
	}
}

/** Normalize Cerebras llama format (llama3.1-8b -> llama-3.1-8b) and add -instruct */
function normalizeCerebras(ctx: {
	normalized: string;
	strategies: string[];
}): void {
	if (/^llama\d/.test(ctx.normalized)) {
		ctx.normalized = ctx.normalized.replaceAll(/^llama(\d)/g, "llama-$1");
		ctx.strategies.push("cerebras-llama-dash");
	}
	if (
		/^llama-[\d.]+-\d+b$/.test(ctx.normalized) &&
		!ctx.normalized.includes("instruct")
	) {
		ctx.normalized = ctx.normalized.replaceAll(
			/^(llama-[\d.]+-\d+b)/g,
			"$1-instruct",
		);
		ctx.strategies.push("add-instruct-suffix");
	}
}

/** Strip Mistral's -latest suffix */
function normalizeMistral(ctx: {
	normalized: string;
	strategies: string[];
}): void {
	if (ctx.normalized.includes("-latest")) {
		ctx.normalized = ctx.normalized.replaceAll(/-latest$/g, "");
		ctx.strategies.push("strip-mistral-latest");
	}
}

/** Strip generic suffixes (dates, versions, preview, fp*) that aren't in benchmarks */
function stripCommonSuffixes(ctx: {
	normalized: string;
	strategies: string[];
}): void {
	for (const pattern of COMMON_SUFFIX_PATTERNS) {
		if (pattern.test(ctx.normalized)) {
			ctx.normalized = ctx.normalized.replaceAll(pattern, "");
			ctx.strategies.push(
				`strip-${pattern.source.replace(/[\\^$.*+?()[\]{}|]/g, "").slice(0, 10)}`,
			);
		}
	}
}

function applyProviderNormalization(
	modelId: string,
	provider?: string,
): { normalized: string; strategy: string } {
	const ctx: { normalized: string; strategies: string[] } = {
		normalized: modelId.toLowerCase(),
		strategies: [],
	};

	if (provider === "nvidia") normalizeNvidia(ctx);
	if (provider === "cloudflare") normalizeCloudflare(ctx);
	// Strip generic org/ prefix (e.g., "google/", "mistralai/") before everything
	const stripped = ctx.normalized.replace(/^[^/]+\//, "");
	if (stripped !== ctx.normalized) {
		ctx.normalized = stripped;
		ctx.strategies.push("strip-org-prefix");
	}

	normalizeFreeSuffix(ctx);
	// Also strip -free suffix (used by ZenMux, etc.)
	if (ctx.normalized.endsWith("-free")) {
		ctx.normalized = ctx.normalized.replaceAll(/-free$/g, "");
		ctx.strategies.push("strip-free-suffix");
	}

	// General normalization: convert llamaN → llama-N (e.g., llama3-70b → llama-3-70b)
	if (/^llama\d/.test(ctx.normalized)) {
		ctx.normalized = ctx.normalized.replaceAll(/^llama(\d)/g, "llama-$1");
		ctx.strategies.push("llama-dash-general");
	}

	if (provider === "ollama" || provider === "ollama-cloud")
		normalizeOllama(ctx);
	if (provider === "groq") normalizeGroq(ctx);
	if (provider === "cerebras") normalizeCerebras(ctx);
	if (provider === "mistral") normalizeMistral(ctx);
	stripCommonSuffixes(ctx);

	return {
		normalized: ctx.normalized,
		strategy: ctx.strategies.join(","),
	};
}

// =============================================================================
// Prefix fallback helpers
// =============================================================================

/**
 * Segments that indicate a variant of the same base model
 * (effort level, reasoning mode, date, preview) — NOT a fundamentally different model.
 * Used to filter prefix matches so we don't cross model boundaries
 * (e.g. gpt-4o → gpt-4o-mini is wrong, but gpt-4o → gpt-4o-aug-24 is fine).
 */
const VARIANT_QUALIFIER_SEGMENTS = new Set([
	"reasoning",
	"non-reasoning",
	"high",
	"low",
	"medium",
	"xhigh",
	"preview",
	"adaptive",
	"fast",
	"instruct",
	"chat",
	"speciale",
	"chatgpt",
	"latest",
]);

/**
 * Check if a segment is a variant qualifier rather than a different model identifier.
 * Accepts effort levels, reasoning modes, date codes and size specifiers. A version is not one:
 * "deepseek" + "v4.1" is another model than the DeepSeek V3.2 that was looked up.
 */
function isVariantQualifier(segment: string): boolean {
	if (VARIANT_QUALIFIER_SEGMENTS.has(segment)) return true;
	// Date codes like "0528", "20250514"
	if (DATE_QUALIFIER_PATTERN.test(segment)) return true;
	// Month names (from date suffixes like "may-25", "mar-24")
	if (MONTH_QUALIFIER_SEGMENTS.has(segment)) return true;
	// Size specifiers like "70b", "8b", "a35b", "a3b" (MoE notation)
	if (SIZE_QUALIFIER_PATTERN.test(segment)) return true;
	// Two-digit year like "25", "24"
	if (YEAR_QUALIFIER_PATTERN.test(segment)) return true;
	return false;
}

/**
 * "GLM-5.3 (Max)" is GLM-5.3 at its highest effort, but "Qwen3.8 Max" is a
 * model of its own. Only the original name tells them apart.
 */
function isMaxEffort(segment: string, data: HardcodedBenchmark): boolean {
	return segment === "max" && data.originalModel.toLowerCase().includes("(max");
}

/**
 * Normalize model ID by reordering size tokens to match AA convention.
 * Converts "70b-instruct" → "instruct-70b", "405b-chat" → "chat-405b".
 * AA uses instruct-70b order while providers often use 70b-instruct.
 */
function normalizeSizeTokenOrder(id: string): string {
	// Convert "70b-instruct" → "instruct-70b", "405b-chat" → "chat-405b"
	const suffixes = new Set(["instruct", "chat"]);
	const parts = id.split("-");
	for (let i = 0; i < parts.length - 1; i++) {
		// Loop bounds prove both defined; the guard keeps it honest
		// instead of asserting.
		const current = parts[i];
		const next = parts[i + 1];
		if (current === undefined || next === undefined) continue;
		const lower = current.toLowerCase();
		if (lower.endsWith("b") && suffixes.has(next.toLowerCase())) {
			// Validate the part before 'b' is a number
			const num = lower.slice(0, -1);
			if (num.length > 0 && !Number.isNaN(Number.parseFloat(num))) {
				[parts[i], parts[i + 1]] = [next, current];
				break;
			}
		}
	}
	return parts.join("-");
}

/**
 * Extract the base model ID from a provider model ID.
 * Strips ALL provider prefixes ("openai/", "@cf/meta/", "@cf/qwen/"), :free suffix, date suffixes, and version suffixes.
 */
function extractBaseModelId(modelId: string): string {
	return modelId
		.toLowerCase()
		.replaceAll(/^.*\//g, "") // Strip ALL path prefixes - keep only last segment
		.replaceAll(/:free$/g, "") // Strip :free suffix
		.replaceAll(/-\d{8}$/g, "") // Strip date suffixes like -20250514
		.replaceAll(/-v\d+(\.\d+)?$/g, "") // Strip version suffixes like -v1.1
		.replaceAll(/-\d{3,}$/g, "") // Strip numeric suffixes like -001, -2603
		.replaceAll(/-it$/g, "") // Strip -it suffix (Gemma convention for "instruct")
		.replaceAll(/-fp\d+$/g, "") // Strip -fp8, -fp16 suffixes
		.replaceAll(/-bf\d+$/g, "") // Strip -bf16 suffixes
		.trim();
}

/**
 * Find the best benchmark variant by prefix matching.
 * Given a base model ID, finds all benchmark keys that are variants of it
 * (same base model with effort/reasoning/date qualifiers) and returns the
 * variant with the highest intelligenceIndex.
 */
function findBestVariantByPrefix(
	baseId: string,
	provider?: string,
	originalId?: string,
): HardcodedBenchmark | null {
	const prefixKey = baseId + "-";
	const { exact, variants } = getBenchmarkIndex();
	const exactMatch = exact.get(baseId);

	if (exactMatch?.intelligenceIndex !== undefined) {
		logDebug({
			provider,
			modelId: originalId || baseId,
			modelName: "",
			action: "match",
			strategy: "exact-prefix-match",
			matchKey: baseId,
			intelligenceIndex: exactMatch.intelligenceIndex,
		});
		return exactMatch;
	}

	const candidates: BenchmarkEntry[] = [];
	for (const entry of variants.get(baseId) ?? []) {
		const [key] = entry;
		// Check that the first segment after the prefix is a qualifier
		// (prevents gpt-4o → gpt-4o-mini cross-model matches)
		if (key.startsWith(prefixKey)) {
			const remainder = key.slice(prefixKey.length);
			const firstSegment = remainder.split("-")[0]!;
			if (
				isVariantQualifier(firstSegment) ||
				isMaxEffort(firstSegment, entry[1])
			)
				candidates.push(entry);
		}
	}

	if (candidates.length === 0) return null;

	// Pick the candidate with the highest intelligenceIndex
	candidates.sort((a, b) => {
		const ciA = a[1].intelligenceIndex ?? -1;
		const ciB = b[1].intelligenceIndex ?? -1;
		return ciB - ciA;
	});

	// Only return if the best candidate has a intelligenceIndex
	if (candidates[0]![1].intelligenceIndex !== undefined) {
		logDebug({
			provider,
			modelId: originalId || baseId,
			modelName: "",
			action: "match",
			strategy: "variant-prefix-match",
			normalizedId: baseId,
			matchKey: candidates[0]![0],
			intelligenceIndex: candidates[0]![1].intelligenceIndex,
			details: `${candidates.length} candidates`,
		});
		return candidates[0]![1];
	}

	return null;
}

// =============================================================================
// Strategy steps
// =============================================================================

function tryDirectSubstringMatch(
	search: string,
	provider: string | undefined,
	modelId: string,
	modelName: string,
): HardcodedBenchmark | null {
	// Collect ALL substring matches, then return the LONGEST key. This
	// prevents short general keys (e.g. "mistral-medium-3") from shadowing
	// longer specific keys (e.g. "mistral-medium-3.5") when a provider
	// uses a different separator convention in the model ID.
	let bestKey: string | null = null;
	let bestData: HardcodedBenchmark | null = null;
	for (const [key, data] of getBenchmarkEntries()) {
		if (search.includes(key.toLowerCase())) {
			if (bestKey === null || key.length > bestKey.length) {
				bestKey = key;
				bestData = data;
			}
		}
	}
	if (bestKey !== null && bestData !== null) {
		logDebug({
			provider,
			modelId,
			modelName,
			action: "match",
			strategy: "direct-substring",
			matchKey: bestKey,
			intelligenceIndex: bestData.intelligenceIndex,
		});
		return bestData;
	}
	return null;
}

function tryProviderNormalizedMatch(
	modelId: string,
	provider: string | undefined,
	modelName: string,
): { result: HardcodedBenchmark | null; normalized: string } {
	const { normalized, strategy } = applyProviderNormalization(
		modelId,
		provider,
	);

	if (normalized === modelId.toLowerCase()) {
		return { result: null, normalized };
	}

	logDebug({
		provider,
		modelId,
		modelName,
		action: "normalized",
		strategy,
		normalizedId: normalized,
	});

	for (const [key, data] of getBenchmarkEntries()) {
		if (normalized.includes(key.toLowerCase())) {
			logDebug({
				provider,
				modelId,
				modelName,
				action: "match",
				strategy: `provider-normalized:${strategy}`,
				matchKey: key,
				intelligenceIndex: data.intelligenceIndex,
			});
			return { result: data, normalized };
		}
	}

	return { result: null, normalized };
}

function tryPrefixFallback(
	normalizedId: string,
	provider: string | undefined,
	modelId: string,
	modelName: string,
): HardcodedBenchmark | null {
	const baseId = extractBaseModelId(normalizedId);
	if (!baseId) return null;

	const best = findBestVariantByPrefix(baseId, provider, modelId);
	if (best) return best;

	// Try with word-order normalization
	// (e.g., llama-3.3-70b-instruct → llama-3.3-instruct-70b)
	const reordered = normalizeSizeTokenOrder(baseId);
	if (reordered === baseId) return null;

	logDebug({
		provider,
		modelId,
		modelName,
		action: "normalized",
		strategy: "size-token-reorder",
		normalizedId: reordered,
	});

	return findBestVariantByPrefix(reordered, provider, modelId);
}

// =============================================================================
// Main lookup
// =============================================================================

export function findHardcodedBenchmark(
	modelName: string,
	modelId: string,
	provider?: string,
	hints?: ModelMatchHints,
): HardcodedBenchmark | null {
	// Normalize: convert colons to dashes (Ollama model:tag format)
	const search = `${modelName} ${modelId}`.toLowerCase().replaceAll(":", "-");

	logDebug({ provider, modelId, modelName, action: "attempt" });

	// 1. Direct substring match (longest-key wins, so "minimax-m2.5" beats
	// "minimax-m2" when both could match).
	const direct = tryDirectSubstringMatch(search, provider, modelId, modelName);
	if (direct) return direct;

	// 2. Provider-specific normalization
	const { result: normalizedResult, normalized } = tryProviderNormalizedMatch(
		modelId,
		provider,
		modelName,
	);
	if (normalizedResult) return normalizedResult;

	// A dated build keeps its own score; the fallback below drops the date.
	const dated = modelId
		.toLowerCase()
		.replace(/^.*\//, "")
		.replace(/[:-]free$/, "")
		.replaceAll(":", "-");
	const sameBuild = findBestVariantByPrefix(dated, provider, modelId);
	if (sameBuild) return sameBuild;

	// The catalog is keyed by display name: "Tencent Hy4" is `tencent/hy4`.
	// Gateways may write "Vendor: Model (free)", and a stored name already ends
	// in the label that enhanceModelNameWithIntelligenceIndex added.
	const unlabelled = modelName.toLowerCase().replace(/ \[ii: [\d.]+\]$/, "");
	const displayName = unlabelled.endsWith("(free)")
		? unlabelled.slice(0, -"(free)".length).trimEnd()
		: unlabelled;
	for (const name of [displayName, displayName.replace(/^[^:]+:\s+/, "")]) {
		const key = name.replaceAll(/[\s:]+/g, "-");
		const named = findBestVariantByPrefix(key, provider, modelId);
		if (named) return named;
	}

	// 3. Prefix fallback with base model extraction. Also try models.dev
	// canonical IDs/names when available for opaque gateway model IDs.
	const prefixCandidates = [normalized, hints?.id, hints?.name]
		.map((candidate) =>
			(candidate?.trim() ?? "").toLowerCase().replaceAll(/[\s_:]+/g, "-"),
		)
		.filter(Boolean);
	for (const candidate of prefixCandidates) {
		const prefix = tryPrefixFallback(candidate, provider, modelId, modelName);
		if (prefix) return prefix;
	}

	// No match found
	logDebug({
		provider,
		modelId,
		modelName,
		action: "miss",
		strategy: "all-strategies-failed",
		normalizedId: normalized,
		details: `Final normalized: ${normalized}`,
	});

	return null;
}

/**
 * Get score from hardcoded data
 */
export function getHardcodedScore(
	modelName: string,
	modelId: string,
	provider?: string,
	hints?: ModelMatchHints,
): number | null {
	const benchmark = findHardcodedBenchmark(modelName, modelId, provider, hints);
	return benchmark?.intelligenceIndex ?? null;
}

/**
 * Enhance model name with Intelligence Index score
 * Returns model name with the score appended if available
 */
export function enhanceModelNameWithIntelligenceIndex(
	modelName: string,
	modelId: string,
	provider?: string,
	hints?: ModelMatchHints,
): string {
	const benchmark = findHardcodedBenchmark(modelName, modelId, provider, hints);
	if (benchmark?.intelligenceIndex !== undefined) {
		return `${modelName} [II: ${benchmark.intelligenceIndex.toFixed(1)}]`;
	}
	return modelName;
}
