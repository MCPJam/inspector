# Gaps and rubric inputs (synthesis)

Cross-cutting findings from 01–07, organized as: what the policy checklist demands vs what existing tooling can measure, per-dimension coverage, and the design decisions the step-2 rubric CSV must encode.

## Coverage map: policy criterion → existing automation

| Policy criterion (01) | Automatable today with | Coverage |
|---|---|---|
| Read/write tool separation | Nothing existing — needs a new static scan of `tools/list` (method-mixing heuristics, catch-all `api_request` detection) | GAP |
| API docs reference in custom query tools | Nothing existing — description scan | GAP |
| Tool annotations (`title`, `readOnlyHint`, `destructiveHint`) | Nothing existing — protocol suite validates schema shape, not annotation presence. `readiness-metadata-quality` covers `description`/`title` only as a SHOULD advisory | GAP (partial) |
| Tool name ≤ 64 chars | Apps suite warns on UI tool names ∉ [1,128] — wrong threshold, warning-only, UI tools only | GAP |
| Narrow, accurate descriptions | Semantic — needs LLM review or evals (does behavior match description) | GAP (needs judge) |
| Prompt-injection patterns in descriptions | Nothing existing — needs a static + LLM scan of descriptions for the 5 rejection patterns | GAP |
| Every tool returns success with valid params | Evals layer: `noToolErrors`, `toolCalledWith` per tool; verified-review "functional test of each tool" | Covered by evals (needs per-connector cases) |
| Actionable errors on invalid input | Evals with `isNegativeTest` + `failOnToolError: false`; distinguish `content-error` (good: tool reported the error) from `protocol-error` (bad) | Partially covered — default gating punishes correct error reporting (07) |
| Reasonably sized responses | `tokenBudgetUnder` predicate (fail-closed) | Covered |
| No conversation-data collection / memory queries | Semantic + schema scan (input schemas requesting chat history, memory) | GAP |
| API ownership (domain match) | Nothing existing — compare MCP endpoint domain vs declared API targets | GAP |
| Unsupported use cases (financial transfer, AI media gen) | Semantic classification of tool set | GAP (needs judge) |
| `ui/open-link` allowed URIs | Nothing — apps conformance never exercises `ui/*` methods (03) | GAP |
| Protocol correctness | `mcpjam protocol conformance` — 36 checks, 7 categories, era-aware (05) | Covered (HTTP only) |
| OAuth security | `mcpjam oauth conformance --conformance-checks` — 9 negative/obligation checks (02) | Covered |
| MCP Apps metadata/CSP shape | `mcpjam apps conformance` — 7 checks, shape-only CSP (03) | Covered (shape only) |
| Tasks behavior | `mcpjam tasks conformance` — 8 checks (04) | Covered (needs `--tool-name` on 2026 wire) |

## The severity vocabulary to standardize on

Three competing conventions exist:

1. **SDK conformance**: no per-check severity — every check is a MUST; advisories live on a separate channel (readiness `specStrength`, apps/tasks free-string warnings). Score: 95 MUST / 5 advice, caps at 94/99, `null` when nothing applicable.
2. **Upstream conformance repo**: severity follows the RFC 2119 keyword (MUST→FAILURE, SHOULD→WARNING) and **CI treats WARNING as failure**.
3. **Policy checklist**: binary reject/accept per criterion, with some criteria outright-rejection (unsupported use cases) vs fixable (missing annotations).

Recommendation for the rubric: adopt the SDK's outcome vocabulary (`pass | fail | not-applicable | could-not-run` + advisory) because it's what the runners emit, and add one rubric-level axis the tooling lacks: **policy severity** (`reject` = directory removal, `block` = must fix to stay listed, `advise` = quality signal). That maps cleanly onto the community/verified label decision.

## Non-negotiable design rules learned from the code

