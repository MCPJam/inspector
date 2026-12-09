# How pricing works in Inspector

## Organizations and billing

Sign in to [Inspector](https://app.mcpjam.com/) and use an existing organization. Organization creation is restricted; there is no “New organization” button. If you need a separate organization, create a new account and follow onboarding.

Select your organization and open **Plans** to choose a plan and billing interval. Complete Stripe Checkout, then return to **Billing** to see your plan, credits and renewal date. Owners and admins can manage billing. Regular members cannot buy or change a subscription.

An approved purchase with a company Brex card creates real charges and a recurring subscription. Keep card details out of shared documents. Use [Stripe test mode](https://docs.stripe.com/testing) for simulated payments and declined-card checks.

## Editing with teammates

On new Free and Pro, you can edit suites, journeys and scenarios you created. Editing someone else’s work requires Team or Enterprise—even if you own the organization.

Inspector disables editing and Save when the plan does not allow it, and shows an upgrade link. The backend checks the same rule when a save is submitted.

Team and Enterprise allow shared editing, subject to each person’s permissions. Legacy Free and Legacy Team keep their existing editing permissions.

## Credits

New Free uses a daily allowance. It cannot buy credits or enable Auto-reload; Inspector offers an upgrade to Pro instead.

Pro and Team receive monthly subscription credits, including when billed annually. Eligible unused credits can carry over. Purchased credits are tracked separately. Billing shows the credits actually issued, plus any outstanding debt. Carried credits are already included in the monthly balance.

A pricing override changes an organization’s effective plan, but does not create a subscription or add credits. That is why the earlier override-based organizations showed zero monthly credits. Those organizations have been deleted.

## Which flags do what?

**Offers:** `PRICING_V2_MODE` lives in the backend. `off` offers legacy pricing, `targeted` offers new pricing to eligible users or organizations, and `on` offers it to everyone. In targeted mode, the user field `pricingV2EnrolledAt` gives someone access to new offers. It does not buy a plan or grant credits.

**Plan overrides:** `pricingOverride` lives on the backend organization record. It temporarily changes the effective plan for everyone in that org. It does not change Stripe billing.

**Inspector UI:** the PostHog flag `billing-entitlements-ui` controls billing, upgrade and limit screens. Turning it on does not grant backend permissions or enroll someone in new pricing.

**Plan limits:** `BILLING_GATING_ENABLED` enables general backend feature and limit checks. It is not a switch for every billing rule. Collaborative editing has no separate flag; it follows the effective plan and who created the resource.

**Usage fees:** `RATE_CARD_MODE` controls backend charging. `off` keeps old charging. `shadow` evaluates new rates while still using old debit behavior. `enforce` applies the new fees. Inspector identifies a journey as `user_testing` or `swarm`; the backend uses that kind to decide how to bill it.

**Daily allowance:** `DAILY_BUCKET_MODE` chooses dollars or credits. Separate free-usage controls restrict expensive models and spending, including limits shared by users on the same IP address.

**Trials and grants:** `STARTER_TRIALS_ENABLED` enables trials when billing gating is also on. `PRICING_V2_TRIAL_PLAN` selects the trial plan. `EVAL_STARTER_ALLOTMENT_ENABLED` controls new starter Eval grants, and `TEAM_MONTHLY_CREDITS_ENABLED` controls the legacy Team monthly-credit path.

## Rollout

At the September 16 check, production offers were set to `targeted` and fees were set to `shadow`. These are recorded values, not live status.

To release new pricing to selected people, enroll those users in the backend and enable the Inspector UI flag for them as needed. The matching app and backend changes must also be deployed. New offers, billing UI and fee enforcement are separate controls; enabling one does not enable the others.
