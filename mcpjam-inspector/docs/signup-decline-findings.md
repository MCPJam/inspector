# Signup decline investigation

Status: checkpoint 1  
Captured: 2026-08-22 15:29 PDT  
Scope: investor metrics report, PostHog project 212744, `mcpjam-inspector`, and `mcpjam-backend`

This file is the durable research checkpoint. Append later checkpoints instead of rerunning the same queries. Raw query snapshots are in `signup-decline-evidence.json`.

## Bottom line

The data does not establish a continuing August signup collapse.

1. **August is an incomplete month.** The investor report compares August-to-date with a full July. Its signed-in new-user cohort is 366 through the first 21 days. A simple 31-day pace is approximately 540, essentially equal to July's 539.
2. **There was a real June-to-July mix shift.** Signed-in MAU fell from 1,124 to 1,006 (-10.5%), while guest MAU rose from 7,759 to 9,675 (+24.7%) and engaged users rose from 8,883 to 10,681 (+20.2%). Demand and product usage grew, but more activity remained anonymous.
3. **Signup CTA reach fell sharply in July, especially in Chat.** PostHog's unique-user CTA series fell from 1,876 in June to 701 in July (-62.6%). Chat views fell from 2,275 to 718 (-68.4%), and Chat signup-CTA users fell from 684 to 197 (-71.2%). This is consistent with lower CTA exposure or a surface redesign, but it is not by itself proof of lower signup propensity.
4. **The signup measurement pipeline changed during the period.** The authoritative `signup_completed` event began server-side on July 10, moved to the PostHog Convex component on August 4, and received anonymous-ID stitching on August 7. The event has `source: "server"` and no `location`, so historical CTA-surface funnels are not cleanly comparable.
5. **The occupation gate is real friction, but it is downstream of account creation.** The gate blocks signed-in users created on or after April 29 until they submit a role. PostHog reports 692 account-creation funnel entries and 557 occupation submissions in a 14-day funnel, or 80.5%. That is meaningful activation friction, but it cannot explain an account-creation event that has already fired and does not line up with the June-to-July breakpoint.
6. **The investor report has a likely cohort-timing limitation for guest promotions.** A promoted guest keeps the original `users.createdAt` while its row is changed from anonymous to signed-in. The report uses the current non-anonymous row's `createdAt` as the signed-in actor's first-seen date. A guest who signs up in July may therefore be counted in an earlier cohort. This can make the apparent signed-in cohort decline a measurement artifact.

The leading explanation is therefore: **guest-first product behavior plus reduced CTA exposure, amplified by incomplete-month and identity/cohort measurement artifacts.** The durable metric currently means first WorkOS identity materialization, not necessarily a new WorkOS registration. The occupation gate is a secondary friction point. A traffic or backend signup outage is not supported by the current evidence.

## Investor report facts

Source: `/Users/prathmesh/.cursor/projects/Users-prathmesh-inspector/attachments/empty-state-draft/investor-metrics-2026-08-21-with-pipeline.md`

- Signed-in MAU: June 1,124; July 1,006; August-to-date 797.
- Guest MAU: June 7,759; July 9,675; August-to-date 9,097.
- Engaged MAU: June 8,883; July 10,681; August-to-date 9,894.
- Visited MAU: June 21,302; July 34,007; August-to-date 27,839.
- New signed-in cohorts: May 839; June 623; July 539; August-to-date 366.
- The report explicitly says August is measured to date and compares the first 21 days of August with the first 21 days of July for engaged users. The cohort section does not pace August, so its raw monthly comparison is misleading.
- August engaged users through day 21 were 9,894 versus 6,777 through the same point in July, a reported +46%.

## PostHog findings

All figures below are from PostHog project 212744 and are captured in `signup-decline-evidence.json`.

### Signup CTA activity

PostHog `dau` aggregation, monthly bucket:

- January 550
- February 796
- March 2,508
- April 1,141
- May 1,713
- June 1,876
- July 701
- August-to-date 390

The March spike and July drop need separate treatment. August is partial. Also, monthly `dau` values are unique users per bucket, not additive event counts across CTA locations.

Surface-level CTA users:

- `chat_tab`: June 684, July 197, August-to-date 86
- `app_builder_tab`: June 130, July 35, August-to-date 17
- `header`: June 354, July 300, August-to-date 218
- historical `auth_upper_area`: June 1,249, July 300, August-to-date 122

