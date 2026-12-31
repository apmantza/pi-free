/**
 * Requests and tokens used per provider (#794), counted from the session
 * files Pi already saves. pi-free keeps no counter of its own: nothing to lock,
 * nothing to repair, and use from before this existed shows up too.
 */

import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { PROVIDER_OPENROUTER } from "../constants.ts";
import { countedSince, DAY_MS, dailyLimit } from "./daily-use.ts";
import { isOpenRouterFreeModel } from "./free-models.ts";
import {
	isOpenRouterPaidModel,
	type OpenRouterCatalogSource,
} from "./openrouter-free-view.ts";
import { PI_DATA_DIR } from "./paths.ts";
import { formatQuotaStatus } from "./quota-monitor.ts";
import { getProviderRegistry } from "./registry.ts";
import { classifyError } from "./telemetry.ts";
import type { ProviderFacts } from "./provider-definition.ts";
import { PROVIDER_TABLE } from "../providers/provider-table.ts";

/** The part of Pi's command and event context this module reads. */
interface UsageContext {
	sessionManager: {
		getEntries(): readonly unknown[];
		/** Empty for a session that is not saved. */
		getSessionDir(): string;
	};
	modelRegistry: OpenRouterCatalogSource;
}

interface Totals {
	requests: number;
	failed: number;
	rateLimited: number;
	input: number;
	cached: number;
	output: number;
}

