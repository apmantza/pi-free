/**
 * Artificial Analysis client for the monthly benchmark refresh.
 *
 * Recurrence: the 2026-12-01 and 2027-01-01 scheduled refreshes failed with
 * "410 Gone" because the endpoint was retired on 2026-11-04. Its free
 * replacement is paged, and its coding index is always null, so a mapping that
 * reads only the first page or the old field yields a partial or empty catalog.
 */

import { describe, expect, it } from "vitest";

import {
	FREE_MODELS_URL,
	fetchBenchmarkModels,
	toBenchmarkCatalog,
} from "../scripts/lib/benchmark-api.ts";

/** One item as the API reference shows it, trimmed to what a refresh can meet. */
function item(name: string, intelligence: number | null) {
	return {
		id: `id-${name}`,
		name,
		slug: name.toLowerCase(),
		release_date: "2026-08-18",
		model_creator: { id: "c", name: "Z.ai", color: "#1c7ff8" },
		evaluations: {
			artificial_analysis_intelligence_index: intelligence,
			artificial_analysis_coding_index: null,
			artificial_analysis_agentic_index: null,
			artificial_analysis_engineering_index: 38,
		},
	};
}

function page(number: number, total: number, data: unknown[]) {
	return {
		tier: "free",
		intelligence_index_version: 5.1,
		pagination: {
			page: number,
			page_size: 200,
			total_pages: total,
			has_more: number < total,
		},
		data,
	};
}

function server(bodies: Record<string, unknown>, status = 200) {
	const requests: { url: string; key: string | null }[] = [];
	const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		requests.push({
			url: url.origin + url.pathname,
			key: new Headers(init?.headers).get("x-api-key"),
		});
		const body = bodies[url.searchParams.get("page") ?? "1"];
		return new Response(JSON.stringify(body ?? { error: "no such page" }), {
			status: body === undefined ? 400 : status,
		});
	}) as typeof fetch;
	return { fetchImpl, requests };
}

describe("fetchBenchmarkModels", () => {
	it("reads every page of the free endpoint with the key", async () => {
		const { fetchImpl, requests } = server({
			1: page(1, 2, [item("GLM-5.3 (Max)", 32)]),
			2: page(2, 2, [item("Kimi K3.1 Pro", 36)]),
		});

		const models = await fetchBenchmarkModels("k", fetchImpl);

		expect(models.map((m) => m.name)).toEqual([
			"GLM-5.3 (Max)",
			"Kimi K3.1 Pro",
		]);
		expect(requests).toEqual([
			{ url: FREE_MODELS_URL, key: "k" },
			{ url: FREE_MODELS_URL, key: "k" },
		]);
	});

	it("names the status and the service's message when it refuses", async () => {
		const { fetchImpl } = server({ 1: { message: "Migrate to V3" } }, 410);

		await expect(fetchBenchmarkModels("k", fetchImpl)).rejects.toThrow(
			/410.*Migrate to V3/,
		);
	});

	it("refuses a page without models or paging, instead of a partial list", async () => {
		const noPaging = server({ 1: { data: [item("A", 1)] } });
		await expect(fetchBenchmarkModels("k", noPaging.fetchImpl)).rejects.toThrow(
			/page 1/,
		);

		const noData = server({
			1: page(1, 2, [item("A", 1)]),
			2: { ...page(2, 2, []), data: undefined },
		});
		await expect(fetchBenchmarkModels("k", noData.fetchImpl)).rejects.toThrow(
			/page 2/,
		);
	});

	it("stops when the service never ends its pages", async () => {
		let calls = 0;
		const endless = (async () => {
			calls++;
			return new Response(JSON.stringify(page(1, 9999, [item("A", 1)])));
		}) as typeof fetch;

		await expect(fetchBenchmarkModels("k", endless)).rejects.toThrow(/pages/);
		expect(calls).toBeLessThanOrEqual(20);
	});
});

describe("toBenchmarkCatalog", () => {
	it("keeps the intelligence index of scored models only", () => {
		const catalog = toBenchmarkCatalog(
			[
				item("GLM-5.3 (Max)", 32.12345),
				item("Unscored", null),
				item("Zero", 0),
			],
			"2027-01-01",
		);

		expect(catalog).toEqual({
			"glm-5.3-max": {
				intelligenceIndex: 32.123,
				originalModel: "GLM-5.3 (Max)",
				lastUpdated: "2027-01-01",
			},
			zero: {
				intelligenceIndex: 0,
				originalModel: "Zero",
				lastUpdated: "2027-01-01",
			},
		});
	});

	it("refuses a response in which no model has a score", () => {
		expect(() =>
			toBenchmarkCatalog([item("A", null), item("B", null)], "2027-01-01"),
		).toThrow(/Intelligence Index/);
	});
});
