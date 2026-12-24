# Configuration & Logging

## Config file

pi-free reads `~/.pi/free.json` and creates it on first run. For values supported by both mechanisms, environment variables take precedence over the file.

### API keys

These are the pi-free config keys and their environment variables:

| Config key | Environment variable |
| --- | --- |
| `kilo_api_key` | `KILO_API_KEY` |
| `cline_api_key` | `CLINE_API_KEY` |
| `ollama_api_key` | `OLLAMA_API_KEY` |
| `zenmux_api_key` | `ZENMUX_API_KEY` |
| `llm7_api_key` | `LLM7_API_KEY` |
| `deepinfra_api_key` | `DEEPINFRA_TOKEN` |
| `sambanova_api_key` | `SAMBANOVA_API_KEY` |
| `novita_api_key` | `NOVITA_API_KEY` |
| `routeway_api_key` | `ROUTEWAY_API_KEY` |
| `opengateway_api_key` | `OPENGATEWAY_API_KEY` |
| `fastrouter_api_key` | `FASTROUTER_API_KEY` |
| `tokenrouter_api_key` | `TOKENROUTER_API_KEY` |
| `anyapi_api_key` | `ANYAPI_API_KEY` |
| `bai_api_key` | `BAI_API_KEY` |
| `stepfun_api_key` | `STEPFUN_API_KEY` |
| `requesty_api_key` | `REQUESTY_API_KEY` |
| `gmi_api_key` | `GMI_API_KEY` |
| `agnes_api_key` | `AGNES_API_KEY` |
| `venice_api_key` | `VENICE_API_KEY` |
| `infron_api_key` | `INFRON_API_KEY` |
| `merge_api_key` | `MERGE_API_KEY` |
| `commandcode_api_key` | `COMMAND_CODE_API_KEY` |
| `inferx_api_key` | `INFERX_API_KEY` |
| `amd_tokenlab_api_key` | `AMD_TOKENLAB_API_KEY` |
| `trustedrouter_api_key` | `TRUSTEDROUTER_API_KEY` |

```bash
export FASTROUTER_API_KEY="..."
export DEEPINFRA_TOKEN="..."
```

Example file:

```json
{
  "kilo_api_key": "...",
  "cline_api_key": "...",
  "ollama_api_key": "...",
  "anyapi_api_key": "...",
  "stepfun_api_key": "..."
  "venice_api_key": "...",
  "infron_api_key": "...",
  "merge_api_key": "...",
  "commandcode_api_key": "..."
}
```

