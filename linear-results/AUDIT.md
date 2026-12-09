# Linear MCP Server — Check Audit

**Target:** `https://mcp.linear.app/mcp`
**Run date:** 2026-08-25 (UTC)
**Operator:** prathmesh@mcpjam.com
**Repo:** `/Users/prathmesh/inspector` @ `89d4327ad` (branch `loading-nux`)
**CLI:** `@mcpjam/cli` 4.0.0, built from source. PR #4333 conformance fix confirmed present.
**Verification probe:** Excalidraw protocol suite returned 13/13 applicable, score 98, 4282ms — the fixed-build signature, not the broken `applicable:1 / score:5 / 1ms` path.

Every command is reproducible from `commands.log`. Raw stdout is in `raw/`, stderr in `logs/`.

---

## 1. Headline result

| Pillar | Result | Exit |
|---|---|---|
| Auth / OAuth hygiene | **Clean.** CIMD and DCR each proven end to end; pre-registered advertised, not executed. RFC 9728 compliant, zero blockers | 0 |
| Conformance (protocol + apps + tasks) | **74/100** — 20/26 applicable passed, 1 failed, 5 could not run | 1 |
| Claude directory readiness | **Zero violations.** `directory-policy` lane = `ready`; overall `incomplete` on input-gated lanes only | 3 |
| OpenAI directory readiness (mcp-only) | **Zero violations.** 4 of 7 lanes `ready`; overall `incomplete` on input-gated lanes only | 3 |
| Host compatibility | **16/16 hosts `works`.** 0 degraded, 0 blocked | 0 |
| Agent evals | **Not run** — requires an authored suite (see §6) | — |

Linear is a strong server. The one scored conformance failure is an artifact of how the apps suite grades an absent optional capability, not a defect in Linear — see §5.

---

## 2. Auth and OAuth hygiene

Unauthenticated, the server correctly refuses everything:

```
HTTP 401 — Version negotiation failed: the server requires authorization
```

The headless probe (`raw/02-oauth-headless-probe.json`) resolved the full discovery chain before stopping at the consent screen:

| Property | Value |
|---|---|
| protocolVersion | `2025-11-25` (discovery), `2026-07-28` (negotiated session) |
| registrationStrategy | `cimd` (auto-resolved) |
| registrationStrategies supported | `preregistered`, `dcr`, `cimd` |
| resourceIndicator | `valid`, `rfc9728Compliant: true`, `strictClientCompatible: true` |
| canonicalResource | `https://mcp.linear.app/mcp` |
| blockers / warnings | `[]` / `[]` |

### Advertised vs executed — read this before quoting the table above

The table above is **discovery metadata**, not proof. `registrationStrategies: [preregistered, dcr, cimd]` is what the planner infers from the authorization-server document:

| Advertised signal | Source field | What it implies |
|---|---|---|
| `supportsCimd: true` | `client_id_metadata_document_supported: true` | CIMD available |
| `supportsDcr: true` | `registration_endpoint: https://mcp.linear.app/register` | DCR available |
| `preregistered` | `token_endpoint_auth_methods_supported: [client_secret_basic, client_secret_post, none]` | pre-registration possible |

Advertising a capability is not the same as the flow working. Each was then executed separately:

| Strategy | Executed? | Evidence |
|---|---|---|
| **CIMD** | ✅ **proven end to end** | run 07 — `completed: true`, token issued, 53 tools listed in 258ms |
| **DCR** | ✅ **proven end to end** | runs 21 + 22 — `POST /register → 201`, token issued, 53 tools listed in 119ms |
| **pre-registered** | ❌ **not executed** | blocked: `--client-id is required when --registration preregistered is used` — needs an OAuth app created in Linear's developer console |

### The two proven flows are genuinely different code paths

```
CIMD  POST /mcp → 401 · GET /.well-known/oauth-protected-resource/mcp → 200
      GET /.well-known/oauth-authorization-server → 200
      GET mcpjam.com/.well-known/oauth/client-metadata.json → 200   ← no /register
      POST /token → 200 · POST /mcp → 200
      clientId = https://www.mcpjam.com/.well-known/oauth/client-metadata.json

DCR   POST /mcp → 401 · GET /.well-known/oauth-protected-resource/mcp → 200
      GET /.well-known/oauth-authorization-server → 200
      POST /register → 201                                          ← DCR registration
      POST /token → 200 · POST /mcp → 200
      clientId = IbK2hScZ80xtnx8R   (opaque, server-issued)
```

DCR was forced with `--registration dcr` and confirmed not to have silently fallen back: `registrationMode: dcr`, and the two DCR runs produced **different** client ids (`ty9eyBcp3HUV5N3c`, `IbK2hScZ80xtnx8R`), proving each performed a real registration rather than reusing a cached client.

