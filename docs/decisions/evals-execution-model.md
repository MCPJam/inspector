# Decision: where evals execute for CLI and CI runs

| | |
|---|---|
| **Status** | Open |
| **Decision** | Not yet made |
| **Date opened** | 2026-08-15 |
| **Blocks** | The evals product spec covering SDK, CLI, UI, and CI/CD |

## The question

When a developer types `mcpjam eval run` on their laptop, or a CI job runs evals against a pull request, does the agent loop execute in that process, or on MCPJam's servers?

This is not a style preference. It determines which developers can use the product at all, what usage MCPJam can observe, and which side of the product carries revenue.

## Why this is open

MCPJam has already shipped two execution models. They share no runner, no config file, no verdict contract, and no exit code.

| | `@mcpjam/sdk` | `mcpjam eval run` |
|---|---|---|
| Where the agent loop runs | The developer's process | MCPJam infrastructure |
| LLM keys | The developer's own | Platform credits or BYOK |
| Config file | None | `eval create --file`, no published schema |
| Exit code reflects the verdict | No | No |
| stdio servers | Supported | Rejected before any write |
| Reaches the platform | Upload via `reportEvalResults` | Native |

Neither path currently fails a build on a failing eval. `cli/evals.json` exists on disk but is dead: its only reference anywhere in the repository is inside a marketing HTML mock.

The spec cannot define a config format, an exit code contract, or a CI action until this is settled, because all three have different shapes depending on the answer.

## Options

**A. Local-first, hosted opt-in.** Extract the runner out of `mcpjam-inspector/server/services/evals-runner.ts` into a package the CLI and SDK both call. `mcpjam eval run` executes locally with the developer's own LLM keys and uploads results. `--hosted` routes execution to the platform for cross-host matrices and pinned sandbox environments.

**B. Local-first, API key required.** The same extraction, with no anonymous path. Every run authenticates before it starts.

**C. Hosted-only.** No extraction. Add `--wait`, verdict-driven exit codes, and reporters to the existing trigger. The runner stays where it is.

## Tradeoffs

| Dimension | A: Local-first, hosted opt-in | B: Local-first, key required | C: Hosted-only |
|---|---|---|---|
| stdio servers | Works | Works | Blocked |
| localhost servers | Works | Works | Blocked |
| Evals against an unmerged PR | Works, against the binary built on the runner | Works | Only through the GitHub Checks worker, which builds the PR server in an E2B sandbox. Platform-driven, not developer-driven. |
| Offline or air-gapped | Works | Blocked | Blocked |
| Customer secrets leave their network | No | No | Yes. Server bearer tokens reach MCPJam. |
| Usage telemetry | Partial. Anonymous runs are invisible. Linked runs report verdicts, tool calls, tokens, and CI metadata. | Complete at the run level, since every run authenticates. Full transcripts still arrive only on upload. | Complete. Every span, tool call, token, and transcript. |
| Revenue mechanic | Indirect. History, baselines, cross-host, environments, team seats, PR comments. Execution free, insight paid. | Same as A, with a cleaner activation funnel. | Direct and metered. 1 credit = $0.01 per iteration, and CI volume compounds the bill. |
| Time to first successful run | Under a minute, no account | Account and key first | Account, project, and an HTTP-reachable server first |
| Cross-host matrix from CI | Only via `--hosted` | Only via `--hosted` | Native |
| Pinned E2B sandbox reproducibility | Not achievable locally. Reported as `environmentFidelity: "partial"`. | Same as A | Exact |
| Engineering cost | Highest. Runner extraction plus a supported package boundary. | Same as A | Low. Days rather than a quarter. |
| Ongoing cost | Version skew between the SDK predicate engine and the platform's. Parity fixtures exist but the surface grows. | Same as A | None. One runner. |

## What each option gets complained about

**A and B.** "Local and hosted disagree." Model routing differs under the developer's own provider key, and no pinned sandbox exists locally. This is the problem `docs/code-first-evals-environments-design.md` already analyzed, and its recommendation was to report an explicit fidelity verdict rather than smooth the difference over. Secondary friction: the developer must bring an LLM key, which is setup work plus real cost on their card.

**B additionally.** No zero-friction trial and no offline story. A developer evaluating MCPJam has to create an account before the first run produces anything.

**C.** "It cannot run my server," encountered in the first minute, because most MCP servers under development are stdio. Then "I cannot test my PR." Then, from the Platform Integration Lead persona, "we are not sending an internal server's bearer token to your cloud." Then "why does running tests cost money," which runs against a strong developer expectation that a test runner is free and the dashboard is paid.

