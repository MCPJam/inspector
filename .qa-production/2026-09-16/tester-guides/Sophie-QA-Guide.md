# Sophie: Inspector pricing checks

Use **sophie@mcpjam.com**. Your focus is **desktop**. Start with **Free initially; Pro only if agreed with Prathmesh**.

The earlier QA orgs were deleted. Create your org through Inspector and use the normal purchase flow. No plan overrides.

## 1. Create your organization

1. Sign in to [Inspector](https://app.mcpjam.com/).
2. Open the organization switcher in the sidebar. Choose **New organization**.
3. Name it **Sophie — Pricing** and click **Create**.
4. Open the org’s settings. Copy its link into your results.
5. Create a project named **Pricing checks**. Invite the other testers as members from the org’s members settings, if the plan allows it.

**No “New organization” button?** Inspector currently limits users to one organization they created. Ask Prathmesh to arrange access or resolve the limit. Do not delete an existing work org to get around it.

Before paying, confirm that Plans shows the new Free, Pro and Team offers. If Pro is missing, stop and ask Prathmesh to check your pricing enrollment and the deployed app version.

## 2. Purchase a plan with Brex

Prathmesh will provide the company card and agree on the plan and billing interval. These are **real purchases with recurring charges**. Stripe prohibits live-mode payment testing with real cards; use this flow for an actual subscription the team intends to use. Keep simulated payment cases in [Stripe test mode](https://docs.stripe.com/testing).

1. Select your org and open **Plans**.
2. Choose the agreed plan and monthly or yearly billing.
3. Check the org, amount, currency and interval before continuing.
4. Enter the Brex card details directly in Stripe Checkout and complete payment.
5. Return to Inspector. Check the plan, monthly credits and renewal date in **Billing**. Save the receipt reference.

Do not put card numbers or CVCs in this document, screenshots or bug reports. If the payment succeeds but Inspector still shows Free or zero monthly credits, report it—do not pay again.

## 3. Your checks

- [ ] On new Free, check the daily credit balance and reset time. Buy credits and Auto-reload should be hidden.
- [ ] Check that “Upgrade to Pro to buy credits” opens this org’s plans.
- [ ] Run one small Eval, one User testing session and one Swarm. Record run IDs and balances before and after.
- [ ] Compare the sidebar and Billing balances. They should agree after refresh.
- [ ] If buying Pro is agreed, complete one purchase and check that the monthly allowance appears.
- [ ] Close and reopen desktop. Confirm the selected org, plan and balance are still correct.

## 4. Check editing with Paola

Each of you creates one suite, journey and scenario in the same org. Name each resource with its creator’s name.

- [ ] Both people can edit and save their own resources.
- [ ] On **new Free or Pro**, editing the other person’s resources is blocked. The page explains that Team or Enterprise is required and links to the org’s plans.
- [ ] On **Team**, members with edit permission can save changes to each other’s resources.
- [ ] Refresh after saving. The change should remain.
- [ ] Switch orgs. The plan, balance and editing rules should follow the selected org.

If the plan prevents adding a tester, record that blocker. Do not change roles or plans just to bypass it. Org ownership does not bypass the new Free/Pro editing restriction.

## 5. Report and finish

Mark each check **Pass**, **Fail** or **Blocked**. For a problem, record:

**Org link · account · app/version · steps · expected result · actual result · screenshot or run ID**

When finished, tell Prathmesh which subscriptions should stay active. Cancel any agreed temporary subscription through Billing and record its end date. Do not assume deleting an org gives a refund.

## Tests that need separate setup

Use a Stripe sandbox for declined cards, repeated checkout attempts, refunds, accelerated renewals and rollover/debt cases. [Stripe’s test-card guide](https://docs.stripe.com/testing) explains how. Test cards do not work in live checkout.

Legacy Free/Team checks need existing legacy orgs; creating a new org does not recreate an old subscription. Enterprise needs separate setup. Ask Prathmesh for access rather than creating more empty orgs.

## Flags: what matters

| Control | Where | What it does |
| --- | --- | --- |
| `PRICING_V2_MODE` | Backend | Chooses who sees new offers: nobody, selected users/orgs, or everyone. |
| User pricing enrollment | Backend | Gives a selected user new offers when pricing is targeted. |
| Org pricing override | Backend | Changes effective permissions. Does not purchase a subscription or add credits. We are no longer using it here. |
| `billing-entitlements-ui` | PostHog → Inspector | Shows billing, upgrade and limit UI. Does not grant backend permission. |
| `BILLING_GATING_ENABLED` | Backend | Enables general plan/limit enforcement. Some checks are independent. |
| `RATE_CARD_MODE` | Backend | Controls new usage fees: off, shadow, or enforce. Shadow keeps old debit behavior. |
| `DAILY_BUCKET_MODE` | Backend | Displays/accounts for the daily allowance in dollars or credits. |
| Starter-trial/allotment flags | Backend | Control starter trials and initial Eval grants. |

Editing restrictions follow the effective plan and resource creator; there is no separate collaboration flag. Inspector sends the run kind; the backend calculates charges. Engineering should confirm current flags before fee checks—production was in shadow mode during the earlier setup.

## FAQ

**Why zero credits after paying?** Report it with the receipt; do not buy twice.

**Why can’t I edit as owner?** New Free/Pro restrict editing to the resource’s creator.

**Can I use 4242 here?** Only in Stripe test mode, never live checkout.
