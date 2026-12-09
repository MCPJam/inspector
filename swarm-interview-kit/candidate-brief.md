# System Design Exercise — "Design Swarm"

**Duration:** 30 minutes · **Format:** collaborative whiteboard discussion

You'll work through an open-ended design problem with your interviewer. There is no single right answer — we care about how you scope, estimate, decide, and reason about tradeoffs. Ask questions freely; the problem is intentionally underspecified.

---

## The problem

Developers build **MCP servers** — backend tool servers that AI clients (ChatGPT, Claude, Cursor, Copilot, Gemini, and others) connect to and call tools on. The same server behaves differently in every client, and each client changes almost weekly. A workflow that succeeds in Claude can break in ChatGPT when the agent passes a malformed argument on turn 4 of an eight-turn conversation. Verifying one server across five clients by hand takes days.

We want to build **Swarm**, a synthetic acceptance-testing product:

1. A developer defines an **AI persona** — for example, *"an auditor pulling invalid transaction logs"* — with high-level goals, behavioral context, a turn limit, and a set of target clients.

   ```yaml
   persona: auditor
   user_journey_goals: ["Pull invalid transaction logs", ...]
   clients: [claude, chatgpt, cursor, copilot, gemini]
   max_turns: 10
   ```

2. Swarm runs that persona through **real multi-turn journeys** against the developer's MCP server, emulating each target client, at a scale no human QA team could match.

3. Every run is **captured as a replayable session**: full prompts, tool calls, latency, and outcome.

4. Each run receives a **goal-based pass/fail verdict**, with the failing turn identified.

5. Any session can be **promoted into a regression test suite** with one click, linked back to the source run.

**Design this system.**

---

## Ground rules & givens

- You may assume a library of **client emulation profiles** already exists (versioned configs describing each client's system-prompt style, tool-calling format, and capability quirks). You consume these — you don't build them.
- Everything else — scale, SLAs, failure semantics, who pays for what — is yours to ask about.
- We'll spend roughly: scoping → estimation → high-level design → two deep dives → wrap-up. Your interviewer will keep time.

## What we're looking for

- Requirements and scale pinned down **before** architecture.
- Back-of-the-envelope numbers driving component choices.
- A complete end-to-end design: API, data flow, data model.
- Depth on the hardest parts of the problem — and we hope you'll tell *us* which parts those are.
- Explicit tradeoffs: what each choice costs, not just what it buys.

No preparation beyond this brief is expected. You don't need MCP-specific knowledge past what's written here.
