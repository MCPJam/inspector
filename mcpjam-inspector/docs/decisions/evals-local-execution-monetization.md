# Decision companion: monetize live-client evidence, keep local verification free

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-08-15 |
| **Related decision** | [Where evals execute for CLI and CI runs](../../../docs/decisions/evals-execution-model.md) |
| **Primary decision** | Require an MCPJam API key for every official eval run, keep basic local evals free, and charge for live-client execution and managed team workflows |
| **Commercial priority** | Establish identity at eval activation, then monetize evidence that requires MCPJam-controlled client environments, orchestration, retention, or governance |

## Executive decision

MCPJam should adopt Option B from the related execution decision: local-first execution with an API key required for every official eval and managed execution as an explicit paid mode. This companion overrides the related decision's current Option A recommendation.

The following capabilities remain free:

- The local MCP client and Inspector.
- Basic local evals in the CLI and Inspector.
- Conformance and security checks.
- The open-source `@mcpjam/sdk` eval framework.
- Local JSON and JUnit output, verdict-driven exit codes, and local host-profile emulation.

Every official eval run requires an MCPJam account and API key. This applies to the CLI, the Inspector eval surface, and the official runner exposed by `@mcpjam/sdk`. Authentication identifies the user, organization, and project; it does not make a basic local run chargeable. Local BYOK evals consume zero MCPJam credits, require no credit reservation, and upload no trace unless the user selects a reporting mode. Developers supply their own model key and pay that provider directly.

The primary paid product is the **Live Client Matrix**: execute the same eval suite inside supported, real MCP client environments and compare the results by client. Paid plans also cover the managed capabilities that make those results useful to a team: retained history, shared baselines, CI attestations, GitHub checks, scheduled runs, hosted models and graders, pinned sandboxes, and organization policy.

When a key is missing in an interactive terminal, the CLI starts browser-assisted login, creates or selects a project, issues a project-scoped API key, stores it in the system credential manager, and resumes the original command. CI reads the same credential from `MCPJAM_API_KEY`. Credit authorization begins only when a command requests a paid service.

This decision selects Option B for identity but rejects the earlier B+ monetization proposal. Local BYOK iterations are not chargeable, and there is no one-time `Y` allowance for them.

## Strategy kernel

### Diagnosis

The critical challenge is preserving identity across the eval funnel without confusing authentication with payment. MCPJam needs to know which user, organization, and project initiated an official eval before the product can measure activation, connect local use to a team, apply abuse controls, or offer a paid next step.

The local runner, Inspector, conformance checks, and SDK execute on customer hardware at low MCPJam cost. The SDK is open source, so an API-key check does not prevent a fork or a different runner from reproducing the computation. The gate establishes identity for the official MCPJam workflow; it is not a claim that MCPJam owns the underlying ability to evaluate an MCP server.

Live-client execution has a different structure. A local host preset can approximate Claude Desktop, Cursor, VS Code, or another client, but it does not show what the server actually does inside those products. MCPJam can operate and verify live client environments, run the same cases across them, retain comparable evidence, and attach that evidence to a commit. Those controlled environments and durable results are the scarce product.

The chosen cost is an extra step before the first verdict. The product requirement is to reduce that step to browser login, automatic key issuance, secure storage, and command resume. The diagnosis needs review if key issuance or validation becomes the dominant cause of failed first evals, or if buyer research shows no meaningful willingness to pay for live-client evidence.

### Guiding policy

Require identity for every official MCPJam eval, keep basic local execution at zero price, and charge when MCPJam supplies client reality, managed compute, durable comparison, or organization governance.

This policy concentrates product work on a result a local script cannot reproduce cheaply: “this server passed these cases in these real clients at this commit.”

Therefore MCPJam should not:

- Treat authentication as proof of paid entitlement.
- Require a developer to visit Settings, manually copy a key, or restart the command after login.
- Meter local BYOK eval iterations.
- Put conformance, security checks, local export, secret redaction, or the eval SDK behind a paid plan.
- Describe host-profile emulation as live-client execution.
- Make trace upload a condition of using the free local tools.
- Claim that the API-key check prevents alternative open-source runners.
- Build a broad hosted eval platform before proving demand for the Live Client Matrix.

### Coherent actions