## What this decision does not change

Worth stating plainly, because the options are easy to read as broader than they are.

- Hosted execution continues to exist under every option. Cross-host matrices, named environments with revision pinning and 409 drift detection, sandbox image pins, and scheduled monitors are unaffected.
- The UI eval playground is unaffected. It authors and runs hosted suites in all three options.
- The predicate engine is already shared between the Inspector runner and the CLI. No option forks evaluation semantics.
- The GitHub Checks worker keeps its current behavior, including building a PR's server in a disposable sandbox.

The decision is narrowly about where the agent loop runs when a developer or a CI job invokes evals from a terminal.

## The structural asymmetry

Hosted execution produces complete data on fewer users. Local execution produces partial data on many more users.

The GTM sequence in the ICP document is to land with the MCP Server Developer bottom-up, then expand to the PM and EM who approve spend. Under that sequence, the quantity to maximize at the CLI layer is repository penetration, and the quantity to monetize is what the PM and EM need: history, comparison, and reporting that reaches people who did not run the eval themselves.

The counter-argument is real and should not be dismissed. Every differentiated feature MCPJam has built lives on the hosted side, and that is where money flows today. Choosing local execution removes none of it, but it does mean the CLI stops being the front door to it.

## Recommendation

**Option A.**

1. stdio servers and pre-merge PR builds are not edge cases. They are the two most common shapes of "I want to evaluate my MCP server," and Option C serves neither.
2. Reporting is a better capture surface than execution. `reportEvalResults` already uploads verdicts, tool calls, tokens, and CI metadata, and already prints a run URL. A free runner with excellent reporting captures more total usage than a gated runner does.
3. Option B trades the entire zero-friction trial for telemetry that Option A largely recovers once a project is linked. A one-time prompt to link on first run gets most of the funnel without costing the trial.
4. `--hosted` preserves the metered path for the cases where hosted execution is genuinely better, so this is additive to revenue rather than a replacement for it.

Concretely: `mcpjam eval run` works with no account and produces a local report plus an exit code. It prompts once to link a project. Linked runs upload. `--hosted` routes execution to the platform.

## Consequences if A is chosen

- The runner extraction becomes the largest engineering item in the evals spec, and the spec should say so rather than burying it.
- `buildEvalIterationVerdict()` must be preserved as the single verdict boundary in the extracted package, not reimplemented alongside it. A second verdict implementation is the failure mode that makes local and hosted results genuinely incomparable rather than merely differently pinned.
- Local runs report environment fidelity as a sibling field, never as `configSnapshot.environmentRef`. This follows the hard rule already established in the environments design note: a code-first result must never be indistinguishable from a hosted run's environment reference.
- Predicate parity between the SDK engine and the platform becomes a permanent maintenance obligation, enforced by the existing fixture tests.
- Pricing needs a story for what the free tier is once execution is free. That question is out of scope here and should be answered before the spec ships.

## Evidence

Claims above were verified against the repository on 2026-08-15.

| Claim | Source |
|---|---|
| stdio servers rejected by the hosted path | `sdk/src/platform/operations.ts:342`, message "stdio servers are not supported on the hosted platform" |
| Hosted runner location and size | `mcpjam-inspector/server/services/evals-runner.ts` (3,766 lines) |
| Verdict boundary | `mcpjam-inspector/server/services/evals/iteration-verdict.ts`, `buildEvalIterationVerdict()` |
| Shared predicate engine, 13 kinds | `sdk/src/predicates/types.ts` |
| Predicate parity enforcement | `sdk/tests/fixtures/predicates-parity-fixtures.json` |
| Result upload and printed run URL | `sdk/src/report-eval-results.ts` |
| CI metadata captured on upload | `EvalCiMetadata` on `testSuiteRun.ciMetadata` |
| Eval verdict does not affect CLI exit code | `docs/cli/ci.mdx` |
| Credit rate | `docs/inspector/evals.mdx:183`, "1 credit = $0.01" |
| Eval iteration quota | `mcpjam-inspector/client/src/hooks/use-eval-iteration-quota.ts` |
| API key rate limit | `docs/reference/api-keys.mdx:25`, 60/min with burst 10 |
| Environment fidelity rule and sandbox pin analysis | `docs/code-first-evals-environments-design.md` |
| GitHub Checks worker builds PR servers in a sandbox | `mcpjam-inspector/server/services/github-checks-worker.ts` |
| `cli/evals.json` is dead | Only reference in the repository is `cicd_pipeline_visual_light.html` |
