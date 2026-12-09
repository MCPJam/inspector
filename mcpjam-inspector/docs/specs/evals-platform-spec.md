# Evals platform specification

| | |
|---|---|
| **Status** | Draft |
| **Date** | 2026-08-15 |
| **Primary user** | MCP server developer |
| **Buyer** | Engineering manager or platform lead |
| **Job** | Detect tool-selection, tool-result, and client-profile regressions before release |
| **Decisions** | [Execution model](../../../docs/decisions/evals-execution-model.md) · [Authentication and monetization](../decisions/evals-local-execution-monetization.md) |

## Product decision

MCPJam evals must provide one versioned suite format and one verdict contract across the CLI, SDK, and Inspector.

Every official eval run requires a project-scoped MCPJam API key. Local runs remain free. They consume zero MCPJam credits, use the developer's model credentials, and keep prompts, tool arguments, tool results, server credentials, and environment variables local unless the user selects an upload mode.

Paid execution against real MCP clients is outside this release. Local host-profile comparisons must be labeled as simulations.

## Current failure

| Attempt | Current result |
|---|---|
| Run the hosted evaluator against a stdio server | Rejected because the hosted runner cannot spawn the local process. |
| Fail CI when an eval fails | The command returns a run ID but does not map the eval verdict to the process exit code. |
| Review eval definitions in a pull request | No supported repository config exists. `cli/evals.json` is dead code referenced by a marketing mock. |
| Generate code-first evals | SDK cases are handwritten; no generator produces an editable starting suite. |
| Move a UI-authored suite into a repository | No export contract preserves suite and case identity across UI and repository runs. |

No path exists today that generates a repository-owned suite, runs it against the current checkout, returns a verdict through the process exit code, and hands the same result shape to CI or the Inspector.

## Users and purchase roles

| Role | Required outcome |
|---|---|
| MCP server developer | Generate and edit cases, run against stdio or localhost, and receive a local verdict before pushing code. |
| Engineering manager | Read a pull-request check that identifies failed cases without opening a trace viewer. |
| Product manager | Compare case outcomes across explicitly labeled simulated host profiles. |
| Platform lead | Apply project identity, credential scope, retention, and paid live-client policy across repositories. |

Employment status does not determine the plan. A company-employed developer running local evals uses the authenticated free product. A team requesting live-client execution, retained comparisons, official CI attestations, or organization policy uses a paid plan.

## System boundary

CI is an execution environment. A CI job invokes the CLI or SDK. There is no separate CI runner.

```mermaid
flowchart LR
  Key[Project-scoped API key]
  Suite[Versioned eval suite]

  subgraph Entry[Entry points]
    CLI[CLI]
    SDK[SDK]
    UI[Inspector]
  end

  CI[CI job] --> CLI
  CI --> SDK
  Key --> CLI
  Key --> SDK
  Key --> UI
  Suite --> CLI
  Suite --> SDK
  Suite --> UI

  CLI --> Runner[Shared predicate and verdict contract]
  SDK --> Runner
  UI --> Runner

  Runner --> Local[Local JSON and JUnit]
  Runner --> Exit[Process exit code]
  Runner --> Report[Optional MCPJam result upload]
```

### Responsibilities

| Component | Owns | Excludes |
|---|---|---|
| Inspector | Manual authoring, suite import/export, trace inspection, simulated-profile comparison | Exclusive ownership of suite definitions |
| CLI | API-key bootstrap, generation, local execution, reporters, process exit code | A thin trigger for hosted execution |
| SDK | Suite schema, predicate engine, verdict calculation, programmatic runner | A new general-purpose test framework |
| CI integration | Starting the server from the checked-out commit, invoking CLI or SDK, publishing local artifacts | A separate verdict implementation |
| MCPJam control plane | API-key validation, authorization ID, optional result storage, paid entitlement checks | Local server credentials and local model credentials |

## Requirements

### Authentication

