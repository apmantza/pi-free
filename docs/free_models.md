# Free Models Catalog

> **Audit date: 2026-12-25 (2.11.0).** Regenerated from the [2.11.0 live audit](catalog-audit.md#2026-12-25--2110-live-audit), run against master `3995867` through real Pi 1.10.0. Counts are chat models after pi-free's own filters ("free / published"). Each section says how it was verified: **live turn OK** (a tool-calling turn succeeded on 2026-12-25), **not verified** (the catalog was read but no turn could complete, with the reason), **catalog only** (no key was available; the count comes from the public catalog through pi-free's real fetchers), or **carried over** (not read on 2026-12-25; the section keeps an earlier audit's data and date). Provider catalogs change constantly: treat this as a dated snapshot, not a guarantee. Earlier dated audits are kept in [catalog-audit.md](catalog-audit.md).

> **Carried over for 2.12.0** (2026-12-31) and **2.12.1** (2027-01-01): not read again, see the [note](catalog-audit.md#2027-01-01--2121-carry-over).

> **Visibility:** these lists describe what each provider *offers*, not what `/model` shows. A provider stays hidden until you add its key or log in. See [Model visibility](providers.md#model-visibility).

**Totals:** 91 free-classified models across 12 pi-free providers on 2026-12-25: 4 providers with a live tool turn (OpenCode Free, Cline, Requesty, Infron), 3 not verified (Kilo, Xkiro, ZenMux) and 5 catalog only. Four more providers are carried over from November with 16 free models: AMD Token Lab, Agnes AI, OrcaRouter and TokenRouter. Pi's own OpenRouter (11) and OpenCode Go (3) are listed separately. The other registered providers expose no free model or could not be read ([Zero-free providers](#zero-free-providers), [Not covered here](#not-covered-here)).

---

## Cross-cutting conditions

These apply to many entries below regardless of provider:

- **`:free` id suffix** — used by OpenRouter, Infron, FastRouter, Kilo, Routeway, OpenGateway and Command Code. It is only a name: every gateway sets its own limits, listed per provider in [providers.md](providers.md) (read 2026-12-31). Two examples: OpenRouter allows **20 requests/minute** and **50 requests/day**, or **1,000/day** after a $10 top-up. Infron needs **at least $5 in the team account** and allows **1,000 requests per team per day** across all free models, reset 00:00 UTC. Free-tier prompts and outputs are frequently **logged** by the upstream provider.
- **Balance gates** — a $0-listed model is not usable for free if the gateway requires a positive account balance (see GMI and Venice).
- **Promotion windows** — promotional free models expire; GMI's promotional rows disappear from its catalog when a promotion ends.
- **Tool calling** — pi-free lists only chat models, and drops models the catalog marks as unable to call tools, because an agent turn needs them.

---

## Pi's own providers

pi-free does not wrap these; they are listed so the free picture is complete.

### OpenRouter (`openrouter`, Pi built-in) — 11 free of 412 · live turn OK

pi-free's `/toggle-openrouter` free view hides OpenRouter's paid chat models. Free = zero prompt and completion price **and** a `:free` id or "free" in the name; the `$0` routers (`openrouter/auto`, `openrouter/fusion`, …) bill the routed model and stay hidden. Live turn OK on `nvidia/nemotron-3.5-lightning:free`.

<details><summary>Full list (11)</summary>

```text
google/gemma-4-26b-a4b-it:free
google/gemma-4-31b-it:free
liquid/lfm-3-1.7b:free
meta/muse-ember-1.1:free
nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free
nvidia/nemotron-3-ultra-550b-a55b:free
nvidia/nemotron-3.5-lightning:free
nvidia/nemotron-3.5-super-vl:free
openrouter/free
recursive/flint-v1.1:free
~recursive/flint-latest:free
```

</details>

### OpenCode Go (`opencode-go`, Pi built-in) — 3 free of 31 shown · not verified

Served entirely by Pi with its own catalog and credentials; pi-free does not filter it. Its models named free or contributor and listed at $0 are `beam-contributor`, `iceman-contributor-free` and `subq-savant-1.4-free`. A fourth, `muse-ember-1.1-free`, answered `410` (deprecated); no other model was tried.

---

## OpenCode Free (`opencode-free`) — 9 / 93 · live turn OK

pi-free's own provider for OpenCode's anonymous free tier (Bun relay, minimal environment frame). Live turn OK on `big-pickle`, on a clean install with the 2.11.0 address fix ([#815](https://github.com/apmantza/pi-free/issues/815)); 2.10.0 and earlier can answer `429 FreeUsageLimitError` there. Prices come from OpenCode's own feed.

<details><summary>Full list (9)</summary>

```text
big-pickle
deepseek-v4.1-flash-free
flint-v1.1-free
hy4-flash-free
iceman-free
mimo-v2.6-flash-free
muse-ember-1.1-free
nemotron-3.5-lightning-free
nemotron-3.5-super-vl-free
```

</details>

Upstream quotas and availability limits apply.

---

## Entirely-free providers

### AMD Token Lab (`amd-tokenlab`) — 7 / 7 · carried over from 2026-11-15

**Not audited on 2026-12-25:** the service was down. Everything below is from 2026-11-14 and 2026-11-15.

Key from the AMD AI Developer Program (https://notebooks.amd.com/tokenlab). All models share one per-user budget (observed 2026-11-14: $10, resetting monthly) and 20 requests per minute; the status bar shows the remaining budget. Live turn OK on `DeepSeek-V4-Flash`; `DeepSeek-V4.1-Flash` was at capacity on 2026-11-15.

| Model | Context | Conditions |
| --- | --- | --- |
| `DeepSeek-V4.1-Flash` | 1M | Text + image; reasoning via `reasoning_effort` |
| `DeepSeek-V4-Flash` | 1M | Text; reasoning via `reasoning_effort` |
| `Qwen3.8-27B` | 262K | Text + image |
| `Gemma-4-31B-IT` | 262K | Text + image |
| `MiniCPM-V-4.7-35B-A3B` | 262K | Text + image |
| `MiniCPM-V-4.7-1B` | 262K | Text + image |
| `MiniCPM5-2B` | 131K | Text |

## Free tiers inside mixed catalogs

### Xkiro (`xkiro`) — 36 / 135 · not verified

Key required. Free = zero published price; only models whose catalog declares tool calling are listed, and each model sends only the reasoning efforts it declares. **Not verified:** the audit key was disabled (401).

<details><summary>Full list (36)</summary>

```text
cohere/command-a
cohere/command-a-plus
cohere/command-a-reasoning
cohere/command-r-08-2024
cohere/command-r-plus-08-2024
cohere/command-r7b-12-2024
cohere/north-mini-code
cohere/tiny-aya-earth
cohere/tiny-aya-fire
cohere/tiny-aya-global
cohere/tiny-aya-water
qwen/qwen-plus-2025-07-28:free
qwen/qwen3-coder-plus:free
qwen/qwen3-max:free
qwen/qwen3-omni-flash:free
qwen/qwen3-vl-plus:free
qwen/qwen3.5-397b-a17b:free
qwen/qwen3.5-flash:free
qwen/qwen3.5-omni-flash:free
qwen/qwen3.5-omni-plus:free
qwen/qwen3.5-plus:free
qwen/qwen3.6-27b:free
qwen/qwen3.6-35b-a3b:free
qwen/qwen3.6-max-preview:free
qwen/qwen3.6-plus:free
qwen/qwen3.7-flash:free
qwen/qwen3.7-max:free
qwen/qwen3.7-plus:free
qwen/qwen3.8-max-preview:free
qwen/qwen3.8-max:free
qwen/qwen3.8-omni-flash:free
recursive/flint-v1.1:free
reflection/beam-contributor:free
sensenova/sensenova-6.8-flash-lite
stealth/glyph-cluster:free
stealth/iceman:free
```

</details>

### Cline (`cline`) — 1 / 361 · live turn OK

Login or key required (`/login cline` or `CLINE_API_KEY`); the catalog itself is public. Free is exactly Cline's own list of free models. The `:free` rows in its catalog are not on that list, and the five tried on 2026-12-25 answered 404 "model not supported" ([#816](https://github.com/apmantza/pi-free/issues/816)). Free models draw from a **free quota**; once it is exhausted you must switch to a paid plan or usage billing. Live turn OK on the model below.

```text
cline-free/nemotron-3.5-super-vl
```

### Kilo Gateway (`kilo`) — 14 / 448 · not verified

Login or key required. The gateway publishes an authoritative `isFree` flag, which pi-free trusts directly. **Not verified:** the audit login had expired (401).

<details><summary>Full list (14)</summary>

```text
kilo-auto/free
liquid/lfm-3-1.7b:free
nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free
nvidia/nemotron-3-ultra-550b-a55b:free
nvidia/nemotron-3.5-lightning:free
nvidia/nemotron-3.5-super-vl:free
openrouter/free
particle-ai/particle-1:free
prime-intellect/intellect-4:free
recursive/flint-v1.1:free
reflection/beam-contributor
stealth/glyph-cluster
upstage/solar-mini-4-5-free
~recursive/flint-latest:free
```

</details>

### Requesty (`requesty`) — 4 / 738 · live turn OK

Inline pricing; zero-priced chat models below. Retired and tool-less models are not listed. Live turn OK on `nvidia/nemotron-3.5-lightning-30b-a3b`.

<details><summary>Full list (4)</summary>

```text
google/gemma-4-31b-it
nvidia/nemotron-3-nano-omni-30b-a3b-reasoning
nvidia/nemotron-3-ultra-550b-a55b
nvidia/nemotron-3.5-lightning-30b-a3b
```

</details>

### Infron AI (`infron`) — 2 / 261 · live turn OK

Needs at least $5 in the team account; the team shares 1,000 free requests per day, reset 00:00 UTC. Free-endpoint prompts and outputs may be logged upstream. Live turn OK on `qwen/qwen4-35b-a3b-uncensored:free`. Models Infron serves only over the Responses API are not listed.

```text
qwen/qwen4-35b-a3b-uncensored:free
z-ai/glm-5.3-flash-abliterated:free
```

### Routeway (`routeway`) — 6 / 114 · catalog only

No key was available for the audit; ids are from the public catalog through pi-free's fetcher (2026-12-25). Tool-less models are not listed.

<details><summary>Full list (6)</summary>

```text
gemma-4-26b-a4b-it-chimerax:free
gemma-4-26b-a4b-it-darksoul:free
gemma-4-26b-a4b-it-luminous:free
gemma-4-26b-a4b-it-meromero:free
gemma-4-26b-a4b-it-moonlight:free
gemma-4-26b-a4b-it-musica:free
```

</details>

### FastRouter (`fastrouter`) — 6 / 197 · catalog only

Key required (`FASTROUTER_API_KEY`); no key was available for the audit. Free follows FastRouter's own `free_slug_enabled` flag; the billed `fastrouter/auto` router is not free. An organization gets 10 requests per day for each free model and needs more than $1 of paid credit (read 2026-12-31).

<details><summary>Full list (6)</summary>

```text
google/gemma4-26b:free
nvidia/nemotron-3-nano-30b:free
nvidia/nemotron-3-super:free
openai/gpt-oss-120b:free
openai/gpt-oss-20b:free
sarvam/sarvam-105b:free
```

</details>

### OrcaRouter (`orcarouter`) — 6 / 176 · carried over from 2026-11-15

Key required. Only chat-completion models are listed (image generators priced per request are excluded). **Not verified:** the audit account's key had been reset (401) on both 2026-11-15 and 2026-12-25. The counts are from 2026-11-15; the free ids were not recorded.

### ZenMux (`zenmux`) — 6 / 184 · not verified

⚠️ Free models are best-effort: they may be unavailable during peak usage and are rate-limited. **Not verified:** the audit key has no permission for these models (403).

**Direct check on 2026-12-31:** with a new key, a chat with `z-ai/glm-4.7-flash-free` answered, so the 403 was specific to the old key. The raw catalog had 230 rows, 5 of them chat models at $0. This was not run through pi-free.

<details><summary>Full list (6)</summary>

```text
dots-studio/dots3-note-prev
inclusionai/lingsante-3.1-air-vl
meta/muse-ember-1.1
sapiens-ai/agnes-2.5-flash
z-ai/glm-4.6v-flash-free
z-ai/glm-4.7-flash-free
```

</details>

### Agnes AI (`agnes`) — 2 / 4 · carried over from 2026-11-15

Key required; no key was available, and on 2026-12-25 the catalog answered 401 without one. Admission and free status come from Agnes's documented text-model list (llms.txt and the pricing page, 2026-11-15); the flash models are free on promotional terms with no published end date, the pro models are paid.

**Live check on 2026-12-31:** with a new key, `agnes-2.5-flash` and `agnes-3.0-flash` each completed a tool turn through Pi with pi-free, which lists 2 free of 4 models (the raw catalog has 15 rows). Agnes documents `agnes-3.1-flash` as free for eligible default users, but it is not in that key's catalog and a direct call answered 404 "not available for your current group".

| Model | Conditions |
| --- | --- |
| `agnes-2.5-flash` | Free per Agnes pricing docs |
| `agnes-3.0-flash` | Free per Agnes pricing docs |

### Command Code (`commandcode`) — 4 / 119 · catalog only

Key required; no key was available for the audit, so whether `:free` turns are unbilled is unverified. The catalog lists no prices; free is exactly the ids ending in `:free`.

<details><summary>Full list (4)</summary>

```text
recursive/flint-v1.1:free
reflection/beam-contributor:free
stealth/crux-alpha:free
stealth/glyph-cluster:free
```

</details>

### OpenGateway (`opengateway`) — 1 / 23 · catalog only

Key required; no key was available for the audit. OpenGateway now operates as Twigpine: `api.twigpine.com/v1` serves the same catalog as the host pi-free uses, so the endpoint is unchanged. Promotional entries change over time.

```text
nvidia/nemotron-3.5-super-vl:free
```

### TrustedRouter (`trustedrouter`) — 2 / 746 · catalog only

Key required (`TRUSTEDROUTER_API_KEY`); no key was available for the audit, so counts come from the public `GET /v1/models` catalog through pi-free's real fetcher. Both models below are published at $0; `/toggle-trustedrouter` reveals the full paid catalog. `stealth/eliza-quark` does not support tools (read 2026-12-31), so an agent turn cannot use it.

```text
stealth/eliza-quark
trustedrouter/free
```

### TokenRouter (`tokenrouter`) — 1 / 121 · carried over from 2026-11-15

The catalog exposes no pricing; classification is name-based. **Not verified:** the audit login had expired (401) on 2026-12-25. The counts are from 2026-11-15; the free id was not recorded.

## Zero-free providers

These registered providers exposed **no usable free chat model** on 2026-12-25, unless a row names another date:

| Provider | Free / published | Why nothing is free |
| --- | --- | --- |
| GMI Cloud | 0 / 71 | No free row; promotional rows (`is_free`) appear only while a promotion runs |
| Merge Gateway | 0 / 252 | The one $0 route seen on 2026-11-15 is gone; for the Free plan see the note below |
| Venice AI | 0 / 146 | All models priced; inference requires a positive account balance |
| B.AI | 0 / 77 | All models priced; only a `:free` id would count |
| Ollama Cloud | 0 / 28 | No free tier (pay-as-you-go) |
| InferX | 0 / 13 (2026-11-15) | Paid, free access unconfirmed (note below); the audit key was refused on 2026-12-25 (401) |
| DeepInfra | 0 / 94 (catalog only) | Chat models are priced; a card or prepayment is needed |
| Novita | 0 / 40 (catalog only) | Chat models are priced; rows without a published price (including the `nvrouter/*` routers) are not free |
| SambaNova | 0 / 4 (catalog only) | All models carry per-token prices; no free tier |
| StepFun | not counted (keyed) | Step Plan is a paid subscription |

**Notes of 2026-12-31**, from the providers' own pages unless they say otherwise:

- **InferX** — paid, free access unconfirmed. The site shows four models at $0 (DeepSeek V4 Flash Preview, Qwen3.6 35B A3B, Qwen3.6 27B, gemma-4-31B-it-fp8); a new key saw no models on 2026-12-31. Should those four appear, pi-free would list them as paid too, because the catalog carries no prices.
- **Merge Gateway** — has a Free plan: 15 requests per UTC day and organization, on the models Merge lists for it, paid from a signup credit whose size the docs do not state. The catalog prices those models, so pi-free lists them as paid.
- **DeepInfra** — no official page offers trial credit now; a card or prepayment is needed.
- **Novita** — new users get a voucher whose size is not published; no chat model is free.
- **StepFun** — new free trials are closed.

## Not covered here

- **AnyAPI** — keyed catalog, no key available for the audit; live state unknown.

---

*Maintained per [AGENTS.md convention 18](../agents.md): re-audit before each release and whenever a provider is added or changed.*