1. **"Did not run" must never read as "conformed"** — the entire not-applicable vs could-not-run split exists because six of eight silently-skipped checks once reported success. The rubric CSV needs a NOT_RUN outcome distinct from both pass and fail, and exit code 3 must be a distinct grading outcome.
2. **Publish `applicable` and `protocolVersion` next to any score** — "100 of 11 applicable" ≠ "100 of 38 applicable"; unpinned runs are legacy-era and never exercise the 16 modern checks.
3. **A missing prerequisite is a failure, not a skip** (upstream convention) vs the SDK's could-not-run — the rubric must pick a stance per row. For a marketplace review, missing test credentials (a submission requirement) should grade as failure, not skip.
4. **Cheat vectors are real**: tasks conformance had to judge the raw wire because decoded results hid violations (invisible task, smuggled task, double violation). Rubric rows for behavioral checks should note evidence source (raw wire vs decoded).
5. **Scores are client-assembled and forgeable** — the score.mcpjam.com design doc explicitly says a badge/directory claim requires a server-verified re-run. Grading 1900 connectors for a directory IS the third-party-claim case: runs must be executed by the reviewer, not self-reported.
6. **Read-only by construction** — the protocol suite never calls tools without opt-in probes; the tasks suite orders mutating probes last. A marketplace-scale sweep against live production connectors is safe for protocol/apps/oauth, but tool-exercising evals need test accounts (which the policy already requires as submission material).

## Tooling gaps that limit a 1900-connector sweep

| Gap | Impact | Where found |
|---|---|---|
| Protocol + OAuth suites are HTTP-only | stdio-only connectors can't be scored on those dimensions | 05 |
| Opt-in probes (`inputRequiredProbe`, `logProbe`, tasks `--tool-name`) need per-connector config | without config, runs cap at 94 (could-not-run) | 04, 05 |
| Apps suite hard-fails `ui-tools-present` on non-UI servers | must gate apps suite on "declares UI" before pooling | 03 |
| Apps CSP validation is shape-only; `ui/*` methods never exercised | policy's `ui/open-link` criterion unmeasured | 03 |
| OAuth "wrong-reason rejection" scores as not-applicable (free) | negative checks can be vacuously neutral | 02 |
| OAuth report drops `skipReason` | could-not-run vs not-applicable lost in JUnit/JSON for oauth cases | 02 |
| `fetch` monkey-patching in tasks Mcp-Name check | not concurrency-safe — fan-out must isolate processes | 04 |
| Eval `expectedToolCalls` config field is inert | trajectory grading must use predicates or `evaluateToolCalls` | 07 |
| `failOnToolError` default punishes correct `isError: true` responses | conflicts with policy's "actionable error messages" PASS criterion | 07 |
| Evals don't gate CI exit codes; no local eval runner in CLI | grading pipeline needs explicit `run.result` assertion; hosted-only | 07 |
| No per-check weights anywhere in SDK | rubric weighting is a new layer the CSV must define | 02–05 |
| `recall()`/`precision()` are aliases of accuracy; `falsePositiveRate()` is just failure rate | don't cite these metric names in the rubric as if they were real | 07 |
| Redaction is consumer-responsibility in places (raw `credentials`, oauth transport-failure bodies) | archiving 1900 reports needs the redacted renderers, never raw results | 02, 05 |

## Ready-made building blocks for the step-2 CSV

- **Check inventory**: 36 protocol + 7 apps + 8 tasks + 9 OAuth checks + ~22 OAuth flow steps + 9 readiness advisories + 13 eval predicates ≈ the measurable universe. Plus ~148 upstream SEP requirement checks (with ~100 documented wire-untestable exclusions = the "human review required" column).
- **Outcome vocabulary**: `pass | fail | not_applicable | could_not_run` (+ `warn`/advisory).
- **Score model**: 95/5 with 94/99 caps and null-when-vacuous — reuse, don't reinvent.
- **Exit codes** for pipeline gating: 0/1/2/3 per suite, worst-of pooling.
- **Evidence formats**: `--reporter json-summary` (schemaVersion 1) and JUnit XML, both pre-redacted; eval results via `EvalResultInput` with widget CSP/permission snapshots.
- **Policy dimensions needing new tooling**: static `tools/list` linter (annotations, name length, read/write mixing, description content, injection patterns), domain-ownership comparison, semantic use-case classifier, per-tool functional evals generated from the connector's own tool schemas (`eval cases generate` exists on the hosted platform).

## Suggested rubric CSV dimensions (preview for step 2)

One row per rubric item; columns roughly: `id, dimension (policy|protocol|oauth|apps|tasks|functional|security), criterion, source (review-criteria|check-id|predicate|manual), automation (auto|assisted|manual), method/tool, severity (reject|block|advise), outcome vocabulary, evidence field, notes/gaps`. Anchored so every automated row cites a real check ID or predicate from this findings set, and every manual row cites the policy criterion it enforces.
