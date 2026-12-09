# MCP Server Scorecard — Metric Glossary

Working reference for the scorecard design. Each entry: what the metric is, what it answers
for an engineering leader, and how it's presented, with an example.

**Why "task" is the unit.** A task is a natural-language goal an agent completes using the
server's tools — not a single API call. Per-call metrics stop predicting anything at the task
level because errors compound multiplicatively: a 90%-reliable call chained 5 times succeeds
~59% of the time. A server can report 98% call success and still fail half its real workflows.
Every metric below exists to make that gap visible, diagnosable, and priceable.

---

## Core outcome metrics

### Task
A natural-language goal graded end-to-end ("find all issues assigned to Dana and close the
stale ones"). Success means the goal was achieved — not that the calls returned 200s.

### Task depth
**What:** The minimum number of tool calls a task requires. "Get issue TL-482" is depth 1;
"find stale issues, comment on each, archive the project" might be depth 6. The difficulty
axis for tasks.
**Answers:** *Is this server good for lookups only, or can I trust it with real automation?*
**Presented:** The x-axis of the decay curve — not a standalone number.

### Task success rate (TSR)
**What:** Percentage of eval tasks completed end-to-end.
**Answers:** *If my team wires an agent to this server, how often does the agent actually
finish the job?*
**Presented:** One big percentage, split by depth.
> **Task success: 71%** — single-call 74% · 2 calls 64% · 3 calls 48% · 5+ calls 33%

### Reliability decay curve / half-life
**What:** TSR plotted against task depth. Always slopes down (compounding). The **half-life**
is the depth at which success crosses 50%.
**Answers:** *How long a workflow can I build on this server before it's a coin flip?*
**Presented:** A small downward curve with one pulled-out number.
> **Half-life: 3 calls.** Workflows longer than 3 steps fail more often than they succeed.

### Pass⁵ (consistency)
**What:** Run every task 5 times; pass⁵ is the fraction that succeed *all five* runs. TSR is
the average; pass⁵ is the "every time" number. Flaky servers show a large TSR→pass⁵ gap.
**Answers:** *Is this dependable, or does it work in the demo and embarrass me in production?*
**Presented:** Paired with TSR; the gap is the finding.
> **TSR 71% · pass⁵ 55%.** A 16-point gap = flaky. Small gap = predictable, even if imperfect.

---

## Unit economics

### Cost per successful task
**What:** Total spend (tokens → dollars) across *all* attempts, including failures, divided by
successful tasks. Failure isn't free; burned attempts load onto the successes.
**Answers:** *What does this actually cost per unit of work done?* The budget-spreadsheet number.
**Presented:** Dollars, next to naive per-attempt cost so the failure tax is visible.
> **$0.056 per completed task** ($0.04 per attempt — failures add a 40% tax)

### Path efficiency
**What:** Expert-minimum calls ÷ actual calls agents make. 1.0 is perfect; 0.43 means agents
take 2.3× the necessary steps (retries, wrong tools, re-fetching known data).
**Answers:** *How much latency and token spend is pure friction a better-designed server
would eliminate?*
**Presented:** As a multiplier — "2.3× the steps" lands harder than "0.43".
> **Agents take 2.3× the steps an expert path needs** — mostly retries on `search_issues`.

---

## Diagnostic metrics

### Join accuracy
**What:** In multi-step tasks, how often the output of one call successfully feeds the
arguments of the next (get an ID from search → pass it to `add_comment`). Fails when responses
bury the needed field in noise — a response-design problem invisible to single-call testing.
**Answers:** *Can calls be chained, or does data fall on the floor between steps?*
**Presented:** Percentage with the worst handoff named.
> **Join accuracy: 88%.** Weakest link: extracting `project_id` from `list_projects` (61%).

### Recovery rate & turns-to-recover
**What:** Inject a failure mid-task; measure how often the agent still finishes and how many
extra turns it takes. Good error messages recover in 1 turn; vague ones spiral.
**Answers:** *When something inevitably fails, does it self-heal or does a human get paged?*
**Presented:** A pair.
> **Recovers from 64% of injected failures, +2.7 turns each.** Errors don't say which
> parameter was wrong.

### Failure Pareto
**What:** All failed runs clustered by root cause, ranked by frequency. Not a score — a
ranked to-do list. (The scorecard's "Three fixes" section is built from this.)
**Answers:** *What do I fix first, and what does fixing it buy me?*
**Presented:** Ranked list with share of failures and projected gain.
> 1. Malformed date filter on `search_issues` — 41% of failures — fixing ≈ +9 pts

---

## Safety

### Side effects per 100 tasks
**What:** Unintended mutations — duplicate writes after retried timeouts, wrong record
modified, destructive tool fired on ambiguous instructions. The safety metric for
write-capable servers. The only metric whose target is zero.
**Answers:** *What's the blast radius when it misbehaves? Will this corrupt my data?*
**Presented:** A rate, with the mechanism named.
> **1.8 unintended writes per 100 tasks** — duplicate `update_issue` calls after timeouts
> (not idempotent).

---

## Environment robustness

An agent never runs a server in the abstract. It runs in an **environment**:
a model × a client × that client's settings. Any TSR measured in a single environment
overstates reliability, because production environments vary on every axis. MCPJam emulates
the client side of this matrix, which makes the client axis measurable — and lets failures be
*attributed* to a capability, not just observed.

### Client profile
**What:** A named bundle of client-side capabilities a server might face:
- **Protocol**: spec version, transport (stdio / Streamable HTTP)
- **Capability set**: sampling, elicitation, roots, resource subscriptions
- **Rendering**: MCP Apps UI extension vs. text-only
- **Content management**: progressive tool disclosure vs. full manifest upfront,
  response truncation limits, structured-content support
- **Auth behavior**: OAuth flow variant, token lifetime, scope grants
**Answers:** Not a metric itself — the unit the environment axis is measured in. Profiles
should mirror real hosts (a Claude-Desktop-like full client, a ChatGPT-like client without
sampling, a minimal CLI text-only client, a progressive-disclosure host).
**Presented:** Column headers of the environment matrix.

### Environment matrix & environment floor
**What:** TSR measured across the grid of model × client profile. The **floor** is the worst
cell — the number that replaces min-model TSR as the honest headline, since you control
neither the model nor the client your users bring.
**Answers:** *Does this work, or does it only work in the vendor's demo environment?*
**Presented:** A small heatmap; headline is the floor plus the single biggest attributed drop.
> **Environment floor: 54%** (Gemini × minimal client) vs. 81% best cell.
> Largest attributed factor: progressive tool disclosure, −13 pts.

### Min-model TSR
**What:** The model slice of the environment floor: worst TSR across models at a fixed client.
Kept as its own number because model choice is the axis leaders change most often.
**Answers:** *Does this survive the model my team actually uses (or will switch to)?*
**Presented:** Floor plus spread.
> **Floor: 63% (Gemini).** Claude 81 / GPT 68 / Gemini 63 — an 18-point spread means the
> server leans on one model's forgiveness.

### Capability degradation delta
**What:** Paired A/B runs: same tasks, same model, one client capability toggled off. The
delta attributes failure to that capability. Also the graceful-degradation test: a server that
*requires* elicitation should degrade to a workable fallback on clients without it, not break.
**Answers:** *Which client features does this server secretly depend on — and what happens on
clients that lack them?*
**Presented:** A signed list of deltas; big negative numbers are hard dependencies.
> Elicitation off: **−14** · progressive disclosure on: **−13** · Apps UI off: −2 ·
> structured content off: −1. Reading: hard dependency on elicitation — no fallback path.

### Progressive-disclosure robustness
**What:** TSR with the full tool manifest upfront vs. tools discovered on demand via search
(how large hosts increasingly work). Tests whether tool names and descriptions function as
*search keys*, not just documentation.
**Answers:** *Will my agents even find these tools inside a host with hundreds of tools?*
**Presented:** Two numbers; the drop is the finding, with the least-discoverable tool named.
> **71% (full manifest) → 58% (search-discovered).** `search_issues` never surfaces for
> "find tickets" — description doesn't contain the words users say.

### UI fallback parity (MCP Apps)
**What:** For servers using the MCP Apps UI extension: TSR on a rendering client vs. a
text-only client. Interactive UI should be an enhancement, not a requirement.
**Answers:** *Does the fancy UI path have a working text fallback, or is half my fleet locked out?*
**Presented:** Parity pair.
> **Apps client 84% · text-only 79%** — acceptable parity; picker UI falls back to a list.

### Auth conformance & resilience
**What:** Two layers. **Conformance** (static): OAuth 2.1 + PKCE, tokens in headers only,
scopes match tool surface. **Resilience** (dynamic, task-level): inject auth events mid-task —
token expiry at step 3, a scope-denied response, a consent re-prompt — and measure recovery,
just like any other fault. Auth is where cross-client variance is worst, because hosts differ
in token lifetimes and refresh behavior.
**Answers:** *Will sessions survive token refresh in production, or die mid-workflow in ways
my team gets paged for?*
**Presented:** Conformance as pass/fail checks; resilience as a recovery rate plus auth's
share of the failure Pareto.
> Conformance: pass (4/4 checks). **Expired-token recovery: 78%** (refresh works).
> **Scope-denied recovery: 31%** — error names no missing scope, agents loop retrying.
> Auth causes 9% of all task failures.

---

## Methodology (credibility notes, not metrics)

### Assertion-graded vs. LLM-judged
**What:** How success was decided. **Assertion-graded**: check real state (the issue exists,
the field changed) — objective. **LLM-judged**: a model rules on the transcript — cheaper,
needed for fuzzy tasks, softer. Report the mix.
**Answers:** *Can I trust this scorecard, or is it AI grading AI homework?*
**Presented:** One methodology line.
> 240 tasks: **78% assertion-graded**, 22% LLM-judged (κ = 0.87 vs. human spot-checks)

### Environment coverage
**What:** Which cells of the environment matrix the headline numbers actually come from.
A floor is only as honest as the grid behind it.
**Presented:** One line next to any headline TSR.
> Measured across **12 environments** (3 models × 4 client profiles), 5 runs per task.

---

## How the metrics relate

**TSR** is the headline; the **decay curve** explains it; **pass⁵** stress-tests it;
**cost per success** prices it; **path efficiency, join accuracy, recovery** diagnose it;
**side effects** bound the risk; the **environment matrix** tests whether it survives contact
with reality — with **capability deltas** attributing exactly why a cell is weak; the
**Pareto** turns all of it into a sprint plan.

Shortlist for the scorecard page: TSR by depth (with half-life), pass⁵, cost per successful
task, environment floor, side effects per 100 tasks. Everything else lives in the drill-down.
