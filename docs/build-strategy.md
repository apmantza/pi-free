# Compiled packaging

Compiled packaging is implemented and is the published form of pi-free. The
working tree remains TypeScript-first for development and tests, while npm and
Pi load the plain Node ESM output in `dist/`.

## Build

`tsconfig.build.json` uses the pinned TypeScript compiler with `module` and
`moduleResolution` set to `NodeNext`. It emits the runtime graph rooted at
`index.ts` as ES2022 JavaScript, keeps peer imports external, and uses
`rewriteRelativeImportExtensions` so source `.ts` imports become `.js` imports.
The build also copies `provider-failover/benchmarks.json` to the matching
`dist/provider-failover/` path; the benchmark loader resolves it relative to
`import.meta.url`.

```sh
npm run build       # clean and emit dist/
npm run clean       # remove dist/
npm run lint        # type-check source
npm run test:run    # source-mode tests
npm run smoke:compiled
```

`prepare` runs the build for git/file installs and before npm packaging. The
published `pi.extensions` entry and `main` are both `./dist/index.js`. The
package `files` list publishes `dist/` plus user-facing documentation and the
relative-import checker; source TypeScript, tests, and development scripts are
not published. `dist/` is ignored and is intentionally not committed.

Git installs omit devDependencies, so `scripts/build.mjs` uses the local
TypeScript compiler during development and falls back to a pinned transient
`npx` compiler during `prepare`. The build tsconfig is emit-only (`noCheck` and
`types: []`); CI runs the full source type-check separately. This keeps
`npm install --omit=dev`—the path used by `pi install git:...`—self-contained
without requiring users to repair or manually populate `node_modules`.

## Validation

Build and package checks are available with:

```sh
npm run build
npm run check
npm pack
node scripts/check-tarball.mjs ./pi-free-*.tgz
node scripts/smoke-compiled.mjs ./dist/index.js
```

The tarball checker verifies the compiled entry, benchmark JSON, package
metadata, safe contents, relative imports, and (when run after `npm ci`) loads
the extracted compiled entry with the local peer dependencies. CI also packs,
installs, checks, and loads the entry from the installed package on Linux and
Windows, and nightly on macOS. `npm publish --dry-run` runs the same build lifecycle.

Dynamic imports remain unbundled, with one deliberate exception: the
last-resort pi-ai fallback bundles in `dist/vendor/` (`pi-ai-compat.js`,
`pi-ai-providers-all.js`). Bun-compiled pi binaries (scoop/winget/standalone
zip) cannot resolve bare specifiers from external files at all, so no on-disk
pi-ai layout can serve pi-free's runtime imports there (#502); the bundles
inline every transitive dependency (only `node:*` builtins stay external) and
are imported by absolute file path from `lib/pi-ai-loader.ts` only when no real
pi-ai package resolves on disk. `scripts/build.mjs` builds them with the local
esbuild during development and a pinned transient `npx` esbuild during
`prepare` (same strategy as the compiler). The OpenCode and
`opencode-session` paths otherwise continue to use runtime specifier
resolution, so the compiled output must be tested with the host Pi peer
packages available. The build targets Node `>=20.0.0`; except for the
self-contained `dist/vendor/` fallback bundles, it does not bundle or install
Pi peer packages.

## Startup comparison

The import-inclusive benchmark supports both modes:

```sh
npx tsx scripts/bench-startup.ts warm source
npm run build
npx tsx scripts/bench-startup.ts warm compiled
```

The `RESULT` line includes `entryKind`, `importMs`, `factoryMs`, and the
import-inclusive `totalMs`. `importMs` includes the `tsx` loader and module
graph in source mode, while compiled mode measures Node's native ESM loader;
provider initialization and the existing warm/cold network scenarios are kept
the same. The benchmark requires `dist/` for compiled mode and does not
exercise provider API calls beyond its existing mocked scenarios.
