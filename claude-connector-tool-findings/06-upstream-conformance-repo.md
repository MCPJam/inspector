# Upstream conformance repo (conformance/) + basic example (examples/conformance/basic)

## Critical framing: two unrelated systems share the word "conformance"

| | `conformance/` (repo root) | `examples/conformance/basic` |
|---|---|---|
| Owner | Upstream `modelcontextprotocol/conformance` (Anthropic PBC, MIT) — a **nested standalone git clone**, not a submodule, not tracked by this repo. Version 0.2.0-alpha.11 | MCPJam's own `@mcpjam/sdk` (`file:../../../sdk`) |
| Tests | MCP **SDKs** (TypeScript, Python, Go, Rust, C#) as clients and servers | An arbitrary **MCP server endpoint** |
| Vocabulary | ~120 scenarios, `sep-NNNN-*` check IDs, ≈148 declared requirement checks | 36 protocol + 7 apps + 8 tasks + OAuth check IDs |

For grading 1900+ marketplace connectors, **the MCPJam SDK path is the relevant runner** (point at a URL, get a score). The upstream repo is the source of the spec-requirement corpus to derive rubric line items from.

## Upstream repo: purpose and invocation

Purpose (AGENTS.md): a harness exercising MCP SDK implementations against the protocol spec; success metric is **spec coverage**, not code coverage. Published as `@modelcontextprotocol/conformance`.

Three invocation paths:

1. **CLI**: `client --command "<cmd>" --scenario|--suite` (harness starts a test server, spawns your client with the server URL as final argv, sets `MCP_CONFORMANCE_SCENARIO`/`MCP_CONFORMANCE_CONTEXT`/`MCP_CONFORMANCE_PROTOCOL_VERSION` env vars); `server --url <url>` (server already running, harness connects as client); plus `authorization`, `list`, `tier-check`, `sdk`, `new-sep`, `traceability`. Client suites: `all, core, extensions, backcompat, auth, metadata, draft, sep-835`. Server suites: `active` (default, excludes pending+draft), `all, draft, pending`.
2. **GitHub Action** (`action.yml`): composite action — setup-node → `npm ci && npm run build` → `eval "node dist/index.js $ARGS"`. Inputs: `mode` (required), `url`, `command`, `expected-failures`, `suite`, `scenario`, `timeout`, `verbose`, `node-version`. ⚠️ It shell-interpolates `${{ inputs.* }}` into an `eval`'d string — command-injection surface if inputs come from untrusted PRs.
3. **`sdk` subcommand**: clones an SDK at a ref, builds it, runs the local conformance build against it. Known SDKs baked in: typescript-sdk (+v1), go-sdk, python-sdk (+v1), rust-sdk, csharp-sdk, with per-revision `specOverrides`.

## requirements/ — frozen scenario manifests

Only two files: `2025-11-25.yaml` and `2026-07-28.yaml`. They are *scenario manifests* ("which scenarios must pass to conform to revision X", frozen at ship date), not requirement text. Schema: `server:` list, `client:` list, `not_scored:` list of `{scenario, leg, reason, note}`. No authorization-server section by design (the spec puts AS implementation out of scope).

Key design point: **scenarios run at their revision's wire version** — dated revisions through 2025-11-25 use the stateful `initialize` handshake; 2026-07-28 is stateless with per-request `_meta`. A scenario in both sets must run twice; passing one wire says nothing about the other.

`not_scored` reasons: `extension` (SEP-1730: extensions never required for any tier), `added-after-release`, `pending` (reference fixture can't pass it yet).

Honesty caveat stated in-file: the 2025-11-25 set could not be frozen contemporaneously (the then-current release had no `--spec-version`); it's reconstructed, and several scored scenarios postdate the revision. The 2026-07-28 set is a faithful snapshot.

Contents summary: 2025-11-25 has 30 scored server scenarios (initialize, logging, ping, completion, 10 tools-call variants, elicitation SEPs, SSE multi-stream, 6 resources, 5 prompts, dns-rebinding-protection) + 19 client (initialize, tools_call, sse-retry, 15 `auth/*`). 2026-07-28 has 34 server (stateless replaces initialize; adds `sep-2164-resource-not-found`, `caching`, the 14-scenario `input-required-result-*` MRTR family; drops ping/logging/subscribe) + 32 client (adds header scenarios, six `auth/iss-*`, `json-schema-ref-no-deref`, more). Not-scored: 6 auth extensions, all 10 `tasks-*`, 2 SEP-2243 header scenarios.

## src/seps/*.yaml — the actual requirement corpus (rubric raw material)

15 files, one per SEP; each row = `{check: <id>, text: <verbatim RFC 2119 sentence>, url?}` or `{text, excluded: <why untestable>}`. **≈148 declared checks + ~100 documented exclusions.**

| SEP | Topic | Checks | Excluded |
|---|---|---|---|
| 837 | DCR application_type | 1 | 4 |
| 1932 | DPoP | 15 | 7 |
| 1933 | Workload Identity Federation | 8 | 3 |
| 2106 | JSON Schema 2020-12 | 4 | 4 |
| 2164 | Resource not-found errors | 2 | 1 |
| 2207 | Refresh tokens | 1 | 3 |
| 2243 | HTTP header standardization | 20 | 4 |
| 2260 | Standalone streams | 0 (all superseded by SEP-2322) | 12 |
| 2322 | Multi-round-trip requests | 17 | 16 |
| 2350 | Insufficient-scope re-auth | 1 | 2 |
| 2352 | AS binding | 3 | 3 |
| 2468 | iss validation | 6 | 3 |
| 2549 | Caching hints | 7 | 13 |
| 2575 | Stateless lifecycle | 22 | 13 |
| 2663 | Tasks extension | 41 | 12 |

The `excluded:` reasons are rubric-grade material in themselves: they enumerate which spec MUSTs are **not wire-observable** (key storage, UI behavior, internal state-keying, log output, intermediary behavior, client-side caching decisions). Any rubric line in those categories needs human review, not automation.

⚠️ `src/seps/traceability.json` (generated from a real suite run, consumed by plan.modelcontextprotocol.io for SEP-2484) is **stale**: SEPs 1932, 1933, 2663 have yaml files but no manifest entry, and the documented contract reads absence as "not started". Refresh is manual/scheduled, not a PR gate.

## src/ architecture (~42,700 LOC)

Runner (client/server/authorization-server) + scenario registry + a version-aware `Connection` abstraction (`connectStateful` for 2025-x, `connectStateless` for 2026-x — scenario code identical across wires; `extraHeaders` honored on stateless, throws on stateful so header tests can't silently no-op). HTTP only, no stdio. Every wire message additionally validated against the negotiated version's JSON Schema, emitting synthetic `wire-schema-valid` / `wire-schema-harness-error` checks.

Check model: `{id, name, description, status, timestamp, specReferences[], source?, details, metadata, errorMessage, logs[]}`, status ∈ `SUCCESS | FAILURE | WARNING | SKIPPED | INFO`.

Four conventions from AGENTS.md worth adopting in any rubric:
1. **Severity follows the spec keyword**: MUST/MUST NOT → FAILURE; SHOULD → WARNING — and CI treats WARNING as failure, so Tier 1 must satisfy SHOULDs too.
2. Same `id` for pass and fail — flip status, never mint `-success`/`-failure` slugs.
3. **A missing prerequisite is a failure, not a skip** ("SKIPPED reads as green in every consumer"); untestable checks carry `details.untestable: true`.
4. Fewer scenarios, more checks — merge scenarios that would always be implemented together.

## Expected-failures baseline and exit codes

YAML baseline lives in the implementation's repo; four-way matrix: fails+listed = 0 (expected), fails+unlisted = 1 (regression), **passes+listed = 1 (stale baseline — remove the entry)**, passes+unlisted = 0. Per-check granularity via `<scenario>:<check-id>`. Artifacts: `results/<scenario>-<timestamp>/checks.json` + stdout/stderr; no JUnit (listed as future work).

## tier-check — SEP-1730 gates

Tier 1 blockers (any one): server or client conformance pass rate < 1.0 or skipped; triage compliance < 0.9; any P0 unresolved > 7d; no stable release; spec-tracking fail; missing labels. Tier 2: both pass rates ≥ 0.8, P0 ≤ 14d, stable release. Else Tier 3. Relegation: Tier 1→2 if any test fails continuously 4 weeks; 2→3 if >20% fail 4 weeks. Governance findings shape the tier but never the exit code; judgment criteria are explicitly out of CLI scope (the repo ships an `mcp-sdk-tier-audit` Claude Code skill for those).

The repo also ships `new-sep` (scaffolds a sep-NNNN.yaml from a SEP PR's spec diff) and `review-scenario` skills — the requirement-traceability workflow is skill-assisted.

## The basic example (examples/conformance/basic)

- `protocol-suite.json`: `{name, serverUrl, runs: [{label, checkIds[]}]}` — selects 5 checks (`server-initialize`, `ping`, `tools-list`, `prompts-list`, `resources-list`); no `protocolVersion` pin → legacy era.
- `apps-suite.json`: different shape (`target` with exactly one of `url`/`command`, not `serverUrl`); no `checkIds` → all 7 apps checks.
- `mock-http-server.mjs`: minimal StreamableHTTP server with 2 tools (one carrying `_meta.ui.resourceUri` + visibility), 2 resources (one `ui://` widget with mime `text/html;profile=mcp-app` and `_meta.ui.{csp,permissions,prefersBorder}`), 1 prompt, `/healthz`, permissive CORS. This is the minimum surface a connector needs to score on the apps suite.
- `basic-conformance.test.ts`: spawns the server on port 3102 (JSON configs use 3101 so manual CLI runs don't collide), polls healthz, runs both suites via the SDK, asserts `passed`, writes JUnit + JSON reports to `reports/`.
- Config loading (`cli/src/lib/config-file.ts`) rejects unknown check IDs/categories/protocol versions, empty runs, and apps targets that don't provide exactly one of url/command.

⚠️ **The example README's CLI commands are broken**: it says `--format junit-xml`, but the CLI accepts only `json|human` for `--format` and explicitly errors telling you to use `--reporter junit-xml`. Also stale docs: `action.yml` defaults node 22 while READMEs say 20; SDK_INTEGRATION.md pins `@v0.1.10` vs README's `@v0.1.11` and lists an incomplete suite set.

## Rubric-relevant takeaways

1. Score bands (≥95 MUST-clean, ≤94 something failed/unmeasured, null = nothing applicable) are already designed for the grading use case — don't invent a new scale.
2. Exit code 3 (incomplete) must be a distinct rubric outcome: folding it into fail loses the actionable distinction; folding it into pass is how gaps hide.
3. Era pinning changes the check set — grade per pinned version or state the pin in the grade.
4. The SEP `excluded:` lists are the canonical "needs human review, not automation" boundary.
5. Upstream severity convention (MUST→FAILURE, SHOULD→WARNING, warnings still gate CI) differs from the SDK's 95/5 score split — a rubric should pick one severity philosophy and map both into it.
