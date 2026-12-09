# Pricing and billing rollout guide

An operating reference for changes across **mcpjam-backend**, **inspector** and **mcpjam-webapp**. Use this for a pricing launch, an incremental billing change, or a rollback. The procedure depends on what a change affects, not on a particular launch checklist, price, or feature list.

**Source audit: September 12, 2026.** Local working trees inspected: Inspector `302156e4d`, backend `dea1ad2b`, website `6927cb0`, including uncommitted changes. This is a code audit, **not verification of deployed code, live environment values, PostHog targeting, Stripe configuration, or production data**. Recheck those before operating. Source links resolve against sibling repository checkouts; the source index is at the end.

## 1. The operating rule

**Deploy compatibility first. Release offers, change usage charging, grant allowances, and enable automatic payments as separate decisions.** There is no single switch that safely enables or disables all billing.

Before changing anything, record the target environment, deployed revisions, existing flag values, affected organizations, expected behavior and rollback action. Preserve existing settings unless the change explicitly requires modifying them. An initial-launch recipe that says “off” is not a command to reset an already operating deployment.

Five different questions must be answered:

| Question | Authority in current code |
| --- | --- |
| What can this person see and buy? | `resolvePricingWorld`, server-owned enrollment and the offered catalog |
| What plan does this organization actually hold? | `resolveCatalogPlan`, including Stripe-derived assignment and audited overrides |
| How is usage priced and paid for? | `BillingProfile`, rate-card mode, ledger/bucket routing, and the separate computer meter |
| What can this actor do? | Authentication, organization role, backend entitlements and resource limits |
| What does the interface show? | Backend responses plus Inspector presentation flags and website publishing/cache state |

The **actor** is the person making a request. The **organization** is the billing scope. A different actor can see different offers for the same organization without changing its current charges.

## 2. Existing controls: exact meanings

### Backend environment controls

These are read from the **Convex deployment environment**, not from a website or Inspector environment file. Mode readers trim whitespace and lowercase their input. The boolean readers below require the exact string `1`; `true`, `on` and `yes` do not enable them. Defaults are implementation defaults, not recommended production values. [B1]

| Control | Values; default | What it changes | What it does not do |
| --- | --- | --- | --- |
| `PRICING_V2_MODE` | `off`, `targeted`, `on`; default `off` | Offered catalog; also the default bundle for **unpinned Free organizations** | Does not revoke purchased v2 plans, stop Stripe renewals, clear overrides, or disable rate-card charges for an already-v2 org |
| `RATE_CARD_MODE` | `off`, `shadow`, `enforce`; default `off` | New platform-unit fees and metered-call repricing for organizations resolving to a v2 bundle | Does not control who sees pricing, all existing model charges, subscription payments, manual top-ups, or the computer meter's execution mode |
| `EVAL_STARTER_ALLOTMENT_ENABLED` | Exact `1`; otherwise disabled | Grants the starter iteration pool at eligible lifecycle call sites | Does not retroactively backfill everyone, reset a consumed pool, revoke existing pools, or itself subsidize model/platform charges |
| `BILLING_GATING_ENABLED` | Exact `1`; otherwise disabled | General entitlement enforcement configuration and required organization context; enforcement also considers organization grace periods | Is not a universal “stop billing” switch. Some quota checks deliberately bypass it; ledger spend and unit fees have their own paths |
| `TEAM_MONTHLY_CREDITS_ENABLED` | Exact `1`; otherwise disabled | Legacy ledger routing and legacy allowance-reconciliation behavior | Does not disable v2 commercial ledger usage or all tagged allowance grants. Do not turn it off to roll back v2 |
| `STARTER_TRIALS_ENABLED` | Exact `1`, **and** `BILLING_GATING_ENABLED=1` | Enables the separate starter-trial machinery, including recognition of an active trial overlay | Is not the 500-iteration grant switch. Turning it off can change access for existing trial users |
| `PRICING_V2_TRIAL_PLAN` | `off`, `pro`, `team`; default `off` | Selects the bundle for an active eligible trial: `off` means legacy `team_v1`; other values mean the corresponding v2 bundle | Does not disable trials. Is not scoped to pricing-enrolled testers and can resolve trials to v2 even when pricing offers are `off` |
| `COMPUTERS_BILLING_MODE` | `off`, `shadow`, `enforce`; default **`shadow`** | Whether computer-time settlement is skipped, tracked/forgiven, or eligible for actual debit | Does not follow `RATE_CARD_MODE` automatically. Enforce also requires billing enforcement active and a non-forgiven billing kind |
| `ALLOW_BILLING_SIMULATION` | Exact `1`, and `CONVEX_DEPLOYMENT` must not start with `prod:` | Allows supported callers to honor a stored simulation | Does not test Stripe payments; a simulated profile is not a commercial ledger profile |