interface UsageRequest extends Totals {
	/** Same for every copy of a message: a fork keeps entry ids and times. */
	key: string;
	provider: string;
	model: string;
	timestamp: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * The request behind a session entry, or undefined when there was none.
 * Only replies name the model that answered. Conversation summaries carry tokens but
 * no model, so they cannot be given to a provider and are left out.
 */
function requestOf(entry: unknown): UsageRequest | undefined {
	if (!isRecord(entry)) return undefined;
	const source = entry.type === "message" ? entry.message : entry;
	if (!isRecord(source)) return undefined;
	if (entry.type !== "message" && entry.type !== "usage") return undefined;
	const { provider, model } = source;
	if (typeof provider !== "string" || typeof model !== "string") {
		return undefined;
	}
	const timestamp =
		typeof source.timestamp === "number"
			? source.timestamp
			: Date.parse(String(source.timestamp));
	if (!Number.isFinite(timestamp)) return undefined;

	const usage = isRecord(source.usage) ? source.usage : {};
	const failed = source.stopReason === "error";
	const reason =
		typeof source.errorMessage === "string" ? source.errorMessage : undefined;
	return {
		key: `${String(entry.id)}|${timestamp}`,
		provider,
		model,
		timestamp,
		requests: 1,
		failed: failed ? 1 : 0,
		rateLimited: failed && classifyError(reason) === "429" ? 1 : 0,
		input: count(usage.input) + count(usage.cacheWrite),
		cached: count(usage.cacheRead),
		output: count(usage.output),
	};
}

/**
 * Lines end at "\n" only. `node:readline` also splits at U+2028 and U+2029,
 * which JSON leaves unescaped inside a message. A last line without its "\n" is
 * still being written, so it is left for next time.
 */
async function* linesOf(file: string): AsyncGenerator<string> {
	// Collected, not concatenated: one message can span hundreds of chunks.
	let unfinished: string[] = [];
	for await (const chunk of createReadStream(file, {
		encoding: "utf8",
		highWaterMark: 1024 * 1024,
	})) {
		const lines = String(chunk).split("\n");
		const last = lines.pop() ?? "";
		if (lines.length > 0) {
			unfinished.push(lines.shift() ?? "");
			yield unfinished.join("");
			yield* lines;
			unfinished = [];
		}
		unfinished.push(last);
	}
}

/** Pi's "sessions" folder: one folder per project, subagents' below those. */
function defaultRoot(): string {
	const configured = process.env.PI_CODING_AGENT_DIR;
	const agentDir = configured
		? configured.replace(/^~(?=$|[\\/])/u, dirname(PI_DATA_DIR))
		: join(PI_DATA_DIR, "agent");
	return join(agentDir, "sessions");
}

/** The names in a folder; none when it is gone, or is a file. */
async function listFolder(folder: string): Promise<string[]> {
	try {
		return await readdir(folder);
	} catch (error) {
		if (isGone(error)) return [];
		throw error;
	}
}

function isGone(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Every session file Pi may have written: the default folder with all its
 * subfolders, and the running session's own folder. A folder the user chose is
 * read without its subfolders, because it can be any folder at all. Oh My Pi
 * keeps the same layout under its own "agent/sessions".
 */
async function sessionFiles(
	sessionDir: string,
	onUnreadable: () => void,
): Promise<Set<string>> {
	const files = new Set<string>();
	const visited = new Set<string>();
	const read = async (folder: string, deep: boolean): Promise<void> => {
		try {
			const names = await listFolder(folder);
			if (names.length === 0) return;
			// A link can lead back to a folder above it.
			const real = await realpath(folder);
			if (visited.has(real)) return;
			visited.add(real);
			for (const name of names) {
				if (name.endsWith(".jsonl")) files.add(join(real, name));
				else if (deep) await read(join(real, name), true);
			}
		} catch {
			onUnreadable();
		}
	};
	await read(defaultRoot(), true);
	if (sessionDir) {
		const parent = dirname(sessionDir);
		const isHostRoot =
			basename(parent) === "sessions" && basename(dirname(parent)) === "agent";
		await (isHostRoot ? read(parent, true) : read(sessionDir, false));
	}
	return files;
}

/** Requests since `since` from every saved session, copies included. */
async function savedRequests(
	sessionDir: string,
	since: number,
): Promise<{ requests: UsageRequest[]; unreadable: number }> {
	const requests: UsageRequest[] = [];
	let unreadable = 0;
	const files = await sessionFiles(sessionDir, () => unreadable++);
	for (const file of files) {
		try {
			// Files only grow, so an older one has nothing recent in it.
			if ((await stat(file)).mtimeMs < since) continue;
			for await (const line of linesOf(file)) {
				let entry: unknown;
				try {
					entry = JSON.parse(line);
				} catch {
					// A crash can leave a line cut short; the next ones are fine.
					continue;
				}
				const request = requestOf(entry);
				if (request) requests.push(request);
			}
		} catch (error) {
			// Deleted since the folder was listed: nothing left to count.
			if (!isGone(error)) unreadable++;
		}
	}
	return { requests, unreadable };
}

function add(total: Totals | undefined, request: Totals): Totals {
	return {
		requests: (total?.requests ?? 0) + request.requests,
		failed: (total?.failed ?? 0) + request.failed,
		rateLimited: (total?.rateLimited ?? 0) + request.rateLimited,
		input: (total?.input ?? 0) + request.input,
		cached: (total?.cached ?? 0) + request.cached,
		output: (total?.output ?? 0) + request.output,
	};
}

function tokens(value: number): string {
	if (value < 1000) return String(value);
	if (value < 999_950) return `${(value / 1000).toFixed(1)}k`;
	return `${(value / 1_000_000).toFixed(1)}M`;
}

function row(name: string, total: Totals): string {
	const failed =
		total.rateLimited > 0
			? `${total.failed} (${total.rateLimited}×429)`
			: String(total.failed);
	return [
		(name.length > 40 ? `${name.slice(0, 39)}…` : name).padEnd(40),
		String(total.requests).padStart(8),
		failed.padStart(11),
		tokens(total.input).padStart(8),
		tokens(total.cached).padStart(8),
		tokens(total.output).padStart(8),
	].join(" ");
}

const HEADER = [
	"".padEnd(40),
	"Requests".padStart(8),
	"Failed".padStart(11),
	"Input".padStart(8),
	"Cached".padStart(8),
	"Output".padStart(8),
].join(" ");

/** Names the row of a request, judged by the provider's current catalog. */
function rowNamer(ctx: UsageContext): (request: UsageRequest) => string {
	const names = new Map<string, string>();
	const nameOf = ({ provider, model }: UsageRequest): string => {
		const stored = getProviderRegistry().get(provider)?.stored;
		const listed =
			provider === PROVIDER_OPENROUTER
				? ctx.modelRegistry
						.getAll()
						.find((m) => m.provider === provider && m.id === model)
				: stored?.all.find((m) => m.id === model);
		const free =
			provider === PROVIDER_OPENROUTER
				? listed !== undefined && isOpenRouterFreeModel(listed)
				: stored?.free.some((m) => m.id === model);
		if (free) return model;
		// The free view takes paid models out of Pi's list; they still exist.
		const priced =
			listed !== undefined ||
			(provider === PROVIDER_OPENROUTER && isOpenRouterPaidModel(model));
		return priced ? "(not free)" : `${model} (not listed now)`;
	};
	return (request) => {
		const key = `${request.provider}/${request.model}`;
		const name = names.get(key) ?? nameOf(request);
		names.set(key, name);
		return name;
	};
}

/** pi-free's own providers, and Pi's OpenRouter with pi-free's free view. */
function isTracked(providerId: string): boolean {
	return (
		providerId === PROVIDER_OPENROUTER || getProviderRegistry().has(providerId)
	);
}

function section(
	title: string,
	requests: UsageRequest[],
	rowName: (request: UsageRequest) => string,
): string[] {
	const providers = new Map<
		string,
		{ total: Totals; rows: Map<string, Totals> }
	>();
	for (const request of requests) {
		const known = providers.get(request.provider);
		const rows = known?.rows ?? new Map<string, Totals>();
		const name = rowName(request);
		rows.set(name, add(rows.get(name), request));
		providers.set(request.provider, {
			total: add(known?.total, request),
			rows,
		});
	}
	if (providers.size === 0) return [title, "  No requests.", ""];

	const lines = [title, HEADER];
	const byRequests = (a: Totals, b: Totals) => b.requests - a.requests;
	for (const [id, { total, rows }] of [...providers].sort((a, b) =>
		byRequests(a[1].total, b[1].total),
	)) {
		lines.push(row(id, total));
		for (const [name, sum] of [...rows].sort((a, b) =>
			byRequests(a[1], b[1]),
		)) {
			lines.push(row(`  ${name}`, sum));
		}
	}
	return [...lines, ""];
}

/**
 * Free requests against each known daily limit. Refused ones count: whether the
 * provider counts them is not published, and leaving them out could promise
 * too much.
 */
function dailyEstimates(requests: UsageRequest[], now: number): string[] {
	const facts: ProviderFacts[] = Object.values(PROVIDER_TABLE);
	const lines: string[] = [];
	for (const { providerId, usage } of facts) {
		const daily = dailyLimit(usage);
		const free = getProviderRegistry().get(providerId)?.stored.free;
		if (daily === undefined || free === undefined) continue;
		const since = countedSince(daily, now);
		const used = new Map<string, number>();
		for (const { provider, model, timestamp } of requests) {
			if (provider !== providerId || timestamp < since) continue;
			if (!free.some(({ id }) => id === model)) continue;
			const name = daily.perModel ? `${providerId} ${model}` : providerId;
			used.set(name, (used.get(name) ?? 0) + 1);
		}
		const limit = `${daily.atLeast ? "at least " : ""}${daily.limit}`;
		const when = daily.utcDay
			? "today (starts over at 00:00 UTC)"
			: "in the last 24 hours (when its day starts over is not published)";
		for (const [name, sent] of [...used].sort((a, b) => b[1] - a[1]))
			lines.push(`  ${name}: about ${sent} of ${limit} used ${when}`);
	}
	return lines;
}

/** The `/free-usage` text. */
export async function buildUsageReport(
	ctx: UsageContext,
	now = Date.now(),
): Promise<string> {
	const current = ctx.sessionManager
		.getEntries()
		.map(requestOf)
		.filter((r) => r !== undefined)
		.filter((r) => isTracked(r.provider));
	const since = now - 30 * DAY_MS;
	const saved = await savedRequests(ctx.sessionManager.getSessionDir(), since);

	// The running session is on disk too, unless it is not being saved.
	const unique = new Map<string, UsageRequest>();
	for (const request of [...saved.requests, ...current]) {
		if (request.timestamp < since || !isTracked(request.provider)) continue;
		unique.set(request.key, request);
	}
	const month = [...unique.values()];
	const day = month.filter((r) => r.timestamp >= now - DAY_MS);

	const rowName = rowNamer(ctx);
	const lines = [
		"📊 Requests and tokens, counted from Pi's saved sessions on this computer",
		"",
		...section("This session", current, rowName),
		...section("Last 24 hours", day, rowName),
		...section("Last 30 days", month, rowName),
	];
	const estimates = dailyEstimates(month, now);
	if (estimates.length > 0) {
		lines.push(
			"Requests to models that are free now, as counted here, against the published daily limit",
			...estimates,
			"",
		);
	}
	const quotas = [...new Set(month.map((r) => r.provider))]
		.map(formatQuotaStatus)
		.filter((line) => line !== undefined);
	if (quotas.length > 0) {
		lines.push("Left, as reported by the provider", ...quotas, "");
	}
	if (saved.unreadable > 0) {
		lines.push(
			`⚠️ ${saved.unreadable} session file(s) or folder(s) could not be read, so the real numbers are higher.`,
		);
	}
	lines.push(
		"Not counted: conversation summaries, automatic retries inside Pi's connection code, other sessions that were deleted, not saved, or saved in another folder, and use outside Pi. Requests are counted per provider, whichever key they used. A model that is no longer free is not in the count against a daily limit.",
	);
	return lines.join("\n");
}
