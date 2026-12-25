# Commands

All slash commands provided by pi-free.

---

## Global Commands

| Command | Description |
| --- | --- |
| `/toggle-free` | Toggle global free-only mode for all providers. |
| `/free-providers` | Show the current free/paid model view for registered providers. |
| `/pi-free-health` | Show a credential-free health report, startup/session issues, registered-provider count, the diagnostic log path, and pi-ai resolution (which copy the bare specifier resolves vs. which one serves the entries). |
| `/free-startup` | Show the latest startup timing summary, including provider timings, cache/network activity, session-start handlers, and detached work. |
| `/free-usage` | Show requests and input, cached and output tokens per provider: this session, the last 24 hours and the last 30 days. Free models are listed one by one, everything else as one `(not free)` line per provider. |
| `/free-telemetry` | Show optional real-world performance data for free models, plus the pi-ai resolution block (same formatter as `/pi-free-health`). |
| `/clear-free-telemetry` | Clear stored telemetry data. |

## Auto-Fallback

| Command | Description |
| --- | --- |
| `/toggle-auto-fallback` | Toggle automatic fallback to another free model when the current one errors. |
| `/free-fallback-history` | Show auto-fallback switch history for the current session. |
| `/reset-fallback-blacklist` | Clear the auto-fallback in-memory blacklist (unban every model). |

## Infron Rate-Limit Continuation

| Command | Description |
| --- | --- |
| `/free-infron-retry` | Show credential-free Infron cooldown lifecycle diagnostics: current phase and bounded per-reason counters. |

The command never prints error text, payloads, headers or credentials. See [the rate-limit continuation section](../README.md#infron-rate-limit-continuation).

## Per-Provider Toggles

Run `/toggle-{provider}` to switch between a provider's free/basic view and its full catalog. The preference is saved in `~/.pi/free.json`. If it cannot be saved, the command says so and the view stays as it was; the same holds for `/hide-provider`, `/show-provider` and `/toggle-auto-fallback`.

To remove a provider from the model picker entirely, run `/hide-provider <provider-id>`; `/show-provider <provider-id>` restores it. Hiding writes a `provider-id/*` wildcard into `hidden_models`, so it composes with per-model hiding and takes effect immediately (the current free/all view is re-applied).

| Command | Provider | Surface |
| --- | --- | --- |
| `/toggle-kilo` | Kilo | Native |
| `/toggle-cline` | Cline | Native |
| `/toggle-ollama-cloud` | Ollama Cloud | Native |
| `/toggle-llm7` | LLM7 | Native |
| `/toggle-zenmux` | ZenMux | Native |
| `/toggle-deepinfra` | DeepInfra | Native |
| `/toggle-sambanova` | SambaNova | Native |
| `/toggle-novita` | Novita AI | Native |
| `/toggle-routeway` | Routeway AI | Native |
| `/toggle-opengateway` | OpenGateway | Native |
| `/toggle-tokenrouter` | TokenRouter | Native |
| `/toggle-anyapi` | AnyAPI | Native |
| `/toggle-bai` | B.AI | Native |
| `/toggle-orcarouter` | OrcaRouter | Native |
| `/toggle-xkiro` | Xkiro | Native |
| `/toggle-inferx` | InferX | Native |
| `/toggle-amd-tokenlab` | AMD Token Lab | Native |
| `/toggle-trustedrouter` | TrustedRouter | Native |
| `/toggle-stepfun` | StepFun | Native |
| `/toggle-opencode-free` | OpenCode Zen free wrapper | Pi built-in catalog + detached Zen refresh |
| `/toggle-openrouter` | Pi's built-in OpenRouter | Filter-only free view of Pi's own catalog |
| `/toggle-fastrouter` | FastRouter | Native |
| `/toggle-gmi` | GMI Cloud | Native |
| `/toggle-agnes` | Agnes AI | Native |
| `/toggle-requesty` | Requesty | Native |
| `/toggle-venice` | Venice AI | Native |
| `/toggle-infron` | Infron AI | Native |
| `/toggle-merge` | Merge Gateway | Native |
| `/toggle-commandcode` | CommandCode | Native |

Native providers retain their complete catalog and let Pi apply the current filter. All pi-free providers now use the native provider lifecycle; Pi built-in providers retain Pi-owned catalogs. `/toggle-openrouter` filters Pi's own OpenRouter catalog to its free models (zero prompt and completion price, published as free: `:free` ids and the `openrouter/free` router) and changes nothing else; its "all" view is Pi's provider untouched. Pi's OpenCode Go provider has no pi-free toggle.

## Authentication Commands

| Command | Description |
| --- | --- |
| `/login kilo` | Start Kilo OAuth. Kilo also accepts `KILO_API_KEY`. |
| `/login cline` | Start Cline OAuth. Cline's models appear only after login or with `CLINE_API_KEY`. |
| `/logout kilo` | Clear Kilo credentials managed by Pi. |
| `/logout cline` | Clear Cline credentials managed by Pi. |

See [providers.md](providers.md) for all API-key names.

## Ollama Cloud Refresh

| Command | Description |
| --- | --- |
| `/ollama-cloud-refresh` | Re-fetch Ollama Cloud's catalog and update the provider live. Requires `OLLAMA_API_KEY`. |
| `/ollama-cloud-usage` | Show Ollama Cloud session and weekly usage limits. |

Ollama Cloud is a native provider, but this compatibility command and `/api/show` capability reuse continue to use `~/.pi/provider-cache.json`.

## Probe Commands

Probes test model availability. Automatic checks use a 24-hour probe cache; running a probe command explicitly forces a fresh check. Broken models are hidden in `~/.pi/free.json` with provider-scoped IDs.

| Command | Provider | What it does |
| --- | --- | --- |
| `/probe-ollama` | Ollama Cloud | Test for 403 access-denied models and auto-hide them. |
| `/probe-routeway` | Routeway | Test for 404 errors and auto-hide broken models. |
| `/probe-deepinfra` | DeepInfra | Test for 404 errors and auto-hide broken models. |
| `/probe-sambanova` | SambaNova | Test for 404 errors and auto-hide broken models. |
| `/probe-novita` | Novita AI | Test for 404 errors and auto-hide broken models. |

Each command ends with a count of accessible, hidden and inconclusive models. It says all models are accessible only when no probe was inconclusive, and it says so when newly hidden models could not be saved.

Probes never treat a transient network failure or a 5xx response as proof that a model is broken: the model stays visible and the next check probes it again. Probes skip hidden models and never unhide one; to restore one hidden earlier, remove its entry from `hidden_models`.