The location series overlap because one person can click more than one surface. Do not sum them to get the total.

### Surface reach

PostHog `dau` aggregation, monthly bucket:

- `chat_tab_viewed`: June 2,275, July 718, August-to-date 370
- `app_builder_tab_viewed`: June 7,554, July 6,226, August-to-date 4,526
- `playground_tab_viewed`: June 5,296, July 5,552, August-to-date 4,165

The current code deliberately emits `app_builder_tab_viewed` from the Playground state hook for analytics continuity, while `PlaygroundTab` also emits `playground_tab_viewed`. Therefore these are not independent product surfaces:

- `mcpjam-inspector/client/src/components/ui-playground/hooks/use-playground-state.ts:278-285`
- `mcpjam-inspector/client/src/components/playground/PlaygroundTab.tsx:107-126`

The July CTA decline is concentrated in Chat and the legacy App Builder label, not the current Playground view series. This makes a surface-reach or taxonomy explanation more plausible than a universal signup aversion.

### CTA-to-account funnel

The ordered 14-day funnel from `sign_up_button_clicked` to `signup_completed` is only interpretable after the server event began on July 10. Weekly conversion percentages were:

- July 10-11: 10.26%
- July 12-18: 10.00%
- July 19-25: 20.00%
- July 26-August 1: 13.01%
- August 2-8: 5.22%
- August 9-15: 27.21%
- August 16-22: 35.34%

The range is too volatile to call a stable conversion-rate trend. The zero-valued weeks before July 10 are a capture gap, not zero conversions.

Breakdowns by CTA location are not reliable for the full period. `signup_completed` currently has no `location`, and the server event's `source` is `"server"`. The backend tries to stitch the browser's pre-signup anonymous device ID, but it is best effort and cannot merge every already-identified guest person.

### Account creation and occupation

PostHog's ordered 14-day funnel from `signup_completed` to `signup_occupation_submitted` reports:

- Account creation: 692
- Occupation submission: 557
- Completion: 80.5%

Weekly occupation completion after the rollout was 54.55%, 77.08%, 73.13%, 67.86%, 74.00%, 91.78%, and 95.45% for the observed buckets. The recent improvement argues against a steadily worsening occupation gate, although one in five account creators did not submit within the funnel window.

The gate implementation is at:

- `mcpjam-inspector/client/src/App.tsx:4408-4423`
- `mcpjam-inspector/client/src/components/signup/OccupationGate.tsx:23-64`

It calls `users:updateOccupation` before recording `signup_occupation_submitted`, so the account has already been created when this friction occurs.

### Instrumentation discontinuities

The `signup_completed` event has three important breaks:

- Before July 10: no authoritative server event.
- July 10 onward: backend server-side capture with `source: "server"`.
- August 4 onward: capture moved to the PostHog Convex component.
- August 7 onward: backend forwards the anonymous PostHog device ID for stitching when available.

In the July 1-August 22 breakdown:

- `source`: all 693 returned records were `"server"`.
- `location`: all 693 returned records were null.
- `$is_server`: 287 were `true`; 406 were null. July records are in the null bucket even though the backend source is server-side, so `$is_server` is not a dependable historical cutoff.

Relevant commits:

- `mcpjam-backend` `0b0f14c4`: server-side signup capture, July 10
- `mcpjam-backend` `638eaba8`: move product events onto the PostHog component, August 4
- `mcpjam-backend` `8b953f68`: stitch anonymous click funnel on first login, August 7
- `mcpjam-inspector` `613a5e206`: forward anonymous ID and fix analytics metadata, August 7

## Guest-to-user flow from the code

The current system is intentionally guest-first:

1. When no WorkOS user exists, `useUnifiedConvexAuth` obtains a guest session and presents a placeholder user to Convex. Convex is therefore authenticated for a guest even though the browser is not WorkOS-signed-in.
   - `mcpjam-inspector/client/src/lib/unified-convex-auth.ts:11-24`
   - `mcpjam-inspector/client/src/lib/unified-convex-auth.ts:55-65`
   - `mcpjam-inspector/client/src/lib/unified-convex-auth.ts:118-149`