Sources: [B1–B3], [B6–B9]. Do not rely on an environment variable's name alone: allowance reconciliation and spending consult related but distinct conditions.

**Ownership:** billing engineering owns the pricing, charging, allowance and trial controls; the computer-runtime owner co-owns computer metering. Assign actual operator and backup names in the release record. Offer/grant rollout controls are release controls; charging and payment stop controls are operational controls. Plan entitlements and customer consent are persistent product state, not temporary flags.

### Server-owned cohort and organization controls

These are database fields changed through audited, authorized user-ops mutations, not PostHog experiments. [B4]

| Control | Use | Scope and persistence |
| --- | --- | --- |
| `setUserPricingV2Enrollment` → `users.pricingV2EnrolledAt` | Let an internal tester or invited customer see/buy v2 while mode is `targeted` | Per user. Enrollment alone never changes their organization's billing bundle. Removing enrollment does not undo a purchase |
| `setOrganizationCatalogPlan` → `organizations.catalogPlanId` | Pin an eligible non-Stripe-billed organization to `free`, `free_v1`, or hand-managed `enterprise`; `null` clears the pin | Per organization. Paid Pro/Team assignment is refused here; Stripe-derived assignment owns those. Free pins survive offer-mode changes |
| `setPricingOverride` / `clearPricingOverride` → `organizations.pricingOverride` | Audited debugging or exceptional entitlement treatment; optional expiry | Overrides the held bundle for profile resolution and can therefore affect real usage pricing. Does not change the Stripe subscription or its actual seat billing |

Use a real Stripe test subscription to verify paid behavior. An override is not a purchase, not proof that allowance grants or webhooks work, and not a general customer migration mechanism.

Writes require employee access; when `USER_OPS_ADMIN_EMAILS` is nonempty, they additionally require that named allowlist. When it is empty, the write gate permits employees under `MCPJAM_EMPLOYEE_EMAIL_DOMAINS` (default `mcpjam.com`). Do not confuse this with the stricter transcript-reading gate. [B4]

### Inspector presentation controls

| Control | Current behavior | Rollout requirement |
| --- | --- | --- |
| PostHog `billing-entitlements-ui` | Most billing UI/gates require strict `true`. The checkout-intent handler explicitly refuses when it is `false`; unresolved flag state is handled differently at different call sites | Verify `true`, `false`, delayed and blocked flag delivery. Ensure intended buyers can actually reach checkout; this flag is not backend authorization |
| PostHog `credit-estimate-enabled` | Shows pre-run credit estimates only on strict `true`; absent/unresolved is hidden | Enable when estimates match the effective billing behavior. Hiding estimates does not change charges |
| PostHog `guest-credit-wall-copy` | `treatment` changes guest-wall copy/actions; other resolved values use control. While flags are unresolved, control renders without an attributed impression | Keep experiment attribution separate from pricing eligibility and sign-in enforcement |
| Feature visibility flags, e.g. `evaluate-enabled` | Advertise the associated product surface | Do not infer authentication, entitlement, or charge authorization from visibility |

Sources: [I1–I4]. The discussed sidebar warning-pill experiment was not found as a corresponding rollout control in the inspected sidebar implementation. Verify its actual deployed key/branch before including it in a release manifest; do not invent a key from the meeting description.

### Website publishing controls

The website's pricing fetch calls `${CONVEX_HTTP_URL}/public/billing/catalog`, with Next fetch revalidation set to 300 seconds. The backend response also advertises `Cache-Control: public, max-age=300`. That endpoint returns **v2 only when `PRICING_V2_MODE=on`**. `targeted` still returns v1 because the endpoint has no actor. Signing into the website does not change that public response. [W1, B5]

`MCPJAM_APP_URL` on the backend supplies the catalog's checkout destination, defaulting to `https://app.mcpjam.com`. Check that website → backend → app → Stripe all belong to the intended environment. Configuration presence is not connectivity validation: for example, billing status's `billingConfigured` checks for a Stripe secret's presence. Do not record secret values in a release log.

There is no independent public-pricing publication flag in this inspected path. Publish compatible rendering first; flip the backend catalog only once checkout is ready. A targeted website preview needs an isolated preview environment or an explicitly implemented authenticated preview path. Never serve personalized pricing through the shared public cache.

## 3. How the backend resolves a customer

### Held plan: highest applicable rule wins