1. **Ship one-step API-key bootstrap.** Identity engineering owns browser login, project selection, project-scoped key issuance, secure storage, status, rotation, and command resume. Done means a developer with no key can run `mcpjam eval run`, authenticate once, and continue without copying a credential.
2. **Publish one authenticated runner contract.** Product and SDK engineering own a versioned config, predicate, verdict, result, identity, and environment-fidelity contract. Done means the CLI, Inspector, and SDK reject a missing or invalid key before model calls and produce comparable local results after authorization.
3. **Create a hard live-client boundary.** Evals engineering owns an execution mode that uses named, versioned, real client environments and labels every result with the client identity and fidelity. Done means a paid matrix result cannot be confused with an authenticated free local result.
4. **Package and validate the matrix before pricing it.** Product, research, and GTM own two paid concept cards, 15–25 buyer interviews per paid segment, and at least five paid pilots or signed purchase commitments at named prices.
5. **Instrument the identity-to-paid handoff.** Growth and data engineering own events from login start through key issuance, first local verdict, first paid matrix, repeat matrix use, CI attachment, and renewal. Done means authentication completion, local activation, and paid conversion appear as separate cohorts.

The first proximate objective is a paid Live Client Matrix pilot using one suite across at least three supported clients, with the same cases and a per-client evidence record.

## Product boundary

### Free local product

With a valid MCPJam API key, “basic local evals” means the developer can:

- Connect to stdio, localhost, and private-network MCP servers from their own machine.
- Author cases in code or config.
- Run an agent loop locally with their own model credentials.
- Apply the shared predicate and verdict engine.
- Run protocol, Apps, Tasks, OAuth, conformance, and security checks supported by the local connection.
- Emulate one or more published host profiles locally.
- Produce local JSON and JUnit reports and a verdict-driven process exit code.
- Inspect prompts, tool calls, results, and errors locally.

Local profile emulation may compare multiple client configurations for free. The UI and result schema must label those columns **simulated profiles**. A simulated profile does not carry a claim that MCPJam executed the suite inside the named client.

Every official run validates the API key and receives an authorization ID before model calls. The authorization record contains user, organization, project, runner version, and configuration hash. It does not require prompts, tool arguments, tool results, server credentials, or environment variables. A summary or full trace is uploaded only under the selected reporting mode. Authentication does not convert a local iteration into paid usage.

### Paid Live Client Matrix

A Live Client Matrix run:

- Executes the selected suite in two or more named live client environments, or in one live client when the customer needs a verified client-specific result.
- Pins or records the client name, version, platform, capability profile, runner version, and verdict version.
- Preserves a per-case, per-client result rather than collapsing differences into one score.
- Produces a matrix that identifies client-specific failures and links each cell to its evidence.
- Can attach an accepted result to a repository, commit, pull request, baseline, or organization policy.
- Uses MCPJam authorization, orchestration, and settlement because MCPJam supplies the controlled environments.

The paid claim is narrow: MCPJam executed and recorded the case in the stated client environment. It is not a general certification that the server is secure, correct, or compatible with every client version.

### Supporting paid capabilities

| Capability | Why it is paid |
|---|---|
| Retained matrix history and shared baselines | MCPJam stores comparable results and computes changes across commits and client versions. |
| CI attestation, GitHub checks, and PR comments | The result becomes a repository-governance artifact rather than a local file. |
| Scheduled client monitoring | MCPJam supplies recurring orchestration and detects behavior changes after client updates. |
| Hosted models and AI graders | MCPJam pays provider and grader costs. |
| Pinned sandboxes and hosted server builds | MCPJam supplies reproducible infrastructure and build isolation. |
| Roles, SSO, policy, audit retention, and private connectivity | MCPJam supplies organization controls and contracted operations. |

## Packaging recommendation

The packages segment customers by the evidence they need, not only by company size.

| Package | Buyer and job | Included leaders | Meter |
|---|---|---|---|
| **Community — free** | An MCP developer needs fast feedback before sharing a change. | Authenticated local client and Inspector evals, conformance and security checks, open-source SDK, local reports. | API key required; zero MCPJam credits for local runs. Customer pays its model provider. |
| **Team — paid** | An engineering manager needs evidence that a server behaves consistently in the clients customers use. | Live Client Matrix, retained comparisons, shared baselines, CI attestation, GitHub checks. | Subscription with included live-client usage; explicit overage after the allowance. |
| **Enterprise — paid** | A platform lead needs controlled execution and organization policy across many servers and teams. | Team leaders plus SSO, roles, audit retention, policy, committed capacity, private connectivity, and contracted support. | Annual commitment with included usage and negotiated overage. |