| ID | Requirement |
|---|---|
| AUTH-1 | The CLI, Inspector eval surface, and official SDK runner reject a missing, invalid, expired, or revoked MCPJam API key before server connection or model calls. |
| AUTH-2 | Running `mcpjam eval run` without a key in an interactive terminal starts browser login, selects or creates an organization and project, issues a project-scoped API key, stores it in the operating-system credential manager, and resumes the same command. No manual copy is required. |
| AUTH-3 | SSH and remote-container sessions support device-code login. |
| AUTH-4 | CI reads a project-scoped key from `MCPJAM_API_KEY`. Missing and invalid keys return different stable error codes. |
| AUTH-5 | Credential resolution order is `MCPJAM_API_KEY`, system credential manager, then a credentials file with mode `0600`. |
| AUTH-6 | The CLI never prints a stored key in normal, JSON, verbose, or error output. The secret is not accepted as a command-line argument. |
| AUTH-7 | Free authorization records user, organization, project, runner version, config hash, and authorization ID. It reserves no credits. |
| AUTH-8 | The open-source SDK remains inspectable and forkable. The API-key requirement defines the official MCPJam runner. MCPJam does not own eval computation. |
| AUTH-9 | Credential validation precedes suite validation for official run commands. An authentication failure returns exit code `3` even when the suite is also invalid. |

### Suite generation

| ID | Requirement |
|---|---|
| GEN-1 | One CLI flow connects to an MCP server, discovers its tools and metadata, writes an editable suite file, runs it, and returns a verdict. |
| GEN-2 | Generated cases use names, IDs, resources, and prerequisites discovered from the connected server. A case does not depend on a fabricated workspace fixture. |
| GEN-3 | Generated workflows preserve stable discovery or prerequisite steps exposed by tool metadata. |
| GEN-4 | Generated cases isolate one attributable behavior. Long synthetic workflows are excluded unless the server requires the sequence. |
| GEN-5 | Generation excludes destructive mutations unless the user explicitly selects them and confirms the target. |
| GEN-6 | Server connection details can be imported from Cursor, Claude Desktop, and VS Code MCP configuration files. |
| GEN-7 | The generated file is owned by the repository: it can be edited, reviewed, and committed without regeneration. |

### Suite definition

| ID | Requirement |
|---|---|
| DEF-1 | The data format includes `schemaVersion`, `suiteId`, stable `caseId` values, server target, case input, predicates, repetitions, pass threshold, and reporting mode. |
| DEF-2 | `suiteId` and `caseId` survive text edits. Copying a case requires a new `caseId`. |
| DEF-3 | Data-defined and code-defined cases produce the same result envelope and use the same predicate engine. |
| DEF-4 | The existing SDK predicate schema remains the source of truth. This release adds no second assertion language. |
| DEF-5 | Each suite declares one canonical editor: repository or MCPJam project. The Inspector displays the source and does not silently write across that boundary. |
| DEF-6 | After authentication, unknown schema versions and unknown predicate kinds fail validation before server connection or model calls. |

### Execution

| ID | Requirement |
|---|---|
| RUN-1 | Local execution supports stdio, localhost HTTP, and private-network HTTP targets accessible from the developer's process. |
| RUN-2 | CI executes against the server built from the checked-out commit, including an unmerged pull request. |
| RUN-3 | CLI, SDK, and Inspector results use the same predicate version and verdict version. |
| RUN-4 | Repetitions and pass threshold are explicit suite inputs. For example, five repetitions with a threshold of `0.8` require four passing repetitions. |
| RUN-5 | Cancellation settles completed iterations, marks unstarted iterations as skipped, and returns a non-success execution status. |
| RUN-6 | Invalid config and server connection failure before the first model request consume zero MCPJam credits. |
| RUN-7 | Local BYOK execution consumes zero MCPJam credits. Managed models, graders, sandboxes, and live-client environments use separately itemized paid authorization. |

### Result contract

| ID | Requirement |
|---|---|
| RES-1 | Every result includes `suiteId`, `caseId`, config hash, authorization ID, project ID, runner version, verdict version, schema version, execution mode, reporting mode, and environment fidelity. |
| RES-2 | A result distinguishes `passed`, `failed`, `cancelled`, `setup_failed`, and `skipped`. |
| RES-3 | A failed predicate identifies the expected condition, observed value, relevant tool call, and iteration. |
| RES-4 | Local simulated-profile results use `executionMode: local` and `environmentFidelity: simulated`. They do not use a live-client label. |
| RES-5 | Repeating the same authorization or result submission with the same idempotency key does not create a second charge or result. |

### Privacy and reporting

| ID | Requirement |
|---|---|
| PRIV-1 | Apart from the API key in the authorization header, the authorization payload contains only user, organization, project, runner version, config hash, and authorization metadata. |
| PRIV-2 | `restricted` is the default for local runs. It keeps prompts, model responses, tool arguments, tool results, server URLs, bearer tokens, and environment variables local. |
| PRIV-3 | `summary` adds case hashes, verdicts, model and provider identity, token totals, latency totals, and permitted tool-name counts. |
| PRIV-4 | `traces` adds prompts, responses, tool arguments, tool results, errors, and spans after configured redaction. |
| PRIV-5 | The CLI prints the active reporting mode before execution. The Inspector displays the mode on every result. |
| PRIV-6 | Local JSON and JUnit output is available in every reporting mode. |
| PRIV-7 | A share link exposes only the stored reporting mode and redacted fields. It never exposes credentials or environment variables. |

