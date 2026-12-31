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
	existsSync,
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

/** Parts of an import or export that name no module themselves. */
const NAMES_ONLY = [
	"ImportSpecifier",
	"ImportDefaultSpecifier",
	"ImportNamespaceSpecifier",
	"ImportAttribute",
	"TSImportEqualsDeclaration",
	"ExportSpecifier",
	"ExportDefaultDeclaration",
	"TSExportAssignment",
	"TSNamespaceExportDeclaration",
];

type Node = { type: string; [key: string]: unknown };
const isNode = (value: unknown): value is Node =>
	typeof (value as Node | null)?.type === "string";

/**
 * Every module a file names, and what cannot be followed. An import form this
 * does not know counts as one that cannot.
 */
function imports(file: string): { targets: string[]; unknown: string[] } {
	const { program, comments, errors } = parseSync(
		file,
		readFileSync(file, "utf8"),
	);
	expect(errors, file).toEqual([]);
	const targets: string[] = [];
	const unknown = comments
		.filter(({ value }) => value.startsWith("/") && value.includes("<ref"))
		.map(() => "reference comment");
	const take = (from: unknown) => {
		if (isNode(from) && typeof from["value"] === "string")
			targets.push(from["value"]);
		else unknown.push("computed import");
	};
	const visit = (node: Node) => {
		switch (node.type) {
			case "ImportDeclaration":
			case "ExportAllDeclaration":
			case "ImportExpression":
			case "TSImportType":
				take(node["source"]);
				break;
			case "ExportNamedDeclaration":
				if (node["source"] !== null) take(node["source"]);
				break;
			case "TSExternalModuleReference":
				take(node["expression"]);
				break;
			case "TSModuleDeclaration":
				if (isNode(node["id"]) && node["id"].type === "Literal")
					take(node["id"]);
				break;
			case "Identifier":
				if (/^(require|createRequire)$/.test(String(node["name"])))
					unknown.push(String(node["name"]));
				break;
			default:
				if (
					/Import|Export|ExternalModule/.test(node.type) &&
					!NAMES_ONLY.includes(node.type)
				)
					unknown.push(node.type);
		}
		for (const value of Object.values(node).flat())
			if (isNode(value)) visit(value);
	};
	visit(program as unknown as Node);
	return { targets, unknown };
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
		const { targets, unknown } = imports(file);
		found.push(...unknown.map((what) => `${name} -> ${what}`));
		for (const target of targets) {
			const path = resolve(dirname(file), target);
			if (/^\.\.?\//.test(target) && target.endsWith(".ts") && existsSync(path))
				queue.push(path);
			else if (
				target === "node:module" ||
				(!target.startsWith("node:") &&
					!ALLOWED_PACKAGES.some(
						(allowed) => target === allowed || target.startsWith(`${allowed}/`),
					))
			)
				found.push(`${name} -> ${target}`);
		}
	}
	return found.sort();
}

describe("host-neutral layers", () => {
	it("import neither Pi's nor Pi Roam's side", () => {
		expect(
			violations([
				"providers/definitions.ts",
				"lib/quota-headers.ts",
				"lib/daily-use.ts",
				"lib/provider-streams.ts",
				"lib/free-models.ts",
				"providers/opencode-free/opencode-stream.ts",
			]),
		).toEqual([]);
	});

	describe("the check itself", () => {
		let dir: string;
		afterEach(() => rmSync(dir, { recursive: true, force: true }));

		/** Violations of an entry that re-exports from a file of `code`. */
		const planted = (code: string): string[] => {
			mkdirSync(join(ROOT, ".smoke-artifacts"), { recursive: true });
			dir = mkdtempSync(join(ROOT, ".smoke-artifacts", "host-neutral-"));
			writeFileSync(
				join(dir, "entry.ts"),
				`export { a } from "./middle.ts";\n// import "@earendil-works/pi-roam";\n`,
			);
			writeFileSync(join(dir, "middle.ts"), code);
			// It exists, so only the specifier's form is at fault.
			writeFileSync(join(dir, "side.js"), "");
			const at = relative(ROOT, join(dir, "middle.ts"));
			return violations([join(dir, "entry.ts")]).map((each) =>
				each.replace(`${at} -> `, ""),
			);
		};
		const PI = "@earendil-works/pi-coding-agent";
		const config = "config.ts is part of the Pi side";

		// The first check saw only what the parser lists as a file's imports, and
		// skipped a relative one it did not follow: each of these passed, or
		// would have in another spelling.
		it.each([
			["a type", `import type { X } from "${PI}";`, [PI]],
			["a Pi-side module", `import { y } from "../../config.ts";`, [config]],
			["a re-export", `export * from "${PI}";`, [PI]],
			["a named re-export", `export { x as a } from "${PI}";`, [PI]],
			[
				"import()",
				`export const a = import("some-package");`,
				["some-package"],
			],
			[
				"a computed import()",
				"export const a = (name: string) => import(name);",
				["computed import"],
			],
			[
				"a template import()",
				"export const a = import(`some-package`);",
				["computed import"],
			],
			["an import type", `export type A = import("${PI}").X;`, [PI]],
			[
				"an import type of the Pi side",
				`export type A = typeof import("../../config.ts");`,
				[config],
			],
			["import = require()", `import a = require("${PI}");`, [PI]],
			["require()", `export const a = require("${PI}");`, ["require"]],
			[
				"createRequire",
				`import { createRequire as load } from "node:module";\nexport const a = load("/")("${PI}");`,
				["createRequire", "node:module"],
			],
			[
				"createRequire of a namespace",
				`export const a = process.getBuiltinModule("module").createRequire("/")("${PI}");`,
				["createRequire"],
			],
			["a .js file", `export * from "./side.js";`, ["./side.js"]],
			["no extension", `export * from "../../config";`, ["../../config"]],
			["a folder", `export * from "..";`, [".."]],
			["a missing file", `export * from "./none.ts";`, ["./none.ts"]],
			["an absolute path", `export * from "/config.ts";`, ["/config.ts"]],
			["a module augmentation", `declare module "${PI}" {}`, [PI]],
			[
				"a reference comment",
				`/// <reference types="${PI}" />`,
				["reference comment"],
			],
		])("sees %s", (_name, code, expected) => {
			expect(planted(code)).toEqual(expected);
		});
	});
});