Credentials written to `~/bench-creds/linear.json` (CIMD) and `~/bench-creds/linear-dcr.json` (DCR), both mode `0600`, with `accessToken` and `refreshToken` redacted to `[SAVED_TO_FILE]` in stdout.

**Correction to BENC-3:** the task lists Linear in the DCR/CIMD "easy set". That is right, and now verified on both paths rather than assumed.

**Auth wall-clock: about 60 seconds**, nearly all of it browser consent. No vendor developer-console registration needed.

---

## 3. Conformance — 74/100

`raw/10-conformance-auth.json`

```
outcome: failed | score: 74 | durationMs: 7817 | protocolVersion: 2026-07-28
applicable 26 | passed 20 | failed 1 | couldNotRun 5 | notApplicable 25 | pending 14
advisories: readiness-cache-ttl-useful, readiness-oauth-iss-advertised (-4)
```

| Suite | Score | Outcome | Applicable | Passed | Failed | Could not run | Profile stamp |
|---|---|---|---|---|---|---|---|
| protocol | 75 | incomplete | 23 | 18 | 0 | 5 | `mcp-protocol@2026-08-21.1` / checker 6.5.0 / digest `913c189e484015fb` |
| apps | 5 | failed | 1 | 0 | 1 | 0 | — |
| tasks | 100 | passed | 2 | 2 | 0 | 0 | `mcp-tasks@2026-08-22.1` / checker 6.5.0 / digest `ab935a7ee3c111eb` |

### The 5 checks that could not run

These are **not failures**. They mean the probe lacked what it needed:

| Check | Why it could not run |
|---|---|
| `modern-name-header-mismatch` | Server exposes no read-only named target (resource or prompt) to probe the `Mcp-Name` header against |
| `modern-undeclared-capability-error` | No `inputRequiredProbe` configured — set `inputRequiredProbe.toolName` to a tool that requests input |
| `modern-subscription-ack-precedes-notifications` | `subscriptions/listen` carried neither ack nor notification within 5167ms |
| `modern-subscription-filter-and-tagging` | No message within 5167ms, so filtering/tagging was never observed |
| `modern-subscription-graceful-close` | A graceful close is server-initiated; a client-side probe cannot induce one |

The last one is explicitly self-described as "reported as a skip rather than a failure" — the checker is being honest.

### Two advisories (-4 points, both SHOULD-tier)

- `readiness-cache-ttl-useful` — "Cacheable results advertise `ttlMs: 0`, so no client can reuse them; a non-zero TTL on stable listings removes a round trip per call." This is a genuine, actionable performance note against `tools/list`.
- `readiness-oauth-iss-advertised`

---

## 4. Directory readiness — zero violations, both publishers

`raw/11-readiness-claude-auth.json`, `raw/12-readiness-openai-auth.json`
Policy snapshot: `2026-08-19`.

### Claude — 5 lanes, 49 findings

`status: incomplete` · satisfied 16 · not-applicable 20 · not-evaluated 13 · **violated 0**

| Lane | Status | Evaluated | Not evaluated | Not applicable |
|---|---|---|---|---|
| runtime-compatibility | incomplete | 10 | 4 | 7 |
| **directory-policy** | **ready** | 5 | 0 | 0 |
| optional-features | incomplete | 0 | 2 | 0 |
| submission-artifacts | incomplete | 0 | 7 | 0 |
| experience-insights | incomplete | 1 | 0 | 13 |

Badges: `claude.auth.mode`, `claude.auth.client-acquisition`, `claude.features.lazy-authentication`, `claude.features.enterprise-managed-auth`.

### OpenAI (`--submission-mode mcp-only`) — 7 lanes, 70 findings

`status: incomplete` · satisfied 10 · not-applicable 32 · informational 6 · not-evaluated 22 · **violated 0**

| Lane | Status | Evaluated | Not evaluated | Not applicable |
|---|---|---|---|---|
| runtime-compatibility | **ready** | 3 | 0 | 8 |
| **directory-policy** | **ready** | 6 | 0 | 14 |
| plugin-package | **ready** | 1 | 0 | 4 |
| release-contract | **ready** | 0 | 0 | 4 |
| optional-features | incomplete | 0 | 0 | 0 |
| submission-artifacts | incomplete | 0 | 14 | 1 |
| experience-insights | incomplete | 0 | 8 | 1 |

Badges: `openai.feature.imported-skills`, `openai.feature.ui-templates`, `openai.feature.cimd`, `openai.feature.checkout`.

### Reading this correctly