1. An allowed non-production simulation.
2. An active, valid organization pricing override.
3. A Stripe-held/paid bundle, including legacy fallback for missing assignment.
4. Hand-managed Enterprise/other recognized paid plan fallback.
5. An active trial, using `PRICING_V2_TRIAL_PLAN` as described above.
6. A persisted Free bundle pin; otherwise `free` when pricing mode is `on`, and `free_v1` in other modes.

Rules 3–4 share the `resolveStripeHeldCatalogPlan` implementation. Guest profiles use legacy Free semantics regardless of the public offer switch. [B2]

### Offered catalog: a separate decision

```mermaid
flowchart TD
  A[Resolve offers for this request] --> B{PRICING_V2_MODE}
  B -->|off| V1[Offer v1]
  B -->|on| V2[Offer v2]
  B -->|targeted| C{Organization resolves to v2?}
  C -->|yes| V2
  C -->|no| D{Actor has server-owned enrollment?}
  D -->|yes| V2
  D -->|no or no actor| V1
```

The public endpoint bypasses the targeted actor/org checks and uses only `on` versus other modes. An enrolled person may see v2 offers while still consuming a v1 Free bucket. Once an org holds v2, other members can see v2 offers in targeted mode without individual enrollment. [B2, B5]

### Behavior examples

Assume no active trial, simulation or override unless stated. “Rate behavior” refers to `RATE_CARD_MODE`, not Stripe or computer-time settlement.

| Pricing mode | Actor / organization | Offered catalog | Held profile | Rate behavior |
| --- | --- | --- | --- | --- |
| `off` | Unpinned Free | v1 | `free_v1` | Legacy, regardless of rate-card mode |
| `targeted` | Enrolled user, unpinned Free org | v2 | `free_v1` | Still legacy |
| `targeted` | Org pinned to `free` | v2 | v2 `free` | Follows rate-card mode |
| `targeted` | Unenrolled colleague of a v2 Pro buyer | v2 | v2 `pro` | Follows rate-card mode |
| `off` | Existing v2 Pro buyer | v1 offers | v2 `pro` | Still follows rate-card mode; v2 offers close |
| `on` | Legacy Team subscriber | v2 offers | `team_v1` | Legacy; not automatically migrated |
| `on` | Unpinned Free org | v2 | v2 `free` | Follows rate-card mode |
| `on` | Free org explicitly pinned `free_v1` | v2 offers | `free_v1` | Still legacy |
| `off` | Active trial, trial overlay `pro` | v1 offers | v2 `pro` trial | Follows rate-card mode |

**Important rollback correction:** `off` is not merely a pause. It reopens v1 offers and returns unpinned Free organizations to v1 defaults. It leaves purchased v2 plans, explicit pins and active v2 overrides/trials in effect. A switch that pauses new purchases while preserving all offers and entitlements is a separate capability, not currently supplied by this mode.

## 4. What shadow and enforcement actually mean

For v1 profiles, `feeMode` is always `off`. For v2 profiles, it follows `RATE_CARD_MODE`. [B3, B6]

| Work | `off` | `shadow` | `enforce` |
| --- | --- | --- | --- |
| Platform-unit fees | No new unit-fee debit | Write `rateCardShadowCharges`; no new unit-fee debit | Debit credits or the bucket through the implemented charge path; stamp rate-card metadata |
| Eligible hosted metered ledger calls | Existing debit behavior | Existing debit **still occurs**; additionally record proposed pricing | Reprice from provider cost using the card; stamp rate-card metadata |
| Stripe subscriptions / manual purchases | Normal independent behavior | Normal independent behavior | Normal independent behavior |
| Computer time | Controlled separately | Controlled separately | Controlled separately; v2 terminal rate can change |

Shadow is not a free sandbox. Use Stripe test mode for payment tests. Missing shadow rows may mean the organization is still v1, the request bypassed that charge site, or there is a bug; they are not evidence that pricing is correct.

`RATE_CARD_MODE=enforce` reaches **every organization that resolves to v2**, including previous buyers, Free pins, overrides and trial overlays. It is not restricted to newly enrolled users. Before changing it, inventory those populations. If v2 is already broadly in use, a new global card edit cannot be safely canaried just by setting offers to `targeted`: use a versioned card/bundle or implement a per-org effective rate mode first.

Current unit fees are **best-effort**, not hard access gates: insufficient credit can leave a reported shortfall; locked wallets can refuse the fee without failing the caller's transaction. Model-spend checks are separate. Monitor `platform_fee_uncollected`; do not assume `enforce` guarantees full collection for every unit. [B6]