Pi's built-in OpenRouter and OpenCode providers use Pi's auth handling; their environment variables are `OPENROUTER_API_KEY` and `OPENCODE_API_KEY`. pi-free has no API-key fields for either. OpenRouter's free view follows the same view rules as every pi-free provider (below): `/toggle-openrouter` records `"model_view_overrides": {"openrouter": ...}`, and a 2.8.x `openrouter_show_paid: true` or `OPENROUTER_SHOW_PAID=true` still means "all". Older `opencode_go_show_paid` entries are ignored and can be deleted. The same holds for `qoder_*` keys and a `qoder` entry in `model_view_overrides` left from before Qoder's removal ([#689](https://github.com/apmantza/pi-free/issues/689)).

NVIDIA, Together, Mistral, Groq, Cerebras, xAI, and Hugging Face are Pi-built-in providers rather than pi-free registrations. Use Pi's documented environment variables for them; pi-free does not maintain their catalogs or config keys.

### Boolean flags

```json
{
  "free_only": true,
  "model_view_overrides": { "kilo": "all" },
  "stepfun_show_paid": true
}
```

`free_only` controls the global filter. An explicit per-provider choice wins over the global default, otherwise the provider follows it; `/toggle-free` flips the global flag and clears all per-provider choices so the new default applies uniformly. Only `/toggle-free` writes `free_only`: `PI_FREE_ONLY` overrides it for the run without changing the file, and a `/toggle-free` during such a run switches that session and saves the new value, which takes effect in later runs without the variable. Explicit choices live in `model_view_overrides` (written by `/toggle-<provider>`, never by hand) — a legacy `<provider>_show_paid: true` still counts as an explicit "show all" for upgrades, but `false` values are template defaults and no longer meaningful on their own. StepFun defaults to showing its paid catalog because the Step Plan catalog has no free models; hide it with `/toggle-stepfun`, `"model_view_overrides": {"stepfun": "free"}`, or `STEPFUN_SHOW_PAID=false`. Environment flags use the uppercase form, for example `PI_FREE_ONLY` and `KILO_SHOW_PAID`. The legacy `kilo_free_only` setting is also supported as `PI_FREE_KILO_FREE_ONLY`.

### Hidden models

Hide specific models per provider:

```json
{
  "hidden_models": [
    "ollama-cloud/kimi-k2.6",
    "deepinfra/meta-llama/Llama-3.3-70B-Instruct"
  ]
}
```

Use `provider/model-id` for provider-scoped hiding. A bare `model-id` is retained as a legacy global form.

## Model stores and caches

Migrated native providers restore and persist catalogs through Pi's model lifecycle:

- `~/.pi/agent/models-store.json` — Pi-owned native provider catalogs.
- `~/.pi/agent/auth.json` — Pi-owned native credentials, including Kilo and Cline OAuth/API-key credentials.

Native providers use Pi's model store; one compatibility cache remains:

- `~/.pi/provider-cache.json` — retained by native Ollama Cloud only for `/api/show` capability reuse and `/ollama-cloud-refresh` compatibility.

Ollama Cloud is native but intentionally retains `~/.pi/provider-cache.json` for `/api/show` capability reuse and `/ollama-cloud-refresh`. This does not replace its Pi native model store.

Native providers restore the store first and Pi controls online refresh throttling. A native provider's refresh retains the previous catalog when a fetch is empty or fails. Legacy startup fetches are bounded by the 8-second default `PI_FREE_STARTUP_FETCH_TIMEOUT_MS` deadline and fall back to stale cache where available.

## Logging

### Extension log

- **Windows:** `%USERPROFILE%\.pi\free.log`
- **Linux/macOS:** `~/.pi/free.log`

Provider startup messages and configuration errors are written here.

### Coding Index debug diagnostics

Coding Index match diagnostics (attempt/match/miss per model) are written to the shared extension log under the `benchmark-lookup` namespace:

- **Windows:** `%USERPROFILE%\.pi\free.log`
- **Linux/macOS:** `~/.pi/free.log`

Diagnostics are opt-in (one line per model per match attempt, so off by default for startup speed):

```bash
export PI_FREE_BENCHMARK_DEBUG=1
```

### Log verbosity and paths

```bash
LOG_LEVEL=debug
PI_FREE_LOG_LEVEL=debug
PI_FREE_LOG_PATH=custom-free.log
PI_FREE_LOG_MAX_BYTES=10485760
PI_FREE_FILE_LOG=false
PI_FREE_PROVIDER_CACHE=/tmp/provider-cache.json
PI_FREE_TELEMETRY_FILE=/tmp/free-telemetry.json
```

`LOG_LEVEL` controls **console** mirroring only and is unset by default: pi-free writes nothing to the terminal unless you opt in (`LOG_LEVEL=error|warn|info|debug`, or `off` to force silence). All log lines still go to the file log at `PI_FREE_LOG_LEVEL` (debug by default), so a transient provider failure such as “Failed to fetch models” is recorded in `free.log` without leaking into the Pi TUI.

The telemetry file defaults to `~/.pi/free-telemetry.json`. `free.log` rotates asynchronously at the configured size (10 MiB by default) and keeps three backups (`free.log.1` through `.3`). Rotation and the initial log-file check are lazy and do not block extension startup. `PI_FREE_LOG_PATH` accepts a filename within `~/.pi`; it does not accept an arbitrary directory path.

### Quiet catalog refresh

Pi fires `session_start` on every interactive start, `/new`, `/reload`, and for every child agent a fan-out tool spawns. pi-free's session-start refresh nudge therefore gates its own network round (adapted from Coral-Bricks' quiet startup sync): a catalog round that succeeded less than 1 hour ago stands down, a failed round backs off for up to 5 minutes, and a lock file ensures only one pi process fetches at a time — other processes serve the restored store. Pi-initiated refreshes (`/model`, after `/login`) are never gated. Set `PI_FREE_SYNC_TTL_MS=0` to always fetch.

```bash
PI_FREE_SYNC_TTL_MS=3600000
PI_FREE_SYNC_STATE=custom-state.json
```

Round outcome timestamps (never credentials) live in `~/.pi/free-refresh-sync.json`; the single-flight lock is `free-refresh-sync.lock` beside it. Any error reading or writing these files fails open — the nudge fetches, exactly as before the gate existed.

### OpenCode Bun relay

```bash
PI_FREE_OPENCODE_BUN=/full/path/to/bun
PI_FREE_OPENCODE_RELAY=0
```

`PI_FREE_OPENCODE_BUN` sets the Bun executable when automatic lookup cannot find it. `PI_FREE_OPENCODE_RELAY=0` turns the relay off, which makes `opencode-free` requests get `429 FreeUsageLimitError`. See [the Bun requirement](providers.md#opencode-and-opencode-go).

The telemetry file carries a second, additive section: `diagnostics.piAi`, one record per session, holding what the install resolved — the bare-specifier pi-ai copy (`fastPathRoot`/`fastPathVersion`), its per-entry export coverage, the entry-aware resolution per allow-listed entry, whether `dist/vendor` is present, and the session's fast-path failures with how each recovered. It is written at `session_start` and refreshed by `/pi-free-health`, flushed immediately (Pi calls `process.exit(0)` right after startup, so a debounced write would be lost). Files written before this section existed simply lack the key; their model data still parses. `/clear-free-telemetry` removes it with everything else.

## File locations

| File | Purpose |
| --- | --- |
| `~/.pi/free.json` | pi-free config, flags, and extension-provider keys |
| `~/.pi/free.log` and `.1`–`.3` | Rotating extension log (includes opt-in `benchmark-lookup` diagnostics) |
| `~/.pi/free-telemetry.json` | Local model performance telemetry, plus one pi-ai resolution diagnostics record per session |
| `~/.pi/free-refresh-sync.json` (+ `.lock`) | Quiet-refresh gate: last catalog round outcome + single-flight lock |
| `~/.pi/provider-cache.json` | Legacy cache and Ollama compatibility data |
| `~/.pi/agent/models-store.json` | Pi native provider catalogs |
| `~/.pi/agent/auth.json` | Pi native credentials |
