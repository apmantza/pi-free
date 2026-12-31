/**
 * The one request every provider makes for its model catalog.
 *
 * It throws on every failure: no answer, an error status, or a body without
 * a model list. The refresh that called the provider records the failure and
 * keeps the previous models (`refreshNativeProviderModels`). A fetcher that
 * answers a failure with an empty list hides an outage as "nothing to offer"
 * (#768). Which rows to keep and how to map them stays with the provider.
 */

import { DEFAULT_FETCH_TIMEOUT_MS } from "../constants.ts";
import { fetchWithRetry } from "./fetch.ts";

/** Deadline for reading a rejection body: fetchWithTimeout bounds the whole
 * exchange, but a diagnostic phrase is not worth waiting out the rest of
 * that budget on a server that stalls mid-body (CodeRabbit review). */
const UPSTREAM_ERROR_BODY_DEADLINE_MS = 1_000;
/** Byte cap on the rejection-body read, applied while streaming. */
const UPSTREAM_ERROR_BODY_MAX_BYTES = 8_192;

/**
 * Bounded upstream reason phrase for a failed catalog request (#708):
 * "invalid auth token" vs "no tenant context" decide the next debugging
 * step, and the status number alone does not. The body read is deadline-
 * and size-bounded (a stalled body yields "" and the status-only path
 * continues). JSON error bodies carry the phrase under
 * `error`/`error.message`/`message`; anything else is used raw, truncated.
 * The caller's key is stripped from the reason before it reaches any log
 * line — a rejection body that echoes the credential must not persist it.
 */
async function upstreamErrorReason(
	response: Response,
	apiKey: string,
): Promise<string> {
	const redact = (value: string): string =>
		apiKey ? value.split(apiKey).join("[redacted]") : value;
	let text = "";
	try {
		const body = response.body;
		if (!body || typeof body.getReader !== "function") return "";
		const reader = body.getReader();
		const decoder = new TextDecoder();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const deadline = new Promise<"timeout">((resolve) => {
			timer = setTimeout(
				() => resolve("timeout"),
				UPSTREAM_ERROR_BODY_DEADLINE_MS,
			);
		});
		// Fire-and-forget: a source whose cancel() never settles must not
		// park the refresh either (CodeRabbit follow-up).
		const cancelQuietly = () => {
			void reader.cancel().catch(() => {});
		};
		let timedOut = false;
		let bytesRead = 0;
		try {
			for (;;) {
				const chunk = await Promise.race([reader.read(), deadline]);
				if (chunk === "timeout") {
					timedOut = true;
					cancelQuietly();
					break;
				}
				if (chunk.done) break;
				bytesRead += chunk.value.byteLength;
				const remaining = UPSTREAM_ERROR_BODY_MAX_BYTES - bytesRead;
				if (remaining <= 0) cancelQuietly();
				const slice =
					remaining < 0 ? chunk.value.subarray(0, remaining) : chunk.value;
				text += decoder.decode(slice, { stream: true });
				if (bytesRead >= UPSTREAM_ERROR_BODY_MAX_BYTES) break;
			}
		} finally {
			if (timer) clearTimeout(timer);
			try {
				reader.releaseLock();
			} catch {
				// A pending fire-and-forget cancel may still hold the lock.
			}
		}
		// Partial diagnostics from a timed-out read are status-only.
		if (timedOut) return "";
	} catch {
		return "";
	}
	text = text.trim();
	if (!text) return "";
	try {
		const body = JSON.parse(text) as {
			error?: unknown;
			message?: unknown;
		};
		const nested =
			body.error !== null && typeof body.error === "object"
				? (body.error as { message?: unknown }).message
				: body.error;
		const reason = typeof nested === "string" ? nested : body.message;
		if (typeof reason === "string" && reason.trim())
			return redact(reason.trim()).slice(0, 160);
	} catch {
		// Non-JSON body: fall through to the raw text.
	}
	return redact(text).slice(0, 160);
}

interface CatalogRequest {
	providerId: string;
	url: string;
	/** Public catalogs accept no key; an empty `Bearer ` can be rejected. */
	apiKey?: string | undefined;
	headers?: Record<string, string>;
	signal?: AbortSignal | undefined;
	timeoutMs?: number;
	/** Default: the global `fetch`. */
	fetchFn?: typeof fetch | undefined;
}

/** Fetch a catalog and return its rows: `{ data: [...] }` or a bare list. */
export async function fetchCatalogRows<Row>(
	options: CatalogRequest,
): Promise<Row[]> {
	return (await fetchCatalogPage<Row>(options)).rows;
}

/** One page of a catalog: its rows, and the fields a paged one adds. */
export async function fetchCatalogPage<Row, Paging = unknown>(
	options: CatalogRequest,
): Promise<{ rows: Row[]; paging: Partial<Paging> }> {
	const { providerId, url, apiKey, signal } = options;
	const response = await fetchWithRetry(
		url,
		{
			headers: {
				...(apiKey && { Authorization: `Bearer ${apiKey}` }),
				Accept: "application/json",
				"Content-Type": "application/json",
				...options.headers,
			},
			...(signal && { signal }),
		},
		3,
		1000,
		options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
		...(options.fetchFn ? [options.fetchFn] : []),
	);
	if (!response.ok) {
		const reason = await upstreamErrorReason(response, apiKey ?? "");
		throw new Error(
			`${providerId} API error: ${response.status}${reason ? ` ${reason}` : ""}`,
		);
	}
	const body = (await response.json()) as
		| Row[]
		| ({ data?: Row[] } & Partial<Paging>)
		| null;
	const rows = Array.isArray(body) ? body : body?.data;
	if (!Array.isArray(rows)) {
		throw new Error(`${providerId} API error: no model list in the response`);
	}
	return { rows, paging: body as Partial<Paging> };
}