Computer-time debit additionally requires `COMPUTERS_BILLING_MODE=enforce`, active billing enforcement after grace, and a non-forgiven billing kind. Terminal rates can follow the v2 card; desktop-browser rates remain separately configured. Computer shadow settlement records/forgives the amount rather than accruing a debt to bill later. Test the combined computer/rate-card/grace states; one successful rate-card test does not establish computer charging. [B7]

## 5. Decide how to release a change

Run this decision tree for **each change**, even if it belongs to a larger pricing PR. A change can take multiple branches; satisfy all applicable branches.

```mermaid
flowchart TD
  A[Classify the change] --> B{Changes money, grants, access or stored state?}
  B -->|no| C{Changes advertised prices or checkout navigation?}
  C -->|no| D[Ship UI independently; preserve old and new contracts]
  C -->|yes| E[Coordinate catalog, checkout, copy and cache verification]
  B -->|yes| F{Existing backend control isolates the affected population?}
  F -->|no| G[Implement versioning or a scoped backend gate first]
  F -->|yes| H[Record scope and fallback; deploy compatible code]
  G --> H
  H --> I[Test off and on paths plus rollback]
  I --> J[Internal cohort; shadow where supported]
  J --> K{Expected effects and reconciliation verified?}
  K -->|no| L[Hold expansion; use the specific rollback]
  K -->|yes| M[Real-charge cohort; then broader release]
```

| Change category | Use / implementation requirement |
| --- | --- |
| Layout, names, neutral credit bar, navigation | Usually no new flag. Must render actual legacy and v2 balances and remain usable without PostHog. Cosmetic code does not earn permission to change billing |
| New plan, new offer price, comparison/calculator | Backend catalog/version plus matching Stripe catalog and client support. Separate advertised offers from existing subscriptions. No hardcoded UI cohort that bypasses server eligibility |
| Usage conversion, rounding, platform fees | Existing rate-card pipeline only where the charge site actually honors it. For a new daily-bucket path, implement equivalent version/mode handling; the flag will not gate arbitrary new code automatically |
| New grant, free allowance, expiry/rollover change | Explicit eligibility and idempotent grant/migration design. Grant enablement and existing-grant honor are separate. Never turn a release switch into a balance reset |
| Sign-in or entitlement restriction | Backend enforcement with compatibility for all callers. Add a separate scoped gate if gradual enforcement is needed; `billing-entitlements-ui` and product-visibility flags are insufficient |
| Auto-reload or invoice automation | Backend execution stop, eligibility, customer/contract consent and retry/idempotency design. These are separate from catalog release |
| Usage reporting | Can deploy independently if data already exists. Identify actual debit versus estimate/shadow/bucket usage; do not count a zero-value bucket marker as full spend |
| Data migration | Dry-run/counts, bounded pagination, idempotency, expected before/after state and recovery. A flag flip does not undo persisted writes |
| Changes affecting already-live v2 customers | Preserve current production modes; isolate the new implementation by version/cohort. Do not reuse the initial launch's `off → targeted → on` sequence blindly |

### Required PR release note

Every billing-related PR should include:

```text
Behavior changed:
Control and owner (existing / newly implemented / no flag needed):
Scope (actor / org / all v2 / all users / public catalog):
Off, unresolved and on behavior:
Deployment prerequisites and minimum supported client contract:
Persistent writes / external payment effects:
Verification evidence and observable abort conditions:
Rollback action, effects that remain, and recovery owner:
Cleanup condition (or why the control stays operational):
```

## 6. Initial-launch sequence

This sequence applies only after confirming it will not unintentionally change an existing deployment's v2 customers. “Preserve” means record and retain the current value; it does not mean unset.

| Stage | Pricing / rate-card controls | Other controls | Exit gate |
| --- | --- | --- | --- |
| Baseline | Read actual values | Record existing billing, ledger, trial, computer and PostHog configuration | Know deployed code, catalog, Stripe account/mode and affected populations |
| Deploy foundations | `off` / `off` **only if appropriate for the verified baseline** | Preserve existing enforcement/ledger/trial/computer settings; new automation off | Old client contracts work; no unintended live behavior change |
| Internal preview | `targeted` / `shadow` | Enroll named internal users; pin dedicated test Free orgs; explicitly choose trial/grant tests | Correct actor offers, real org profile, shadow rows, checkout and actual legacy spend |
| Real-charge canary | `targeted` / `enforce` | Audit every resolving-v2 org first; automatic payments remain independently gated | Intended charges match recorded units; grants, retries and plan changes reconcile |
| Wider invited cohort | Keep `targeted` / `enforce` | Expand named enrollment/eligible orgs deliberately | Same checks for diverse organizations and supported clients; no unexplained regressions |
| Public offers | `on` / `enforce` if charging is approved | Publish compatible website; verify billing UI flag; manage grants independently | Fresh public website and app agree; new and legacy customer journeys pass |
| Independent capabilities | Preserve approved pricing modes | Roll out auto-reload, invoice automation or grants under their own conditions | Their own consent, payment, reconciliation and rollback tests pass |