2. The guest's bearer token is marked activated only when Convex actually requests it. This prevents an incidental cookie from being promoted later.
3. `useEnsureDbUser` calls `users:ensureUser` for both guest and WorkOS identities. On a WorkOS transition it optionally sends a short-lived `guestProofJwt` and the browser's pre-signup PostHog device ID.
   - `mcpjam-inspector/client/src/hooks/useEnsureDbUser.ts:116-127`
   - `mcpjam-inspector/client/src/hooks/useEnsureDbUser.ts:251-325`
4. The backend branches on the JWT issuer. A guest gets a minimal anonymous row. A WorkOS user gets an existing row, a promoted guest row, or a new row.
   - `mcpjam-backend/convex/users.ts:1108-1158`
5. With a verified promotion proof, the backend patches the guest row in place. It preserves the Convex `_id`, changes `isAnonymous` to false, clears the guest occupation marker, renames/reuses the personal organization, and revokes guest sessions.
   - `mcpjam-backend/convex/users.ts:818-881`
6. First WorkOS login emits the domain and PostHog signup events. It also attempts to identify the anonymous PostHog device ID as the signed-in actor.
   - `mcpjam-backend/convex/users.ts:360-435`
7. The signup CTA does not itself create a user. It starts WorkOS authentication from the header, Chat, or Playground upsell. `signup_completed` means the first WorkOS login/upsert completed.
   - `mcpjam-inspector/client/src/components/auth/auth-upper-area.tsx:43-65`
   - `mcpjam-inspector/client/src/components/ChatTabV2.tsx:2100-2105`
   - `mcpjam-inspector/client/src/components/ui-playground/PlaygroundMain.tsx:3716-3723`

This means a falling signed-in count can coexist with rising product usage: people can get value as guests and never cross the WorkOS boundary.

## Convex schema and report implications

The relevant schema is:

- `users`: `externalId`, `isAnonymous`, email/profile fields, occupation, onboarding state, and `createdAt`; indexed by `externalId` and email.
  - `mcpjam-backend/convex/schema.ts:280-319`
- `organizations`: guest sessions receive a personal organization; `isPersonal` is cleared during promotion.
  - `mcpjam-backend/convex/schema.ts:8405-8492`
- `organizationMembers`: the user is an owner of the personal organization, including while anonymous.
  - `mcpjam-backend/convex/schema.ts:8531-8550`
- `guestSessions`: hashed cookie/session binding, guest subject, timestamps, revocation, and IP-bucket metadata.
  - `mcpjam-backend/convex/schema.ts:9604-9621`

The investor report:

- stores each current user row's `createdAt` as its first-seen date;
  - `mcpjam-backend/convex/investorMetricsReport.ts:409-449`
- counts a current non-anonymous actor as a signed-in actor;
  - `mcpjam-backend/convex/investorMetricsReport.ts:744-765`
- derives new signed-in cohorts from that first-seen date;
  - `mcpjam-backend/convex/investorMetricsReport.ts:770-817`

Because `promoteGuestUserInPlace` does not update `createdAt` or store a dedicated WorkOS first-login timestamp, the signed-in cohort date is not necessarily the signup date. This should be treated as a high-priority reconciliation issue, not as proof that July signups were lower.

There is also partial identity folding. The report folds current `users` IDs and guest-session IDs differently. It does not retain a durable guest-to-WorkOS alias in the schema after promotion. This can split pre-login and post-login activity across actors in some sources.

## GitHub commit timeline

The relevant shipped changes cluster around the exact periods where the metrics change:

- **January 27, `9702a1a58`**: moved signup buttons into the header and labeled the event location `"header"`. Historical `auth_upper_area` and current `header` values are a taxonomy break.
- **April 29, `a0e5d2493` / backend `5a03f2a6`**: introduced the occupation-related signup handling and filtering.
- **May 27, `7d6874010`**: removed the separate App Builder surface; Playground became the post-connect destination.
- **May 28, `49abfdcc4`**: renamed App Builder internals to Playground while preserving legacy analytics names.
- **June 16, `abdc1fad3`**: routed brand-new signed-in accounts to Playground.
- **July 10, `78caac06d` / `404c6acdf`**: completed client analytics migration to `track()`. Backend `0b0f14c4` added server-side signup capture.
- **July 22, `86b32f071`**: fixed guest first-run onboarding hanging.
- **August 4, backend `638eaba8`**: moved product event capture onto the PostHog Convex component.
- **August 7, frontend `613a5e206` / backend `8b953f68`**: repaired metadata handling and added anonymous funnel stitching.
- **August 9, backend `3ab86f12`**: materialized the guest `users` row when minting a guest session, preventing client actor lookup failures. This is a reliability fix, not a likely cause of the July decline.

