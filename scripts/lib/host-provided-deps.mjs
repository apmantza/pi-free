/**
 * Single source of truth for the peers a production (`--omit=dev`) install
 * must NOT vendor. #447.
 *
 * pi-free declares three peerDependencies: `@earendil-works/pi-ai`,
 * `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`. They are not
 * interchangeable:
 *
 * - `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` are used
 *   ONLY as `import type` (pi-coding-agent) or not at all (pi-tui) — grep the
 *   whole tree, neither appears in a single value import. `tsc` erases
 *   `import type` regardless of whether the module resolves
 *   (`tsconfig.build.json` also sets `noCheck`, so even module-resolution
 *   errors don't block the build), and the compiled `dist/*.js` never
 *   references either name. Both are safe to mark
 *   `peerDependenciesMeta.optional`, verified by building and running the
 *   full test suite (668/668) with both physically absent from
 *   node_modules — only pi-coding-agent needs a pinned devDependency, to keep
 *   `tsc --noEmit` (the separate, non-noCheck "Lint & type-check" job) fully
 *   type-checked against its real types; pi-tui needs neither.
 *
 * - `@earendil-works/pi-ai` is used at runtime, but the built package imports
 *   it only through `lib/pi-ai-loader.ts`: the host's copy, else the bundle in
 *   `dist/vendor`. Every other import of it is `import type`. As a required
 *   peer, a plain `npm install pi-free` pulled in 85 packages (118 MB) for
 *   nothing (#845), so it is optional too. A SOURCE install still needs it on
 *   disk, to build that bundle; see SOURCE_BUILD_PACKAGES.
 *
 * A prior attempt (328c0cd1) moved all three peers to devDependencies
 * together and broke the "Production source install" CI job. That
 * regression came from pi-ai's absence, when ~30 provider files still imported
 * its values directly.
 */

/** Optional peers: a plain `npm install pi-free` installs none of them. */
export const OPTIONAL_HOST_PROVIDED_PACKAGES = Object.freeze([
	"@earendil-works/pi-ai",
	"@earendil-works/pi-coding-agent",
	"@earendil-works/pi-tui",
]);

/**
 * Vendored-but-tolerated: present in `--omit=dev` installs for a documented
 * reason, so the shape check warns instead of failing on them.
 *
 * - `@earendil-works/pi-tui`: pi-coding-agent 1.1 made it a hard dependency
 *   (it was an optional peer in 0.8x), so every valid lockfile carries it as
 *   a devOptional entry, and npm retains devOptional entries that satisfy a
 *   root peer in `--omit=dev` installs (verified identical on npm 9 and 11).
 *   No manifest formulation keeps `npm ci` (full tree) working while pruning
 *   it from prod. Unique extra weight is three small packages (pi-tui +
 *   marked + get-east-asian-width), not the ~140-package coding-agent subtree
 *   #447 was built to exclude — and pi-free still never value-imports it.
 *   Revisit if upstream re-peers it or the subtree grows.
 */
export const TOLERATED_VENDORED_PACKAGES = Object.freeze([
	"@earendil-works/pi-tui",
]);

/**
 * Optional peers that `npm ci --omit=dev` in a source checkout must still
 * install: `scripts/build.mjs` bundles them into `dist/vendor`, the only copy a
 * Bun-compiled Pi can load. The lockfile keeps them there (devOptional); as a
 * devDependency they would be left out, so knip.json lists pi-ai instead. Pi's
 * own git installs pass `--legacy-peer-deps` and go without the bundle.
 */
export const SOURCE_BUILD_PACKAGES = Object.freeze(["@earendil-works/pi-ai"]);