Do not progress just because a time window elapsed. A small business may need explicit fixtures and Stripe test clocks for renewals rather than waiting for enough organic traffic. Production canaries need real observed outcomes as well as passing staging tests.

### Baseline and deployment prerequisites

1. Record revisions and uncommitted changes intended for the release. Confirm each deployed artifact rather than assuming the local checkout is production.
2. Read only the required nonsecret configuration values from the selected deployment. Record Stripe **account/mode and price identifiers**, not credentials. Confirm webhook environment and app return origins.
3. Inventory actual bundles, active overrides, active trial overlays, Free pins and v2 enrollments. Review unexpected paid or retired plan values. `countRetiredProPlanRows` is useful during the original Pro revival, but once legitimate v2 Pro customers exist, classify rows by provenance instead of requiring every Pro count to be zero. Because held-plan resolution recognizes Pro independently of the offer switch, audit old Pro rows before deploying a revival, not merely before setting offers `on`. [B2, B10]
4. Run the idempotent legacy catalog backfill where applicable, carrying `continueCursor` into the next call until `done`. It tags live legacy Team and Enterprise rows, skips existing assignments and leaves Free dynamic. Missing legacy Team assignment already has a resolver fallback; the backfill makes preservation explicit. [B10]
5. Dry-run Stripe catalog sync in test mode, inspect the delta, then apply and test. Repeat dry-run/review/apply for production using the repo's explicit live-confirmation path. Sync does not take its visibility from `PRICING_V2_MODE`: a sync may publish Stripe objects even while offers are closed. Existing legacy price replacement is refused, but changed nonlegacy prices can be replaced; inspect resulting IDs, lookup-key transfers and existing subscriptions. [B11]
6. Verify downstream lookup-key consumers, including the documented Stripe → Convex → Attio workflow. An unmapped v2 key goes to Needs Review; a code deployment alone does not update that external workflow. [B11]
7. Deploy backend compatibility before frontends require new fields. Publish frontend support before selling a new plan. Keep webhook, renewal, cancellation and support paths working for old subscriptions.
8. Rehearse each intended rollback in a test environment. Record which operations still complete after a switch changes, including in-flight requests and pending Stripe payments.

### Inspector and website compatibility gate

The audited clients still contain Team-only catalog/checkout assumptions. Inspector `getCreditBalance` consumption recognizes `daily` and `monthly_per_seat`; backend can return `monthly_flat` only after a client sends `acceptsFlatBillingModel: true`. Keep that compatibility response until clients understand the new discriminator. Supporting a flat balance bar does not by itself make an old client capable of buying Pro. [I5, B5]

Verify hosted Inspector, local Node Inspector, desktop, and relevant CLI/SDK ingestion paths. Those releases do not update atomically. Retain contracts for supported old clients or provide a deliberate upgrade path before activating behavior they cannot represent.

For the website, check not only cards but metadata, FAQ/structured data, `public/pricing.md`, comparison copy and calculator assumptions. Several are static and will not update when the backend catalog changes. Both the HTTP cache and Next revalidation can expose old pricing during a transition; there is no guaranteed atomic five-minute cutover. Verify the fresh public response and the rendered production page, including checkout links, after cache refresh/invalidation. Revalidate these after rollback too. [W1–W2]

### Starter allowance gate

The current grant is 500 iterations once per signed-in owner, attached to the first eligible owned org. Anonymous owners are excluded; lifecycle calls include sign-in/promotion. Switching grant enablement off does not stop use of an already-granted pool. [B8]

**Current implementation limitation:** `starterDrawFor` returns zero for an uncapped quota, and the quota-consumption function returns early for uncapped plans. The v2 catalog makes eval iterations uncapped. The grant is therefore currently a quota allowance, not proof of 500 free billed iterations on v2. Unit-fee charging is separate. Do not launch a promise of “500 free evals” until tests prove exactly which fees/model costs it covers, that it is consumed on eligible v2 plans, and what happens when exhausted. The catalog comment saying new v2 orgs draw the pool is insufficient evidence against the charge/quota implementation. [B8]

No per-cohort grant condition was found in the audited enablement reader. For a grant canary, implement scoped eligibility or use an isolated environment. A backfill for existing users requires its own eligibility, deduplication and audit record.

### Automatic payment gate — implementation still required