The most plausible product changes to investigate against release timestamps are the May App Builder removal/rename, June Playground first-run routing, and July surface changes. The analytics changes must be separated from product behavior before using event counts as a causal series.

## Hypotheses, ranked

### H1: August decline is mostly a measurement artifact

Confidence: very high.

Evidence: August is partial; the first-21-day signed-in cohort pace is approximately flat with July; the report derives cohorts from `users.createdAt`, which can predate WorkOS signup for promoted guests.

Test: compare a promotion/first-login timestamp from `signup.completed` or audit events with the current report cohort.

### H2: More users are staying anonymous

Confidence: high.

Evidence: guest MAU grew 24.7% from June to July while signed-in MAU fell 10.5%; the code makes guest access first-class, provisions a personal organization, and allows guest product use before WorkOS signup.

Test: calculate guest-to-WorkOS promotion rate by guest cohort, using guest-session creation as the denominator and first WorkOS login as the numerator.

### H3: CTA exposure dropped on key surfaces

Confidence: medium-high.

Evidence: July Chat views and Chat signup CTAs both fell about 68-71%; App Builder/Playground behavior changed in May-June; header CTA users were comparatively stable.

Test: build view → CTA → WorkOS callback → account-created funnels for each current surface after August 7, when identity stitching was improved.

### H4: Signup funnel attribution is broken across identity transitions

Confidence: very high for attribution, unknown for behavior.

Evidence: server signup events have no location; old location buckets show no completion for `auth_upper_area` and `chat_tab` in the location-attributed funnel; backend comments acknowledge that already-identified guest people cannot always be merged.

Test: persist a signup-attribution token or surface on auth initiation and carry it through the WorkOS callback into `ensureUser`.

### H5: Occupation gate causes post-signup abandonment

Confidence: medium as a friction source, low as the explanation for June-to-July account decline.

Evidence: the gate blocks the app after account creation; only 80.5% reach occupation submission in the 14-day funnel. Recent weekly completion improved sharply.

Test: measure time from `signup_completed` to occupation submission and downstream first meaningful action, split by gate exposure.

### H6: Backend guest promotion is failing at scale

Confidence: low based on current code evidence.

Evidence against: promotion is cryptographically verified, preserves the row, retries write conflicts, and treats proof-mint failure as nonfatal. Guest materialization was fixed in August, after the July drop.

Test: inspect Convex errors and `signup.completed` domain events by day only if the canonical cohort reconciliation still shows a real missing-account gap.

## What to do next, without reopening the whole investigation

1. **Reconcile the metric definition first.** Use the durable `auditEvents` domain event with `targetType: "signup.completed"` as the signup-day source, deduplicate by `targetId` (`users._id`), and compare it with `user.created` / `user.promoted_from_guest`. Do not use `users.createdAt` as the WorkOS signup timestamp.
2. **Use guest cohorts.** For each guest-session creation month, calculate the percentage that later receives a WorkOS identity within 7, 14, and 30 days.
3. **Measure current surface conversion.** Start at `playground_tab_viewed`, `chat_tab_viewed`, or `header` CTA after August 7. Do not mix legacy `auth_upper_area` or pre-July client-only signup events into the same funnel.
4. **Add missing instrumentation.** Capture auth initiation, callback success/failure, `ensureUser` success/failure, and a durable CTA surface. The current authoritative signup event should retain the surface or a correlation identifier.
5. **Treat the occupation gate as an activation experiment.** Track account creation independently from occupation completion and compare downstream activation, not just the gate's submission rate.

## Checkpoint 2: Convex schema and durable-signal follow-up

Captured: 2026-08-22 15:34 PDT  
Source: read-only Convex schema/auth inspection

This follow-up changes the interpretation of the word “signup”:

