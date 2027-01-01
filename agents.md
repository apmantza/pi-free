# pi-free — Agents.md

> This file helps AI agents understand the codebase quickly. Read it before making changes.

## Maintaining This File (do this on every commit)

Durable context for every agent on pi-free. **Update it in the same commit that changes the world it describes** — never as a follow-up:

- **Kill staleness.** A stale claim is worse than none. If a commit changes documented behavior, structure, commands, or conventions, fix the lines now.
- **Capture decisions.** Non-obvious decisions/gotchas go in with the *why*.
- **Placement.** New invariants inside the matching section, never top/tail. Defect shapes append numbered.
- **Timeless wording.** No "new"/"recently"/"currently" in durable text; point-in-time records use absolute dates.
- **Shed to HISTORY.md, don't delete.** Completed sections and decision-settled narratives move there; the live rule stays. HISTORY.md updates ONLY on shedding.
- **Cite by symbol, not line.** Names (`resolveModelView`) and headings, never line numbers, outside point-in-time evidence.
- **Name consulted sections in PR bodies.**

## What is pi-free?

A **Pi extension** that registers free and paid AI model providers with Pi's model picker: free models by default, per-provider free↔all toggles via `/toggle-{provider}`.

**Package:** `pi-free` v2.12.1 · MIT · Apostolos Mantzaris · `github.com/apmantza/pi-free`
**Peer deps:** all optional, the host provides them: `@earendil-works/pi-ai` (`^1.1.0` — floor tracks pi-coding-agent's minor, defect shape 10), `@earendil-works/pi-coding-agent` (`>=0.86.0`; 0.86 introduced the `TranscriptContext` provider contract), `@earendil-works/pi-tui` (`>=0.81.0`; the native `createProvider` / `registerProvider(provider)` surface)

---

## Architecture at a Glance

```text
index.ts                          ← Extension entry (piFreeEntry)
  ├─ providers/provider-table.ts  ← every provider's facts as plain data (host-neutral)
  ├─ providers/definitions.ts     ← every ProviderDefinition: facts + catalog + quirks (host-neutral)
  ├─ lib/provider-definition.ts   ← ProviderDefinition type, toModel (host-neutral)
  ├─ lib/provider-streams.ts      ← a definition's streams over the host's protocols (host-neutral)
  ├─ lib/free-models.ts           ← classifyModel / isFreeModel: free, paid or unknown (host-neutral)
  ├─ lib/registry.ts              ← provider registry, resolveModelView (re-exports isFreeModel)
  ├─ lib/glob-tool.ts             ← `glob` tool (runs Pi's find under the Zen gate name on opencode-free turns; never imports the host)
  ├─ lib/stale-ctx.ts             ← stale-context guard
  ├─ lib/save-or-notify.ts        ← settings save for commands: a failed save is reported, never applied
  ├─ lib/native-provider.ts       ← Pi/OMP adapter: a definition as a native Provider
  ├─ lib/toggle-state.ts          ← free↔all state machine
  ├─ lib/built-in-toggle.ts       ← opencode-free: captures Pi's built-in opencode catalog
  ├─ lib/openrouter-free-view.ts  ← /toggle-openrouter: models-only free overlay on Pi's openrouter
  ├─ lib/quota-headers.ts         ← what an answer's headers say is left (host-neutral)
  ├─ lib/quota-monitor.ts         ← rate-limit headers → status bar
  ├─ lib/startup-timing.ts        ← startup/session-start timing
  ├─ lib/session-start-metrics.ts ← handler + detached-task timing
  ├─ lib/health.ts                ← /pi-free-health report (credential-free)
  ├─ lib/logger.ts                ← structured logging (console + ~/.pi/free.log)
  ├─ lib/json-persistence.ts      ← JSON/JSONL stores
  ├─ lib/pi-ai-loader.ts          ← runtime pi-ai loader (bare → on-disk → vendored)
  ├─ lib/provider-cache.ts        ← disk cache for model lists
  ├─ lib/refresh-sync.ts          ← quiet-sync gate for the session-start refresh nudge (TTL/backoff/cross-process lock; adapted from Coral-Bricks sync-policy.ts)
  ├─ lib/provider-compat.ts       ← DeepSeek proxy compat flags
  ├─ lib/util.ts                  ← re-export shim (import focused modules instead)
  ├─ lib/fetch.ts                 ← retry/deadline/backoff; `fetchWithTimeout` bounds the whole exchange, body included, by timeout and caller abort (never for chat streams)
  ├─ lib/model-map.ts             ← size parsing + OpenRouter mapping
  ├─ lib/model-metadata.ts        ← models.dev enrichment
  ├─ lib/native-catalog.ts        ← Pi's bundled catalog as a fallback (Pi side)
  ├─ lib/telemetry.ts             ← local model telemetry
  ├─ lib/action-log.ts            ← recent-actions ring for health
  ├─ lib/wire-signature.ts        ← header-names-only wire log (convention 17)
  ├─ lib/opencode-relay.ts        ← loopback Bun TLS byte pipe (anonymous OpenCode only)
  ├─ lib/lazy-compat.ts           ← lazy pi-ai bridge (never at startup)
  ├─ lib/fallback-state.ts        ← last HTTP status per model
  ├─ lib/auto-fallback/           ← opt-in fallback on error (default off)
  │   ├─ index.ts                 ← failure continuation + terminal recovery wiring
  │   ├─ classifier.ts            ← failure classification
  │   ├─ settled-decision.ts      ← pure settled-run decisions (unit-tested)
  │   ├─ blacklist.ts             ← failure tracking, TTL + max-strikes
  │   ├─ selection.ts             ← Intelligence-Index ordering + scope filter
  │   ├─ notify.ts                ← windowed notification aggregation
  │   ├─ commands.ts              ← fallback slash commands
  │   └─ config.ts                ← auto_fallback_*/fallback_* accessors (env > file)
  │
  ├─ config.ts                    ← ~/.pi/free.json + env var resolution (ALL config lives here)
  ├─ constants.ts                 ← Provider IDs, base URLs, timeouts, thresholds
  ├─ provider-helper.ts           ← enhanceWithScores, StoredModels
  │
  ├─ provider-failover/           ← Benchmark lookup (Intelligence Index scores)
  │   ├─ benchmark-lookup.ts      ← Multi-strategy benchmark matching + debug logging
  │   ├─ hardcoded-benchmarks.ts  ← Benchmark data
  │   └─ benchmarks.json           ← Lazy-loaded benchmark catalog
  │
  └─ providers/                   ← per-provider extensions (default async fn each):
      kilo/ cline/ (native reference ports) novita venice ollama routeway
      opengateway sambanova zenmux deepinfra tokenrouter anyapi
      model-fetcher.ts (shared OpenRouter fetching)
      opencode-free/ (host-neutral catalog and requests) opencode-session.ts (Pi's side)
      bai agnes commandcode infron inferx amd-tokenlab/ trustedrouter/ merge/ fastrouter/ requesty stepfun/
      orcarouter xkiro
      (gmi/ mirrors this structure for GMI Cloud; full per-file map under
      "Native `Provider` providers" below)

roam/                             ← Pi Roam plugin: every definition as a Pi Roam provider kind (see Pi Roam Plugin)
tests/                            ← Vitest test suite
tla/                              ← TLA+ specs + TLC gate (see TLC Model Checking)
```

---

## Key Concepts

### Extension Entry Point

`index.ts` exports `piFreeEntry(pi: ExtensionAPI)` — the single entry point Pi calls: global commands, passive quota monitoring (`after_provider_response`), all providers via `Promise.allSettled`, built-in toggles, initial `free_only` filter. No catalog network I/O at startup.

### Provider Registration Pattern

All pi-free providers register through Pi's native lifecycle (single-argument `registerProvider(provider)`); Pi owns the models store, credentials, refresh timing, and offline init. Native `Provider` objects expose the complete catalog from `getModels()`, apply free/paid policy in `filterModels`, and implement `refreshModels(context)` — restore from `context.stored`/`context.store`, fetch with `context.credential` when `allowNetwork`, honor `context.signal`, retain the previous list on empty/failed fetch, publish via `context.publish`. No internal freshness gating (Pi owns throttle + `force`); never copy native catalogs into `provider-cache.json`. For a new OpenAI-compatible provider use `registerNativeOpenAIProvider()` (catalog fetcher; login and key lookup come from `PROVIDER_META`); for custom wire protocols assemble the `Provider` interface directly. Pi owns the built-in OpenCode catalog that `opencode-free` captures; Pi's native `opencode-go` is never overridden, and `openrouter` gets only the filter-only free view (Standing Invariants).

### Provider Definitions (host-neutral)

What pi-free knows about a provider is a `ProviderDefinition`, in the provider's `{id}-models.ts` (`{id}-definition.ts` for Kilo and Cline): the facts from `providers/provider-table.ts`, `fetchModels(apiKey, signal, fetchFn)`, and only where the provider needs it a sign-in, headers, a protocol per model, or a request or answer fix. `{id}.ts` registers it with Pi. The definitions, `lib/provider-streams.ts`, `lib/quota-headers.ts` and `lib/free-models.ts` must not reach Pi's coding agent, Pi Roam, `config.ts` or the modules built on them, not even for a type; `tests/host-neutral.test.ts` follows every import and fails on a form it cannot resolve. `usage` in the table holds only limits the provider publishes or this repository records, with the source and the day it was read. A pair is a real range; where a provider's own pages disagree, `allowance` says so.

### Pi Roam Plugin

`roam/` is a second front end over `providers/definitions.ts`, built by Pi Roam's own plugin build (`chord.plugins` in `package.json`). `plugin.ts` lists the facets; `providers.ts` declares one kind per definition and the two settings; `server.ts` + `data.ts` own the thing's state, key or sign-in, catalog and `authorize`; `worker.ts` turns a definition into request code; `web.tsx` holds the add and settings screens; `left.tsx` draws the limits and what is left. Secrets, sign-in flows, plugin tables, the model picker and retries are Pi Roam's.

- **It reads `dist/`** (`built.ts`), so `npm run build` comes first, and a `git:` install, which Pi Roam does not build, does not work.
- **Its bundle refuses `import()`, `import.meta` and Node built-ins in the web part.** That is why definitions must stay host-neutral.
- **Only `/v1/...` entry points** of Pi Roam are imported; its internal files are unversioned.
- **What is left of the free use** (`usage.ts`, whose header has the rules) is read from answer headers in the session's worker with `reportedFigures` and sent, figures only, to the provider's server object, which keeps it in memory. `authorize` hands out a ticket per stored credential, so a replaced key takes its figure along and a late answer to the old key is dropped. The object lingers an hour after its last user for this. The OpenRouter free view reports nothing: its requests are authorized by Pi Roam's own provider.
- **Only Pi has** auto-fallback, the commands, and Kilo's repair of tool calls leaked as XML (a `message_end` hook). Cline's `X-Task-ID` is per session on Pi Roam, per agent run on Pi. Kinds with a public catalog cannot check a key at sign-in; a wrong one shows on the first request.
- **Infron's token-per-minute limit** is waited out in `worker.ts` through the definition's `retryAfterMs` (the parser Pi's continuation uses too), at most two minutes; a longer or unreadable wait is an ordinary error. The worker never resends: it passes the refusal on after the wait, and Pi Roam's own retry then asks `authorize` again, so a replaced key, revoked access or a model no longer listed takes effect. Pi Roam's retry delays take nothing from a provider, and nothing in `/v1` shows a person that a provider waits, so the conversation shows the limit only once the wait is over. Stop ends the wait.
- **`opencode-free` shares one Bun relay per server** (`opencode.ts`, whose header has the state table). Each `authorize` starts it if needed and passes its port, or why it is not running, to the session's worker in the request's environment. The server cannot see a request end, so the child reports how many are open (`remoteRequests` in `lib/opencode-relay.ts`): an open one holds the relay, and an ended answer or a dead worker releases it. The `opencode-relay` object owns it and retires it when the plugin is reloaded, switched off or removed. Pi Roam has no `glob` or `grep` tool, so the request declares those gate names as not available (`declareMissingTools`). It takes no key and hides the paid switch.
- **Keys stay out of error texts** (`secret.ts`): a provider's error may repeat the key, and a conversation keeps it. Every stream in `worker.ts`, the OpenRouter view's included, and the sign-in check go through `withoutKey`. Pi Roam exports no redaction a worker can import.
- **The OpenRouter free view** (`openrouter.ts`) is a second provider entry over one of Pi Roam's own OpenRouter entries. It keeps only which one, filters its live model list with `isOpenRouterFreeModel` (`lib/free-models.ts`, shared with Pi's view) and passes `authorize`, sign-in and refresh on as the caller, so a session needs its own access to that entry. Pi Roam gives a plugin's kind no model in `authorize`, and an OpenRouter entry with its own configuration refuses a request without one, so the view does not work over such an entry. The original entry keeps listing its paid models.
- **Tests**: `roam/test/` runs the packed package in a real Pi Roam server with stubbed upstreams, over every definition, so a new provider is covered without a new test. `left.test.ts` drives a real page and is skipped without `PI_ROAM_BROWSER_TESTS=1` and a Chromium (`CHROMIUM_BIN`); CI does not run it. Command under Testing.

### Native `Provider` providers

The native providers below build a pi-ai `Provider`, registered via single-argument `registerProvider(provider)` (Pi `>=0.81.0`). Pi owns credentials, refresh, offline init — no catalog network I/O at startup. (Membership: the Native row in Provider Categories.)

```text
providers/kilo/{kilo,kilo-provider,kilo-auth}.ts                ← Pi: registration / handle / login and key lookup
providers/kilo/{kilo-definition,kilo-login,kilo-models}.ts      ← host-neutral: definition / OAuth flow / catalog
providers/cline/…                                               ← same shape (public catalog endpoint)
```

Key points of the pattern (the recipe for porting other unique providers):

- Assemble **directly against the public `Provider` interface**: complete catalog in `getModels()`, free/paid policy in `filterModels`.
- `refreshModels(context)`: restore from `context.stored` (`context.store` fallback ≤0.83); on `allowNetwork` fetch with `context.credential`, honor `context.signal`, retain on empty/failed fetch, publish via `context.publish`. No internal freshness gating.
- A restore is a **fallback, never a downgrade**: Pi fires a global `allowNetwork:false` refresh on every `registerProvider` (so every toggle/hide `reRegister()`), carrying whatever the last persist wrote — under a free view that is the view-filtered subset (#519), e.g. 1 of 92. Once a network generation published the catalog in this session (`stored.complete`), `refreshNativeProviderModels` skips the restore so the picker keeps the paid catalog (defect shape 17).
- One global session-start nudge, never awaited; `session-start-metrics.ts` records handler + completion for `/free-startup`. Its outcome is shared by every process through `lib/refresh-sync.ts`: a completed round in which some provider failed and none fetched a catalog is a failure (5-minute backoff); a mixed one is a success (1-hour TTL). Pi skips the refresh of a provider whose auth does not resolve, so `providersWithoutAuth` takes those out of the wait; any other silent provider was superseded and is retried (#749). Never decide that from Pi's auth status alone: session-start re-registrations leave the snapshot stale, and it then calls keyed providers unconfigured, so a negative is confirmed with `getProviderAuth`. A positive is not re-asked, because live resolution runs a `!command` key again and renews an expired OAuth token. A round in which nobody has auth records nothing, so the next start after a key is added fetches. `completedRoundOutcome` holds the full tables.
- `apiKey.resolve` → `credential?.key ?? getXApiKey()`; `oauth` = `login`/`refresh`/`toAuth`; creds persist to `~/.pi/agent/auth.json`.
- `registerWithGlobalToggle`: `reRegister()` re-registers the **same** object (upsert by id); `filterModels` selects the view.
- **Pi receives a view-filtered provider.** `registerNativeProvider` registers `withVisibleCatalog(provider)` (one cached wrapper per provider object, so re-register still passes the same object), whose `getModels()` is already filtered by the provider's own `filterModels`: Pi's provisional snapshot ignores `filterModels`, so the raw catalog flashed paid models into the free view on every register, refresh start and nudge (#672). Persisted free-view records carry `_freeKnown`/`_isFree` judged against the complete catalog, because an all-$0 restored subset re-judged on its own reads as "pricing not exposed" and empties the view. Old unstamped records still parse; they self-correct at the first fetch.
- **Oh My Pi keeps its own list, and rows of its own.** It ships a catalog for nine of our ids (`kilo` 823 rows, `venice` 217, `novita` 41 …), ignores a registration without models, and saves what it fetched for two hours, across restarts. A non-empty answer from pi-free replaces its rows for good; an **empty** one only until the restart; a **failed** one not at all. So the bridge (`registerLegacyProviderFromNative`) answers an unknown catalog with `[]`, never an error; re-registers with unregister, register, `refreshDiscoverableProviders([id])` (`refreshProvider` also asks every other provider), served from memory when it holds the catalog; and after the host's first refresh asks again for each provider whose listed rows do not fit the view (`misfits`). Test changes here with an id the host has rows for (#791).
- **Oh My Pi sends whatever `apiKey` a registration carries.** The bridge passes the configured key or none; never a made-up value (#770). It rejects models that come without a key or login, so those wait for `fetchDynamicModels(apiKey)`, whose argument is the key it will chat with.
- Register through the documented `NativeRegistrar` bridge (dev lockfile can lag peer minimum).

Cline-specific deviations from the Kilo reference:

- **Public catalog endpoint, keyed visibility.** `refreshModels` fetches the catalog without a credential, but `apiKey.resolve` returns undefined without a stored key, `CLINE_API_KEY` or the Cline CLI key, so Pi hides Cline until a login or key exists (#697): chat needs one.
- **Shared mutable headers.** Rotating `X-Task-ID` lives on one shared record (`providers/cline/cline-headers.ts`) stamped on every Cline **model** — pi-ai merges only model `headers`, so rotation applies without re-registration.
- Wire api (`openai-completions`) and the legacy OAuth adapter mapping follow the recipe above; details in HISTORY.md.

### Free Model Detection (isFreeModel)

`classifyModel` in `lib/free-models.ts` answers free, paid or unknown, with the reason; `isFreeModel` is its "free". If ANY model has cost > 0, free = zero input AND output cost (or name contains "free"); if ALL costs are 0, name-based detection only. Never trust all-zero costs as pricing.

### Intelligence Index (II) Scores

`provider-failover/benchmark-lookup.ts` appends `[II: X.X]` via substring → provider-normalization → display name → prefix-fallback matching. Debug logging to `~/.pi/free.log` is opt-in (`PI_FREE_BENCHMARK_DEBUG=1`).

### Config Resolution

`config.ts` holds ALL configuration, **env var > `~/.pi/free.json`** (auto-created from `CONFIG_TEMPLATE`). Keys via `resolve(envKey, fileVal)`, booleans via `resolveBool`; `applyHidden(models, providerId)` filters `hidden_models` (supports `provider/model-id` scope). Hiding is a view: fetchers and stored catalogs keep hidden models, and every reader that lists, probes, counts or falls back filters them (`filterNativeModels`, the publish step in `lib/built-in-toggle.ts`, `candidatesFor`). A catalog without them cannot bring one back after an unhide (#766).

### Toggle State

One rule (`resolveModelView` in `lib/registry.ts`): **explicit per-provider choice wins, else the global `free_only` default**. No force flags, no preservation branches.

- Explicit choices live in the sparse `model_view_overrides` map (written only by `/toggle-<id>`; absent = follow global). Legacy `{id}_show_paid: true` counts as explicit-"all"; template-materialized `false` keys never count (defect shape 5).
- `/toggle-free` flips the global flag **and clears all per-provider choices** in one write (`saveGlobalFreeOnly`), and is the only writer of `free_only`: `applyGlobalFilter` never writes config, because the in-memory flag may come from `PI_FREE_ONLY` or predate another process's toggle.
- Commands flip the *effective* view and persist it; captures/filters resolve live at call time, never frozen (defect shape 2).
- Strict free views: zero free models = *empty* view (provider hides), never the paid catalog.
- `lib/toggle-state.ts` provides the generic `createToggleState<T>()` machine; production paths persist through the overrides map.

### Quota Monitoring

`lib/quota-monitor.ts` passively shows the rate-limit headers of provider responses, which `lib/quota-headers.ts` parses for Pi and Pi Roam alike. Pi tries the header pairs in priority order (`HEADER_PAIRS`); Pi Roam takes the longest window (`reportedFigures`); a pair can carry a unit, so AMD Token Lab's `x-ratelimit-*-user-budget-usd` renders in dollars and its `-user-rpm` pair stands in only when no budget is sent. Shows quota in status bar with warning icons when < 25%. Balance headers with no limit (`balanceFigures`: Venice's `x-venice-balance-usd` / `-diem`) render as a balance-only line and take precedence over the request window. OpenGateway documents balance headers on non-streaming responses only and pi-ai always streams, so none is read.

### Infron Timed Continuation

`providers/infron/infron-continuation.ts` observes actual HTTP 429 assistant errors in `message_end`, parses their JSON TPM code/message and advertised seconds, and lets Pi perform its own retries unchanged. Synchronous `agent_before_settle` is the exhaustion authority: it arms one native custom-message continuation for the final same-model failure. The following `agent_start` holds that continuation on Pi's active abort signal for the **last** advertised delay before any HTTP request. One canonical ticket moves observed → armed → waiting; later assistant results supersede observations. No user-prompt replay, model switch, retry-count emulation or nudge cap. Model/session/input changes and Escape cancel the automatic request; an already committed nudge entry may remain in the transcript. Never await settlement without a signal, and never match `Retry failed after …` as assistant error text: Pi renders that summary only in the UI. `/free-infron-retry` exposes bounded reason counters/phase; `infron-retry` file logs record each finite reason once per session, with no error text/payloads/credentials. The cooldown notice is swallowed locally (`notify-failed`): a throwing host UI must not reject `agent_start` before the timer/abort listener exists, which would skip the cooldown and hit the rate-limited endpoint at once. Tests must drive actual HTTP 429s and native retries through real loader/runtime/session services (`tests/infron-continuation.test.ts`), not fabricate an SSE error containing the UI summary.

### Auto-Fallback

`lib/auto-fallback/` switches to another free model when the current one errors. **Opt-in** (`auto_fallback: false` by default — a switch rewrites the session's active model).

- `agent_before_settle` consumes the final failure after Pi's retries: one strike, await `pi.setModel()`, then request a budget-capped native continuation. If the failed assistant response blocks continuation, omit it from the model projection with `context_edit`, like Pi's own retry. Do not duplicate an earlier continuation or queued input. For pending messages, defer a switch-only decision to settlement; a new run supersedes it and a changed model wins. Provider hooks register first so Infron's timed continuation retains priority. `agent_settled` handles clean recovery (un-ban via `fromKey`, refill budget), or the legacy prompt replay only if no actionable boundary consumed the failure. Observers never strike; a fresh `before_agent_start` supersedes a pending legacy replay.
- `stall-watchdog.ts` arms on `before_provider_request`, restarts on `message_update`, disarms on `message_end`, and aborts a stream that emits nothing for `auto_fallback_stall_timeout_ms` (default 3 min, `0` disables). The trip is this run's identity: `classifySettledFailure(..., { stalled: true })` returns a recoverable `stall` failure even though the message is a bare `aborted` with no HTTP status (#728). The trip aborts the run, so Pi skips `agent_before_settle`: `agent_settled` lets a tripped run past its aborted-run guard and uses the post-settlement prompt replay. A cancel without a trip stays silent.
- Switch on 402/408/425/429, 5xx, or pi-ai retryable text (lazily loaded); never on fatal patterns or 400/401/403/404/422. A run abort before settlement skips `agent_before_settle` and `agent_settled` ignores aborted runs unless the stall watchdog tripped, so a 5xx already received does not trigger fallback. A message-level abort with a 5xx can still trigger fallback.
- Blacklist: failures expire after `auto_fallback_blacklist_ttl_ms` (10 min default); `auto_fallback_blacklist_max` strikes (3) in-window = session ban (`/reset-fallback-blacklist` clears). Both are read live on every check, like scope, restore mode and the stall timeout.
- Restore (`fallback_restore`): `preFallbackModel` is the user's own pick. The first switch arms it *before* `setModel`; chained switches keep it; only a genuine user pick or a finished restore clears it. `model_select` fires for our own switches and restores too, so those are recognized by value (`ownSwitchTarget`, `activeRestore.target`) and never touch the marker.
- Selection: `auto_fallback_scope` (provider|global|whitelist), exclude current + banned, Intelligence-Index order (unscored last).
- Notify: first switch toasts, rest roll into one 5-minute summary (`🛟 Fallback active` until recovery).
- Native continuation keeps the original task and images in context and the failed response in raw history. Pi commits valid drafts even when abort suppresses continuation: never append a continuation prompt here, as it would persist into later model requests. `setModel()` is not abortable and awaits the host's `model_select` handlers; do not race it against an abort. No module-scope pi-ai import (convention 16); local regexes, pi-ai `src/utils/retry.ts` canonical. Historical pipeline + matrix: HISTORY.md.

---

## Provider Categories

| Category | Providers | Auth | Notes |
| ----------- | -------------------------------------------------- | ----------------- | -------------------------------- |
| ✅ Free / free-tier | kilo, cline, amd-tokenlab, xkiro, tokenrouter, agnes | OAuth or key | Toggles can expose paid |
| 🔄 Freemium | anyapi, requesty, orcarouter, trustedrouter, merge | API key | Paid catalog with free entries; merge: a Free plan of 15 requests a day |
| 💳 Paid / trial | zenmux, novita, routeway, opengateway, gmi, infron, commandcode, fastrouter, inferx, bai, ollama-cloud, deepinfra, sambanova, venice, stepfun | API key or OAuth | Credits, trial or subscription; the last six are paid only; inferx: free access unconfirmed |
| 🔧 Native | (all above except built-ins) | API key, OAuth, or none | Pi owns catalog refresh + native stores |
| 🔧 Built-in | opencode-free, openrouter (free view only) | Built-in Pi auth | Captures Pi's `opencode` catalog under pi-free's own id; Pi's `openrouter`/`opencode-go` are Pi-served, not wrapped (`openrouter` free view: models-only overlay of Pi's catalog) |

---

## File Locations (User-Facing)

- **Config:** `~/.pi/free.json` (auto-created) · **log:** `~/.pi/free.log` · **caches:** `~/.pi/provider-cache.json` (Ollama compat only), `~/.pi/agent/models-store.json` + `~/.pi/agent/auth.json` (Pi-owned native store/credentials). Auto-fallback blacklist is in-memory only.

---

## Important Conventions

1. **TypeScript only** — no transpilation needed (Pi runs `.ts` directly with Node)
2. **ES modules** (`"type": "module"` in package.json)
3. **Source dev has no emit step** — `tsconfig` `noEmit`; releases build the published `dist/` entry
4. **Node >= 20.0.0** required
5. **Provider IDs are constants** in `constants.ts`
6. **API keys are getters** in `config.ts` (re-read every call)
7. **Logging uses `createLogger(namespace)`** — never `console.log` directly
8. **Error handling is graceful** — providers failing at startup are silently skipped
9. **Filtering is provider-specific** — natives via `filterModels`; fetchers may add modality/quality filters
10. **Registered catalogs use `enhanceWithScores()`** before registration
11. **Only Ollama Cloud keeps its own catalog cache** (`lib/provider-cache.ts`); native providers use Pi's models store + `refreshModels`. `opencode-free` (captured from Pi's built-in OpenCode catalog) uses neither extension cache.
12. **Startup/session-start work is observable and bounded** — fetch failures/timeouts are counted per provider. Natives restore from Pi's store; nudges/probes measured without blocking. `/free-startup` exposes post-finalize timings.
13. **Compiled packaging is shipped** — npm/Pi load `dist/index.js` (peers externalized); details in `docs/build-strategy.md`.
14. **Health output is credential-free** — counts/labels/paths only; never keys, tokens, payloads, or log contents.
15. **Abort is cancellation, not failure.** A catalog fetcher throws on both; `refreshNativeProviderModels` records one failure or one abort, and keeps the previous models. Do not catch in the fetcher: a failure answered with `[]` reads as "nothing to offer" (#768). Code that must catch checks `signal?.aborted`, not `error.name`, before it logs or records anything.
16. **pi-ai compat must never load at startup** (~1.5s module-load cost) — dynamic imports only, via `loadPiAiEntry` (`lib/pi-ai-loader.ts`: bare specifier → on-disk fallbacks → vendored `dist/vendor` bundle as LAST resort, loaded on first use). Provider streams go through the lazy bridge (`lib/lazy-compat.ts`: sync compat-free shell, real stream piped in once compat resolves). Never add a static value-import of compat (type-only imports are fine); keep `scripts/check-runtime-imports.mjs` green. The vendored bundle excludes `registerApiProvider` (registry lives in the HOST's pi-ai — registering into a copy is a silent no-op) and `isRetryableAssistantError` (classifier uses local regexes). Fallback triggers on `ERR_MODULE_NOT_FOUND` **or** `ERR_PACKAGE_PATH_NOT_EXPORTED` for the allow-listed subpaths (a stale shadowing pi-ai copy, #581), and resolution is **entry-aware**: a candidate root must define the requested entry, so a copy whose `exports` predates it is skipped instead of shadowing a good copy further down. Full resolution order and Bun-binary rationale: HISTORY.md.
17. **Wire-signature logs are header NAMES only — never values** (`lib/wire-signature.ts`, debug level). `headerNames` holds KEYS only; a token/value there leaks credentials into `~/.pi/free.log`. Same rule for any new header-touching observability; health output stays bodies/keys/tokens/tails-free (#437).
18. **Live catalog audits gate each release and each new provider** — fetch every registered `/models` endpoint and verify free/paid classification before release notes (stored credential where available, anonymous where public). Dated counts go in `docs/catalog-audit.md` — a snapshot, never a guarantee; unauditable = "not audited"; never print keys. **`docs/free_models.md` must be regenerated from the same audit** — stale docs block the release; carry-over needs an explicit dated note in CHANGELOG + audit doc.
19. **Detached log streams stay quiet after intentional teardown** — `attachLogStream` ignores errors from a stream that is no longer `logStream`; rotation and `flushLogsSync()` detach before ending/destroying, while errors from the active stream still enter the synchronous fallback.
20. **`Model.cost` is USD per million tokens.** pi-ai's `calculateCost` charges `(cost.input / 1_000_000) * tokens`. Per-token sources (OpenRouter-style `pricing.prompt`) convert through `perMillionFromPerToken` (`lib/model-map.ts`); per-million sources publish unchanged; any other unit converts in its mapper (Novita quotes 1/10,000 USD per million). Guard: `tests/model-cost-units.test.ts` (real fetchers, pi-ai `calculateCost` over 1M + 1M tokens).
21. **Catalog quirks go through the shared seams, not private fetchers.** An OpenRouter-shaped gateway with its own admission rule or free flag passes `adaptRow(row) → row | undefined` to `fetchOpenRouterCompatibleModels` (FastRouter's `adaptFastrouterRow`); router "-1" prices are refused once in `parseCatalogPrice` and published pricing-unknown, and `hasRouterPricing` remains only for mappers that stamp their own provenance (Cline). Declared per-model effort lists map through `thinkingLevelMapFromEfforts` (`lib/model-metadata.ts`: undeclared levels are `null`, so only declared values reach the wire; models.dev and Xkiro); Venice keeps its own `veniceThinkingLevelMap`.
22. **A scoped models.dev lookup needs models.dev's provider id.** An unmatched id silently searches all providers and can take another host's limits or modalities: add differing ids to `MODELS_DEV_PROVIDER_ALIASES` (`gmi` is `gmicloud`). A model the provider's own entry lacks borrows its sizes and image input from any other, never its reasoning flag, effort levels or compat (`BORROWS_THINKING` excepts GMI). A limit the API declares is never replaced: mappers that read one build both limits with `catalogLimits` (`lib/model-map.ts`), which stamps what was declared, because a declared 128,000 looks like the placeholder; an `adaptRow` passes `placeholderLimits` instead of writing them into the row. Guards: `tests/gmi-models-dev.test.ts`, `tests/declared-limits.test.ts`, `tests/model-metadata.test.ts`.

## Recurring Defect Shapes

Screen against these BEFORE writing code — each one cost a real incident:

1. **Stale extension context across awaits.** Snapshot what you need at handler entry; stale throw after `await` = session moved on (log debug/info, stop). Never user-visible (`lib/stale-ctx.ts`; #393/#394/#509).
2. **Registration-time values going stale.** Never freeze prefs/views/handles at registration — resolve live. Probes read key and list when they run; the auto-probe awaits the handle's `firstCatalog`, because Pi restores the store after register. (#510, #693: HISTORY.md.)
3. **Detached session-start work must resolve, never reject, on expected races.** Replacement, reload, supersede, missing creds are routine — resolve quietly. Only real errors reject.
4. **Refresh supersede races.** Scope refreshes to owned providers, retry once when aborted, seed static catalogs. (Narrative: HISTORY.md.)
5. **Template-materialized defaults destroy presence info.** `ensureConfigFile` writes every key and `loadConfigFile` fills in the rest, so presence ≠ choice — use a sparse explicit-choice map (`model_view_overrides`).
6. **Load-only smokes miss lazy paths.** Lazy code needs executing smokes (`smoke-pi-ai-entries`), not bare imports or RPC loads.
7. **`import.meta.resolve` parent argument is ignored on some Node builds.** Tree-scoped resolution uses `createRequire`.
8. **NOSONAR markers must sit on sink lines.** Build log messages into consts so the marker trails an unsplittable sink call. In workflows the marker takes only on single-line `run:` values — inside a folded `run:` block it never suppresses, wherever placed (S8543, #589).
9. **Optional credentials must not become required environment references.** Never install an unconditional `$VAR` for an optional credential; omit absent keys. Screen via real `ModelRuntime.refresh`. (#504: HISTORY.md.)
10. **Dual pi-ai copies with skewed versions.** Keep the pi-ai peer floor in lockstep with pi-coding-agent's minor. No devDependency pin (kills the prod peer install); no `overrides` on peers. (#539: HISTORY.md.)
11. **"Not found" classifiers must cover every failure code of the same lookup.** Screen every resolution or fallback classifier against the full error-code set the runtime emits for that lookup (`ERR_MODULE_NOT_FOUND` and `ERR_PACKAGE_PATH_NOT_EXPORTED`), and every fallback target against the *thing being looked up* (the entry), not just the package. Guards: `smoke-pi-ai-shadowed`, `isPiAiNotFoundError`/`piAiRootDefinesEntry` tests. (#581: HISTORY.md.)
12. **Tests must run in a worker thread — the mutation lane says so, the normal suite does not.** Stryker's runner forces `pool: 'threads'`; vitest defaults to `forks`. Screen: no worker-hostile `process` call (`chdir`, `setuid`, `umask(arg)`, …) anywhere vitest loads in-process; model a CWD-dependent rejection by asserting both directions of the predicate. Guard: `tests/worker-thread-safety.test.ts`. (#583: HISTORY.md.)
13. **Host drift breaks load outside the tested tree.** Screen: the extension must boot in a real pi on the oldest supported host (PR-gated floor lane) and the newest published host (nightly latest lane) — pack + `pi install` + RPC suites, never the loader alone. Guards: `host-smoke.yml` (`host-floor`, `host-latest`); floor fixtures pin the literal (kept in sync by comment), never an arbitrary old release. (#547, #581: HISTORY.md.)
14. **An in-process mutex does not serialize a second process.** Screen: every shared-state write path must hold a cross-process lock with the read taken inside it, and every write must be tmp + rename so readers never see a torn file. Guards: `lib/atomic-file.ts` (the single seam), `tests/atomic-file.test.ts`, the cross-process regression in `tests/json-persistence.test.ts`. (#611: HISTORY.md.)
15. **A defaulted cost is not a known price.** Route A trusts cost numbers unless `_pricingKnown === false`, so one parse-miss beside priced siblings leaks a paid model into the free view. Screen: every mapper stamps pricing provenance (`_pricingKnown`) exactly where it defaults — miss means `false`, never silent zero. Curated-static zeros (ollama) and name-derived zeros (discovery synthesis) are different shapes and stay unstamped. Guards: `tests/requesty-provider.test.ts`. (#610: HISTORY.md.)
16. **A chat-typed API tag says nothing about the output modality.** Gateways serve image/video/audio generators through the chat surface: Requesty returns 23 image models with `api: "chat"`, Novita returns `model_type: "chat"` entries outputting image/video/audio (#608). Screen every catalog mapper for a typed output-modality signal (`supports_image_generation`, `architecture.output_modalities`, `supported_endpoint_types`, a curated modality table) — and never blanket-drop by id substring: vision *understanding* is legitimate chat input and must survive. A guard on an endpoint that exposes no modality field is vacuous and does not ship. Guards: `tests/requesty-provider.test.ts`, `tests/novita-models.test.ts` (drop + vision-keep pairs; each drop fails pre-fix). Same family, tool support: an agent turn always sends tools, so where a catalog states tool calling per row, mappers gate through `keepToolCallingModels` (`lib/model-map.ts`; Venice, Novita, Requesty, Routeway, Ollama Cloud; Xkiro's `capabilities.tools`). Gate only on a flag that is a reliable per-row statement: Infron's `supports_function_calling` is an unfilled placeholder (models with working tools list `false`), so Infron is exempt. Cache-write prices with several tiers take the flat tier, then the 5-minute tier, then the 1-hour tier (ZenMux; Routeway: 5-minute, else the only listed tier).
17. **An offline store restore must not downgrade a live catalog.** Pi's store holds only the visible subset (#519), and Pi re-runs an `allowNetwork:false` refresh on *every* `registerProvider`. Screen: every restore path must be dominated by an in-session network publication (`stored.complete`), and every re-register-triggered refresh must be probed for what it does to `getModels()` (a grow-only restore is the only safe shape). Guards: `tests/native-restore-clobber.test.ts`. (HISTORY.md.)

18. **Idle is not request-start age, and decoded bytes are not wire bytes.** Screen: hold a relay generation through the entire production stream with release in one `finally`; retire idle generations but cache missing-executable failures; let every startup waiter settle independently. A byte pipe must disable automatic decompression rather than forward stale encoding metadata. Fence child lifetime with a parent-owned stdin pipe; unref child/output pipes, but keep bounded readiness deadlines referenced until settled. Guards: `tests/opencode-relay.test.ts`. (#631: HISTORY.md.)

19. **A registered custom stream is not necessarily dispatched.** Pi's legacy composer calls `streamSimple` only when the selected model's API equals the provider's declared API. Screen: publish dispatch-tagged model copies on every registration/refresh path, retain original wire metadata in the existing catalog, and resolve it at request time. Prove network effects through real `ModelRuntime`, including discovery, refresh and re-registration; calling the wrapper directly is not a dispatch test. Auxiliary callers of the compat API registry must recover the original wire API too. Guard: `tests/opencode-dispatch.test.ts`. (#635: HISTORY.md.)

20. **A transport fix does not establish request-shape compatibility.** Screen: compare full/partial/negative controls through the live service, then prove the real dispatcher and Pi-owned tool round-trip. Never copy a native persona, paths, skills or tool catalog when a clean metadata subset suffices. Merge the frame into a request-only copy of the leading system message, preserving sections, tools and later deltas; a new leading message can demote Pi instructions on in-place protocols. Guards: `tests/opencode-dispatch.test.ts`. (#628: HISTORY.md.)

21. **A final-settlement hook is not an abortable run.** Screen: every awaited lifecycle wait must retain a signal the production abort path actually signals. Keep slow work in an active phase (`agent_start` for the post-exhaustion Infron continuation) and final-settlement decisions synchronous. Tests must prove cancellation before advancing the cooldown; advancing all timers first hides the defect. (#645: HISTORY.md.)

22. **Rendered errors are not provider errors.** Pi's UI wraps errors only when rendering `auto_retry_end`; `message_end` and stored assistant errors contain raw `429: {...}`. Screen: reproduce the actual HTTP failure through Pi's native retry lifecycle, inspect the hook payload, and use lifecycle boundaries — not presentation strings or local retry counters — to decide exhaustion. (#646: HISTORY.md.)

23. **A red gating check is never merged, and the formatter is not optional.** Screen: read the gating checks on the exact head before merging, and run `npm run format:check` on every change that edits source — a write is not "formatted" merely because it parses. (#648: HISTORY.md.)

24. **A silent transport fallback wears the upstream's error.** Screen: a fallback that is known to fail must say so where the failure appears, without changing the text classifiers read, and a child process needs the host's real failure modes tested (Windows `.cmd` shims, relative `PATH` entries, slow starts, the server's own idle timeout). Guards: `tests/opencode-relay.test.ts` (`resolveBunCommand`, the real-Bun cases) and `tests/health.test.ts`. (#654: HISTORY.md.)

25. **A gate that holds for turns does not hold for every caller.** Screen: when a request-shape requirement is met in an event hook, list every caller that reaches the provider without that hook (compaction, branch summaries, compat callers) and meet it at the stream seam instead. Guard: `tests/opencode-dispatch.test.ts` (tool-less requests on all four protocols, Pi's native Go untouched). (HISTORY.md.)

26. **A client-identity gate is not a quota, and an address is not an identity.** Screen: when an anonymous lane is refused, replay upstream's own client request and diff header set, transport and endpoint before blaming quota, then minimize to the single differing field, and do not bet on one form: the gate can change back. Bump `OPENCODE_CLIENT_USER_AGENT` with the CLI: the pinned identity follows the shipped client. Guards: `tests/opencode-session-integration.test.ts` and the real-Bun relay case in `tests/opencode-dispatch.test.ts`. (#711: HISTORY.md.)

## Standing Invariants

- **Use Pi's lifecycle as the control-flow authority wherever possible.** Retry exhaustion, settlement, cancellation and queued work come from the native lifecycle, not formatted UI text or an extension's imitation of Pi's counters. Tests must exercise the real dispatcher and lifecycle with host-boundary fixtures (HTTP/process), not hand-shaped hook payloads that assume the behavior being proved.
- **Notifications are best-effort and never throw.** There is no UI left on a dead session; notify/status helpers swallow stale-context throws by design.
- **Abort is cancellation, not failure** (convention 15 extends everywhere: refresh supersedes, signal aborts, user Esc — none of these are strikes, errors, or warnings).
- **Health and log output stay credential-free** — counts, ages, status codes; never keys, tokens, bodies, header values, or log tails.
- **pi-ai compat never loads at startup** — dynamic imports only, via `loadPiAiEntry`; `check-runtime-imports` stays green.
- **pi-ai resolution is diagnosable without importing pi-ai.** `describePiAiResolution` (`lib/pi-ai-loader.ts`) reports the bare-specifier copy separately from the entry-aware result, with a per-probe trace and the `describeRejection` reason for every candidate it refused — filesystem-only, so it cannot trigger the compat load the loader exists to defer. `/pi-free-health` and `/free-telemetry` render it through one shared formatter (`formatPiAiResolutionLines`, `lib/health.ts`), and `recordPiAiDiagnostics` (`lib/telemetry.ts`) persists one record per session into the telemetry file. One rejection-reason source feeds both the usability guard and the trace, so the guard and the diagnosis can never disagree.
- **All `free.json` writes go through the locked RMW paths** (`saveConfig`/`updateConfig`) — never raw writes; concurrent toggles/probes must not clobber each other. The lock is cross-process (`withFileLock`, tmp + fsync + rename atomic writes, #611): an in-process promise chain does not serialize a second pi process. Startup cannot await, so `ensureConfigFile` uses `tryWithFileLockSync` and leaves a locked file to its holder (#755). Every write starts from `readConfigForWrite`: only ENOENT means "no file", and an unreadable or un-backed-up file is never overwritten (#753). Both reject when nothing was saved (refused lock, unreadable file or failed write). Commands save through `saveOrNotify` and stop when it returns undefined: views resolve from disk, so applying an unsaved change would contradict the file and the message (#750).
- **Every new `free.json` key or env flag needs a forcing function.** A knob shipped "for flexibility" is permanent public API plus test/doc/support burden. Name the consumer in the PR body.
- **Toggle flips the effective view.** Persisted choices live under provider ids in `model_view_overrides`; divergent snake_case keys are legacy-read-only.
- **Never override a provider native to Pi, except pi-free's filter-only free view of Pi's own OpenRouter catalog.** Pi serves `openrouter`, `opencode-go` and its other built-ins with its own catalog, refresh, endpoints and credentials; re-registering them froze stale endpoints (`/zen/go/v1` after Pi moved Go to `/inference/go/…`) and added toggles/config keys to maintain. pi-free registers only ids it owns; `opencode-free` captures Pi's `opencode` catalog under its own id because the free tier needs pi-free's stream (anonymous bearer, Bun relay, gate tools, env frame). The single exception is `openrouter`'s free view (`lib/openrouter-free-view.ts`, maintainer decision 2026-11-15): Pi offers no API to hide another provider's models (no hide setting; `ModelRegistry` only registers or unregisters whole providers; `models.json` has no per-model disable; `enabledModels` scopes every provider at once; verified on Pi 1.5), so under the free view pi-free registers `{ models }` and nothing else: a snapshot of Pi's own resolved catalog entries from the session registry, taken at session start or toggle, paid chat models removed, non-chat models kept. Each entry carries the per-model fields Pi resolved (`baseUrl`, `api`, `headers`, `compat`, cost, limits); pi-free adds nothing of its own — no fetch, provider-level apiKey/auth (defect shape 9), baseUrl, headers, stream or `refreshModels`. Pi composes the overlay over its built-in, so credentials, streams and Pi's own refresh stay Pi's. Residual: the snapshot does not follow a later refresh of Pi's catalog in the same session (new or repriced models, or an endpoint/header change in Pi's data) until the next session start or toggle. Free = zero prompt and completion price AND published as free (`:free` id or "free" in the name): OpenRouter's `$0` routers bill the routed model, and the per-model predicate never re-judges a filtered list (Route B trap). Under "all" no registration exists (`unregisterProvider`), and every `session_shutdown` removes the overlay, because `/reload` keeps Pi's ModelRuntime while loading a fresh pi-free that never registered it. The view follows `resolveModelView` (fresh `free_only` users get the free view, like every provider); `/toggle-free` switches it because OpenRouter is deliberately outside the provider registry (no auto-fallback, `/hide-provider` or health entries). `openrouter_show_paid: true` / `OPENROUTER_SHOW_PAID` are the legacy explicit-"all" read (2.8.x wrote them; not in `CONFIG_TEMPLATE`); `opencode_go_show_paid` stays loadable and inert (`tests/config.test.ts`). `/toggle-free` runs detached, so its OpenRouter step catches a stale ctx (#509, logged) or a refused registration (logged plus a warning toast) and still toasts and records. Oh My Pi refuses the `{ models }` form: it takes a model list only with a `baseUrl` and a key, and that key would replace the user's own. There, and only there (a registry with `refreshDiscoverableProviders`), the overlay is `{ fetchDynamicModels }` and nothing else (maintainer decision 2026-12-25, #800): it returns the same snapshot of the host's own rows, without a request. That host asks for a list only when told to, so the view waits for the host's own list, registers, has it refreshed, and checks that no paid model is still listed; removing it refreshes again, which asks OpenRouter. View changes run one after another there, or a late list would replace the view chosen since; that order and the "is a view registered" flag hold within one session and its subagents, not across the sessions of one `omp acp` process (#814). `session_shutdown` leaves it in place there, because a subagent's session ends on the registry the main one still uses. Residual: with no OpenRouter key, `/toggle-openrouter` to "all" shows the full list only after a restart (the host does not refresh a provider without a key), and after a login during a session the view keeps the free models of the host's built-in list until the next start. When a host refuses the view, or paid models stay listed, pi-free tells users who have OpenRouter set up, once per run and on `/toggle-openrouter`. Guards: `tests/openrouter-free-view.test.ts` (real loader/session runtime/ModelRuntime/dispatcher: exact free subset, `$0` routers and a priced `:free` id excluded, overlay config keys = `["models"]`, Pi's stored credential on the wire, native ids/count after toggle, `/toggle-free`, `/reload`, session switch and a cross-process "all" over `/reload`, `/toggle-free` with a refused registration and on a replaced session), `tests/built-in-toggle-runtime.test.ts` (no capture/refresh task for either id), `tests/opencode-dispatch.test.ts` (their models never dispatch-tagged).
- **No reverse-engineered request signing.** pi-free registers only providers reachable through a documented or openly used API; it does not ship signing schemes recovered from an obfuscated client for an undocumented private API. Such a scheme breaks without notice, ties every user's requests to a vendor's private protocol, and has no upstream contract to test against. Qoder was removed under this rule (#689; record in HISTORY.md). Its retired keys stay loadable and inert like the ones above (`tests/config.test.ts`).
- **Never show a model list for a provider whose models cannot be used without a key.** Auth that doesn't resolve keeps the provider out of `/model`, so a provider's `apiKey.resolve` returns undefined without a credential unless its chat works anonymously. A public catalog endpoint is not enough: Cline and FastRouter listed 18 and 6 models logged out and every turn failed `No API key for provider` (#697, after #530). No provider answers chat without a key today. Guard: `tests/keyless-visibility.test.ts` boots the whole extension through Pi with no credentials and asserts that no model is available.

## PR Test Proof

- Regression fixes show **fail-before evidence**: the new test fails on pre-fix code (stash the fix, run, restore) and passes after. State this in the PR body.
- Name every new/edited test with one line on what it pins and why it exists. A reviewer who cannot see what changed about the tests cannot review the change.
- Prefer live verification where mocks would encode the assumption under test: RPC session/filter checks over mocked registries, real `ModelRuntime` over stubbed auth gates, fixture trees over hand-rolled module doubles. Mocks are legitimate only at true process boundaries (spawned Pi CLI, network fetches) and for pure-logic units.

---

## Commands Reference

| Command | Scope | Description |
| -------------------- | ------------ | ------------------------------------------ |
| `/toggle-free`, `/free-providers`, `/free-startup`, `/pi-free-health` | Global | Free-mode toggle, counts, startup timing, diagnostics |
| `/toggle-auto-fallback`, `/free-fallback-history`, `/reset-fallback-blacklist` | Global | Fallback toggle, switch log, clear bans |
| `/free-infron-retry` | Infron | Credential-free cooldown lifecycle counters and phase |
| `/free-usage` | Global | Requests and tokens per provider, counted from Pi's session files (`lib/usage-report.ts`) |
| `/free-telemetry`, `/clear-free-telemetry` | Global | Local performance data, clear it |
| `/toggle-{provider}` | Per-provider | Flip free↔all view |
| `/toggle-ollama-cloud` | Ollama Cloud | Flip native free/all catalog view |
| `/toggle-openrouter` | Pi's OpenRouter | Filter-only free view of Pi's catalog ↔ Pi's untouched provider |
| `/probe-{deepinfra,novita,ollama,routeway,sambanova}` | Provider | Test all models, auto-hide broken (404; ollama: 403). 5xx, timeouts and network errors are inconclusive: not hidden, not cached. The summary counts accessible, hidden and inconclusive |
| `/login {kilo,cline}` | Kilo/Cline | Start OAuth flow |
| `/logout {kilo,cline}` | Kilo/Cline | Clear OAuth credentials |

**Authentication notes:**

- **Keyless resolution** — every provider resolves `undefined` without a key or login and stays hidden, including the ones whose catalog endpoint is public (Cline, FastRouter, Kilo, ZenMux, DeepInfra, Novita, Routeway, SambaNova, Requesty) (#421, #530, #697).
- **Kilo/Cline** support OAuth (`/login`) and API keys (`KILO_API_KEY` / `CLINE_API_KEY` or `~/.pi/free.json`); stored credential wins, then ambient key. Cline's catalog fetch sends no credential, but Pi runs it only once one resolves.
- **OpenCode / OpenCode Go**: pi-free captures Pi's built-in `opencode` catalog under its own `opencode-free` id, then runs one **detached** public-endpoint refresh for models shipped between Pi releases. Each refresh rereads Pi's `opencode` models (`knownModels`), because a saved list replaces the capture. A model with no listed thinking levels hides `minimal`. Pi's native `opencode-go` is not wrapped (Standing Invariants); `resolveApiKey` still reuses a key stored under its id for `opencode-free`. New IDs synthesize via `resolveOpenCodeModelApi`/`applyOpenCodeProtocolDefaults`. Failed/empty/aborted fetches retain cache and never rethrow. `resolveApiKey` omits absent credentials so logged-out providers read as unavailable, not refresh failures (defect shape 9; full #504 narrative in HISTORY.md). `opencode-free` inference sends Zen's anonymous `public` bearer (the keyed free-tier lane is rejected upstream with `Model access is disabled`) and activates `glob` + `grep` + `find` on its turns for client compatibility (`setupOpenCodeFreeGateTools` takes them back on the next turn elsewhere). Its client identity is the CLI's own `User-Agent` (`opencode/latest/<version>/cli`, the version pinned in `OPENCODE_CLIENT_USER_AGENT` and bumped with the CLI) plus `x-opencode-client: cli`, because the lane refused the legacy `opencode/<version>` form from every address tried while accepting the CLI's own (defect shape 26). A request with no active tools (compaction and branch summaries) gets declaration-only `bash`/`edit`/`glob`/`grep`/`read` on its leading system copy with tool choice `"none"` (`OPENCODE_FREE_REQUIRED_TOOLS` in `providers/opencode-free/opencode-stream.ts`), because the gate rejects tool-less requests; requests carrying tools keep Pi's tool choice. Every anonymous/free stream also adds the default request-only `<env>Working directory: .</env>` metadata frame while preserving Pi's complete prompt, tool state and history; no native persona, absolute paths, captured snapshots or CLI dependency. The frame does not modify saved transcripts or accumulate across turns; Pi's native `opencode-go` gets no frame (`lib/glob-tool.ts`).
- **Deferred saved-model restore** — Pi restores the session model before extension registrations flush, so resumes on toggle providers hit "Could not restore model". After capture, `built-in-toggle.ts` re-selects the persisted model via `pi.setModel` when in view; Pi's warning line is unavoidable.

---

## Testing

- **Framework:** Vitest (`vitest` v5)
- **Run:** `npm test` (watch), `npm run test:run` (once)
- **Drive pi-ai directly:** `npm run drive -- --provider <id> [--model <sub>] [--prompt "..."] [--anonymous] | --list` — realistic turn through `streamSimple` on Pi's native store (stored auth first, then `<PROVIDER>_API_KEY`); non-zero exit on errors, doubles as wire-behavior smoke.
- **Startup perf:** `npx tsx scripts/bench-startup.ts <warm|cold|fastcold> [source|compiled]` (sandboxed `HOME`, mocked `fetch`; build first for `compiled`). Reports `importMs`/`factoryMs`/total; refresh + detached work separately.
- **Tests:** `tests/*.test.ts` (registry, toggle, config, detection, compat; `vi.fn()` ExtensionAPI doubles)
- **Pi Roam plugin:** `npm install --prefix <folder outside the repo> --ignore-scripts @earendil-works/pi-roam@1.12.0`, then `npm run build && npm run test:roam -- <folder>` on Node 26 (CI job `pi-roam`). Vitest and the root `tsc` skip `roam/`.
- **OpenCode relay lifetime:** anonymous streams acquire a generation before readiness and release in `createOpenCodeStream`'s outer `finally`; five idle minutes starts only after the last stream ends. Idle generations are replaceable; missing Bun, or a start that misses the readiness window, is cached unavailable until the session ends. `session_shutdown` (every reason) calls `retireOpenCodeRelay`: later callers get a new generation and the old child stops once its last stream releases. This is required because Pi loads extensions with jiti `moduleCache: false`, so each `/reload` loads a fresh relay module, and an un-retired child lingered for its idle TTL (2026-11-14 probe). `/new`, `/resume` and `/fork` keep the module instance, so retiring there costs one Bun cold start on the next opencode-free turn. A child's unexpected exit clears the shared reference only if it is still the current generation. `resolveBunCommand` picks the executable: `PI_FREE_OPENCODE_BUN`, absolute `PATH` entries, `$BUN_INSTALL/bin`, `~/.bun/bin`, npm's global `bun.exe` on Windows, then a Bun host's own binary, which `BUN_BE_BUN=1` runs as plain Bun. Bun is never bundled or downloaded (about 107 MB per platform plus a postinstall). `getOpenCodeRelayFailure` holds the last failure for `explainRelayFailure` and `/pi-free-health`; it never starts the relay. `setupOpenCodeReadiness` (`lib/opencode-readiness.ts`) starts the relay through `prewarmOpenCodeRelay` when `session_start` or `model_select` lands on an `opencode-free` model, and warns once per runner if it cannot start. It also warns once for a free model on the built-in `opencode` provider, which never uses the relay. The session-start path stays detached; the idle TTL bounds an unused child. `Bun.serve` runs with `idleTimeout: 0` because its 10-second default closes silent model responses. `relayWindowMs` is long because a missing executable rejects at once, so the window only bounds slow or hung starts, and only one turn pays it. `PI_FREE_OPENCODE_RELAY="0"` disables routing, and `PI_FREE_OPENCODE_RELAY_UPSTREAM` overrides the child's upstream for fixtures. A keyed stream (no `anonymous` flag) never acquires the relay; pi-free builds one only for the compat registry, whose keyed branch no pi-free provider reaches (Pi's `opencode-go` keeps its own wire APIs). All `opencode-free` models publish `opencode-dynamic` at the registration/refresh boundary so Pi invokes the wrapper; the canonical catalog/cache keeps original wire APIs, read at request time through `getModelApi`. This is provider-wide, not a model-id allowlist. The relay is not a performance choice: the free lane also refuses node/undici's TLS stack, which answered 429 at the minute the identical request through Bun reached the model (defect shape 26). The free stream adds the minimal environment frame through the same factory for both provider and compat calls; keyed streams are untouched. Context normalization is lazy, and the existing leading system is copied rather than demoted, preserving sections, text blocks and tool deltas. Upstream quota/policy/availability can still change; a successful live probe is a dated observation, not a guarantee. Encoded bytes pass unchanged (`decompress:false`); downstream owns decompression. Parent-owned stdin EOF fences Bun's lifetime across normal/explicit/killed-parent exit; the child and output pipes are unreferenced in the parent, while readiness deadlines stay referenced until settled. There is no hard RSS or concurrency quota; request bodies are buffered.
- **Windows OpenCode relay smoke:** CI's `windows-opencode-relay` job installs Bun 1.4.4 explicitly and runs the relay, session-integration, compat-stream, and real-dispatcher suites. The ordinary unit lane may skip real-Bun cases when Bun is absent; the dedicated lane requires it. The relay upstream is a local HTTP fixture, not the live service: this proves Windows process/forwarding compatibility, not upstream TLS acceptance.
- **Design the state space before coding.** For stateful/ordered/resource-mutating work, write invariants, transitions, and a cross-product matrix (order, failure atomicity, aborts) first — the refresh-supersede and restore bugs came from unmodeled orderings.
- **Native protocol-preservation tests follow the host catalog.** Compare copied endpoints against the installed Pi catalog, not a hardcoded host-version URL (Pi 1.3 moved OpenCode from `/zen` to `/inference`, #647). Keep independent API/compat assertions so preservation is not vacuous.
- **Wait on the right clock.** Poll for conditions (`waitFor`/`waitSettled`, bounded loops) — never fixed sleeps. Detached tasks mutating polled state get a targeted lint disable with reason.

---

## TLC Model Checking

- **Scope:** `tla/` models concurrency-shaped behavior only (refresh generations vs re-registration storms, toggle vs restore timing, fallback restore vs user picks, load/start ordering). Pure logic stays in unit tests; TLC is for interleavings.
- **Run:** `node scripts/check-tlc.mjs` (all plans), `--coverage` to add TLC's per-action evaluation counts, `--list` for the plan table without a toolchain. The toolchain (pinned Temurin JRE + tla2tools) bootstraps into `~/.cache`; `TLC_JAVA`/`TLC_JAR` reuse an existing one. CI job `tlc.yml` runs the `--coverage` form on `tla/**` changes; the unit suite never runs TLC (toolchain weight) — `tests/tlc-script.test.ts` pins the runner's CLI contract and `tests/tlc-coverage.test.ts` pins the coverage parser against real TLC output.
- **Every hazard ships a falsify plan and every fix a hold plan** (`RefreshA`/`RefreshB`); reload and session variants take the model suffix (`RefreshR-*`, `Session*`); boundary maps take the storm parameter (`RefreshR-F`). A falsify plan that stops failing means the spec no longer exercises the hazard — treat it like a dead mutation test.
- **Every hold gets a firing proof.** A hold is vacuous until a falsifying twin proves the guarded transition fires (the `FallbackLive` pattern: `CoverRepair` must violate). If the guarded action cannot fire, the hold proves nothing — and TLC reports nothing either way.
- **Action coverage is a diagnostic, never a gate.** `--coverage` prints per-action evaluation counts (`scripts/lib/tlc-coverage.mjs`); a suddenly-zero action is how a guard dies silently, which is the hazard the bullet above guards by hand. Do not assert on it: the counts say how often TLC *evaluated* a definition, not how many transitions used it, and `ToggleA` legitimately reports `FetchAborted: 0:8` for an action enabled in that config. The firing proof stays the falsifying twin. It does corroborate: `Fallback.RestoreLand` fires ~6.7k times in `FallbackB`/`FallbackC`.
- **Audit frames on every variable touch.** Each `X' = …` assignment must exclude `X` from every conjoined `UNCHANGED` tuple, or the action silently dies: no error, just a shrunken space. After adding or moving a variable, confirm state counts move in the expected direction; sudden shrinkage is a dead action until proven otherwise.
- **Trust the compiler over cached diagnostics.** When an editor/linter finding contradicts `tsc --noEmit` on a tree identical to a green base, re-verify the finding against current file contents before editing.

---

## Adding a New Provider

`tests/provider-table.test.ts` fails when a step marked (T) is missing.

1. `constants.ts`: provider id and base URL.
2. `config.ts`: `{id}_api_key` and `{id}_show_paid` in `PiFreeConfig` and `CONFIG_TEMPLATE` (T), and a `PROVIDER_META` entry with the env var and both keys (T).
3. `providers/provider-table.ts`: the provider's facts. `providers/{id}/{id}-models.ts`: `export const {id}Definition: ProviderDefinition = { ...PROVIDER_TABLE.{id}, fetchModels }`, and its line in `providers/definitions.ts` (T). `providers/{id}/{id}.ts`: `registerNativeOpenAIProvider(pi, {id}Definition)`. It builds the login and key lookup from `PROVIDER_META`; pass `auth` and `getApiKey` only for OAuth, keyless or otherwise special logins. Request the catalog with `fetchCatalogRows` (or a shared fetcher built on it) and let it throw: a caught failure answered with `[]` reads as "no models" (#768). StepFun is the smallest example.
4. `index.ts`: import it and add it to the provider list (T).
5. Docs: `docs/configuration.md` key row (T), `docs/providers.md` section (T), `docs/commands.md` toggle (T), `docs/free_models.md` or `docs/catalog-audit.md` with what the live catalog says about free models, the category table above, CHANGELOG.
6. Tests for the provider's own rules: which rows are free, which are chat models with tool support, and unknown prices staying paid.

---

## Release Workflow

Releases are automated via `.github/workflows/release.yml`.

1. Bump `package.json` (semver) and `version` in `roam/plugin.json` to match (Pi Roam refuses a mismatch). 2. Move `[Unreleased]` to `## [X.Y.Z] - date`. 3. Update `agents.md` if architecture/commands/conventions changed.
2. **Run the live catalog audit** (convention 18) and regenerate `docs/free_models.md` — stale docs block the release; carry-over needs a dated note in CHANGELOG + audit doc.
3. **Open a release PR** (`release/X.Y.Z`; `master` is protected) and merge on green — the merge fires tag, GitHub release (curated CHANGELOG section), and npm publish.
4. The CI workflow will: verify the CHANGELOG entry; run `check:lockfile`, `audit:prod`, `lint`, `test:run`, `npm publish --dry-run`, tarball + smoke checks; tag `vX.Y.Z`; publish via trusted publishing (no `NPM_TOKEN`). Release bullets must use `- **Title** — description` for the summary extractor.
5. **External contributors are credited automatically.** After the GitHub release is created, a dedicated `credit` job (separate from `release`, so a crediting failure never blocks npm publication, and re-runnable on its own) runs `scripts/backfill-release-thanks.mjs --apply --only "$TAG"`, appending a `### 🙏 Thanks` block that names each merged-PR author between the previous tag and this one, with their PR numbers. The maintainer and bots (`*[bot]`, `app/*`, and the exact service logins dependabot, renovate, github-actions, all-contributors, actions-user) are excluded; a login that merely contains a bot name (`renovate-user`) is a human and is credited. The step is idempotent — a release that already carries a thanks block is skipped — so it can be re-run. A failed `gh release view` is treated as "no release" only when `gh` says `release not found`; any other lookup error fails the run rather than leaving a release silently uncredited. To backfill older releases: `node scripts/backfill-release-thanks.mjs --owner apmantza --repo apmantza/pi-free` (dry run by default; `--apply` writes, `--only vX.Y.Z` narrows).

Do **not** create the Git tag manually — the workflow creates it automatically on push to `master`.

### Backfilling release notes

`node scripts/backfill-github-releases.mjs [--apply] [--full] [--only vX.Y.Z,...]` (gh auth required).

## Pi Extension API (Key Methods)

```typescript
pi.registerProvider(id, config); pi.registerCommand(name, { handler }); pi.on(event, handler);
```

**Events:** `session_start` (Pi restores/refreshes catalogs; pi-free measures handler + detached work), `model_select`, `turn_end`, `before_agent_start` (re-register models), `context`, `after_provider_response` (quota monitoring).

**Context (`ctx`):** `ctx.ui.notify(message, type)`, `ctx.ui.setStatus(key, value)`, `ctx.model?.provider`, `ctx.modelRegistry.isUsingOAuth(ctx.model)`, `ctx.modelRegistry.getApiKeyForProvider(providerId)` (on-demand credential for authenticated requests).