The inspected Inspector working tree has an `AutoTopupSettings` component accepting optional enrollment/save props. No supplied `autoTopup=` wiring or backend auto-reload executor/control was found in the inspected paths. This UI is not evidence that automatic payment is operational. No Enterprise monthly invoice-automation control was found either. [I6]

Before either capability rolls out, implement and test:

- A **backend execution stop**, checked before initiating each external charge and on retries. A proposed name such as `AUTO_RELOAD_ENABLED` is a design suggestion, **not an existing flag to set**.
- Separate organization eligibility and explicit enrollment/contract state. Eligible does not mean opted in; hiding UI does not withdraw consent or stop a worker.
- Atomic monthly-cap reservation, an idempotent charge identity, at most one appropriate pending refill per org, and no duplicate grant when a webhook retries.
- Disabled behavior that stops new initiations while still reconciling payments already accepted by Stripe. A stop switch cannot cancel an external payment that has already been submitted.
- Clear failed-payment/authentication recovery and available manual purchase/support paths. Verify the exact definition of “monthly cap” before enforcing it.
- Cohort eligibility for a canary. A global execution switch alone cannot isolate a subset of already-enrolled organizations.

## 7. Verification and promotion evidence

Use the current code's expected catalog and rate card as the oracle after product decisions are approved. Do not encode a launch price or allowance into this guide as a permanent truth.

| Scenario | Evidence required |
| --- | --- |
| Guest pricing → sign-in → checkout | Selected plan/interval survives; no infinite loading; back/cancel preserves session and usable Billing |
| Enrolled user on legacy Free | v2 offers but legacy held profile until purchase or explicit Free pin |
| v2 Free test org | Effective bundle/mode, credit debit and exhaustion agree across displayed balance, actual usage and ledger/bucket evidence |
| Pro and flat Team purchase | Correct Stripe price, quantity/model, webhook-derived assignment and exactly one appropriate allowance grant |
| Legacy Team through public launch | Held legacy bundle, seat billing and allowance behavior remain consistent; no unintended v2 fees |
| Legacy → flat plan change | Supported migration path or explicit support handoff; current backend can return `billing_plan_change_requires_support` rather than completing it automatically |
| Renewal / annual allowance / cancellation / past-due | Correct periods and recurring grants, proration/scheduled changes, no duplication or loss of purchased credits |
| Starter allowance | First eligible owner, second org, existing user, guest promotion, exhausted pool, uncapped v2, grant switch off after grant; agreed fee subsidy actually works |
| Unit fee and model spend | Units match the finalized definition; hosted/BYOK and UI/CLI/SDK paths covered; retry charges once; insufficient balance/wallet lock match documented policy |
| Mode change during work | Long eval, computer span, reserved model spend and pending payment settle according to an explicit rule; no assumption that start-time pricing is universally frozen |
| Flag delivery | PostHog true/false/unresolved/blocked; sign-in identity changes; no unauthorized access or dead checkout |
| Automatic payment | Opted-out user never charged automatically; cap/concurrency/failure/disable-during-retry and webhook replay reconcile |

Observe actual Stripe transactions and subscription state, Convex credit transactions/grants, bucket balance, `rateCardShadowCharges`, and user-visible outcomes. Existing events include `rate_card_shadow_charge`, `platform_fee_uncollected`, `computer_time_settled`, `computer_time_desktop_rate_unset`, `llm_spend_charge_succeeded` and `llm_spend_charge_failed`. A shadow amount is not revenue; a successful API response is not proof of payment settlement. [B6–B7, B9]

Record the dashboard/query links used for each release; this audit did not verify live dashboards or automated stop wiring. Set acceptable checkout/error-rate baselines for the specific cohort before ramping. **Hold immediately** for unexplained duplicate/incorrect charges, wrong Stripe environment, wrong held plan, unauthorized automatic charge, lost credits, legacy-plan drift, or an unusable upgrade/cancel flow. Investigate collection shortfalls against the best-effort policy rather than silently treating all shortfalls as expected.

Existing test entry points to reuse:

- Backend: `convex/lib/pricing/__tests__/` (mode, resolution, checkout, profile, starter, catalog); `tests/convex/pricingParity.test.ts`; `tests/stripe/`; billing credit, computer-time and migration tests. Run `npm run test:once`, `npm run typecheck`, and required lint/checks for an implementation release. Preserve parity deliberately; do not refresh a changed snapshot just to make it pass.
- Inspector: billing hooks, balance components, sidebar, deep-link/checkout-intent and organization billing tests. Package scripts include `npm run test -w @mcpjam/inspector` and `npm run typecheck:client -w @mcpjam/inspector`; include applicable repo checks and design checks for UI work.
- Website: pricing catalog/config/view-model tests and `npm test`, plus build/lint for the changed release. Test catalog fetch failure and both catalog shapes.

