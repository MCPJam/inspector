# Interviewer Script — "Design Swarm"

**Format:** 30-minute system design · **Level:** Senior Software Engineer
**Topic:** Synthetic acceptance testing of AI agent personas across AI clients
**Companion docs:** [answer-key.md](answer-key.md) · [candidate-brief.md](candidate-brief.md)

---

## Before the interview (2 min prep)

- Have the answer key open on a second screen.
- Have a shared whiteboard (Excalidraw / Miro / physical) ready.
- Timebox strictly. The most common interviewer failure in a 30-minute slot is letting requirements run to minute 10.

**What this question tests.** It looks like a standard job-orchestration problem. The hard parts are unusual: non-deterministic workers (LLMs), emulation fidelity, cost as a first-class constraint, and protecting the *customer's* server from your own load. Juniors design a queue. Seniors notice those four.

---

## 0:00 — Opening (read verbatim)

> "MCP server developers ship tools that behave differently in every AI client — ChatGPT, Claude, Cursor, Copilot, Gemini — and each client changes almost weekly. We want to build **Swarm**: a developer defines an AI *persona* — for example, 'an auditor pulling invalid transaction logs' — with goals and a turn limit. The system runs that persona through real multi-turn journeys against the developer's MCP server, emulating each target client. Every run is captured as a replayable session, gets a goal-based pass/fail verdict with the failing turn identified, and can be promoted into a regression test suite with one click.
>
> Design this system. Assume you have a library of client emulation profiles already — you consume them, you don't build them. Take a few minutes to ask clarifying questions first."

---

## 0:00–5:00 — Phase 1: Requirements & scope

**Your job:** answer only what they ask (answers in the key, §1). Do not volunteer scale numbers unprompted — asking for them is part of the signal.

**Answers to give when asked:**

| If they ask… | Say… |
|---|---|
| Who triggers runs, and how? | Devs, from a dashboard or CI. A run = persona set × client set. |
| What is a client profile? | Versioned config data: system-prompt style, tool-calling format, capability quirks. 15k+ exist. You consume them. |
| Scale? | 1k active users within 90 days. SLA target: 100 journeys × 5 clients (500 sessions) completes in under 30 minutes. Bursty, not steady. |
| Session shape? | Max 10 turns. Each turn = one persona-LLM call plus tool calls against the customer's MCP server. |
| Who pays for tokens? | We do (or metered billing) — cost control matters. |
| Partial failure? | Hard requirement: one client erroring or one run hitting max_turns must not kill the batch. Mark failed with a reason, continue. |
| How are verdicts decided? | Goal-based pass/fail with the failing turn identified. The *how* is theirs to design. |
| Out of scope? | Human tester sessions, auto-generating personas from prod traffic, the eval runner itself (promotion just creates a test case). |

**Checkpoint at 5:00.** They should have written down functional + non-functional requirements. If they haven't, say:
> "Before we design — can you summarize the requirements you're designing to, including what's out of scope?"

**Steering line if they start drawing at minute 1:**
> "Hold the architecture for a moment — what would you want to know about scale and failure semantics first?"

---

## 5:00–8:00 — Phase 2: Estimation

**Prompt line:**
> "Before you pick components — what dimension of scale actually matters here?"

You are testing for one senior insight: **this is a concurrency × duration × token-cost problem, not a QPS problem.** Expected numbers are in the key, §2. Accept anything within an order of magnitude.

**If they do DAU/QPS boilerplate and move on**, probe once:
> "Your QPS number is tiny. So is this system trivial? What's expensive about one session?"

**Checkpoint at 8:00.** They should have said something like "we need ~50–100 concurrent runners per batch, and tokens are the real cost." If not, give them the session-duration hint and move on — note it in feedback.

---

## 8:00–17:00 — Phase 3: High-level design

**Prompt line:**
> "Sketch the end-to-end architecture: from a dev clicking 'run' to a promoted regression test."

Let them drive. The reference architecture is in the key, §3. By 14:00 you want to see: control plane, queue, session runners, client-profile store, session capture, verdict service, promotion path.

**Mid-phase asks (in order, as time allows):**

1. > "Walk me through the API surface a CI integration would use."
2. > "What does the data model look like — runs, sessions, events?"
3. > "Where do transcripts live vs. queryable metadata?"

**Steering lines:**

- If the runner is a black box: "Zoom into one session runner. What is it doing for those 3 minutes?"
- If client profiles are hand-waved: "A run from last Tuesday failed. ChatGPT's profile updated Wednesday. Can you still debug Tuesday's failure?"
- If the API is synchronous: "Your CI job calls POST /runs. The batch takes 25 minutes. What does that HTTP call return?"

**Buy-in checkpoint at 17:00 (say this even if slightly early/late):**
> "This works for me. Let's go deep on two pieces."

---

## 17:00–27:00 — Phase 4: Deep dives (pick 2)

**Dive 1 — always run this one: orchestration, fault isolation, backpressure.**

Ask in sequence (expected answers: key §4.1):

1. > "A client profile starts erroring mid-batch. What happens?"
2. > "How do you avoid taking down the customer's own MCP server with 100 concurrent agents?" ← **the leveling question**
3. > "A runner dies mid-session at turn 6. Now what?"
4. > "Your LLM provider rate-limits you during a burst. What breaks and what do you do?"

**Dive 2 — pick ONE based on where they're strongest:**

- **A. Emulation fidelity & reproducibility** (pick if they engaged with profile versioning):
  > "A client ships an update Tuesday. A user re-runs Monday's failing test. What should the product tell them?"
- **B. Verdicts on non-deterministic runs** (pick if they raised LLM flakiness):
  > "Your judge is also an LLM. Your runner is non-deterministic. How do you produce a verdict anyone trusts?"
- **C. Capture & promotion data model** (pick if they're data-model strong):
  > "Design the event log so replay, the PM dashboard, and one-click promotion are all reads over the same data."

Expected answers: key §4.2.

---

## 27:00–30:00 — Phase 5: Wrap-up

**Closing prompt:**
> "Two last things: what breaks first in production, and what do you build in week one?"

Good answers in key §5. Then thank them and stop on time.

---

## After the interview — scoring

Use the rubric in the key (§6). Calibration anchors:

- **Hire bar:** solid Phases 1–3 **plus** one deep-dive problem surfaced *unprompted* (customer-server backpressure and verdict flakiness are the two most common).
- **Strong hire:** connects design back to product — e.g., "immutable captured sessions are what make one-click promotion trivial," or "profile versioning is the moat."
- **No hire signals:** LLM calls treated as fast stateless RPCs; non-idempotent retries (double token spend); synchronous batch API; sharding Postgres for 20 GB/day.

Write feedback within 24 hours. Quote specific moments, not impressions.
