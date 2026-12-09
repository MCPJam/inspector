# Answer Key — "Design Swarm"

**For interviewers only.** Companion to [interviewer-script.md](interviewer-script.md).

---

## §1 Requirements the candidate should land on

**Functional**

- Persona config CRUD: goals, context, behavior, `max_turns`, target clients.
- Run orchestration: fan out persona × client into independent sessions.
- Full session capture: prompts, tool calls, latency, outcome — replayable.
- Goal-based pass/fail verdict per session, with the failing turn identified.
- One-click promotion of any session into an eval test case, linked to the source run.
- Reporting dashboard for EMs/PMs.

**Non-functional**

- 500-session batch (100 journeys × 5 clients) completes in **< 30 minutes**.
- Partial-failure isolation: one bad client/run never kills the batch (fail with reason, continue).
- Sessions durable and replayable; promotion links never dangle.
- Per-run cost bounded; token spend is a first-class budget.
- **Must not DoS the customer's MCP server.**
- Reproducible enough to debug: pin client-profile version + model version per run.

**Out of scope:** human tester sessions (Chatboxes), auto-generating personas from prod traffic, the eval runner itself.

🚩 Red flag: drawing boxes at minute 1 without pinning scale or partial-failure semantics.

---

## §2 Estimation (order of magnitude)

The senior insight: **not a QPS problem — a concurrency × duration × cost problem.** External API QPS is trivial; each session is a minutes-long stateful job holding LLM streams.

| Quantity | Math | Result |
|---|---|---|
| Session duration | 10 turns × (10–20 s LLM latency + tool calls) | **~2–4 min/session** |
| Concurrency for SLA | 500 sessions ÷ 30 min at ~3 min each | **~50–100 concurrent runners per batch** |
| Platform concurrency | bursty overlap across 1k users | plan for **low thousands** of concurrent sessions |
| Transcript size | 10 turns, prompts + tool calls | ~100–500 KB/session |
| Storage | ~100k sessions/day × 200 KB | ~20 GB/day → **~7 TB/year** (cheap; object storage) |
| Token cost | 10 turns × ~5k tokens ≈ 50k tokens/session | **real dollars per session**; a 500-session batch = $10–50 |

**Bottlenecks identified:** LLM provider rate limits and the *customer's* MCP server capacity — not our database.

🚩 Red flag: computes QPS from DAU, concludes "one server is fine," never notices session duration or token cost.

---

## §3 Reference high-level design

```
Dashboard / CI ──► API / Control Plane ──► Runs DB (Postgres)
                          │
                          ▼  fan out persona × client → session jobs (idempotency keys)
                     Job Queue (SQS/Kafka)
                          │            ◄── per-tenant concurrency limits
                          ▼
                 Session Runner workers (autoscaled on queue depth)
                   │ 1. load persona config + PINNED client-profile version
                   │ 2. agent loop: persona LLM ⇄ emulated client ⇄ customer's MCP server
                   │ 3. stream events (turns, tool calls, latency) as they happen
                          │
                          ▼
                Session Event Store (S3: transcripts) + metadata DB (Postgres)
                          │                        │
                          ▼                        ▼
                     Dashboard  ◄──── Verdict Service (async LLM judge)
                          │                 writes pass/fail + failing turn
                          ▼ one-click promote
                 Evals: test case row with FK → source session
```

**Seven components they should name:**

1. **Control plane / API** — persona CRUD, run creation. A run row expands into persona × client session jobs, each with a unique idempotency key.
2. **Job queue** — absorbs bursts, decouples, enables retry. Sessions being independent jobs is exactly what delivers partial-failure isolation for free.
3. **Session runner** — stateful worker executing the agent loop. Loads a pinned client-profile version, drives the persona LLM turn by turn, calls the customer's MCP server, enforces `max_turns` + wall-clock timeout.
4. **Client profile store** — the 15k configs as versioned immutable data (content-addressed or semver). Every session records the exact version it used.
5. **Session capture** — append-only event log per session (turn started, LLM request/response, tool call + latency, outcome). Transcripts → object storage; queryable metadata (run id, persona, client, verdict, duration, cost) → Postgres.
6. **Verdict service** — async consumer of completed sessions; judges goal completion; writes pass/fail + failing turn.
7. **Promotion** — creates an eval test case referencing the immutable session id. A cheap pointer + snapshot, not a copy of mutable state.

**API sketch**

```
POST /personas                {goals[], context, behavior, max_turns, clients[]}
POST /runs                    {persona_ids[], client_ids[]}  → 202 Accepted + run_id
GET  /runs/{id}               matrix of session statuses / verdicts
GET  /sessions/{id}/events    replayable transcript
POST /sessions/{id}/promote   → eval_case_id (idempotent)
```

`POST /runs` must be async (202 + poll or webhook) — a 25-minute batch cannot hold an HTTP connection.

**Data model**

