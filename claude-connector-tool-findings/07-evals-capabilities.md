# Evals capabilities (sdk/src/EvalTest.ts, EvalSuite.ts, predicates, matchers, CLI)

What the eval stack can assert about a connector's behavior under a real agent, and what it reports. Three distinct assertion layers exist and do not share an entry point — a rubric must name which one it targets.

## Layer A — imperative assertions inside `EvalTest.test()`

`EvalTestConfig = { name, test: (executor) => boolean | Promise<boolean>, expectedToolCalls? }`. No declarative matchers on the config; whatever `test` returns is `matchPassed`. **`expectedToolCalls` is reporting metadata only — never evaluated locally.** A rubric that authors `expectedToolCalls` expecting failure on mismatch gets silent passes.

Assertions come from `PromptResult`: `hasToolCall(name)` (case-sensitive), `toolsCalled()`, `getToolCalls()` (`{toolName, arguments}`), `getToolArguments(name)`, `totalTokens()`/`inputTokens()`/`outputTokens()`, `e2eLatencyMs()`/`llmLatencyMs()`/`mcpLatencyMs()`, `hasError()`/`getError()`, `text`, message getters, `getSpans()`, `getWidgetSnapshots()`, `getProvider()`/`getModel()`, `formatTrace()`.

## Layer B — declarative tool-call matcher (`evaluateToolCalls`, matchers.ts)

`EvalMatchOptions`:
- `toolCallOrder`: `"ignore"` (default, order-agnostic greedy) | `"strict"` (index-aligned) | `"superset"` (monotonic cursor — steps in order, extras interleaved OK)
- `maxExtraToolCalls`: `null` (default unbounded) | `0` | `N` — evaluated independently of order
- `argumentMatching`: `"partial"` (default; only expected keys checked; placeholder strings `"any"|"string"|"number"|"boolean"|"object"|"array"|"null"` act as type checks) | `"exact"` | `"ignore"`

Result: `{ missing, extra, outOfOrder, argumentMismatches, passed }` — note `outOfOrder` is always empty in the current implementation (kept for backward compat; order violations surface as missing/extra). Edges: `isNegativeTest: true` passes iff zero actual calls; a positive test with zero actual calls always fails, including the both-empty case.

## Layer C — deterministic predicates (@mcpjam/sdk/predicates) — 13 kinds

The CI-gate layer and best fit for a marketplace rubric:

| Predicate | Semantics |
|---|---|
| `toolCalledWith` | ≥ minCount calls matching `{toolName, args}` |
| `toolCalledAtLeastOnce` | tool called, args irrelevant |
| `toolNeverCalled` | forbidden-tool check |
| `firstToolWas` | first observed call |
| `responseContains` / `responseMatches` | final assistant message substring / regex |
| `noToolErrors` | no `isError: true` and no JSON-RPC/transport failure |
| `finalAssistantMessageNonEmpty` | non-whitespace |
| `tokenBudgetUnder` | strictly under, whole iteration |
| `widgetRendered` | ≥1 observation with `status === "rendered"` |
| `widgetRenderLatencyUnder` | every rendered observation mounted strictly under N ms |
| `widgetNoConsoleErrors` | no captured console errors |
| `turnCountUnder` | fewer than N user-role messages |

**Fail-closed rule** (grading-relevant): the widget predicates plus `tokenBudgetUnder` and `turnCountUnder` fail when the signal is absent — "an unmeasured budget is not a met budget." 11 of 13 are turn-scopable (`promptIndex`); token/turn budgets are iteration-level only. `RenderObservationStatus` enumerates every widget failure stage: `rendered | no_ui_resource | resource_read_failed | mount_failed | bridge_timeout | render_error | blank_screenshot | screenshot_failed | browser_unavailable`.

## Pass-criteria composition

`finalizePassedForEval` (eval-tool-execution.ts): (1) any failing predicate → false, independent of `failOnToolError`; (2) with `failOnToolError` active (default): any iteration error or tool-execution failure in the trace → false; (3) otherwise → `matchPassed`.

Tool failure classification distinguishes `protocol-error` (the call failed: transport/JSON-RPC error) from `content-error` (the tool ran and correctly reported a domain error via `isError: true`). **Both fail the gate by default** — a connector that correctly reports "no results found" as an MCP error fails a case whose trajectory was perfect. A rubric that wants to reward protocol-correct error reporting must set `failOnToolError: false` and use `noToolErrors` selectively.

## Metrics produced

