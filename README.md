# pi-free-providers

<p align="center">
  <img src="banner.svg" alt="pi-free" width="100%" max-width="900">
</p>

Free and paid AI model providers for [Pi](https://pi.dev). Access models from multiple providers in one install.

---

## What does pi-free do

**pi-free is a Pi extension that registers additional providers and applies free/all model filters.**

When you install pi-free, it:

1. Registers native providers such as Kilo, Cline, LLM7, FastRouter, Ollama Cloud, StepFun, and more.
2. Serves OpenCode's free tier as `opencode-free` from Pi's built-in OpenCode catalog. Pi's own providers (OpenRouter, OpenCode Go, and the rest) are left to Pi; the one addition is a free view of Pi's own OpenRouter catalog (`/toggle-openrouter`), which hides its paid models and changes nothing else.
3. Uses Pi's native model and auth stores for all extension providers; Ollama Cloud retains a documented compatibility cache only for auxiliary behavior.
4. Applies the global free-only filter by default, while preserving provider-specific paid/trial behavior.
5. Provides per-provider toggle commands — `/toggle-{provider}` switches between the provider's free/basic view and its full catalog.
6. Supports OAuth and API-key authentication where a provider offers them.
7. Adds Coding Index scores to model names and can probe and hide unavailable models.
8. Provides `/pi-free-health` and `/free-startup` diagnostics without exposing credentials.
9. Auto-fallbacks to another free model when the current one errors (see [Auto-fallback](#auto-fallback)).

## Install

Install the published npm package:

```bash
pi install npm:pi-free
```

For the latest unreleased GitHub changes instead:

```bash
pi install git:github.com/apmantza/pi-free
```

Press `Ctrl+L` to open the model picker. The global free-only setting is enabled by default.

`opencode-free` models also need [Bun](https://bun.sh): without it, OpenCode answers with `429 FreeUsageLimitError` even when your quota is fine. pi-free finds Bun on `PATH` or in its default install locations. If yours is elsewhere, set `PI_FREE_OPENCODE_BUN` to its full path. Other providers do not need Bun. As a last resort, a Bun-compiled Pi tries its own runtime.

### On Pi Roam

```bash
pi-roam plugin install npm:pi-free
```

Then add a provider as you add Pi Roam's own. It needs Pi Roam 1.12 or later,
and has its own keys and settings: `~/.pi/free.json` is not read. See
[roam/README.md](roam/README.md).

## Quick Start

### Use free models

Every provider except LLM7 needs a login or API key before its models appear in `/model`; LLM7's anonymous tier works with no account. Cline and Kilo support an OAuth login:

```text
/login cline
/login kilo
```

### Toggle between free and paid

```text
/toggle-kilo
/toggle-opencode-free
/toggle-openrouter
/toggle-free
/toggle-auto-fallback
/free-providers
/free-usage
/free-fallback-history
/reset-fallback-blacklist
/pi-free-health
```

### Add API keys (optional)

First run creates `~/.pi/free.json`. Add extension-provider keys there or use the environment variables documented in [Provider catalog & auth](docs/providers.md). For example:

```json
{
  "ollama_api_key": "...",
  "anyapi_api_key": "..."
}
```

## Infron rate-limit continuation

After Pi's automatic retries and recovery finish, a final Infron HTTP 429 with code `tpm_rate_limit_exceeded` and “Please try again after N seconds” queues a native continuation on the **same model**. Its next active run waits the **last response's** advertised delay before sending a request (for example, responses advertising 20/17/12/3 seconds result in one 3-second cooldown after retry exhaustion). The displayed “Retry failed after …” summary is UI text, not something the error matcher requires.

This works independently of auto-fallback and has no nudge limit. Escape, model/session changes or fresh input cancel the automatic request promptly. A queued continuation entry may remain visible after cancellation, but no stale HTTP request is sent. `/free-infron-retry` shows lifecycle counters and the current phase; file logs record each known decision reason once per session, without error payloads or credentials.

## Auto-fallback

When enabled and the current free model hits a recoverable error, pi-free switches to another free model after Pi has exhausted its own retries and recovery. On hosts with `agent_before_settle`, pi-free can continue the same task on the new model before Pi announces settlement, without resending the user prompt. **Off by default** (a switch changes the session's active model): opt in with `/toggle-auto-fallback`, `auto_fallback: true`, or `AUTO_FALLBACK=true`.

Three commands:

- `/toggle-auto-fallback` — on/off switch (persists in `~/.pi/free.json`).
- `/free-fallback-history` — list of session switches + current blacklist.
- `/reset-fallback-blacklist` — clear the in-memory blacklist (escape hatch after an exhaustion).

Configuration (`~/.pi/free.json`, all optional, defaults shown):

```jsonc
{
  "auto_fallback": true,                          // master switch
  "auto_fallback_scope": "provider",             // "provider" | "global" | "whitelist"
  "auto_fallback_providers": [],                 // only when scopes="whitelist"
  "auto_fallback_blacklist_ttl_ms": 600000,      // 10-min soft ban window
  "auto_fallback_blacklist_max": 3,              // strikes → permanent session ban
  "auto_fallback_stall_timeout_ms": 180000,     // silent-stream watchdog; 0 disables
  "auto_fallback_auto_continue": true,           // continue automatically after a switch
  "auto_fallback_auto_continue_max": 3,          // rounded down; a clean run refills it
  "fallback_notify": "toast",                    // "silent" | "toast" | "status_bar" | "both"
  "fallback_restore": "manual"                   // "manual" | "auto_next_turn" | "auto_session_end"
}
```

How it picks the next one: highest Coding Index score among free models not currently blacklisted, scoped to the failing provider by default. The blacklist uses a counter + time dual rule — a single transient quota error expires after the TTL, but `max` strikes in the window promotes the model to a hard session ban. Changes to both limits apply immediately, including to models already on the list.

Caveats:

- The failed response stays in raw session history. Native fallback continues from the existing conversation without inserting an instruction that could outlive cancellation. Older Pi hosts without the actionable boundary retain the legacy post-settlement prompt replay where supported; consumers of the terminal notification can see the failure before that replay runs.
- If queued context does not trigger a request, fallback can still switch models for future input at settlement, but does not replay the failed prompt.
- Escape before fallback starts prevents both the model switch and the continuation, even after a recoverable 5xx. If `setModel()` has already started, Pi waits for its `model_select` handlers. Escape still prevents continuation, but the selected model can stay changed. Recovery can optionally restore the user's pre-fallback pick via `fallback_restore: "auto_next_turn"`; after several fallbacks in a row that is the model you originally chose.
- Errors are classified by HTTP status (4xx recoverable set: 429/402/408/425; 5xx all) and `errorMessage` regex (mirrors pi-ai's `isRetryableAssistantError`). 401/403/404/422 are *not* recoverable — switching would only burn candidates.
- **A silent stream is a stall, not a cancel.** A provider that emits nothing for `auto_fallback_stall_timeout_ms` (default 3 min) is aborted by pi-free and treated as a recoverable provider failure, so the turn continues on the next model. A genuine cancel (Escape) still stands down. `0` disables the watchdog.
- All classifications run without reading response bodies (AGENTS.md wire-signature convention).

## Provider Catalog

| Category | Providers |
| --- | --- |
| Free/free-tier | Kilo, Cline, LLM7, AMD Token Lab, Xkiro, TokenRouter, Agnes AI, and eligible models from other catalogs |
| Freemium | AnyAPI, Requesty, OrcaRouter, TrustedRouter |
| Paid/trial | ZenMux, DeepInfra trial, Novita, Routeway, OpenGateway, B.AI, StepFun, GMI Cloud, Venice AI, Infron AI, InferX, Merge, Command Code, FastRouter, SambaNova, Ollama Cloud (SambaNova and Ollama Cloud have no free tier), and paid catalog entries from other providers |
| Native lifecycle | Kilo, Cline, LLM7, Ollama Cloud, AnyAPI, SambaNova, TokenRouter, ZenMux, DeepInfra, Novita, Routeway, OpenGateway, B.AI, FastRouter, Requesty, StepFun, GMI Cloud, Agnes AI, Venice AI, Infron AI, Merge, Command Code, OrcaRouter, Xkiro, InferX, AMD Token Lab, TrustedRouter |
| Built-in | OpenCode free (`opencode-free`) — captured from Pi's built-in OpenCode catalog and refreshed in place after session start from the public Zen endpoint, so new models appear without waiting for a Pi release. OpenRouter and OpenCode Go are Pi's own providers and are not wrapped; OpenRouter gets a filter-only free view of Pi's catalog (`/toggle-openrouter`) |

Provider availability, authentication, and exact API-key names are maintained in [docs/providers.md](docs/providers.md). pi-free does not publish model counts as guarantees because provider catalogs change — but a dated **free-model snapshot** (per-provider model lists + usage conditions) is maintained in [docs/free_models.md](docs/free_models.md).

### Live catalog audit

Point-in-time verification of free/paid classification against every provider's real `/models` endpoint — methodology, counts, and per-audit notes live in [docs/catalog-audit.md](docs/catalog-audit.md), per-model lists in [docs/free_models.md](docs/free_models.md). Counts drift as providers change their catalogs — treat audits as verified snapshots, not promises.

### Catalog and credential storage

Native providers use Pi's `~/.pi/agent/models-store.json` and `~/.pi/agent/auth.json`. Ollama Cloud retains `~/.pi/provider-cache.json` only for capability reuse and its compatibility refresh command. `/free-startup` also reports per-provider fetch attempts and post-start session work.

### Startup packaging

Pi and npm load the compiled `dist/` entry. The compiled import-inclusive benchmark improved from roughly **1.14s to 0.43s p50** (total from **1.18s to 0.47s p50**) after reducing the measured import graph from **904 to 226 modules**. These are controlled extension benchmarks, not a full Pi-host A/B result; host startup also includes Pi and its peer dependencies.

## Docs

| Topic | Link |
| --- | --- |
| Provider catalog & auth | [docs/providers.md](docs/providers.md) |
| Slash commands | [docs/commands.md](docs/commands.md) |
| Configuration & logging | [docs/configuration.md](docs/configuration.md) |
| Features deep dive | [docs/features.md](docs/features.md) |
| Compiled packaging | [docs/build-strategy.md](docs/build-strategy.md) |
| Adding new providers | [CONTRIBUTING.md](CONTRIBUTING.md) |

## License

MIT — See [LICENSE](LICENSE)

**Questions?** [Open an issue](https://github.com/apmantza/pi-free/issues)
