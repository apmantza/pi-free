/**
 * lib/fetch.ts against a real loopback server: headers arrive, then the
 * body stalls. A mocked `fetch` cannot show this defect, because the bug
 * was in what happens to the request after `fetch()` resolves.
 */
// @ts-nocheck

import { getEventListeners, once } from "node:events";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchWithRetry, fetchWithTimeout } from "../lib/fetch.ts";

let server: Server;
let base: string;
let requests: string[];
let stalled: ServerResponse[];

beforeEach(async () => {
	requests = [];
	stalled = [];
	server = createServer((req, res) => {
		const path = req.url ?? "";
		requests.push(path);
		if (path === "/stall") {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.write('{"data":[');
			stalled.push(res);
			return;
		}
		const status = Number(path.slice(1)) || 200;
		res.writeHead(status, { "Content-Type": "application/json" });
		res.end('{"data":[]}');
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
	server.closeAllConnections();
	server.close();
	await once(server, "close");
});

/** "settled" outcome of a body read, or "pending" after a grace period. */
async function outcome(read: Promise<unknown>): Promise<string> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const pending = new Promise<string>((resolve) => {
		timer = setTimeout(() => resolve("pending"), 1_500);
	});
	try {
		return await Promise.race([
			read.then(
				() => "resolved",
				() => "rejected",
			),
			pending,
		]);
	} finally {
		clearTimeout(timer);
	}
}

const variants = [
	[
		"fetchWithTimeout",
		(init: RequestInit, timeoutMs: number) =>
			fetchWithTimeout(`${base}/stall`, init, timeoutMs),
	],
	[
		"fetchWithRetry",
		(init: RequestInit, timeoutMs: number) =>
			fetchWithRetry(`${base}/stall`, init, 1, 1, timeoutMs),
	],
] as const;

// Recurrence: both bounds were detached in a `finally` as soon as headers
// arrived, so a gateway that stalled mid-body parked `response.json()`, and
// the model refresh awaiting it, forever.
describe.each(variants)("%s bounds the body read", (_name, request) => {
	it("rejects a stalled body at the timeout", async () => {
		const response = await request({}, 200);
		expect(await outcome(response.json())).toBe("rejected");
	});

	it("rejects a stalled body on caller abort", async () => {
		const controller = new AbortController();
		const response = await request({ signal: controller.signal }, 30_000);
		const read = outcome(response.json());
		controller.abort();
		expect(await read).toBe("rejected");
	});
});

describe("fetchWithTimeout releases what it holds", () => {
	// Recurrence it guards against: the obvious fix (keep the timer and the
	// caller listener attached until the body ends) leaks both whenever a
	// caller reads only the status, as the availability probes do.
	it("leaves no listener or live timer after a finished or unread body", async () => {
		const controller = new AbortController();
		const liveTimers = () =>
			process.getActiveResourcesInfo().filter((name) => name === "Timeout")
				.length;
		const timersBefore = liveTimers();

		const finished = await fetchWithTimeout(
			`${base}/200`,
			{ signal: controller.signal },
			60_000,
		);
		await finished.json();
		await fetchWithTimeout(
			`${base}/stall`,
			{ signal: controller.signal },
			60_000,
		);

		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
		expect(liveTimers()).toBeLessThanOrEqual(timersBefore);
	});

	it("closes the connection of a body nobody reads at the deadline", async () => {
		await fetchWithTimeout(`${base}/stall`, {}, 200);
		expect(await outcome(once(stalled[0]!, "close"))).toBe("resolved");
	});
});

describe("fetchWithRetry request counts", () => {
	// Recurrence: the "throw immediately" for a 429 sat inside the loop's own
	// try block, so its catch retried it and tripled the load on a gateway
	// that had just asked for less.
	it("makes one request for a 429", async () => {
		await expect(fetchWithRetry(`${base}/429`, {}, 3, 1)).rejects.toThrow(
			"Rate limited (429)",
		);
		expect(requests).toEqual(["/429"]);
	});

	it("still retries a 5xx to exhaustion", async () => {
		await expect(fetchWithRetry(`${base}/503`, {}, 3, 1)).rejects.toThrow(
			"Server error 503",
		);
		expect(requests).toEqual(["/503", "/503", "/503"]);
	});
});