This reference was validated against source; these application suites were not run as part of writing the guide. Passing unit tests does not replace test-mode payment flows or live canary evidence.

## 8. Rollback decision tree

Choose the smallest control that stops the actual failure. Record the old and new value and affected population before changing it.

| Failure | Containment | What remains / recovery |
| --- | --- | --- |
| Wrong new offers or broken v2 checkout | Return to `targeted` if a controlled allowlist is acceptable; `off` closes all v2 offers | `targeted` still offers v2 to held-v2 orgs and enrolled users. `off` offers v1 instead and changes unpinned Free defaults. Neither is a universal sales pause |
| Incorrect new usage prices/fees | Return `RATE_CARD_MODE` to `shadow` if shadow computation is healthy, otherwise `off` | Existing model charges, Stripe payments and separate computer charges continue. Prior debits are not reversed. Reconcile affected operations and compensate explicitly |
| Incorrect computer-time debit | Use computer `shadow` for continued tracking/forgiveness, or `off` if settlement itself is faulty | Review in-flight spans/caller timestamps. Previously settled amounts are not refunded; do not later replay forgiven shadow amounts as debt |
| Bad new starter grants | Disable starter grant enablement | Existing pools and consumed markers persist. Inventory erroneous grants; correct through an audited, idempotent procedure |
| Automatic charges malfunction | Disable the **implemented backend executor**, then reconcile pending payments | UI flags cannot stop it; submitted external payments may still settle. Preserve webhook reconciliation and prevent duplicate retries |
| Broken UI only | Roll back the UI or presentation experiment while retaining billing-compatible rendering | Backend enforcement and charges continue. Do not hide the only usable management path from paying customers |
| Bad trial behavior | Restore the recorded trial flags/overlay after reviewing affected active trials | Changing these can change present entitlements and ledger routing, not just future trials |
| Bad migration or grant reconciliation | Stop the relevant writer/scheduler and use its recovery plan | Offer flags do not undo data. Do not delete financial history or rerun grants with new identities as a shortcut |

After a rollback, verify an existing v2 buyer, legacy subscriber, unpinned Free org, pinned Free org and active trial—not just the homepage. Check public caches and old clients. Preserve webhook and renewal compatibility with anything already sold. An old binary predating Pro/flat support may be an unsafe rollback target even when the feature flag is off; prefer the last compatible revision or a forward fix.

## 9. Keep the reference independent of scope

For each new billing capability, update its control definition, authority, scope, default, persistent effects, evidence and rollback row **in the same PR**. If no current control isolates its impact, add one or version the behavior before calling it a canary.

After a release stabilizes, remove temporary UI/offer experiments only when old callers and customer state no longer require the branch. Keep legacy catalog mappings and operational stops as long as active subscriptions or recovery obligations need them. Do not delete grandfathered behavior merely because public rollout reached 100%.

Copy this record for every promotion or rollback:

```text
Change / operator / backup / timestamp:
Target deployment + Stripe account/mode + website/app origins:
Deployed revisions and compatible rollback revision:
Current -> proposed nonsecret flag values:
Affected users/orgs, including pins, overrides and trial overlays:
Expected offer / held-plan / charge / grant / UI behavior:
Existing data or external side effects that persist:
Checks and dashboard/query links, sample transaction/grant IDs:
Abort condition and exact containment action:
Observed result / next decision / cleanup owner:
```

## Source index

