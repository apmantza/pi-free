# Catalog audit

Point-in-time verification of pi-free's free/paid classification against every registered provider's real `/models` endpoint. Maintained per [AGENTS.md convention 18](../agents.md): re-audit before each release and whenever a provider is added or changed. Per-model lists with usage conditions live in [free_models.md](free_models.md); this document holds the methodology and the counts table.

## Methodology

Each provider's live `/models` endpoint is fetched (stored credential from `~/.pi/agent/auth.json` where available; anonymous where the catalog is public) and every entry is classified with pi-free's own detection semantics:

- **Route A (cost-based)** — explicit pricing fields; zero price means free.
- **Route B (name-based)** — `:free` suffixes and free-named models where pricing is absent.
- **Promotional stamps** — time-boxed free windows recorded with revisit notes.
- **Authoritative stamps** — `_freeKnown`/`_isFree` overrides where the endpoint cannot tell (documented per case).

Counts drift as providers change their catalogs — treat every audit below as a verified snapshot, never a guarantee. Providers whose credentials are unavailable are listed as "not audited" rather than guessed. Never print or commit API keys during an audit.

## 2027-01-01 — 2.12.1 carry-over

A patch release one day after 2.12.0, without a new audit. The 2.11.0 snapshot below stays in force: no change touches how pi-free tells free from paid. The audit was not repeated.

## 2026-12-31 — 2.12.0 carry-over

The maintainer chose not to audit again for 2.12.0, six days after the last audit. The 2.11.0 snapshot below stays in force: how pi-free tells free from paid did not change, and only LLM7 left the list. No fresh full audit is claimed.

## 2026-12-25 — 2.11.0 live audit

Run by the maintainer's orchestrator on 2026-12-25 against master `3995867` through real Pi 1.10.0, in a clean home: each provider's catalog was loaded by pi-free's own refresh with the stored credential where one exists, counted in the free and full views, and one tool-calling turn was attempted on a free model. "Free / published" counts chat models after pi-free's own filters. A live turn is a dated observation, not a guarantee. Per-model lists are in [free_models.md](free_models.md).

