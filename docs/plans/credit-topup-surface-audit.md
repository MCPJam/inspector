# Credit top-up surface audit

Audited 2026-09-16 against the local Inspector checkout, including the fixes proposed in Inspector PR #5185 and backend PR #1425. This is a source and focused-test audit, not a complete live payment certification. Latest follow-up below supersedes the original global/Swarm Free-modal finding. No product code changed during this follow-up audit.

## Fix checklist

Work through these individually. Mark complete only after the fix and relevant regression coverage are verified.

- [x] First: replace Free-plan Buy credits prompts in global and Swarm limit modals with plan-appropriate upgrade guidance (41 dialog tests; browser checked global Free preview).
- [ ] Remove the demoted-creator purchase permission override; match current backend roles.
- [ ] Explain locked-wallet and missing-Stripe refusal states instead of leaving Continue disabled without a reason.
- [ ] Route Benchmark Add credits to canonical organization billing with purchase intent.
- [ ] Preserve the billed organization in Computer, terminal, and Playground limit notifications.

## Expected behavior matrix

| Situation | Expected action |
| --- | --- |
| Free organization, owner | Explore plans; do not pitch a credit purchase |
| Free organization, admin/member | Explore plans or request an owner upgrade; do not suggest an admin can purchase around the Free restriction |
| Eligible paid organization, owner/admin | Buy credits for the affected organization |
| Paid organization, member | Request purchase from an authorized owner/admin |
| Locked wallet | Explain the lock and support path |
| Billing unavailable | Explain temporary unavailability; preserve dismissal |
| Spend budget reached | Manage budget; buying credits does not raise it |
| Concurrency throttle | Retry; do not sell credits |
| Eval iteration quota | Plan/reset guidance, distinct from model-credit exhaustion |

## Findings

### P2: Free organizations still get purchase promises before the corrected dialog

`mcpjam-limit-dialog.tsx:366` recognizes Free plans, but `CreditsLimitDialogView.tsx:151` still renders Buy credits for managers even when the upgrade path is shown. The Free member description at `mcpjam-limit-dialog.tsx:383` says an owner can buy credits or upgrade. `AllowanceLimitDialogView.tsx:85` leads managers to Buy MCPJam credits without a Free-plan eligibility input; its member request always asks for a purchase. `CreditBalanceCard.tsx:311` also advertises Buy credits based on role and static package availability, not plan eligibility.

Impact: users must click a purchase CTA to learn they cannot purchase. Swarm members can send an owner a request for an action unavailable on their current plan. The new shared dialog prevents checkout but does not correct these upstream promises.

Recommendation: use plan-aware actions at every entry point: Explore plans/request upgrade on Free, Buy credits/request purchase on eligible paid plans. Preserve separate owner-only upgrade permissions.

### P2: Creator status incorrectly grants the frontend purchase path

`useOrganizations.ts:66` accepts `isCreator` independently of current membership role. Backend `billing.ts`'s `getCreditCheckoutOrganizationContext` explicitly requires current admin/owner membership and excludes a demoted creator. The quote query uses the same current-role restriction.

Impact: a creator demoted to member can see purchase buttons, then reach a disabled Continue button instead of owner/admin guidance. This is a UX permission mismatch; backend enforcement still prevents purchase.

Recommendation: remove the creator override from the shared credit-management helper and add demoted-creator coverage for chat and global limits.

### P2: Paid-plan refusal reasons still end in an unexplained disabled button

`useCreditTopupPricing.ts` exposes `canPurchase`, Free-plan upgrade status, loading, and query errors. It does not distinguish a wallet lock, missing Stripe configuration, or insufficient current role. `CreditTopupDialog.tsx` disables Continue for all of them. Wallet-ineligible quotes also show Price at checkout despite checkout being unavailable.

Impact: the original confusing disabled-button experience remains for paid organizations with these conditions.

Recommendation: return a typed refusal reason from the backend and render matching support, administrator, or temporary-unavailability guidance. Do not infer a specific reason solely from `canPurchase: false`.

