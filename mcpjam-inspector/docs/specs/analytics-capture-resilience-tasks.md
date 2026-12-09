# Analytics capture resilience — task breakdown

Companion to [analytics-capture-resilience.md](./analytics-capture-resilience.md). Six tasks, each independently grabbable. Every task carries a JTBD user story in the form *"When [circumstances], I want [progress], so I can [outcome]"* — the job, not the implementation, is the contract; the scope bullets are the current best hire for it.

**Sequencing:** 1 and 2 in parallel (P0, independent) → 3 and 4 in parallel → 5 straddles (baseline snapshot **before** task 1 merges, dashboard after) → 6 last.

---

## Task 1 — Serve analytics traffic from our own origin (reverse proxy)

**Priority:** P0 · **Size:** S–M · **Unblocks:** tasks 3, 5

> When a user with uBlock, Brave, or NextDNS uses the hosted app or local Inspector, I want analytics and flag requests to be indistinguishable from first-party app traffic, so I can recover events, flags, and replays without touching any of the ~193 client capture call sites.

**Scope**
- Add a wildcard forwarding route to the Hono server (`server/app.ts`) at a neutral path (e.g. `/i/*` — no `posthog`, `analytics`, `ph`, `telemetry` in the path), proxying to `https://us.i.posthog.com` with correct Host header, GET/POST, gzip, and `/static/*` asset passthrough.
- Point `VITE_PUBLIC_POSTHOG_HOST` in `client/src/lib/PosthogUtils.ts` at the proxy path; add `ui_host: "https://us.posthog.com"`. One constant covers web, npm, docker, and Electron renderer — all serve through the same Hono server.
- Update CSP in `server/middleware/security-headers.ts` if `connect-src` allowlists posthog.com.

**Acceptance criteria**
1. With uBlock Origin at defaults: events, `/flags`, and session replay succeed on hosted and local npm mode.
2. An existing identified user keeps the same distinct_id after the switch.
3. Replay payload egress is measured for one day; if Railway cost is unacceptable, replay splits to PostHog's managed reverse proxy on a neutral CNAME (e.g. `m.mcpjam.com`).

---

## Task 2 — Make feature gates deterministic when flags can't load

**Priority:** P0 (product bug, independent of analytics) · **Size:** S

> When a user's network blocks our flag endpoint, I want every gated surface to render a deliberate default instead of silently disappearing, so I can be sure ad-block users see the billing UI, sandboxes, and nav items we intend them to see.

**Scope**
- Audit every `useFeatureFlagEnabled(...)` site (`App.tsx`, `mcp-sidebar.tsx`, `lib/billing-gates.ts`, `evals/suite-iterations-view.tsx`, hooks). Today `undefined === true` fails closed forever, hiding `billing-entitlements-ui`, `sandboxes-enabled`, `registry-enabled`, `evaluate-ci`, and `xaa` from blocked users.
- For each flag, record an explicit `undefined` policy: fail-open (fully rolled out), fail-closed (true experiment), or timeout-then-default.

**Acceptance criteria**
1. PR description contains a table of every flag with its chosen blocked-state default.
2. A test simulates an unreachable flag endpoint and asserts nav + billing render per policy.

---

## Task 3 — Bootstrap flags server-side so first paint never waits on a third party

**Priority:** P1 · **Size:** M · **Depends on:** task 1 pattern; pairs with task 2

> When the app boots for a known actor, I want flag values already present before React renders, so I can eliminate both blocked-flag failures and flag flicker in one move.

**Scope**
- Hono server evaluates flags via posthog-node (`getAllFlags`) for the actor key (WorkOS user id / guest id — same resolution as `client/src/hooks/usePostHogIdentify.ts`) and injects them into the served page.
- Client passes injected values to posthog-js's `bootstrap` init option in `client/src/main.tsx`.
- Reference: [PostHog flags ad-block prevention tutorial](https://posthog.com/tutorials/flags-adblock-prevention).

**Acceptance criteria**
1. With the flag endpoint fully blocked, gated features resolve to their real targeting values, not defaults.
2. No gated component flickers on first paint.

---

## Task 4 — Capture business-critical events where the action happens (server-side)

**Priority:** P1 · **Size:** M–L · Can start immediately; ships value without task 1

> When a user signs up, runs a chat or eval, executes a tool, publishes a chatbox, or converts on billing, I want that fact recorded by the code performing the action, so I can make revenue and activation decisions on data no browser extension can touch.

**Scope**
- Build a posthog-node capture util for the Hono server mirroring the proven Convex pattern in `mcpjam-backend/convex/usage/telemetry.ts`: shared distinct_id (actor key), `$insert_id` idempotency, warm client + `flush()`, never-throw.
- Tee the structured events in `server/utils/log-events.ts` (they already carry userId/guestId/orgId/plan context) and add capture in the Convex mutations for the funnel-critical actions above.
- Double-count guard: for each event moved server-side, delete the client twin or rename it `*_client`, and document which one dashboards use.

**Acceptance criteria**
1. Every event on the critical-decision list has exactly one authoritative capture point.
2. Each fires with the browser's network fully blocking posthog.com.
3. Deliverable includes a one-page "source of truth per event" table.

---

## Task 5 — Know our block rate, before and after

**Priority:** P1 · **Size:** S · **Needs:** existing `llm_generation_completed` (or task 4's first server event)

> When we ship the proxy and server capture, I want a live number for what fraction of client events never arrive, broken down by platform, so I can prove the fix worked and catch regressions when blockers adapt.

**Scope**
- PostHog insight comparing server-captured `llm_generation_completed` (unblockable) against its client-side chat-event twin, per `platform` super property (web / npm / docker / mac / win); the ratio is the block rate.
- Snapshot the baseline **before** task 1 merges — losing the baseline loses the before/after evidence.
- Alert or weekly subscription if block rate climbs back above the agreed threshold (spec open question 3).

**Acceptance criteria**
1. Dashboard shows baseline vs. post-proxy block rate per platform.
2. Dashboard is linked from `docs/posthog-funnel-plan.md`.

---

## Task 6 — Keep the capture contract from rotting

**Priority:** P2 · **Size:** S

> When an engineer adds a new metric next quarter, I want the "client or server capture, and why" decision forced at review time, so I can keep the guarantee we just paid for instead of drifting back to blockable-by-default.

**Scope**
- Short `docs/` guideline: client capture = best-effort UX telemetry; server capture = anything feeding a business decision; naming convention; `$insert_id` required for server events.
- Optional CI nudge: flag PRs adding `posthog.capture` in `client/src` for events named on the critical list.
- Restate the opt-out contract: `DO_NOT_TRACK`, `--no-telemetry`, and `VITE_DISABLE_POSTHOG_LOCAL` are honored — this project routes around blockers, never around user consent.

**Acceptance criteria**
1. Guideline doc merged and linked from the contributing docs.
2. A PR adding a critical-list event client-side gets flagged (if the CI nudge ships).