- The strongest durable signal is the persisted `auditEvents` domain event with `targetType: "signup.completed"`. It is emitted by `runWorkOsFirstLoginSideEffects` when MCPJam materializes a first WorkOS identity.
- That event is not proof of a new WorkOS registration. The client has separate `signUp()` and `signIn()` calls, but no auth-intent value is passed to Convex. The backend therefore cannot distinguish a new registration from the first login of an already-existing WorkOS account.
- `user.created` and `user.promoted_from_guest` are durable corroborating audit actions. Use the domain-event record as the primary count and deduplicate by `targetId`; do not add both audit actions to the total.
- Guest promotion preserves `users._id` and the original `createdAt`, but the schema has no `promotedAt`, `previousGuestExternalId`, auth-intent, or lifecycle field. The old guest ID remains in `guestSessions`, which has no `users._id` foreign key.
- This confirms the cohort-timing risk: the investor report can count a guest's original materialization day as the signed-in cohort day, even if WorkOS authentication happened later.
- Promotion is conditional. An existing WorkOS row bypasses guest promotion, and proof-mint or local-storage failures can lead to a fresh WorkOS row. Exact guest-to-user conversion is therefore not reconstructible from the current schema alone.
- PostHog capture remains best effort. It is useful for attribution and behavior, but it is not the durable signup ledger.
- A separate audit found metrics implementation drift: the checked-in schema does not contain the derived `metricsDaily` or `actorDay` tables referenced by metrics code, and no current cron reference to `runMetricsRollup` was found. This requires deployment verification before treating any derived metrics rollup as canonical.
- `signupAutomation.ts` references `by_action_target_timestamp`, while the inspected schema exposes separate `by_action` and `by_target` indexes. This may affect signup automation workflows, but it is not evidence that user creation itself is failing.

Updated conclusion: the strongest defensible claim is a change in **first WorkOS identities materialized by MCPJam**. The current code does not prove a decline in WorkOS registrations or an exact guest-to-signup conversion rate.

## Checkpoint 3: Signup instrumentation trace

Captured: 2026-08-22 16:34 PDT  
Source: read-only frontend/backend instrumentation trace

The end-to-end path is:

`signup CTA` → WorkOS `signUp()` → AuthKit/unified Convex auth → `useEnsureDbUser` → `users.ensureUser` → guest promotion or WorkOS user creation → durable `auditEvents` event plus best-effort PostHog capture.

This trace adds the following confirmed instrumentation gaps:

- The header, Chat, and Playground CTA handlers emit `sign_up_button_clicked` before calling `signUp()`, but do not record completion, cancellation, or failure. A user can therefore produce a click with no downstream account event.
- `users.ensureUser` can return `null` when Convex has no identity. The client hook treats a resolved promise as success, so an auth race can silently produce neither a user row nor a failure event.
- Guest-proof minting, guest lookup, and guest-session revocation failures are caught without analytics. The flow can continue as a fresh WorkOS account, losing measurable guest-promotion attribution.
- There is no durable guest-created or guest-activated analytics event. Guest activity is represented by session and user state, so guest-to-WorkOS conversion requires joining `guestSessions` to durable first-WorkOS events rather than relying on a direct event funnel.
- The server-side `signup_completed` event has no signup intent or CTA surface because sign-in and sign-up converge on the same `ensureUser` path.
- Client and server PostHog capture are explicitly nonblocking. Capture failures are logged but do not create a durable retryable failure record.
- Occupation-gate coverage is cohort-dependent: guest promotion preserves the original `createdAt`, and promotion clears the guest occupation. The occupation-submission funnel must not be treated as a complete signup funnel.

These findings reinforce, rather than reverse, the report's conclusion. They establish silent measurement gaps and attribution loss, but do not establish a new causal reason for the decline. The durable `signup.completed` event remains the correct numerator for first WorkOS identity materialization; CTA and guest-session data must be instrumented or joined separately to measure conversion.

## Checkpoint protocol

- Checkpoint 1 contains the PostHog/investor/code synthesis; Checkpoint 2 adds the durable Convex signal and schema caveats; Checkpoint 3 adds the end-to-end instrumentation gaps.
- Future work should append a new `Checkpoint N` section with new data, rather than overwrite this section.
- If a new query contradicts a finding, preserve both the old and new snapshots and explain the definition or date-range difference.
- Do not use raw August-to-date counts against full-month July counts without a same-days or daily-rate comparison.