```
runs ─┬─► sessions (persona_id, client_profile_id + version, status,
      │             verdict, failing_turn, duration, cost)
      │        └─► session_events (append-only: seq, type, payload_ref, latency)
      └─► eval_cases (session_id FK, snapshot of prompt + goals + expectation)
```

---

## §4 Deep-dive answers

### §4.1 Dive 1 — Orchestration, fault isolation, backpressure

**Q1. Client profile errors mid-batch.**
Sessions are independent jobs; each failure writes `status=failed, reason=client_error`, batch continues (the AC). Transient errors: retry with backoff, capped attempts. Permanent errors (e.g., bad auth against the customer's server): fail fast **and short-circuit sibling sessions against the same target** — burning tokens on doomed sessions is the real cost. Idempotency keys so a redelivered job never double-runs (double token spend).

**Q2. Not DoS-ing the customer's MCP server. ← the leveling question.**
Per-tenant concurrency limit (Redis semaphore or per-tenant queue), configurable RPS ceiling against the target server, and a circuit breaker: if the target starts 5xx-ing, pause that tenant's queue rather than spending tokens on sessions that will fail anyway. A senior candidate raises this **unprompted**.

**Q3. Runner dies at turn 6.**
Events are streamed as they happen, so turns 1–6 are already durable. Two options: (a) resume — replay the event log into a fresh runner to reconstruct conversation state; (b) mark failed and re-run fresh. **The pragmatic senior answer is (b) with the reason stated:** LLM sessions are non-deterministic anyway and 10 turns is cheap to redo; resume machinery buys little. Choosing the simpler option *with reasoning* is a senior signal, not a cop-out.

**Q4. LLM provider rate limits.**
Global token-budget scheduler across tenants, queue-based backpressure, possibly multiple providers/keys with failover. Fairness matters: one customer's 500-session batch must not starve everyone — weighted fair queuing per tenant.

### §4.2 Dive 2 options

**A. Emulation fidelity & reproducibility.**
Profiles are versioned immutable snapshots; sessions pin the exact version, so "it broke in ChatGPT" is debuggable next week after ChatGPT's profile changed. Re-runs use the latest profile by default but record the diff. The dashboard must distinguish **"your server regressed" from "the client profile changed"** — that distinction is the entire product promise. Bonus points: canary new profile versions against a golden set of known-good servers before rollout.

**B. Verdicts on non-deterministic runs.**
LLM-as-judge receives transcript + persona goals; returns structured pass/fail + first failing turn + reasoning. Senior insights: (1) judge non-determinism stacks on runner non-determinism — use structured output and self-consistency (2-of-3 vote) for high-stakes verdicts; (2) a *flaky* journey is itself signal — offer N-of-M repetitions per persona × client cell and report a pass **rate**, not a boolean; (3) failing-turn identification is what makes a verdict actionable and worth promoting.

**C. Capture & promotion data model.**
Event-sourced sessions make replay, the PM dashboard, and promotion all read paths over one log. Promotion snapshots initial prompt + goals + expected outcome into an eval case with an FK to the source session; immutability guarantees the link never dangles. Large payloads (full prompts) live in object storage referenced by the event row; metadata stays queryable in Postgres.

---

## §5 Wrap-up answers

**What breaks first:** LLM rate limits and cost — mitigated by token budgets + weighted fair scheduling. Second: hot customers' target servers (circuit breaker).

**Week one:** the single-session runner + capture, *then* fan-out. The agent loop is the risky unknown; the queue is commodity. Building the queue first is backwards.

**Monitoring:** per-session cost, p95 session duration, verdict disagreement rate, target-server error rate per tenant, queue depth (→ autoscaling signal).

---

## §6 Scoring rubric

| Signal | Junior/Mid answer | Senior answer (hire bar) |
|---|---|---|
| Requirements | Jumps to architecture | Pins scale, partial-failure semantics, out-of-scope before drawing |
| Estimation | DAU/QPS boilerplate | Identifies concurrency × duration × token cost as the real dimensions |
| Orchestration | "Put it on a queue" | Idempotency keys, per-tenant limits, circuit breaker on the *customer's* server, cost short-circuiting |
| Non-determinism | Ignores it, or over-engineers determinism | Names it; proposes pass rates / N-of-M and judge voting; accepts re-run-over-resume with reasoning |
| Reproducibility | Unversioned config blob | Pinned immutable profile versions; distinguishes "server regressed" vs "client changed" |
| Tradeoffs | Presents one design as correct | Names what each choice gives up (e.g., re-run wastes tokens but removes resume complexity) |

**Hire:** Phases 1–3 solid + one deep-dive problem surfaced unprompted.
**Strong hire:** connects design to product (immutable sessions → trivial promotion; profile versioning → the moat).
**No hire:** LLM calls as fast stateless RPCs · non-idempotent retries · synchronous batch API · sharding Postgres for 20 GB/day.
