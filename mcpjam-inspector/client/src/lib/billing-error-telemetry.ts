import { track } from "@/lib/analytics";
import { pathnameToActiveTab } from "@/lib/app-navigation";
import { AUTO_TOPUP_DECLINED_CODE, isSpendBudgetReachedCode } from "@/lib/mcpjam-limit";
import {
  BILLING_BACKEND_CODES,
  BILLING_ERROR_PLANS,
  BILLING_ERROR_ROLES,
  type BillingErrorAction,
  type BillingErrorCode,
  type BillingErrorDisplay,
  type BillingLimitKind,
} from "@/shared/billing-error-event";

/**
 * `billing_error_shown`: one per billing or limit refusal the person sees,
 * sent where the app learns of it (not on every render of the screen showing
 * it). `billing_error_action`: what they did next on that screen.
 */
export interface BillingErrorShown {
  errorCode: BillingErrorCode;
  backendCode?: string | null;
  limitKind?: BillingLimitKind;
  display: BillingErrorDisplay;
  /** What the person was doing; the app tab when the screen can't say. */
  activity?: string | null;
  /** The organization that refused, attached as PostHog's organization group. */
  organizationId?: string | null;
  plan?: string | null;
  role?: string | null;
}

export interface BillingErrorActionInput {
  errorCode: BillingErrorCode;
  action: BillingErrorAction;
  activity?: string | null;
  organizationId?: string | null;
}

export interface BillingErrorContext {
  organizationId: string | null;
  plan?: string | null;
  role?: string | null;
}

// The organization in view, set by App on every render; screens that don't
// know the refusing organization, its plan or the person's role fall back to it.
let activeOrganization: BillingErrorContext = { organizationId: null };

export function setBillingErrorContext(context: BillingErrorContext): void {
  activeOrganization = context;
}

/** For a refusal that can arrive after the person switched organizations. */
export const currentBillingErrorContext = (): BillingErrorContext =>
  activeOrganization;

const MERGE_WINDOW_MS = 10_000;
// ponytail: one refusal = same code within 10 s, so compare panes and a launch
// across several targets count once. Replace with a refusal id once the
// backend sends one; until then two quick sends of the same code count once.
const lastShownAt = new Map<BillingErrorCode, number>();

const closed = <T extends string>(
  values: readonly T[],
  value: string | null | undefined,
  fallback: T,
): T => (values as readonly string[]).includes(value ?? "") ? (value as T) : fallback;

const currentActivity = (activity: string | null | undefined): string => {
  if (activity) return activity;
  const tab = pathnameToActiveTab(window.location.pathname);
  return tab === "playground" ? "chat" : tab;
};

export function trackBillingErrorShown(refusal: BillingErrorShown): void {
  const now = Date.now();
  const last = lastShownAt.get(refusal.errorCode);
  if (last !== undefined && now - last < MERGE_WINDOW_MS) return;
  lastShownAt.set(refusal.errorCode, now);
  const organizationId =
    refusal.organizationId ?? activeOrganization.organizationId;
  // Another organization's refusal says nothing about the active one's plan.
  const active: Partial<BillingErrorContext> =
    organizationId === activeOrganization.organizationId
      ? activeOrganization
      : {};
  track("billing_error_shown", {
    error_code: refusal.errorCode,
    ...(refusal.backendCode
      ? { backend_code: closed(BILLING_BACKEND_CODES, refusal.backendCode, "other") }
      : {}),
    ...(refusal.limitKind ? { limit_kind: refusal.limitKind } : {}),
    surface: "web",
    activity: currentActivity(refusal.activity),
    display: refusal.display,
    plan: closed(BILLING_ERROR_PLANS, refusal.plan ?? active.plan, "unknown"),
    role: closed(BILLING_ERROR_ROLES, refusal.role ?? active.role, "unknown"),
    organization_id: organizationId,
  });
}

export function trackBillingErrorAction(input: BillingErrorActionInput): void {
  track("billing_error_action", {
    error_code: input.errorCode,
    action: input.action,
    surface: "web",
    activity: currentActivity(input.activity),
    organization_id: input.organizationId ?? activeOrganization.organizationId,
  });
}

/** A chat refusal its billing banner shows (chat-v2/error.tsx), read from the
 * code the banner reads; every other chat error sends nothing. */
export function trackChatBannerRefusal(code: string | undefined): void {
  const errorCode: BillingErrorCode | null = isSpendBudgetReachedCode(code)
    ? "ORGANIZATION_SPEND_BUDGET_REACHED"
    : code === "platform_free_budget_exhausted" ||
        code === "free_tier_model_restricted" ||
        code === AUTO_TOPUP_DECLINED_CODE
      ? code
      : null;
  if (errorCode)
    trackBillingErrorShown({ errorCode, backendCode: code, display: "banner", activity: "chat" });
}

/** An eval run the organization cannot pay for, by the launch route's
 * `details.reason` (server/services/evals/platform-fee-refusal.ts, runs only);
 * any other reason sends nothing. */
export function trackEvalLaunchRefusal(
  reason: string,
  launchedFrom: BillingErrorContext,
): void {
  if (reason === "PLATFORM_FEE_REQUIRED" || reason === "ORGANIZATION_SPEND_BUDGET_REACHED")
    trackBillingErrorShown({
      errorCode: reason,
      backendCode: reason,
      display: "message",
      activity: "eval_run",
      organizationId: launchedFrom.organizationId,
      plan: launchedFrom.plan,
      role: launchedFrom.role,
    });
}
