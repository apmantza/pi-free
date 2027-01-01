/**
 * Pins the peer-dependency declaration shape a production
 * (`npm install --omit=dev`) install relies on. #447.
 *
 * The host provides every peer. Without `peerDependenciesMeta.optional`, npm
 * installs them all the same: ~140 packages through pi-coding-agent (#447), and
 * 85 packages (118 MB) through pi-ai on a plain `npm install pi-free` (#845).
 * See scripts/lib/host-provided-deps.mjs for the full rationale.
 *
 * This test pins the DECLARATION; scripts/check-prod-install-shape.mjs pins
 * the INSTALLED RESULT in CI, which is what a real install actually leaves on
 * disk.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	OPTIONAL_HOST_PROVIDED_PACKAGES,
	SOURCE_BUILD_PACKAGES,
	TOLERATED_VENDORED_PACKAGES,
} from "../scripts/lib/host-provided-deps.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(
	fs.readFileSync(path.join(root, "package.json"), "utf8"),
) as {
	peerDependencies?: Record<string, string>;
	peerDependenciesMeta?: Record<string, { optional?: boolean }>;
	devDependencies?: Record<string, string>;
};

const lock = JSON.parse(
	fs.readFileSync(path.join(root, "package-lock.json"), "utf8"),
) as { packages: Record<string, { dev?: boolean }> };

describe("peer-dependency shape guards production vendoring (#447)", () => {
	const peers = pkg.peerDependencies ?? {};
	const peerMeta = pkg.peerDependenciesMeta ?? {};
	const devDeps = pkg.devDependencies ?? {};

	it("lists at least one optional peer and one the source build needs", () => {
		// Guards the guard: emptying either list would make the per-package
		// assertions below vacuously pass.
		expect(OPTIONAL_HOST_PROVIDED_PACKAGES.length).toBeGreaterThan(0);
		expect(SOURCE_BUILD_PACKAGES.length).toBeGreaterThan(0);
	});

	for (const name of OPTIONAL_HOST_PROVIDED_PACKAGES) {
		it(`${name} is declared as a peerDependency`, () => {
			expect(
				Object.hasOwn(peers, name),
				`${name} missing from peerDependencies`,
			).toBe(true);
		});

		it(`${name} is marked peerDependenciesMeta.optional`, () => {
			// Without this, npm 7+ auto-installs the peer under `--omit=dev`
			// regardless of whether anything actually uses it (#447).
			expect(
				peerMeta[name]?.optional,
				`${name} must be peerDependenciesMeta.optional so a production ` +
					"install does not vendor it",
			).toBe(true);
		});
	}

	for (const name of SOURCE_BUILD_PACKAGES) {
		it(`${name} is optional, yet stays in a source checkout's production tree`, () => {
			expect(OPTIONAL_HOST_PROVIDED_PACKAGES).toContain(name);
			// `dev: true` would leave it out of `npm ci --omit=dev`, and the build
			// would skip the bundle that Bun-compiled Pi hosts load (#502).
			const entry = lock.packages[`node_modules/${name}`];
			expect(entry).toBeDefined();
			expect(entry?.dev).not.toBe(true);
		});
	}

	it("pins @earendil-works/pi-coding-agent as a devDependency for full installs", () => {
		// tsc --noEmit (the "Lint & type-check" job, and local development) needs
		// pi-coding-agent's real types to check the ~30 files that
		// `import type` from it. Without this devDependency, a full `npm ci`
		// (no --omit=dev) would ALSO stop installing it once it is an optional
		// peer, breaking that type-check — verified directly: removing it caused
		// `npm run lint` to fail with 30+ TS2307 "Cannot find module" errors.
		expect(
			Object.hasOwn(devDeps, "@earendil-works/pi-coding-agent"),
			"@earendil-works/pi-coding-agent must be a devDependency",
		).toBe(true);
	});

	it("does not add @earendil-works/pi-tui as a devDependency", () => {
		// Nothing in pi-free's source imports pi-tui, not even as a type — grep
		// confirms zero references outside package.json/docs. Adding a
		// devDependency for it would be dead weight; if this ever needs to
		// change, a real import should justify it.
		expect(Object.hasOwn(devDeps, "@earendil-works/pi-tui")).toBe(false);
	});

	// The install-shape exemption (pi-coding-agent 1.1 hard-depends on pi-tui,
	// so every valid lockfile vendors it) must stay narrowly scoped: a subset
	// of the optional peers, never touching the heavy coding-agent package
	// the #447 gate exists to exclude, and every exempt entry must remain an
	// optional peer declaration.
	for (const name of TOLERATED_VENDORED_PACKAGES) {
		it(`${name} tolerance stays within the optional peers`, () => {
			expect(OPTIONAL_HOST_PROVIDED_PACKAGES).toContain(name);
			expect(Object.hasOwn(peers, name)).toBe(true);
			expect(peerMeta[name]?.optional).toBe(true);
		});
	}

	it("tolerance never exempts @earendil-works/pi-coding-agent", () => {
		expect(TOLERATED_VENDORED_PACKAGES).not.toContain(
			"@earendil-works/pi-coding-agent",
		);
	});
});
