/**
 * Closed vocabularies of `billing_error_shown` and `billing_error_action`
 * (client/src/lib/billing-error-telemetry.ts). The strict relay catalog
 * (shared/strict-posthog.ts) lists the same values, so a new one is a type
 * change here and reaches strict sessions with no second edit.
 */

/** What the person was refused, grouped: every backend code that opens the
 * credits dialog is `credits_exhausted`. */
export const BILLING_ERROR_CODES = [
  "credits_exhausted",
  "billing_limit_reached",
  "PLATFORM_FEE_REQUIRED",
  "ORGANIZATION_SPEND_BUDGET_REACHED",
  "platform_free_budget_exhausted",
  "free_tier_model_restricted",
  "auto_topup_declined",
  "native_harness_trial_exhausted",
] as const;
export type BillingErrorCode = (typeof BILLING_ERROR_CODES)[number];

/** The code the backend refused with; anything unlisted is `other`. */
export const BILLING_BACKEND_CODES = [
  "user_rate_limit",
  "org_rate_limit",
  "mcpjam_rate_limit",
  "billing_limit_reached",
  "spend_budget_reached",
  "ORGANIZATION_SPEND_BUDGET_REACHED",
  "platform_free_budget_exhausted",
  "free_tier_model_restricted",
  "auto_topup_declined",
  "PLATFORM_FEE_REQUIRED",
  "native_harness_trial_exhausted",
  "other",
] as const;
export type BillingBackendCode = (typeof BILLING_BACKEND_CODES)[number];

export const BILLING_LIMIT_KINDS = [
  "credits",
  "eval_iterations",
  "native_harness",
] as const;
export type BillingLimitKind = (typeof BILLING_LIMIT_KINDS)[number];

/** Named by the screen that knows it; otherwise the event carries the app tab,
 * which strict sessions drop. */
export const BILLING_ERROR_ACTIVITIES = [
  "chat",
  "swarm",
  "eval_run",
] as const;

export const BILLING_ERROR_DISPLAYS = ["dialog", "banner", "message"] as const;
export type BillingErrorDisplay = (typeof BILLING_ERROR_DISPLAYS)[number];

export const BILLING_ERROR_PLANS = [
  "free",
  "pro",
  "team",
  "enterprise",
  "guest",
  "unknown",
] as const;

export const BILLING_ERROR_ROLES = [
  "owner",
  "admin",
  "member",
  "guest",
  "unknown",
] as const;

export const BILLING_ERROR_ACTIONS = [
  "buy_credits",
  "upgrade",
  "request_owner",
  "use_own_key",
  "sign_in",
  "contact_sales",
  "switch_client",
  "dismissed",
] as const;
export type BillingErrorAction = (typeof BILLING_ERROR_ACTIONS)[number];