- **B1 — mode readers:** [pricingMode.ts](../../mcpjam-backend/convex/lib/pricing/pricingMode.ts).
- **B2 — offers and held-plan resolution:** [index.ts](../../mcpjam-backend/convex/lib/pricing/index.ts), [resolve.ts](../../mcpjam-backend/convex/lib/pricing/resolve.ts), [checkout.ts](../../mcpjam-backend/convex/lib/pricing/checkout.ts).
- **B3 — effective profile and catalogs:** [profile.ts](../../mcpjam-backend/convex/lib/pricing/profile.ts), [catalogPlans.ts](../../mcpjam-backend/convex/lib/pricing/catalogPlans.ts), [rateCards.ts](../../mcpjam-backend/convex/lib/pricing/rateCards.ts).
- **B4 — authorized operations:** [userOps/pricing.ts](../../mcpjam-backend/convex/userOps/pricing.ts), [requireEmployee.ts](../../mcpjam-backend/convex/lib/requireEmployee.ts), [orgOverview.ts](../../mcpjam-backend/convex/userOps/orgOverview.ts).
- **B5 — public and authenticated contracts:** [http.ts](../../mcpjam-backend/convex/http.ts) (`/public/billing/catalog`), [billing.ts](../../mcpjam-backend/convex/billing.ts) (`getOrganizationBillingStatus`, `getPlanCatalog`, `getCreditBalance`, plan-change handlers), [billingCatalog.ts](../../mcpjam-backend/convex/lib/billingCatalog.ts).
- **B6 — actual charges:** [unitFees.ts](../../mcpjam-backend/convex/billing/unitFees.ts), [credits.ts](../../mcpjam-backend/convex/billing/credits.ts), [sdkEvals.ts](../../mcpjam-backend/convex/sdkEvals.ts).
- **B7 — computer settlement:** [computerTime.ts](../../mcpjam-backend/convex/billing/computerTime.ts).
- **B8 — grants and quota:** [starter.ts](../../mcpjam-backend/convex/lib/pricing/starter.ts), [tierLimits.ts](../../mcpjam-backend/convex/lib/tierLimits.ts), [entitlements.ts](../../mcpjam-backend/convex/lib/entitlements.ts).
- **B9 — spend and allowances:** [teamSpend.ts](../../mcpjam-backend/convex/billing/teamSpend.ts), [teamAllowance.ts](../../mcpjam-backend/convex/billing/teamAllowance.ts), [usage/rateLimit.ts](../../mcpjam-backend/convex/usage/rateLimit.ts), [spendBudget.ts](../../mcpjam-backend/convex/billing/spendBudget.ts).
- **B10 — legacy backfill/audit:** [backfillCatalogPlanIds.ts](../../mcpjam-backend/convex/migrations/backfillCatalogPlanIds.ts).
- **B11 — Stripe and downstream configuration:** [syncStripeCatalog.ts](../../mcpjam-backend/scripts/syncStripeCatalog.ts), [stripeCatalog.ts](../../mcpjam-backend/convex/lib/stripeCatalog.ts), [stripe-attio-billing-sync.md](../../mcpjam-backend/docs/stripe-attio-billing-sync.md), [package.json](../../mcpjam-backend/package.json).
- **I1 — app flag and checkout behavior:** [App.tsx](../mcpjam-inspector/client/src/App.tsx), [billing-gates.ts](../mcpjam-inspector/client/src/lib/billing-gates.ts), [OrganizationsTab.tsx](../mcpjam-inspector/client/src/components/OrganizationsTab.tsx).
- **I2 — estimates:** [useCreditEstimateEnabled.ts](../mcpjam-inspector/client/src/hooks/useCreditEstimateEnabled.ts).
- **I3 — guest wall:** [mcpjam-limit-dialog.tsx](../mcpjam-inspector/client/src/components/mcpjam-limit-dialog.tsx).
- **I4 — sidebar:** [sidebar-credits.tsx](../mcpjam-inspector/client/src/components/sidebar/sidebar-credits.tsx), [useEvaluateEnabled.ts](../mcpjam-inspector/client/src/hooks/useEvaluateEnabled.ts).
- **I5 — client contracts:** [useCreditBalance.ts](../mcpjam-inspector/client/src/hooks/useCreditBalance.ts), [useOrganizationBilling.ts](../mcpjam-inspector/client/src/hooks/useOrganizationBilling.ts), [billing-deep-link.ts](../mcpjam-inspector/client/src/lib/billing-deep-link.ts), [OrganizationBillingSection.tsx](../mcpjam-inspector/client/src/components/organization/OrganizationBillingSection.tsx).
- **I6 — local automatic top-up UI:** [AutoTopupSettings.tsx](../mcpjam-inspector/client/src/components/billing/AutoTopupSettings.tsx), [CreditBalanceCard.tsx](../mcpjam-inspector/client/src/components/billing/CreditBalanceCard.tsx). The former was untracked at audit time.
- **W1 — website catalog/cache/rendering:** [pricing-catalog.ts](../../mcpjam-webapp/app/pricing/pricing-catalog.ts), [PricingPageClient.tsx](../../mcpjam-webapp/app/pricing/PricingPageClient.tsx), [pricing-page-view-model.ts](../../mcpjam-webapp/app/pricing/pricing-page-view-model.ts).
- **W2 — static pricing content:** [pricing/page.tsx](../../mcpjam-webapp/app/pricing/page.tsx), [pricing-config.ts](../../mcpjam-webapp/app/pricing/pricing-config.ts), [pricing-faq-content.ts](../../mcpjam-webapp/app/pricing/pricing-faq-content.ts), [pricing.md](../../mcpjam-webapp/public/pricing.md), [calculator plans.ts](../../mcpjam-webapp/app/pricing-calculator/_pricing/plans.ts).
