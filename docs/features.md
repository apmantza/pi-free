# Features

---

## Free-model filtering

pi-free uses adaptive Route A/B detection:

- **Route A (pricing exposed):** when the catalog contains a priced model, a model is free when both input and output costs are zero, or its name explicitly contains `free`.
- **Route B (pricing not exposed):** when the catalog has no positive pricing, only an explicit `free` name signal marks a model free.

Providers can also supply authoritative free/basic metadata. This avoids treating missing pricing as proof that every model is free.

The global `free_only` setting is enabled by default. Provider-level settings and the global toggle determine whether a provider's paid or trial catalog is visible.

## Native provider lifecycle

Most pi-free providers now use Pi's native `registerProvider(provider)` surface. Native providers:

- restore catalogs from Pi's `~/.pi/agent/models-store.json` during offline initialization;
- let Pi control online refresh timing and cancellation;
- retain the previous catalog after an empty or failed refresh; and
- keep their complete catalog in memory while Pi applies the current free/all filter.

FastRouter uses the native provider lifecycle alongside the other migrated providers. Pi owns the OpenCode built-in catalog, and serves its own OpenCode Go and OpenRouter providers; for OpenRouter pi-free only filters Pi's catalog to its free models while the free view is on (`/toggle-openrouter`). The `opencode-free` wrapper captures Pi's built-in OpenCode metadata, then performs one detached `GET /inference/v1/models` refresh after session start so new or retired Zen models are reflected without delaying Pi startup. The refresh is detached, deduplicated per process, and never blocks session start; a failed or empty fetch retains the cached catalog and is written to `~/.pi/free.log` instead of rethrowing into Pi's `Could not refresh …; showing cached models` warning. See [configuration](configuration.md#model-stores-and-caches) for cache locations, including Ollama Cloud's intentional compatibility-cache exception.

## `glob` tool and OpenCode Zen free-tier compatibility

OpenCode Zen applies client-compatibility checks that can change over time. pi-free supplies familiar lowercase tool names such as `bash`, `edit`, `glob`, `grep`, and `read`; Pi's file finder is named `find`, and `grep` is not in its default roster. Tool/header compatibility alone is insufficient for the free inference path.

pi-free therefore:

- registers a **`glob`** tool that hands each call to Pi's built-in `find` (`ctx.executeTool()`), so Pi's own implementation does the search: `.gitignore` handling, truncation, and the host's search backend. pi-free adds no dependency and spawns nothing itself, so this stays OS-agnostic; and
- adds `glob`, `grep` and `find` to that run's selected tools when the selected model is on `opencode-free` (`event.systemPromptOptions.selectedTools`). The next turn with another provider takes back the ones pi-free added. `glob` is registered on the first `opencode-free` turn, so sessions that never use that provider do not get it. Running it needs Pi 0.99 or newer.

All free models additionally receive the default 31-character system metadata frame `<env>Working directory: .</env>`. This context-relative frame keeps Pi's own instructions and tool state intact; it does not copy OpenCode's persona or native tool instructions, alter persisted transcripts, or require the OpenCode CLI. The keyed Go stream is unchanged. `opencode-free` inference also sends Zen's anonymous `public` bearer instead of the stored account credential (the keyed free-tier lane is rejected upstream); `opencode-go` keeps its credential. See [providers](providers.md#opencode-and-opencode-go).

## Intelligence Index (II) scores

Where a model matches the benchmark catalog, pi-free appends Artificial Analysis's Intelligence Index such as `II: 52.3` to its display name. Matching uses direct, provider-normalization, display-name, and prefix-fallback strategies. Missing scores are not fabricated.

Set `PI_FREE_BENCHMARK_DEBUG=1` to record match diagnostics in `~/.pi/free.log` under the `benchmark-lookup` namespace.

## Model availability probing

Some providers list models that are unavailable at request time. pi-free provides automatic and manual probes for selected providers:

- native availability probes cover Ollama Cloud, Routeway, DeepInfra, SambaNova, and Novita;
- probes use a 24-hour result cache for automatic checks, while explicit commands force a fresh check.

Deterministically broken models are hidden in `~/.pi/free.json` using provider-scoped IDs. Transient network failures and 5xx responses are not treated as proof that a model is broken; those models are probed again at the next check.

See [Commands](commands.md#probe-commands) for the command list.

## Free/all model toggling

- `/toggle-{provider}` switches an individual provider between its free/basic view and full catalog.
- `/toggle-free` changes the global free-only mode.
- Preferences persist in `~/.pi/free.json`.
- Native providers re-register the same provider object to invalidate Pi's model snapshot; all pi-free providers now use this native invalidation path.

## Requests and tokens used

`/free-usage` shows how much of each provider was used in this session, the last 24 hours and the last 30 days: requests, failed requests (`×429` marks the rate-limited ones), and input, cached and output tokens. It covers pi-free's providers and Pi's OpenRouter. Free models are listed one by one; the rest is one `(not free)` line per provider. That is the free view's verdict: a provider that publishes no prices, such as Ollama Cloud, lands there too. All of Pi's own session folders are read, subagents' included, plus the folder of the running session if you chose another. A quota the provider reported itself appears separately under "Left, as reported by the provider".

The numbers come from the session files Pi saves, so earlier use shows up too and pi-free stores nothing extra. A failed request counts. A forked session's own numbers include the requests before the fork; the longer periods count each request once. Not counted: conversation summaries (Pi saves their tokens without the model), automatic retries inside Pi's connection code, deleted sessions, sessions Pi was told not to save (except the running one), and use of the same key outside Pi. Requests are counted per provider, whichever key they used.

Where a provider publishes a daily limit of requests, one more section sets your free requests against it: "orcarouter: about 12 of 50 used today". It is an estimate from the same session files, not the provider's figure.

- Only requests to models that are free now count; those of a model that left the free list no longer do. Refused ones (`429`) and each retry count too, because providers do not say whether they do.
- The day starts over at 00:00 UTC for OrcaRouter, Routeway, FastRouter, CommandCode and Infron. Requesty and SambaNova do not publish the time, so their last 24 hours are shown.
- FastRouter and SambaNova limit each model on its own. Requesty allows 200 or 1,000, depending on the account, so it reads "of at least 200". SambaNova has no free models today and shows nothing. Neither does Merge: its catalog lists the models of its Free plan at their prices, so pi-free does not count them as free.
- Limits in tokens (Xkiro, AnyAPI) or per minute are not estimated.

## Optional telemetry

Telemetry is local and opt-in through actual use of free models. It records aggregate calls, latency, token throughput, success, and cost data. Use:

| Command | Description |
| --- | --- |
| `/free-telemetry` | Show collected telemetry. |
| `/clear-free-telemetry` | Delete collected telemetry. |

## Startup observability

`/free-startup` reports the latest extension startup timing, including provider setup durations, per-provider cache/network activity, failed network attempts, session-start handler durations, detached post-handler work, and failures. `/pi-free-health` adds a credential-free status summary, registered-provider count, problem list (including an OpenCode Bun relay that could not start), and the path to `~/.pi/free.log` (or the configured log path).

For reproducible import-inclusive measurements, run `npx tsx scripts/bench-startup.ts <warm|cold|fastcold>`. The benchmark reports `importMs` (tsx loader/transpilation and module-graph initialization, not pure compiler time and outside pi-free's runtime log), `factoryMs` (the awaited factory measured by runtime startup timing), and `totalMs` (import plus factory) in both its human summary and `RESULT` JSON. Native offline-init checks are reported separately.

## Provider protocols

Most providers use OpenAI-compatible APIs. pi-free does not ship reverse-engineered request signing for an undocumented private API; Qoder was removed for that reason ([#689](https://github.com/apmantza/pi-free/issues/689)).

See [Provider catalog & auth](providers.md) for setup details.