Managed models, AI graders, pinned sandboxes, and high-frequency schedules should be itemized add-ons when their cost or price metric differs from live-client execution.

### Leader, filler, and killer classification

| Capability | Classification | Packaging consequence |
|---|---|---|
| Fast local verdict | Leader for individual developers | Keep free; it drives adoption of the SDK and Inspector. |
| Live execution across real clients | Leader for engineering teams | Center the Team package and pricing research on it. |
| CI attestation and regression history | Leader for engineering managers | Bundle with the matrix when research shows the same buyer owns both. |
| SSO, policy, audit retention, private connectivity | Leader for platform and enterprise buyers | Reserve for Enterprise. |
| AI-written summary | Filler until research shows incremental willingness to pay | Include only when its compute cost and usage justify it. |
| Manual API-key provisioning | Killer for the free developer segment | Issue and store the key during browser login, then resume the eval command. |
| Per-local-iteration credits | Killer for BYOK users who already pay the model provider | Do not meter. |
| Paid conformance or security basics | Trust killer across segments | Keep the checks free; charge for scheduled governance and retained evidence instead. |
| Mandatory trace upload | Privacy killer for private-server users | Keep local by default; require an explicit reporting choice for paid runs. |

## Monetization model

The recommended starting hypothesis is a hybrid model:

- A recurring Team or Enterprise subscription pays for collaboration, retained results, CI integration, and access to the live-client service.
- The subscription includes a predictable monthly allowance for live-client execution.
- Usage above the allowance spends credits or appears as a contracted overage.
- Hosted models, graders, sandboxes, and schedules add their own transparent compute charges on the same bill.

The candidate usage unit is one completed **live-client matrix cell**:

`one case × one live client × one target model × one completed repetition`

For example, 12 cases across 3 live clients with 2 repetitions produce 72 cells. The CLI must show that multiplication and the maximum charge before the paid run starts.

This metric remains a hypothesis. Research must compare it with two alternatives:

1. A flat monthly allowance based on live-client run groups.
2. Client-environment minutes with a minimum charge per matrix.

The selected metric must pass five tests: it tracks customer value, customers can forecast it, buyers recognize it, both sides can audit it, and it does not discourage useful testing.

### Charging rules for paid execution

| Event | Charge |
|---|---|
| Local eval or local simulated-profile matrix | Free from MCPJam. |
| Conformance or security check executed locally | Free from MCPJam. |
| Live-client matrix cell completes | Candidate matrix-cell rate. |
| Invalid config or provisioning failure before execution | No usage charge. |
| MCPJam-caused retry | No additional charge. |
| User-requested repetition or retry | Charge the additional completed cell. |
| Managed model, grader, or sandbox used | Itemized compute charge shown before execution. |
| CI attestation for an accepted paid matrix | Plan entitlement, not a second per-result meter. |

The platform should reserve the maximum paid usage before provisioning live clients, settle completed cells, and release unused capacity. It must not interrupt an active matrix for payment.

## Authentication and privacy

Every official eval run requires a valid MCPJam API key. Opening the local client or Inspector does not require a key; starting an eval does. Standalone conformance and security checks remain free and may use their existing access model.

When `mcpjam eval run` cannot resolve a key in an interactive terminal, it must bootstrap identity and resume:

```text
$ mcpjam eval run

Sign in to MCPJam to run evals.
Opening https://app.mcpjam.com/cli/login ...

✓ Signed in as prathmesh@example.com
✓ API key created for MCPJam/inspector
✓ Key stored in macOS Keychain

Running 12 cases locally — 0 MCPJam credits
```

The browser flow uses PKCE with a one-time code and supports device-code login for SSH sessions and remote containers. It handles signup or login, organization selection, project selection or creation, consent, key issuance, and return to the CLI. The long-lived key must not appear in a callback URL.

Credential resolution order:

1. `MCPJAM_API_KEY` when explicitly supplied by the environment.
2. macOS Keychain, Windows Credential Manager, or Linux Secret Service.
3. A credentials file with mode `0600` when no system credential manager is available.

The CLI must provide:

```bash
mcpjam login
mcpjam auth status
mcpjam auth key create --name laptop --project inspector
mcpjam auth key list
mcpjam auth key revoke <key-id>
mcpjam logout
```

