/**
 * Quota Monitoring for pi-free providers.
 *
 * Subscribes to pi's `after_provider_response` event to extract rate-limit
 * headers from provider responses and track remaining quota per provider.
 *
 * Inspired by free-coding-models' extractQuotaPercent and provider-quota-fetchers.
 *
 * The header formats and their order are in `lib/quota-headers.ts`.
 */

import { createLogger } from "./logger.ts";
import {
	balanceFigures,
	type QuotaUnit,
	windowFigures,
} from "./quota-headers.ts";

const _logger = createLogger("quota-monitor");

const _quotaState = new Map<string, QuotaSnapshot>();

/** Per-provider response outcome counters (M2 + Mn3, #437). */
export interface ProviderResponseCounters {
	/** 401 and 403 responses (auth failures). */
	authFailures: number;
	/** 429 responses (rate limited). */
	rateLimited: number;
	/** 5xx responses (gateway/server errors). */
	serverErrors: number;
	/** Responses carrying rate-limit headers none of which matched a known format. */
	quotaHeaderDrift: number;
}

const _responseCounters = new Map<string, ProviderResponseCounters>();

function responseCountersEntry(providerId: string): ProviderResponseCounters {
	let entry = _responseCounters.get(providerId);
	if (!entry) {
		entry = {
			authFailures: 0,
			rateLimited: 0,
			serverErrors: 0,
			quotaHeaderDrift: 0,
		};
		_responseCounters.set(providerId, entry);
	}
	return entry;
}

/** Snapshot of quota state for a single provider. */
export interface QuotaSnapshot {
	/** Requests remaining in the current window. */
	remaining: number;
	/** Total requests allowed in the current window. */
	limit: number;
	/** Remaining as percentage 0–100. */
	percent: number;
	/** Timestamp (Date.now()) when this snapshot was captured. */
	lastUpdated: number;
	/** Which header variant was matched (for debugging). */
	source: string;
	/** What remaining/limit count: requests, or US dollars of a spend budget. */
	unit: QuotaUnit;
}

/** A provider's account balance: an amount left, with no limit to divide by. */
interface BalanceSnapshot {
	/** Formatted amounts, e.g. ["$4.20", "12.50 DIEM"]. */
	amounts: string[];
	lastUpdated: number;
}

const _balanceState = new Map<string, BalanceSnapshot>();

const formatAmount = (value: number, unit: QuotaUnit): string =>
	unit === "usd"
		? `$${value.toFixed(2)}`
		: unit === "diem"
			? `${value.toFixed(2)} DIEM`
			: String(value);

/**
 * Process an after_provider_response event, updating quota state and the
 * per-provider response-outcome counters (M2, #437).
 *
 * The status feeds 401/403 (auth failure), 429 (rate limit) and 5xx (server
 * error) counters — counts only, never response bodies. Mn3: when rate-limit
 * headers are present but none matched a known pair (header-format drift), a
 * per-provider drift counter is bumped and the mismatch is debug-logged.
 */
export function processQuotaResponse(
	providerId: string,
	status: number,
	headers: Record<string, string>,
): void {
	const counters = responseCountersEntry(providerId);
	if (status === 401 || status === 403) {
		counters.authFailures += 1;
	} else if (status === 429) {
		counters.rateLimited += 1;
	} else if (status >= 500 && status < 600) {
		counters.serverErrors += 1;
	}

	const balance = balanceFigures(headers).map(({ remaining, unit }) =>
		formatAmount(remaining, unit),
	);
	if (balance.length > 0) {
		_balanceState.set(providerId, {
			amounts: balance,
			lastUpdated: Date.now(),
		});
	}

	const [extracted] = windowFigures(headers);
	if (!extracted) {
		// Mn3: rate-limit headers present but none matched a known pair. Only
		// count as drift when BOTH halves of a quota pair appear to exist but
		// no known format matched — a remaining-only or limit-only header is a
		// legitimate half-signal, not a format drift.
		const keys = Object.keys(headers).map((k) => k.toLowerCase());
		const hasRemaining = keys.some((k) =>
			/remaining|remaining-requests/.test(k),
		);
		const hasLimit = keys.some((k) => /(^|-)limit/.test(k));
		if (hasRemaining && hasLimit) {
			counters.quotaHeaderDrift += 1;
			_logger.debug(
				`Quota headers present but none matched for ${providerId}`,
				{
					provider: providerId,
					status,
					presentKeys: keys,
				},
			);
		}
		return;
	}

	const percent = Math.round((extracted.remaining / extracted.limit) * 100);

	_quotaState.set(providerId, {
		remaining: extracted.remaining,
		limit: extracted.limit,
		percent: Math.max(0, Math.min(100, percent)),
		lastUpdated: Date.now(),
		source: extracted.source,
		unit: extracted.unit,
	});
}

/**
 * Get the response-outcome counters for a provider, or null if none recorded.
 */
export function getResponseCounters(
	providerId: string,
): ProviderResponseCounters | null {
	return _responseCounters.get(providerId) ?? null;
}

/**
 * Get all tracked response-outcome counters.
 */
export function getAllResponseCounters(): ReadonlyMap<
	string,
	ProviderResponseCounters
> {
	return _responseCounters;
}

/**
 * Get the latest quota snapshot for a provider, or null if unknown.
 */
export function getQuota(providerId: string): QuotaSnapshot | null {
	return _quotaState.get(providerId) ?? null;
}

/** Snapshots older than this are not shown. */
const STATUS_MAX_AGE_MS = 5 * 60 * 1000;

/**
 * Build a human-readable status bar line for a provider's quota.
 * Returns undefined if no quota data is available.
 *
 * A fresh balance wins over a request window: the balance is what runs out
 * (Venice answers 402 at zero, even for $0-listed models), while its
 * per-minute request window refills on its own, the same order the AMD
 * Token Lab budget takes over its request cap.
 */
export function formatQuotaStatus(providerId: string): string | undefined {
	const balance = _balanceState.get(providerId);
	if (balance && Date.now() - balance.lastUpdated <= STATUS_MAX_AGE_MS) {
		return `${providerId}: ${balance.amounts.join(" + ")} balance`;
	}

	const q = _quotaState.get(providerId);
	if (!q) return undefined;

	if (Date.now() - q.lastUpdated > STATUS_MAX_AGE_MS) return undefined;

	const line = `${providerId}: ${formatAmount(q.remaining, q.unit)}/${formatAmount(q.limit, q.unit)} (${q.percent}%)`;
	if (q.percent <= 10) return `⚠️ ${line}`;
	if (q.percent <= 25) return `⚡ ${line}`;
	return line;
}