- Per iteration: `passed`, `latencies` (`{e2eMs, llmMs, mcpMs}`), `tokens {total, input, output}`, `error?`, `retryCount?`, `prompts?`, `hostSnapshot?`.
- Per test (`EvalRunResult`): iterations/successes/failures, token usage with per-iteration arrays, latency stats `{min, max, mean, p50, p95, count}` for e2e/llm/mcp (no p99). Accessors: `accuracy()`, plus `recall()`/`precision()`/`truePositiveRate()` which are **all aliases for accuracy** in current code; `falsePositiveRate()` = failures/iterations (mislabeled — it's just the failure rate).
- Per suite: pooled iterations/accuracy/tokens/latency (drops the input/output token split).
- Run options: `iterations` (required), `concurrency` (default 5), `retries` (default 0, backoff 100·2^n ms), `timeoutMs` (default 30000, abort + 1s grace).
- Span capture (`eval-trace-spans.ts`): categories `step|llm|tool|error`, per-span tokens, `ttfcMs`, `mcpErrorCode` (JSON-RPC code from failed `tools/call`), message index ranges; multi-prompt runs merge with `prompt-N:` prefixes.

## What reaches MCPJam (`EvalResultInput`)

`caseTitle`, `query?`, `passed`, `durationMs?`, `provider?`, `model?`, `expectedToolCalls?`/`actualToolCalls?` (only `{toolName, arguments}` — no results, latency, or per-call errors; tool outcomes travel only via `trace.messages` and `trace.spans[].status`), `tokens?`, `error?`/`errorDetails?`, `trace?`, external IDs, `metadata?` (auto: retryCount, iterationNumber, testName), `isNegativeTest?`, `advancedConfig?`, `widgetSnapshots?`, `matchOptions?`.

`EvalWidgetSnapshotInput` is directly gradeable for connector CSP/permission hygiene: `widgetCsp` (connect/resource/frame/baseUri domains), `widgetPermissions` (camera/microphone/geolocation/clipboardWrite), `widgetPermissive`, `prefersBorder`, `widgetHtml`.

Run config: `passCriteria: { minimumPassRate }` (default 100), `failOnToolError` (default = strict), `ci` metadata (provider, pipelineId, jobId, runUrl, branch, commitSha), `serverReplayConfigs` — note **credentials (accessToken/refreshToken/clientId/clientSecret) travel to MCPJam on this path**.

Ingest: `POST /api/v1/projects/:id/eval-ingest/{report|runs/start|runs/iterations|runs/finalize}`, `sk_…` auth, chunked when large. Verdict: `result = passRate·100 >= minimumPassRate ? "passed" : "failed"`.

## CLI

`mcpjam eval …` subcommands are thin wrappers over the hosted platform — **there is no local runner**: create, list, run (async, returns runId), status, cancel, iterations, trace, steps, screenshot, video, get, update (`--min-accuracy`, `--tool-call-order any|in-order|exact`, `--arguments ignore|partial|exact`, `--extra-tool-calls`, `--judge on|off`, `--judge-model`, …), delete, schedule, environments, cases (list/get/run/create/update/delete/generate with `--mode normal|negative` and per-shape counts).

Vocabulary mismatch: CLI `--tool-call-order any|in-order|exact` vs SDK `ignore|superset|strict` — same concepts, different names across the boundary.

**Evals do not gate CI; conformance does.** Documented: "the eval verdict does not control the exit code — `eval run`/`eval status` exit non-zero on API, transport, and usage errors instead." The CI pattern polls `eval status --format json` and asserts `.run.result == "passed"` via jq. `docs/decisions/evals-execution-model.md` records this as an open decision (opened 2026-08-15, recommendation "local-first, hosted opt-in", not yet made).

⚠️ `cli/evals.json` is **dead** — its only in-repo reference is a marketing HTML mock. Do not build a rubric on its shape.

## Three things that will bite a 1900-connector rubric

1. `expectedToolCalls` on `EvalTestConfig` is inert — use `evaluateToolCalls` inside the test function, or predicates.
2. Default gating treats protocol-correct `isError: true` results identically to transport failures — decide whether the rubric rewards correct error reporting (the policy checklist says actionable errors are a PASS criterion, so it should).
3. For CI gating at scale: `protocol|apps|tasks|oauth conformance --reporter json-summary` + exit codes (0/1/3) is the load-bearing surface; eval verdicts need an explicit assertion on `run.result` or an SDK-side pass-rate check converted to an exit code.