The dashboard must expose a single “Create API key” action with project and scope selection. The key is displayed once. The CLI must never print a stored key in normal, JSON, verbose, or error output, and commands must not accept the secret as a command-line argument.

Interactive keys default to project scope and include `evals:local`. Paid workflows require additional scopes such as `evals:live-client`, `evals:report`, and `evals:ci`. CI reads a project-scoped key from `MCPJAM_API_KEY`; GitHub OIDC may replace stored CI keys later.

Missing, invalid, expired, or revoked keys fail before config execution, server connection, or model calls. Ordinary eval execution therefore requires control-plane access for authorization. A disconnected enterprise mode requires a separate signed, bounded authorization design.

Authentication sends only the minimum authorization record. Local runs keep server URLs, bearer tokens, environment variables, prompts, tool arguments, and tool results on the developer's machine unless the developer explicitly uploads them.

Paid runs require a reporting policy because MCPJam executes the client environment:

- **Summary:** case hashes, verdicts, client and model identity, token and latency totals, config and commit hashes, and environment-fidelity metadata.
- **Traces:** summary plus prompts, responses, tool arguments, tool results, errors, and spans after configured redaction.
- **Restricted:** the minimum evidence required for settlement and the contracted attestation. The dashboard must state that detailed verdict evidence is unavailable.

The paid run screen must state which data enters the live client environment, which data MCPJam retains, and how long it is retained.

## Shared execution and result contracts

Local and paid runners may use different orchestration, but they must share:

- Eval config schema and schema version.
- Predicate engine.
- Verdict boundary and verdict version.
- Result and trace envelopes.
- Redaction policy representation.
- Environment-fidelity representation.

Every result must distinguish execution from emulation:

```json
{
  "executionMode": "live-client",
  "clientId": "client_123",
  "clientVersion": "1.2.3",
  "runnerVersion": "3.20.0",
  "verdictVersion": "1",
  "configSchemaVersion": "1",
  "configHash": "sha256:...",
  "reportingMode": "summary",
  "environmentFidelity": "verified-live",
  "authorizationId": "authz_789"
}
```

A local preset result uses `executionMode: "local"` and an environment-fidelity value that states it is simulated. It must not reuse `verified-live`.

Every local result also carries the project and authorization identity:

```json
{
  "executionMode": "local",
  "projectId": "project_456",
  "authorizationId": "authz_789",
  "reportingMode": "restricted",
  "environmentFidelity": "simulated"
}
```

## Willingness-to-pay validation

Price research should focus on the two buyers with a paid job:

1. Engineering managers responsible for compatibility regressions and release confidence.
2. Platform or developer-tool leaders responsible for client coverage, policy, and audit evidence.

Interview 15–25 economic buyers in each segment. Interview individual developers separately to verify the free product and upgrade moment, but do not infer Team willingness to pay from developer interviews.

Show a concrete matrix result and two package cards before asking about price. Each conversation should include:

- Current spending on manual client testing, test devices, release delays, and compatibility incidents.
- The acceptable, expensive, and prohibitive monthly price for the package.
- Purchase probability at two or three named prices; count only top-box responses as strong intent.
- A forced trade-off between more live clients, more run volume, retained history, and CI attestation.
- A choice between subscription plus included usage, a lower subscription plus overage, and a flat monthly package.
- A named-price pilot or purchase commitment as the behavioral check on stated willingness to pay.

Research must answer these questions before billing scope freezes:

- Is the Live Client Matrix itself the Team leader, or is CI attestation required to complete the value proposition?
- Which clients account for most willingness to pay?
- Does value track matrix cells, run groups, client coverage, repositories, or avoided release work?
- Which capabilities are killers when bundled into Team?
- What usage allowance permits normal release testing without surprise overage?
- Does Enterprise need a different metric, such as committed client capacity or active repositories?

## Failure modes to monitor

| Monetization failure | Signal in this product | Response |
|---|---|---|
| **Feature shock** | Team includes unrelated hosted features, the price rises, and buyers only ask for the matrix. | Remove unrelated features or sell them as add-ons. |
| **Minivation** | Paid pilots accept immediately, show no price resistance, and quantify incident or release costs far above the package price. | Re-test higher price points and stronger client-coverage packages. |
| **Hidden gem** | Live-client runs drive release decisions but remain buried inside a generic credit bundle. | Make the matrix the named product and assign a monetization owner. |
| **Undead** | Key creation is manual, login failures dominate support, and authenticated users still find no paid reason to expand. | Fix issuance and command resume; keep identity separate from paid packaging. |

