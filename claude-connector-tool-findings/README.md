# Claude connector tool findings

Step 1 of the connector-marketplace grading project: a review of everything that exists for conformance, security checks, review policy, and evals across this repo — captured 2026-08-19 as input to a grading rubric (step 2) for the 1900+ connectors in the Claude connector directory.

## Contents

| File | Covers |
|---|---|
| [01-policy-review-criteria.md](01-policy-review-criteria.md) | The Anthropic pre-submission checklist / review criteria: tool design, prompt-injection patterns, functional quality, API ownership, unsupported use cases, submission requirements |
| [02-oauth-conformance.md](02-oauth-conformance.md) | `sdk/src/oauth-conformance`: flow steps, the 9 negative/obligation security checks, auth strategies, profile schema, output shape, redaction, gaps |
| [03-apps-conformance.md](03-apps-conformance.md) | `sdk/src/apps-conformance`: 7 MCP Apps checks (UI tools, resources, CSP/permissions shape), 2026 protocol story, what is NOT checked, gaps |
| [04-tasks-conformance.md](04-tasks-conformance.md) | `sdk/src/tasks-conformance`: 8 task checks, wire resolution (extension/legacy/none), cheat vectors the tests pin, the 2026 `--tool-name` breakage |
| [05-protocol-conformance.md](05-protocol-conformance.md) | `sdk/src/mcp-conformance`: 36 protocol checks across 7 categories and 2 eras, the readiness advisory channel, and the shared scoring (95/5), outcome, redaction, and reporting infrastructure |
| [06-upstream-conformance-repo.md](06-upstream-conformance-repo.md) | The standalone `conformance/` repo (upstream modelcontextprotocol/conformance): SEP requirement corpus (~148 checks, ~100 documented exclusions), tier-check (SEP-1730), expected-failures model, plus `examples/conformance/basic` |
| [07-evals-capabilities.md](07-evals-capabilities.md) | The evals stack: three assertion layers (imperative, matcher, 13 predicates), pass-criteria composition, metrics, MCPJam reporting, CLI, and the gaps that bite at scale |
| [08-gaps-and-rubric-inputs.md](08-gaps-and-rubric-inputs.md) | Synthesis: policy-criterion → automation coverage map, severity-vocabulary decision, non-negotiable design rules from the code, tooling gaps, and the building blocks for the rubric CSV |

## Headline findings

1. **Four runnable suites exist** (protocol 36 checks, apps 7, tasks 8, OAuth 9 + flow), sharing one outcome vocabulary (`pass | fail | not-applicable | could-not-run`), one score model (95 MUST / 5 advice, caps 94/99, null when vacuous), CI exit codes (0/1/2/3), and pre-redacted JSON/JUnit reporters. These are the load-bearing automation for a marketplace sweep.
2. **The policy checklist is mostly NOT covered by existing automation.** Tool annotations, name length, read/write separation, injection patterns in descriptions, API ownership, and unsupported use cases all need a new static `tools/list` linter and/or LLM-assisted review — the biggest gap between "what reviewers test" and "what the tooling tests".
3. **"Did not run" must never read as "conformed"** — the codebase's hardest-won rule (encoded in the not-applicable / could-not-run split and exit code 3). The rubric must carry it.
4. **Evals cover functional quality** (per-tool success, error handling, response size, trajectories, widget CSP hygiene) but are hosted-only from the CLI, don't gate exit codes, and by default punish protocol-correct error responses — three things a grading pipeline must design around.
5. **Scores are client-assembled and forgeable**; grading for a directory is a third-party claim, so runs must be reviewer-executed (the score-sharing design doc says exactly this about badges).