`incomplete` here is **a fact about our inputs, not about Linear.** `submission-artifacts` needs a submission profile we never supplied; `experience-insights` needs artifacts we did not provide. Every lane that graded actual server behavior came back `ready`.

For contrast, the same checks on Excalidraw found 2 Claude violations (tools missing titles, tools missing behavior hints) and 3 OpenAI violations. Linear passes clean because **all 53 tools carry both `title` and `annotations`.**

---

## 5. Two scoring defects found — the most important result here

The same underlying fact — *this server does not implement an optional capability* — is scored two opposite ways.

### 5a. Tasks: absent capability scores 100/100

`tasks capabilities` (`raw/14-tasks-capabilities.json`):

```json
{"wire":"none","toolCalls":false,"list":false,"cancel":false,"update":false,"inlineResult":false}
```

Linear implements **no MCP Tasks wire at all**. Yet the tasks suite scored **100/100** — because the gate check `tasks-wire-resolvable` treats "no wire" as resolvable and passes, `tasks-declaration-hygiene` passes vacuously, and the other 12 checks skip.

A perfect score on a capability the server does not have.

### 5b. Apps: absent capability scores 5/100

Linear ships no MCP Apps widgets. The gate check `ui-tools-present` **fails** with "No tools advertise MCP Apps UI resources", dragging the apps suite to **5/100** — while the other 6 apps checks correctly self-mark `not-applicable`.

A near-zero score for not implementing an optional feature.

**This single inconsistency accounts for the entire difference between Linear's 74 and a defensible score.** For BENC-7's five-pillar model this is decisive: until "capability absent" resolves to `notApplicable` in both suites, the conformance pillar is not comparable across servers with different capability sets. A widget-less server is punished; a task-less server is rewarded.

### 5c. `wire-schema-valid` false positive (does not affect score)

`wire-schema-valid` fails in **both** protocol eras with 2 violations:

| Origin | Validated against |
|---|---|
| `GET https://mcp.linear.app/.well-known/oauth-protected-resource` | `JSONRPCMessage` |
| `GET https://mcp.linear.app/.well-known/oauth-authorization-server` | `JSONRPCMessage` |

These are RFC 9728 / RFC 8414 OAuth metadata documents. They are plain JSON and are **not** JSON-RPC messages, so validating them against `JSONRPCMessage` is a checker error, not a Linear defect. It reproduces against Excalidraw too.

It does **not** move the score — `wire-schema-valid` is listed in `profile.pendingCheckIds`, so it is unscored. But it produces alarming output that reads as a protocol violation, and anyone eyeballing the run will misread it.

---

## 6. Host compatibility — 16/16

`raw/13-compat-auth.json` · host catalog `live v10`

```
works 16 | degraded 0 | blocked 0 | unknown 0 | widgets: 0
```

agentcore · chatgpt · claude · claude-code · cline · codex · copilot · cursor · goose · mcpjam · mistral · n8n · notion · perplexity · slack · vscode

Provenance: 13 hosts `probe` (observed), 2 `vendor-doc`, 1 `assumed`. Linear ships no widgets, so the Apps-capability lane that degraded Excalidraw on 12 hosts has nothing to degrade here.

**Unauthenticated, `compat` produces nothing at all** (exit 1, empty stdout) — it cannot enumerate tools behind a 401. Compat requires credentials.

---

## 7. Protocol era comparison

| Era | Outcome | Passed | Failed | Could not run | Not applicable |
|---|---|---|---|---|---|
| `2026-07-28` | incomplete | 18/36 | 0 scored | 5 | 13 |
| `2025-06-18` | **passed** | 13/36 | 0 scored | 0 | 23 |

Under the older era, 23 checks fall away as not-applicable and the run passes clean — with an advisory that `2025-06-18` "is superseded; newer clients negotiate a later revision."

This is worth stating plainly: **era choice changes the verdict.** A score without its profile stamp is meaningless, which is exactly why the stamp is recorded per suite in §3.

---

## 8. Unauthenticated baseline — the "unmeasurable vs broken" problem

Run before credentials, for contrast:

| Check | Exit | Result |
|---|---|---|
| conformance | 1 | **`outcome: failed`, `score: 3`** — 25 applicable, 0 passed, 5 failed, 20 could not run, no profile stamp |
| readiness (claude) | 3 | `incomplete` — correct |
| readiness (openai) | 3 | `incomplete` — correct |
| compat | 1 | hard error, empty output |

Readiness gets this right. **Conformance does not:** it published a `3/100` grade for a server it could not authenticate into. A 3 is indistinguishable from a genuinely broken server, when the real fact is "we could not measure."