## Measurement and launch discipline

Measure separate funnels:

- Install to login started.
- Login started to account and project selected.
- Project selected to API key issued and stored.
- API key issued to first local connection.
- First local connection to first local verdict.
- First local verdict to a second local run.
- First local verdict to first paid matrix estimate.
- Estimate to first paid matrix.
- First paid matrix to a second matrix within 30 days.
- Matrix use to CI attachment.
- Paid project retention, included-usage consumption, overage, and expansion.

Do not count account creation as activation. The first local verdict is product activation. The first accepted live-client matrix is paid activation.

Before beta, set day-30, day-60, and day-90 thresholds for paid activation, repeat matrix use, CI attachment, completion rate, estimate accuracy, support contacts about billing, and confusion between simulated and live results. A low conversion rate does not justify shrinking the free product until login friction, client coverage, package value, and price have been evaluated separately.

## Rollout

### Phase 1: identity and free local foundation

- Extract or formalize the shared runner, predicate, verdict, and result contracts.
- Add browser login, device-code fallback, project selection, automatic API-key issuance, secure storage, rotation, and revocation.
- Require valid project-scoped API keys before CLI, Inspector, or SDK eval execution.
- Run stdio and localhost targets locally at zero MCPJam credits after authorization.
- Ship local JSON/JUnit output and verdict-driven exit codes.
- Keep conformance, security checks, host-profile emulation, and the SDK free.

### Phase 2: paid matrix pilot

- Support at least three named live client environments.
- Record client version and verified-live fidelity on every result.
- Add pre-run estimates, authorization, usage reservation, and settlement for live-client execution only.
- Enroll at least five design partners at named pilot prices.

### Phase 3: team workflow

- Add retained matrix history, shared baselines, CI attestations, GitHub checks, and PR comments.
- Test whether those capabilities belong in Team or as separate add-ons.
- Add spend alerts, caps, and organization-level overage policy.

### Phase 4: enterprise and managed compute

- Add SSO, roles, audit retention, private connectivity, and committed capacity after buyer validation.
- Add managed models, graders, pinned sandboxes, and schedules with itemized charges.

## Acceptance criteria

This decision is ready for implementation when:

- Every CLI, Inspector, and official SDK eval run rejects a missing, invalid, expired, or revoked API key before model calls.
- A new interactive user can start an eval, complete browser or device login, receive a project-scoped API key, store it securely, and resume the original command without copying the key.
- Local conformance, security checks, simulated profiles, JSON/JUnit export, and the SDK remain available without a paid entitlement; eval execution still requires identity.
- The product visibly distinguishes simulated profiles from verified live clients.
- Free authorization establishes identity without reserving credits; paid authorization adds entitlement and credit checks for live-client or managed-service actions.
- A paid run shows client count, case count, repetitions, maximum usage, compute charges, and balance impact before execution.
- Provisioning and setup failures settle at zero usage.
- Local and live-client results share versioned predicates and verdicts while reporting distinct environment fidelity.
- Server credentials are absent from summary reports and authorization requests.
- At least 15–25 economic buyers per paid segment complete willingness-to-pay research.
- At least five design partners accept a named pilot price or sign an equivalent purchase commitment.
- Exact launch thresholds and responses are agreed before beta.

## Readiness assessment

### Strategy: 8/10

Seven of the eight strategy checks pass. The document names the critical challenge, chooses a guiding policy, coordinates five actions, exploits MCPJam's live-environment asymmetry, sets a proximate objective, and states what not to do. The missing check is an explicit create-destroy review by someone arguing that live-client evidence is not the right paid leader.

To reach 10/10, assign that review, record the strongest alternative diagnosis, and define the evidence that selects between them.

### Monetization: 7/10

The authenticated-free and paid segments are distinct, the paid leader is named, manual key provisioning is removed, and the proposed hybrid model separates subscription value from variable compute. The score stops at 7 because the activation cost of mandatory identity, willingness to pay, the usage metric, included allowance, package price, and live-client coverage have not been validated with economic buyers.

To reach 10/10, complete the segment research, secure named-price commitments, choose the metric from evidence, classify each paid feature by segment, and set day-30, day-60, and day-90 response thresholds before launch.