| Provider | Free / published | Live tool-call turn |
| --- | --- | --- |
| openrouter (Pi built-in, pi-free free view) | 11 / 412 | OK, `nvidia/nemotron-3.5-lightning:free` |
| opencode-go (Pi's own provider, not wrapped) | 3 free of 31 shown | **Not verified**: the model tried, `muse-ember-1.1-free`, is deprecated (410) and not counted |
| opencode-free | 9 / 93 | OK, `big-pickle`, with the #815 fix; `429 FreeUsageLimitError` before it |
| cline | 1 / 361 | OK, `cline-free/nemotron-3.5-super-vl`. Before the #816 fix the free view held 6 of 355; the other five answered 404 |
| requesty | 4 / 738 | OK, `nvidia/nemotron-3.5-lightning-30b-a3b` |
| infron | 2 / 261 | OK, `qwen/qwen4-35b-a3b-uncensored:free` |
| kilo | 14 / 448 | **Not verified**: login expired (401) |
| xkiro | 36 / 135 | **Not verified**: key disabled (401) |
| zenmux | 6 / 184 | **Not verified**: the account key has no permission for these models (403) |
| llm7 (no key) | 2 / 3 | **Not verified**: free allowance used up (429) |
| merge | 0 / 252 | No free models |
| venice | 0 / 146 | No free models |
| bai | 0 / 77 | No free models |
| gmi | 0 / 71 | No free models |
| ollama-cloud | 0 / 28 | No free tier |

**Not audited, carried over from 2026-11-15:** amd-tokenlab (7 / 7; the service was down on 2026-12-25), tokenrouter (1 / 121; login expired, 401), orcarouter (6 / 176; key reset, 401), inferx (0 / 13; key refused, 401), agnes (2 / 4; no key, and its catalog answers 401 without one).

**No key, public catalog only** (pi-free's real fetchers, no live turn): fastrouter 6 / 197, routeway 6 / 114, commandcode 4 / 119, trustedrouter 2 / 746, opengateway 1 / 23, deepinfra 0 / 94, novita 0 / 40, sambanova 0 / 4. StepFun and AnyAPI have keyed catalogs and were not counted.

No model in a free view carried a published price. ZenMux lists six more models without any price; they are not treated as free.

The audit found two defects, both fixed in 2.11.0: a fresh install sent OpenCode Free requests to an address the relay does not serve (#815), and Cline's free view listed models Cline no longer serves (#816).

## 2026-11-26 — TrustedRouter registered and catalog-audited

`trustedrouter` (`https://api.trustedrouter.com/v1`) was fetched anonymously from its public `GET /v1/models` endpoint (no credential was available for a live chat turn; unauthenticated `POST /v1/chat/completions` verified HTTP 401 `Invalid API key`).

| Field | Observation |
| --- | --- |
| `/v1/models` entries | 625 total: 497 admitted text-in, text-only-out chat models; dropped 12 `configuration_hidden`, 123 `supports_chat: false` (decision, image/video/speech/transcription/embedding/rerank and non-chat orchestration rows), and 1 image-output hybrid (`google/gemini-3.1-flash-image-preview`, `output_modalities: ["text", "image"]`) |
| Free / published | 1 / 497 (`trustedrouter/free`, priced `"0"` / `"0"`; all 496 other admitted rows carry positive per-token prompt and completion prices, including `trustedrouter/auto`, `trustedrouter/zdr`, `trustedrouter/e2e`, and direct upstream models) |
| Pricing units | OpenRouter-style USD per token (`pricing.prompt`, `pricing.completion`, `pricing.input_cache_read`), converted to USD per million tokens via `perMillionFromPerToken` |
| Reasoning efforts | 139 admitted rows publish `reasoning.supported_efforts` (90 non-empty effort sets, 49 empty lists); mapped through `thinkingLevelMapFromEfforts` so only declared effort values reach the wire |
| Live Pi turn | **Not verified** (catalog only; no `TRUSTEDROUTER_API_KEY` available during audit) |

## 2026-11-15 — 2.9.0 live audit

Run by the maintainer's orchestrator on 2026-11-15 against master `43100f3` through real Pi: each provider's catalog was loaded by pi-free's own refresh with the stored credential where one exists, counted in the free and full views, and one tool-calling turn was attempted on a free model. "Free / published" counts chat models after pi-free's own filters. A live turn is a dated observation, not a guarantee. Per-model lists are in [free_models.md](free_models.md).

| Provider | Free / published | Live tool-call turn |
| --- | --- | --- |
| openrouter (Pi built-in, pi-free free view) | 14 free | OK, `cohere/north-mini-code:free` |
| opencode-go (Pi's own provider, not wrapped) | 3 free of 32 shown | OK, `beam-free` |
| opencode-free | 12 free | Maintainer confirmed working; the audit IP then hit `429 FreeUsageLimit` after heavy probing |
| kilo | 14 / 451 | OK, `kilo-auto/free` |
| cline | 18 / 440 | OK, `baidu/ernie-5.5-flash-preview:free` (`inclusionai/ling-3.2-flash:free` failed upstream) |
| xkiro | 22 / 64 | OK, `mistralai/ministral-14b` |
| requesty | 8 / 658 | OK, `novita/ling-3.1-flash` |
| infron | 1 / 299 | OK, `qwen/qwen3.8-27b:free` |
| amd-tokenlab | 7 / 7 | OK, `DeepSeek-V4-Flash` (`DeepSeek-V4.1-Flash` at capacity) |
| llm7 (no key) | 2 / 3 | Daily anonymous quota exhausted by probing; worked earlier on 2026-11-14 |
| zenmux | 4 / 170 | **Not verified**: the account key is a legacy key (429) |
| merge | 1 / 280 | **Not verified**: account out of credits (402) |
| tokenrouter | 1 / 121 | **Not verified**: daily free limit reached (429) |
| orcarouter | 6 / 176 | **Not verified**: account key reset (401) |
| gmi | 0 verified free; 75 published (full view) | Its one $0 model, `gmicloud/Ripple-65B-Preview`, answered `402 no_entitlement` ("Insufficient balance"); GMI's launch post prices it at $0.20/$0.60 per million, so the $0 is a catalog gap, not a free tier |
| venice | 0 / 137 | No free models |
| bai | 0 / 68 | No free models |
| inferx | 0 / 13 | No free tier |
| ollama-cloud | 0 / 23 | No free tier |

With no keys at all, only llm7 (2 models) is listed, as the keyless-visibility rule requires.

**No key (catalog-only or unaudited):** deepinfra, sambanova, novita, commandcode, fastrouter, stepfun, agnes, routeway, opengateway, anyapi. Public-catalog counts recorded by the lane workers on 2026-11-15 (pi-free's real fetchers, no live turn): fastrouter 6 / 192, deepinfra 0 / 92, novita 0 / 82, routeway 9 / 195, agnes 2 / 4 (`agnes-2.5-flash`, `agnes-3.0-flash`, from Agnes's documented text-model list), opengateway 1 / 23, sambanova 0 / 5, commandcode 2 / 98 (the `:free` ids). StepFun and AnyAPI have keyed catalogs and were not counted.

Free ids for kilo, cline, xkiro, requesty, infron, zenmux, routeway, fastrouter, commandcode and opengateway were listed the same day by running pi-free's real fetchers anonymously over the public catalogs; every count matched the table above.

Changes since the previous full audit (2026-08-26) that move counts: Qoder removed; non-chat and tool-less models dropped (DeepInfra, Cline, FastRouter, Kilo, Venice, Novita, Requesty, Routeway, Xkiro, Agnes, Merge); paid-shown-as-free fixes (OrcaRouter, B.AI, OpenGateway, Ollama, FastRouter `auto`, Novita unpriced rows); Infron's Responses-only models dropped; costs published in USD per million tokens. OpenRouter and OpenCode Go are Pi's own providers; their rows above describe what Pi shows, with pi-free's free view applied to OpenRouter only.

## 2026-11-14 — AMD Token Lab registered and audited

`amd-tokenlab` (`https://api.tokenlab.amd.com/v1`) was fetched with a real key. Anonymous `/models` answers 401 `Invalid Token Lab API key`.

| Field | Observation |
| --- | --- |
| `/models` entries | 10: 7 chat models and 3 aux routers (`Clef`, `d3`, `d3-flash`; `output_modalities: ["decision"]`, `context_length: 0`), which the text-output filter drops |
| Pricing | None published; every chat model is stamped authoritatively free (an all-$0 catalog otherwise reads as "pricing unexposed" and the name-only fallback finds nothing) |
| Allowance | `x-ratelimit-limit-user-budget-usd: 10`, reset epoch 1797186152 (2026-12-13), `x-ratelimit-limit-user-rpm: 20`; responses carry a per-request `cost` charged against that budget |
| Live Pi turns | Tool round-trips succeeded on DeepSeek-V4-Flash (thinking high), DeepSeek-V4.1-Flash (off and high), Qwen3.8-27B (off), Gemma-4-31B-IT, MiniCPM5-2B, MiniCPM-V-4.7-35B-A3B. MiniCPM-V-4.7-1B was not exercised |
| Request shape | DeepSeek's `thinking` field is rejected (400); thinking is controlled with `reasoning_effort` only |

## 2026-11-02 — InferX registered (not audited)

InferX (`inferx`, `https://model.inferx.net/endpoints/v1`) is registered as a
native provider. **No credential was available, so its authenticated `/models`
catalog was not audited** — this section records the checks that were possible
without one, not a classification guarantee:

- `GET /endpoints/v1/models` answers HTTP 401 `service failure: no tenant
  context: set a default tenant or use a tenant-restricted API key` with and
  without an `Authorization` header, i.e. the catalog is keyed.
- The public endpoint catalog (`/catalog/endpoints`, 12 published endpoints on
  2026-11-02) renders every price cell as `—`; no endpoint publishes a price.
  Each endpoint page states the endpoint "is served on the shared, token-billed
  `/endpoints/v1` surface … usage is billed per token".
- By pi-free's own semantics the registration is **zero-free**: the catalog
  exposes no price (Route A cannot fire; entries carry `_pricingKnown: false`)
  and no id or display name contains "free" (Route B cannot fire). models.dev's
  `inferx` provider also lists all 12 endpoints at `$0/$0` — absent pricing,
  not a free tier — which pi-free deliberately does not trust.
- InferX's published "InferX Free" plan advertises free access to hosted models
  as a plan-level entitlement; nothing in the catalog or the endpoint pages maps
  that entitlement onto specific endpoint ids, so no model is stamped free.

Not verified: authenticated catalog contents, per-endpoint availability, and
per-model context/capability metadata beyond models.dev's published values.
Re-run this audit with a stored `INFERX_API_KEY` before relying on any InferX
free-model claim.

## 2026-10-26 — 2.8.6 scoped audit and explicit carry-over

The production `fetchOpenCodeModelIds` path fetched the anonymous public
`https://opencode.ai/inference/v1/models` endpoint on 2026-10-26: **85 IDs**.
Entries expose only `id`, `object`, `created`, and `owned_by`; there is no price,
operation, capability, or wire-protocol metadata. Free candidacy therefore comes
from Pi's known metadata/name rules, not a freshly verified endpoint price.

Nine IDs are free candidates (eight free-named IDs plus curated `big-pickle`).
Eight are generative models: Big Pickle, Beam, Flint, MiMo Flash, Nemotron Super VL,
Nemotron Lightning, DeepSeek Flash, and GLM Flash. Actual Pi inference returned text
for all eight on **2026-10-25**; GLM text and a Pi-owned nonce tool round-trip were
repeated successfully on **2026-10-26**, through the default Bun/envelope path.
Jev is a non-generative decision model and returns `ModelProtocolUnsupported` on
chat; its incorrect chat-picker registration remains [#637](https://github.com/apmantza/pi-free/issues/637).
The exact eight generative IDs are regenerated in [free_models.md](free_models.md#opencode-free--2026-10-26-scoped-snapshot).
Method, controls, and limitations: [envelope report](../reports/opencode-free-envelope-628.md).

**Explicit carry-over:** no fresh all-provider audit was performed for 2.8.6.
All other registered providers are **not audited for this release**; the
2026-08-26 counts and per-model lists below remain historical, not current
classification or availability guarantees. No maintainer provider credentials were used.
Requesty pricing-provenance and Requesty/Novita output-modality fixes in this patch
can change classification relative to that snapshot. Promotions are not renewed.
The same dated exception is recorded in CHANGELOG and free_models.md; historical
lists are deliberately retained rather than relabeled as a successful re-audit.

## 2026-09-25 — upstream-wrapper probe (KTibow-style)

Prompted by the CrofAI precedent (an OpenRouter wrapper removed from this catalog after KTibow's fact-check), all less-known registered gateways holding a stored credential were probed black-box for upstream-resale tells. Methodology per provider, all with `max_tokens: 5`:

1. `GET /models` — catalog shape plus response-header markers (`x-openrouter-*`, id formats).
2. Chat on a free/first-listed model — records the echoed `model` id and completion-id prefix (OpenRouter uses `gen-`).
3. Chat with `model: "openrouter/auto"` — the discriminator: only an OpenRouter-backed stack serves it.
4. Chat with a bogus model id — error-text fingerprint (`"No endpoints found"` is OpenRouter's classic tell).

| Provider | Serves `openrouter/auto`? | Error/header fingerprint | Verdict |
| --- | --- | --- | --- |
| Agnes AI | No (503 `model_not_found`) | `AgnesAI_error`, `x-request-id` | Not OR-backed |
| B.AI | No (404) | `x-oneapi-request-id`, `(distributor)` suffix, upstream `minimax-request-id` | Not OR-backed; OneAPI relay stack |
| CommandCode | No (400 `unsupported_model`) | `x-powered-by: Hono`, OpenAI-style errors | Not OR-backed (one cosmetic note below) |
| GMI Cloud | No (404 `No matching target server`) | `x-gmi-request-id` | Not OR-backed |
| Infron AI | No (503, own `infron_ai_error`) | `x-infron-request-id` | Not OR-backed |
| Merge Gateway | No (404 `provider_credentials_missing` — tells the caller to add *their own* OpenRouter credentials) | `server-timing` exposes `gateway`/`upstream provider call` phases | BYOK router by design, not a model host |
| OrcaRouter | No (404 + console catalog link) | `x-orca-request-id`, TencentEdgeOne edge | Not OR-backed; echoes the real serving model (`deepseek-v4-flash-ga-...)` for router ids — transparent |
| Requesty | No (404) | `origin: router` | Not OR-backed (known router vendor) |
| TokenRouter | No (503) | Echoes upstream in-body (`"provider":"Nvidia"`); same `(distributor)` template as Agnes/B.AI | Not OR-backed; same white-label stack as Agnes/B.AI |
| Venice AI | No (404 + did-you-mean) | Account-balance 402 when unfunded | Not OR-backed (established vendor) |
| Xkiro | No (404 `not_found_error`) | Own error taxonomy | Not OR-backed |
| ZenMux | No (500 `invalid_model`, `x-zenmux-requestid`) | `x-server-id: tboxrouter-portal-*` | Not OR-backed |

Shared-stack finding (not OR-backed, but not own-GPU either): Agnes, B.AI, and TokenRouter return the identical `No available channel for model X under group default (distributor)` template, and B.AI sends `x-oneapi-request-id` headers — all three run on a common OneAPI-family white-label relay ("distributor") platform with per-model upstreams. That is ordinary reseller architecture, not model forgery: no provider echoed a foreign model id for a house id, and none served `openrouter/auto`.

Cosmetic note: CommandCode completion ids use a `gen_` prefix resembling OpenRouter's `gen-` format, but its endpoint behavior (strict allowlist, OpenAI-style errors, no OR-id serving) contradicts proxying — insufficient evidence either way, recorded for the next probe round.

Not probed (no credential available): AnyAPI, FastRouter, Routeway, OpenGateway, StepFun, LLM7, Novita. Kilo skipped — its OAuth API speaks no `/v1/models` (Vercel 404 on the guessed path); needs its native-protocol probe.

Bottom line: no second CrofAI found. The right question for most of these is not "do they own GPUs" (they are relays/routers and largely say so) but "do they serve what they advertise" — on current evidence, yes.

## 2026-09-22 — 2.8.2 carry-over

Carry forward the 2026-08-26 snapshot under the patch exception. Version 2.8.2 changes authentication routing (anonymous opencode-free bearer, compat-registry dispatch), host compatibility (OMP bridge discriminator), log-stream teardown handling, ZenMux output-modality picker filtering, and dependency floors; it does not change free/paid price-classification semantics, and the CrofAI removal is already reflected in the tables below. No fresh full-provider audit was run; counts and expired promotional windows below remain historical. The same carry-over is recorded in [free_models.md](free_models.md#2026-09-22--282-carry-over) and the 2.8.2 changelog.

## 2026-09-12 — 2.8.1 carry-over

Carry forward the 2026-08-26 snapshot under the authentication-only release exception. Version 2.8.1 removes an unconditional missing-key override; it does not change catalog fetching, model lists, pricing classification, or promotional rules. The OpenCode live refresh reproduction is recorded in [issue-504-investigation.md](issue-504-investigation.md), not presented as a full-provider audit. No fresh full-provider audit was run; counts and expired promotional windows below remain historical. The same carry-over is recorded in [free_models.md](free_models.md) and the 2.8.1 changelog.

## 2026-08-26 audit

Fetched directly from each provider's real `/models` endpoint. Carried over unchanged through 2.8.0 (no classification or catalog code changed in that window — `isFreeModel` received type widenings only).

| Provider | Models | Free-classified | Notes |
| --- | --- | --- | --- |
| Cline | 417 | 22 | OAuth/API key for chat; public catalog incl. `stealth/ox-alpha` |
| Requesty | 675 | 11 | Inline pricing |
| ZenMux | 165 | 14 | |
| FastRouter | 139 | 11 | |
| TokenRouter | 128 | 2 | `qwen3.8-max-free` upstream was flaky at audit time (gateway 503s) |
| GMI Cloud | 75 | 2 | MiniMax Week promotion through 2026-09-06 |
| Infron AI | 295 | 7 | New in this release |
| LLM7 | 46 | 46 | Entirely free gateway |
| DeepInfra | 188 | 0 | $5 trial-credit provider; no pricing exposed, no free-named models |
| Novita | 151 | 0 | Trial-credit posture, same as DeepInfra |
| Routeway | 246 | 6 | |
| Venice AI | 113 | 1 | `stealth-ox-alpha` is $0-listed but Venice gates inference behind account balance (402 when unfunded) |
| SambaNova | 7 | 0 | Free tier is at the billing layer; list prices nonzero |
| Agnes AI | 4 | 2 | Flash class free, pro paid per Agnes pricing docs |
| OpenGateway | 14 | 2 | Promotional free entries |
| StepFun | 2 | 2 | Step Plan free tier |

Not audited this cycle (no credential available): Kilo (OAuth-gated catalog), Ollama Cloud, AnyAPI, B.AI, Qoder.