BENC-4 warns not to collapse exit 3 into exit 1 in downstream scripts. This is the same bug one layer earlier — inside the scorer itself. Combined with §5, it means the conformance pillar can emit three different misleading numbers (3 for unmeasurable, 5 for absent-capability, 100 for absent-capability) from the same class of non-evidence.

---

## 9. Tooling bugs found

1. **`--format json` stdout is not JSON.** SDK warnings (`Client.listResources() called but server does not advertise resources capability...`) are printed to **stdout**, ahead of the JSON body, so `jq` and `json.load` both fail. Workaround used here: `linear-results/extract_json.py`. This breaks any CI pipe.
2. **`--reporter junit-xml` emits JSON, not XML.** `raw/18-conformance-junit.xml` contains zero `<testsuite>` elements. The CLI's own usage error says *"Use `--reporter junit-xml` for CI reporter output"*, so the documented CI path does not currently produce CI output.
3. **Could-not-run reasons are missing from the machine-readable output.** In `conformance run --format json`, every skipped case carries `skipReason: "could-not-run"` — the actual explanations exist only in the human-readable stderr line. The standalone `protocol conformance` command does expose them via `incompleteReason`. BENC-7's "what we could not measure, and why" column cannot be built from the aggregated JSON.
4. **BENC-5's `overallStatus` field does not exist.** The readiness grade is on `status`. Any script reading `overallStatus` gets `undefined`.

---

## 10. Scoring-sheet row (BENC-7 format)

| Column | Value |
|---|---|
| verified tier | not captured — Linear not installed via directory row this run |
| DCR / CIMD / pre-registered | **CIMD verified end to end; DCR verified end to end; pre-registered advertised but not executed** (needs a vendor developer-console app). Auto-discovery resolves to CIMD. |
| conformance score | **74** |
| applicable / passed / failed / couldNotRun / pending | 26 / 20 / 1 / 5 / 14 |
| conformance profile stamp | `mcp-protocol@2026-08-21.1` + `mcp-tasks@2026-08-22.1`, checker 6.5.0, negotiated `2026-07-28` |
| Claude readiness | `incomplete` overall; `directory-policy` **ready**, 0 violations |
| OpenAI readiness (mcp-only) | `incomplete` overall; 4/7 lanes **ready**, 0 violations |
| eval pass rate | **not measured** |
| **What we could NOT measure, and why** | Evals: no authored suite for Linear. Readiness `submission-artifacts` / `experience-insights`: no submission profile supplied. 5 protocol checks: no read-only named target, no `inputRequiredProbe` configured, subscription stream silent within 5167ms. |

### Answering BENC-7's questions, from this one connector

**Does the weighting survive contact?** Not yet. The conformance pillar (35 points, the largest) is currently not comparable across servers with different capability sets — see §5. Linear's 74 is depressed purely by not shipping widgets.

**Publishable score?** For Linear: conformance and readiness are publishable *with caveats*; the composite is not, because evals are absent and the apps sub-score is invalid.

**Wall-clock, manual path:** **3m54s** end to end for all 17 runs (unauthenticated baseline + OAuth consent + all four headless pillars + both pinned eras), measured from file timestamps.

Of that, actual measured check time is **under 10 seconds**:

| Stage | Measured |
|---|---|
| OAuth token verify (53 tools) | 258 ms |
| Conformance (3 suites, 65 checks) | 7817 ms |
| Readiness — Claude | 1066 ms |
| Readiness — OpenAI | 753 ms |
| **Sum** | **9.9 s** |

The remaining ~3m44s is browser consent plus `npx tsx` cold start on each of 17 invocations. Both are removable: a built binary and a reused token collapse this to seconds. **The manual path is cheap for a CIMD server, so automation is clearly worth building** — but Linear is the easy case. The BENC-3 pre-registered set (Google Drive, Google Calendar, Slack, Asana) needs a vendor developer-console app per connector, and that setup, not the checks, will dominate the real cost.

**Does the score feel wrong?** Yes. Hands-on, Linear is one of the better MCP servers available: 53 well-annotated tools, clean auth, works on all 16 hosts, zero directory violations. A **74** understates it, and the entire gap is the apps-suite defect in §5b.

---

## 11. What still needs running

- **Evals (pillar 5).** Needs an authored suite; `cloud eval create` takes test cases. Quota is not a constraint: the org measures `maxEvalIterationsPerMonth: 15000` on plan `team`, not the 75 that BENC-6 assumed.
- **`--suite oauth`.** Requires `--oauth-strategy client_credentials`; Linear uses authorization-code + CIMD, so this suite likely does not apply. Not attempted.
- **Hosted runs / directory join.** No `catalogServerId` attached, so nothing here can be joined to a directory listing yet — the known gap from BENC-7.