### CI behavior

| ID | Requirement |
|---|---|
| CI-1 | Exit code `0` means the suite met its pass threshold. |
| CI-2 | Exit code `1` means execution completed and the eval verdict failed. |
| CI-3 | Exit code `2` means config or schema validation failed. |
| CI-4 | Exit code `3` means authentication or authorization failed. Machine-readable output distinguishes missing, invalid, expired, revoked, and insufficient-scope credentials. |
| CI-5 | Exit code `4` means server connection or setup failed before evaluation. |
| CI-6 | Exit code `5` means execution or required reporting failed without a valid eval verdict. |
| CI-7 | JSON and JUnit reporters are written before the process exits when a result exists. |
| CI-8 | A free authenticated run may fail a build and publish local CI artifacts. MCPJam-hosted checks, PR comments, retained baselines, and official attestations require the corresponding paid entitlement. |
| CI-9 | A PR comment updates one existing comment identified by project, repository, and check name. It does not add one comment per push. |

## Acceptance scenarios

| Scenario | Expected result |
|---|---|
| First local run without a key | Browser or device login creates and stores a project-scoped key, then the original command resumes. |
| Missing key in CI | No server or model call occurs; exit code is `3`; JSON error code is `auth_missing`. |
| Revoked key | No server or model call occurs; exit code is `3`; JSON error code is `auth_revoked`. |
| Stdio suite passes | Process exits `0`; JSON and JUnit contain the same passing case IDs. |
| One case misses its threshold | Process exits `1`; JUnit identifies the failed case and observed predicate value. |
| Invalid schema version with a valid key | Process exits `2` after authentication and before server connection or model calls. |
| Server cannot start | Process exits `4`; credit consumption is zero. |
| CLI and SDK run the same fixture | Result envelopes contain the same case verdicts, predicate version, and verdict version. |
| Restricted local run | Authorization metadata reaches MCPJam; prompts, tool arguments, and tool results remain local. |
| Simulated Cursor profile | Result and UI say `simulated`; neither says the suite ran inside Cursor. |
| Generated case needs a workspace ID | The case discovers the ID in an earlier step or is omitted; it does not contain a fabricated ID. |

## Success metrics

| Metric | Target |
|---|---|
| Login started → API key issued and stored | At least 85% |
| Install → first local verdict | Median at most 5 minutes; 90th percentile at most 10 minutes |
| First local verdict → second run within 7 days | At least 40% |
| Projects with a first verdict that add an eval job to CI | At least 40% within two quarters |
| CI runs whose process exit category matches the stored run status | 100% in release fixtures |
| Local simulated-profile results carrying a live-client fidelity label | 0 |

Account creation, suite count, and raw run count are diagnostic. None of them shows that a repository gained a working release gate.

## Out of scope

| Excluded capability | Reason |
|---|---|
| Execution inside real Claude Desktop, Cursor, VS Code, or other clients | Separate paid Live Client Matrix product. |
| Baseline regression diffing across branches | Requires stored baseline selection and retention policy. |
| Run-level cost, token, or latency budgets as CI gates | Per-case checks exist; aggregate gates require a separate contract. |
| Failing CI on simulated-profile divergence | Simulated profiles do not establish real-client behavior. |
| Scheduled monitoring, managed graders, and pinned sandboxes | Separate hosted capabilities and billing rules. |
| Python SDK or pytest plugin | TypeScript SDK and the data format are the first supported interfaces. |
| Two-way synchronization between Inspector edits and repository files | Each suite has one canonical editor in this release. |
| README badges | Does not affect suite generation, execution, or CI verdicts. |

## Open decisions

These decisions block implementation:

1. **Suite file format and location:** JSON, YAML, or TypeScript-backed data; default repository path; schema migration command.
2. **Code-defined case projection:** fields the Inspector can display for cases whose execution logic remains in TypeScript.
3. **Generated suite size:** default case count, per-tool cap, and behavior when discovery exposes more tools than the cap.
4. **Share-link policy:** default expiration, revocation, discoverability, and whether unauthenticated viewing is allowed.
5. **Authorization availability:** whether a recently validated API key permits a bounded grace period during a control-plane outage.
