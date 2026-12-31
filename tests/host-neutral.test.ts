/**
 * The provider definitions, catalogs, classification and streams load in Pi
 * and in Pi Roam, so nothing they import, directly or through another module,
 * may belong to one of them.
 *
 * Recurrence: before the split every catalog reached `config.ts` through
 * `lib/registry.ts` (`isFreeModel`) and pi-coding-agent through
 * `lib/types.ts`. One such import breaks the Pi Roam plugin's build, or reads
 * Pi's config from a Pi Roam server, and no Pi test notices.
 */
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");

/** The only packages these layers may use, by name. */
const ALLOWED_PACKAGES = ["@earendil-works/pi-ai"];
/** Modules of pi-free that belong to its Pi side. */
const PI_SIDE = [
	"config.ts",
	"index.ts",
	"provider-helper.ts",
	"lib/registry.ts",
	"lib/native-provider.ts",
	"lib/lazy-compat.ts",
	"lib/pi-ai-loader.ts",
];

/** Every module a file names; undefined for one only known when it runs. */
function imports(file: string): (string | undefined)[] {
	const { module, errors } = parseSync(file, readFileSync(file, "utf8"));
	expect(errors, file).toEqual([]);
	const source = readFileSync(file, "utf8");
	return [
		...module.staticImports.map((entry) => entry.moduleRequest.value),
		...module.staticExports.flatMap((entry) =>
			entry.entries.flatMap((item) => item.moduleRequest?.value ?? []),
		),
		...module.dynamicImports.map(({ moduleRequest: { start, end } }) => {
			const literal = /^"([^"\\]*)"$/.exec(source.slice(start, end));
			return literal?.[1];
		}),
	];
}

function violations(entries: string[]): string[] {
	const found: string[] = [];
	const seen = new Set<string>();
	const queue = entries.map((entry) => resolve(ROOT, entry));
	for (let file = queue.pop(); file; file = queue.pop()) {
		if (seen.has(file)) continue;
		seen.add(file);
		const name = relative(ROOT, file);
		if (PI_SIDE.includes(name)) {
			found.push(`${name} is part of the Pi side`);
			continue;
		}
		for (const target of imports(file)) {
			if (target === undefined) found.push(`${name} -> computed import`);
			else if (target.startsWith(".")) {
				if (target.endsWith(".ts")) queue.push(resolve(dirname(file), target));
			} else if (
				!target.startsWith("node:") &&
				!ALLOWED_PACKAGES.some(
					(allowed) => target === allowed || target.startsWith(`${allowed}/`),
				)
			) {
				found.push(`${name} -> ${target}`);
			}
		}
	}
	return found.sort();
}

describe("host-neutral layers", () => {
	it("import neither Pi's nor Pi Roam's side", () => {
		expect(
			violations([
				"providers/definitions.ts",
				"lib/provider-streams.ts",
				"lib/free-models.ts",
				"providers/opencode-free/opencode-stream.ts",
			]),
		).toEqual([]);
	});

	describe("the check itself", () => {
		let dir: string;
		afterEach(() => rmSync(dir, { recursive: true, force: true }));

		it("follows types, re-exports and dynamic imports", () => {
			mkdirSync(join(ROOT, ".smoke-artifacts"), { recursive: true });
			dir = mkdtempSync(join(ROOT, ".smoke-artifacts", "host-neutral-"));
			const write = (name: string, code: string) =>
				writeFileSync(join(dir, name), code);
			write(
				"entry.ts",
				`export { a } from "./middle.ts";\n// import "@earendil-works/pi-roam";\n`,
			);
			write(
				"middle.ts",
				[
					`import type { X } from "@earendil-works/pi-coding-agent";`,
					`import { y } from "../../config.ts";`,
					`export * from "@earendil-works/pi-roam/v1/worker";`,
					`export const a = import("some-package");`,
					`export const b = (name: string) => import(name);`,
				].join("\n"),
			);
			const at = relative(ROOT, join(dir, "middle.ts"));
			expect(violations([join(dir, "entry.ts")])).toEqual(
				[
					`${at} -> @earendil-works/pi-coding-agent`,
					`${at} -> @earendil-works/pi-roam/v1/worker`,
					`${at} -> computed import`,
					`${at} -> some-package`,
					"config.ts is part of the Pi side",
				].sort(),
			);
		});
	});
});