### P2: Benchmark Add credits drops the organization and purchase intent

`BenchRunnerPage.tsx:649` sends Add credits to `${APP_ORIGIN}/settings/billing`. Other purchase entry points use `/organizations/<id>/billing?topup=open`.

Impact: the benchmark flow does not preserve the organization or auto-open intent. Whether the legacy URL redirects correctly needs a live routing check; this audit does not claim a verified 404.

Recommendation: resolve the organization billed for the benchmark and use the canonical organization billing route with top-up intent. Give guests sign-in guidance first.

### P2: Some limit notifications omit the affected organization

`ComputerView.tsx:159`, `useComputerTerminal.ts:99`, and `PlaygroundMain.tsx:4383` call `notifyLimitHit()` without an organization. The global dialog falls back to stored active organization or the first available organization. Swarm API errors, by contrast, forward the response details so the notifier can extract an organization when the server supplies one.

Impact: when active context and billed context differ, purchase routing can target the wrong organization. This is a source-level risk; it needs a multi-organization reproduction.

Recommendation: carry the billed organization through these error paths and test switching organizations while a run is active.

## Surface inventory

| Surface | Current route/action | Assessment |
| --- | --- | --- |
| Usage & billing | Static catalog button → shared purchase dialog | Free dialog fixed; upstream label and paid refusal reasons need work |
| Chat error banners, three render sites | TopupGatedErrorBox → shared dialog with chat resume context | Wired; role helper mismatch and Free purchase wording remain |
| Global credit limit modal | Organization billing with `topup=open` | Wired and preserves explicit organization; Free CTA mismatch |
| Swarm allowance limit | Shared global modal's allowance variant | Wired; Free purchase/request guidance needs correction |
| Eval model-credit errors | evals-api → shared global credit modal | Wired; inherits shared issues |
| Eval iteration cap | Separate PlanLimitDialog | Correctly separate from top-up; do not conflate with wallet shortage |
| Agent panel / generation chat | Shared limit notifier + inline explanation | Wired through global modal; audit billed-org propagation end to end |
| Computer / terminal / Playground | Direct global limit notification | Wired; missing organization context at cited call sites |
| Benchmark quote | Add credits → legacy settings URL | Canonical organization routing missing |
| Guest credit wall | Sign-in/account/plan actions | Separate from organization checkout |
| Auto-reload | Separate setup/enrollment dialog | Outside manual top-up scope; not certified by this audit |
| External CLI/CI users | No modal in terminal | Need actionable billing link in errors; not audited here |

## Verification

- [x] 125 existing tests pass across global credit limits, eval plan limits, top-up CTA gates, owner requests, error classification, and checkout-return flow (7 files).
- [x] Source tracing covers the entry points and shared routing listed above.
- [x] Existing classifier explicitly excludes spend-budget errors and distinguishes concurrency throttles from purchase-worthy exhaustion.
- [x] Prior task verified the local Free purchase dialog and Explore plan navigation; 27 focused frontend tests passed for that fix.
- [ ] Paid owner/admin live top-up from each surface.
- [ ] Free owner/admin/member variants of global and Swarm walls.
- [ ] Demoted creator, locked wallet, and missing Stripe configuration UX.
- [ ] Multi-organization error routing.
- [ ] Benchmark Add credits destination.
- [ ] Stripe settlement and resume after payment, across chat/evals/swarm.

Passing existing tests does not certify these gaps: some assertions preserve today's Free-plan Buy credits behavior. Add plan × role × refusal-reason tests when correcting the entry points.


## Follow-up: active run and participant experience (2026-09-16)

Source audit plus 280 passing tests across eight files: swarm API, hosted eval API, credit classifier, global modal, Swarm running failures, Swarm create flow, minimal-mode chat, and ScenarioChatPage. These tests are not live exhaustion or payment-settlement certification.

### Priority checklist

