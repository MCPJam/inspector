# Make analytics capture resilient to ad blockers

> Internal-infrastructure spec. The "user" is the MCPJam team; the business value is that every ICP decision we make — Dev wedge conversion, PM/EM expansion, billing — is priced off these numbers.

**TL;DR.** As the **MCPJam product team**, I want every business-critical event captured regardless of what runs in the user's browser, so that funnel, activation, and billing decisions rest on complete data instead of an unmeasured sample.

**Problem.** posthog-js points straight at `us.i.posthog.com`, hardcoded in `client/src/lib/PosthogUtils.ts:3`, and uBlock Origin, Brave, AdGuard, and NextDNS all block that host. Our users are developers — the demographic with the highest blocker adoption (industry estimates 30–40%). A user running uBlock today signs up, runs twenty chats, and upgrades, and PostHog records none of it; the same block hides flag-gated surfaces (`useFeatureFlagEnabled("billing-entitlements-ui") === true` renders nothing when the flag endpoint is unreachable). The Q3 funnel report and investor diligence responses cite these funnel numbers.

**What changes.**

- Inspector server (Hono) adds a same-origin proxy route forwarding analytics traffic to PostHog; client host constant points at it
- Client audits every flag gate and assigns a deliberate default for the blocked state
- Inspector server bootstraps flag values into the page so first paint never waits on a third-party request
- Server (Hono routes + Convex mutations) captures signup, chat/eval run, tool execution, chatbox publish, and billing events directly, with `$insert_id` dedupe and the shared actor-key distinct_id
- PostHog dashboard tracks client-vs-server event ratio per platform as a live block rate

**Acceptance criteria.**

1. With uBlock Origin at default settings, events, flags, and session replay **succeed** on hosted web and local npm mode.
2. Existing identified users **keep** the same distinct_id after the host change.
3. Every event on the critical list **fires** from exactly one authoritative capture point while the browser blocks posthog.com entirely.
4. Gated surfaces **render** their documented default when the flag endpoint is unreachable.
5. Baseline block rate **is snapshotted** before the proxy merges.

**Success metric.** Web-platform block rate (client-captured vs. server-captured event ratio) drops from baseline — expected **25–40% — to under 5%**.

**Out of scope.**

- CLI and SDK telemetry (posthog-node from Node processes; not affected)
- Circumventing user opt-outs — `DO_NOT_TRACK`, `--no-telemetry`, `VITE_DISABLE_POSTHOG_LOCAL` stay honored
- Replay egress cost optimization beyond measuring it for one day
- Backfilling historical lost events

**Open questions.**

1. Does session replay route through the Railway proxy (egress cost) or a managed reverse-proxy CNAME?
2. After a server twin ships, is the client event deleted or renamed `*_client`?
3. What block-rate threshold triggers an alert?
