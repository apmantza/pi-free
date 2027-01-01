#!/usr/bin/env node
/**
 * Assert a production install (`npm install --omit=dev`, the `pi install
 * git:…` path) has the expected peer shape. #447.
 *
 * Two things must both be true after `npm ci --omit=dev`:
 *   1. The OPTIONAL host-provided peers (`@earendil-works/pi-coding-agent`,
 *      `@earendil-works/pi-tui`) are NOT vendored. Neither is ever a value
 *      import in pi-free's own source (see scripts/lib/host-provided-deps.mjs
 *      for the grep evidence), so a local copy is pure waste: ~140 extra
 *      packages (aws-sdk-bedrock-runtime, google-genai, openai, chalk, diff,
 *      glob, …) downloaded, extracted, and install-scripted for nothing the
 *      shipped extension ever loads.
 *   2. `@earendil-works/pi-ai` IS there, though it is an optional peer: the
 *      source build bundles it into dist/vendor, the only copy a Bun-compiled
 *      Pi can load. Its absence only warns at build time, so this check fails.
 *
 * USAGE
 *   node scripts/check-prod-install-shape.mjs            # check ./node_modules
 *   node scripts/check-prod-install-shape.mjs <root>      # check <root>/node_modules
 */
import { existsSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
	OPTIONAL_HOST_PROVIDED_PACKAGES,
	SOURCE_BUILD_PACKAGES,
	TOLERATED_VENDORED_PACKAGES,
} from "./lib/host-provided-deps.mjs";

const scriptRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
const root = path.resolve(process.argv[2] ?? scriptRoot);
const modules = path.join(root, "node_modules");

function packagePath(name) {
	return path.join(modules, ...name.split("/"));
}

if (!existsSync(modules)) {
	console.error(
		`[install-shape] ${modules} not found — run npm install --omit=dev first.`,
	);
	process.exit(1);
}

const vendoredOptional = OPTIONAL_HOST_PROVIDED_PACKAGES.filter((name) =>
	existsSync(packagePath(name)),
);
const blockingVendored = vendoredOptional.filter(
	(name) =>
		!TOLERATED_VENDORED_PACKAGES.includes(name) &&
		!SOURCE_BUILD_PACKAGES.includes(name),
);
const toleratedVendored = vendoredOptional.filter((name) =>
	TOLERATED_VENDORED_PACKAGES.includes(name),
);
const missingRequired = SOURCE_BUILD_PACKAGES.filter(
	(name) => !existsSync(packagePath(name)),
);

let failed = false;

if (blockingVendored.length > 0) {
	failed = true;
	console.error(
		"[install-shape] FAILED: an optional host-provided peer was vendored " +
			"by the production install, which pi supplies from its own runtime " +
			"and pi-free never value-imports (#447):",
	);
	for (const name of blockingVendored) console.error(`  - ${name}`);
	console.error(
		"Check peerDependenciesMeta.optional and package-lock.json — this " +
			"regression usually means the lockfile was regenerated without npm " +
			"honoring the optional flag, or a new source file started " +
			"value-importing one of these packages.",
	);
}

if (missingRequired.length > 0) {
	failed = true;
	console.error(
		"[install-shape] FAILED: a package the source build bundles is missing " +
			"from the production install, so dist/vendor was not built and " +
			"Bun-compiled Pi hosts cannot load it:",
	);
	for (const name of missingRequired) console.error(`  - ${name}`);
}

if (failed) process.exit(1);

for (const name of toleratedVendored) {
	console.log(
		`[install-shape] tolerated: ${name} vendored (see TOLERATED_VENDORED_PACKAGES for why; drop the exemption if upstream re-peers it).`,
	);
}

const cleanOptional = OPTIONAL_HOST_PROVIDED_PACKAGES.filter(
	(name) =>
		!TOLERATED_VENDORED_PACKAGES.includes(name) &&
		!SOURCE_BUILD_PACKAGES.includes(name),
);
console.log(
	`[install-shape] OK: ${cleanOptional.join(", ")} not vendored; ` +
		`${SOURCE_BUILD_PACKAGES.join(", ")} present, as expected.` +
		(toleratedVendored.length > 0
			? ` Tolerated vendored: ${toleratedVendored.join(", ")}.`
			: ""),
);
