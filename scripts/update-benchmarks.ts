/**
 * Refresh the benchmark catalog from Artificial Analysis.
 * Run: ARTIFICIAL_ANALYSIS_API_KEY=xxx node --import tsx scripts/update-benchmarks.ts
 *
 * Replaces provider-failover/benchmarks.json with the scores the API has now.
 * Nothing is carried over from the previous catalog: a model the service no
 * longer scores loses its score. A failed, partial or unscored response writes
 * nothing, so the scheduled run turns red and opens no pull request.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	fetchBenchmarkModels,
	toBenchmarkCatalog,
} from "./lib/benchmark-api.ts";

/** Prevents log injection from external data (SonarCloud S5693). */
function sanitizeForLog(value: unknown): string {
	return String(value).replaceAll(/[\n\r\t]/g, " ");
}

async function main(): Promise<void> {
	const apiKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
	if (!apiKey) {
		throw new Error(
			"ARTIFICIAL_ANALYSIS_API_KEY is required; get a free key at https://artificialanalysis.ai",
		);
	}

	const models = await fetchBenchmarkModels(apiKey);
	const today = new Date().toISOString().slice(0, 10);
	const catalog = toBenchmarkCatalog(models, today);
	const count = Object.keys(catalog).length;
	console.log(
		`Found ${sanitizeForLog(count)} scored models of ${sanitizeForLog(models.length)}`,
	);
	// PR #653: a response whose score field was not recognized replaced the
	// whole catalog with entries no lookup could use.
	if (count === 0) throw new Error("no model in the response has a score");

	const file = join(process.cwd(), "provider-failover", "benchmarks.json");
	writeFileSync(file, `${JSON.stringify(catalog, null, "\t")}\n`, "utf-8");
	console.log(`Generated ${file}`);
}

main().catch((error: unknown) => {
	const message = error instanceof Error ? error.message : String(error);
	console.error("❌ Benchmark refresh failed:", sanitizeForLog(message));
	process.exit(1);
});