- [ ] **P1 — Participant-aware live User Testing credit wall.** ScenarioChatPage renders ChatTabV2 in minimal mode with hosted scenario context (`ScenarioChatPage.tsx:1106`). Its chat HTTP/SSE handlers call the shared notifier (`use-chat-session.ts:2847,2888`). The globally mounted modal (`App.tsx:5415`) chooses guest signup vs organization top-up solely by viewer auth (`mcpjam-limit-dialog-store.ts:47`), with no participant/billing-owner distinction. Shared studies explicitly charge the organization (`ScenarioShareSection.tsx:145`). Consequently, a recognized credit error can offer a guest account creation or route a signed-in participant through their own fallback organization. This is a source-confirmed routing gap; reproduce actual hosted error payloads before claiming every live session exhibits it. Expected: preserve transcript, explain the study is paused because its organization needs credits, offer retry after replenishment; only authorized study managers get billing actions for the billed org.
- [ ] **P2 — Swarm launch credit refusals need an actionable wall.** `swarm-api.ts:902–939` parses a failed launch then throws LaunchJourneyRunError with only status/message. Unlike generation (`swarm-api.ts:1029`), it never notifies the credit modal. Create flow stops subsequent launches on HTTP 402 and reports the partial launch count (`new-swarm-create-flow.tsx:1460,1517`), which is good, but there is no direct credit recovery CTA. Preserve structured reason/org and classify wallet shortage separately from spend budgets and entitlement limits; do not open a purchase modal for every 402.
- [ ] **P2 — Swarm mid-run credit exhaustion needs one recovery prompt.** Running-step terminal failures are humanized into a banner (`new-swarm-running-step.tsx:840,1026`), not a credit modal. The canTopUp branch says “Add credit or connect your own provider key (BYOK)” (`:1051`), although feature usage still requires credits. Mixed runs with successful sessions suppress that banner, and the provider-rate-limit banner excludes account limits (`:890`), so affected rows can be the only explanation. Show one deduplicated credit warning/action per run, preserve completed results, and retain the distinction between provider throttles, spend caps, and MCPJam credit exhaustion.
- [ ] **P2 — Return to the affected run after replenishment.** Automatic return handling exists for chat and billing (`useCreditTopupReturnFlow.ts:32,105`); global modals navigate away to organization billing. No equivalent eval/swarm run return context was found. Carry a return destination and offer an explicit retry of unfinished work after balance refresh. Do not silently rerun completed/charged sessions.
- [ ] **P2 — Finish shared purchase eligibility and refusal UX.** Demoted creator override, locked-wallet/configuration refusal guidance, and missing billed-org context from the original checklist remain open. These affect all surfaces that reach the shared purchase flow.

### What is working

- Free global and Swarm prompts now offer Explore plans and Learn more about BYOK; eligible paid managers retain purchase actions and members retain owner requests.
- Swarm generation failures preserve structured details and raise the shared wall, with an error flag to avoid the generic failure card.
- Eval buffered and streamed API errors call the credit notifier; structured entitlement failures are rethrown separately for the eval-iteration wall. Eval handlers also handle server rejection after a stale client precheck (`use-eval-handlers.ts:287`).
- Shared classification excludes concurrency and spend-budget failures from credit upsells (`mcpjam-limit.ts:275`).
- Swarm launch fan-out stops scheduling further launches after a credit refusal and preserves the successful launch count.

### Manual verification still required

- [ ] Free and paid Swarm: generation refusal, launch refusal, all-failed and partially successful mid-run exhaustion.
- [ ] Evals: single case, batch, compare, grading; before-start and mid-stream credit failures, plus separate iteration cap.
- [ ] Live User Testing: guest participant, signed-in nonmember, study owner; use a billed organization different from the viewer’s active organization.
- [ ] Dismissal does not loop/reopen on polling; a fresh user retry can reopen guidance.
- [ ] Replenishment refreshes balance before retry; no duplicate spend; transcript and completed results survive navigation.
- [ ] Spend cap and provider 429 give appropriate manage-budget/retry guidance rather than purchase promises.
