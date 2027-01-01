import { canCheckoutPlan } from "@/lib/pricing-catalog";
import { useCallback, useState } from "react";
import { useAuth } from "@workos-inc/authkit-react";
import { useBillingIntervalPreference } from "./use-billing-interval-preference";
import {
  useOrganizationBilling,
  type BillingInterval,
  type OrganizationPlan,
} from "@/hooks/useOrganizationBilling";
import { getAnnualDiscountPercent } from "@/lib/billing-entitlements";
import { buildUpgradeHref } from "@/components/billing/upgrade/upgrade-params";
import { openUpgradePage } from "@/components/billing/upgrade/open-upgrade-page";
import { isUpgradePageEnabled } from "@/components/billing/upgrade/upgrade-page-flag";
import { track } from "@/lib/analytics";
import type { BillingEntryPoint } from "@/lib/billing-entry-point";
import { toast } from "@/lib/toast";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";

/** Which wall the user was standing at. Drives the return confirmation copy. */
export type UpgradeOrigin = "evals" | "credits" | "native_harness" | "sidebar";

const UPGRADE_ENTRY_POINT: Record<UpgradeOrigin, BillingEntryPoint> = {
  evals: "evals",
  credits: "credit_limit",
  native_harness: "native_harness",
  sidebar: "sidebar_pro_card",
};

/**
 * Marks a hosted-checkout return so the confirmation lands on the surface the
 * user was blocked on rather than the billing page. `upgrade_org` and
 * `upgrade_from` ride along because the dialog stores are empty after the
 * full page reload.
 */
export const UPGRADE_RETURN_PARAM = "upgrade";
export const UPGRADE_RETURN_ORG_PARAM = "upgrade_org";
export const UPGRADE_RETURN_ORIGIN_PARAM = "upgrade_from";

/**
 * The URL params alone can't be trusted: they survive bookmarking, sharing and
 * signed-out loads, and acting on them would announce a purchase (and record a
 * conversion) that never happened. This one-shot token is written in the tab
 * that starts checkout and consumed on the way back, so only a genuine return
 * from Stripe settles.
 *
 * It also keeps a stranger's copy of the link from feeding an org id we have no
 * access to into a Convex `v.id` query.
 */
/**
 * Scoped by user in the KEY, never stored in the value — the same shape
 * `active-organization-storage` uses. It keeps an account identifier out of
 * storage at rest, and it makes a mismatch structurally impossible rather than
 * something we have to notice and clean up: another user simply has no ticket.
 */
const UPGRADE_RETURN_TOKEN_KEY_PREFIX = "mcpjam.upgradeReturnToken";

function upgradeReturnTokenKey(userId: string): string {
  return `${UPGRADE_RETURN_TOKEN_KEY_PREFIX}:${userId}`;
}
const UPGRADE_RETURN_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;

export interface UpgradeReturnTicket {
  organizationId: string;
  origin: UpgradeOrigin;
  /** Whose ticket this is. Comes from the storage key, not the stored value,
   * so it is never written down: sessionStorage is per-tab, not per-identity,
   * and without scoping, signing out and letting someone else sign in inside
   * the same tab would hand them a confirmation they never earned. */
  userId: string;
  /** We already reported one settlement wait for this checkout. Survives a
   * reload so a slow webhook is still recorded as "late", not "immediate". */
  waited: boolean;
  /** The plan when checkout started; only a different plan is an upgrade. */
  fromPlan: string;
}

const STORED_PLANS: readonly OrganizationPlan[] = [
  "free",
  "pro",
  "team",
  "enterprise",
];

export function stashUpgradeReturnToken(
  organizationId: string,
  origin: UpgradeOrigin,
  userId: string,
  fromPlan: OrganizationPlan,
): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      upgradeReturnTokenKey(userId),
      JSON.stringify({ organizationId, origin, issuedAt: Date.now() }),
    );
    recordUpgradeFromPlan(userId, fromPlan);
  } catch {
    // Storage can be unavailable (private mode, blocked cookies). Checkout
    // still works; the user just doesn't get the return confirmation.
  }
}

/**
 * Reads WITHOUT clearing, so the pending confirmation survives a reload or a
 * remount while Stripe's webhook is still in flight — the toast used to depend
 * on the tab staying mounted for the whole round trip, which is not something
 * the user controls.
 *
 * The ticket, not the URL, is what arms the return: params are stripped on
 * arrival, so a shared or bookmarked link still confirms nothing. Clearing is
 * `clearUpgradeReturnToken`, once the outcome is known.
 */
export function readUpgradeReturnToken(
  currentUserId: string | null,
): UpgradeReturnTicket | null {
  if (typeof window === "undefined") return null;
  // No identity to check against yet (auth still resolving, or signed out).
  // Leave the ticket alone rather than retiring a pending confirmation that
  // still belongs to whoever comes back — a refresh blip is not a new user.
  if (!currentUserId) return null;
  try {
    const raw = window.sessionStorage.getItem(
      upgradeReturnTokenKey(currentUserId),
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      organizationId?: string;
      origin?: string;
      fromPlan?: string;
      issuedAt?: number;
      waited?: boolean;
    };
    const fresh =
      typeof parsed?.issuedAt === "number" &&
      Date.now() - parsed.issuedAt < UPGRADE_RETURN_TOKEN_TTL_MS;
    // The TTL is the give-up: a checkout abandoned at Stripe leaves a ticket
    // nothing will ever settle, and it must not wait in this tab forever.
    if (!fresh || !parsed.organizationId) {
      clearUpgradeReturnToken(currentUserId);
      return null;
    }
    return {
      organizationId: parsed.organizationId,
      origin:
        parsed.origin === "credits" ||
        parsed.origin === "native_harness" ||
        parsed.origin === "sidebar"
          ? parsed.origin
          : "evals",
      userId: currentUserId,
      fromPlan: parsed.fromPlan ?? "free",
      waited: parsed.waited === true,
    };
  } catch {
    return null;
  }
}

/** Adds the starting plan to the ticket, as a catalog constant. */
function recordUpgradeFromPlan(userId: string, plan: OrganizationPlan): void {
  const key = upgradeReturnTokenKey(userId);
  const raw = window.sessionStorage.getItem(key);
  if (!raw) return;
  const fromPlan = STORED_PLANS.find((stored) => stored === plan) ?? "free";
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  window.sessionStorage.setItem(key, JSON.stringify({ ...parsed, fromPlan }));
}

/** Records that we already announced a settlement wait for this checkout. */
export function markUpgradeReturnWaited(userId: string): void {
  if (typeof window === "undefined") return;
  try {
    const key = upgradeReturnTokenKey(userId);
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    window.sessionStorage.setItem(
      key,
      JSON.stringify({ ...parsed, waited: true }),
    );
  } catch {
    // Best effort: losing this only downgrades a "late" report to "immediate".
  }
}

export function clearUpgradeReturnToken(userId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(upgradeReturnTokenKey(userId));
  } catch {
    // Nothing to do; a stale ticket expires on its own via the TTL.
  }
}

function formatMoney(cents: number, currency: string): string {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(cents / 100);
}

/**
 * `prices.annual` is the full-year amount, so the per-seat monthly figure is a
 * twelfth of it. Same number as `formatPlanPriceLabel` on the billing page.
 *
 * Returns the bare amount. The unit is rendered separately and smaller by
 * `UpgradeIntervalPicker`: inside the large price span, "$30 per seat/month"
 * wraps mid-phrase in a card this narrow, which reads worse than the "/seat/mo"
 * it replaced.
 */
export function formatSeatMonthlyPrice(
  amountInCents: number | null,
  currency: string | undefined,
  interval: BillingInterval,
): string | null {
  if (amountInCents == null || !currency) return null;
  if (interval === "monthly") {
    return formatMoney(amountInCents, currency);
  }
  return formatMoney(Math.round(amountInCents / 12 / 100) * 100, currency);
}

interface UseUpgradeCheckoutParams {
  organizationId: string | null;
  origin: UpgradeOrigin;
  /** Forwarded to telemetry so we can compare which wall converts. */
  limitKind: string;
}

/**
 * Whether the browser is on its way to /upgrade, and whether the caller's
 * dialog should close: the desktop app pays in the system browser, so nothing
 * here navigates away from the dialog.
 */
export interface UpgradeStartResult {
  redirected: boolean;
  shouldDismiss: boolean;
}

export function resolveUpgradeInterval(
  selected: BillingInterval,
  annualSupported: boolean,
  monthlySupported: boolean,
): BillingInterval | null {
  if (selected === "annual" && annualSupported) return "annual";
  if (selected === "monthly" && monthlySupported) return "monthly";
  if (annualSupported) return "annual";
  if (monthlySupported) return "monthly";
  return null;
}

/**
 * Shared upgrade path for the free-plan limit walls. Opens /upgrade on the
 * chosen plan and interval, and its "Go to MCPJam" returns the user to the
 * surface they were blocked on.
 */
export function useUpgradeCheckout({
  organizationId,
  origin,
  limitKind,
}: UseUpgradeCheckoutParams) {
  const {
    billingStatus,
    planCatalog,
    isLoadingBilling,
    isLoadingPlanCatalog,
  } = useOrganizationBilling(organizationId);
  // Stamped onto the return ticket so only the buyer can redeem it.
  const { user } = useAuth();
  const userId = user?.id ?? null;

  const targetPlan =
    billingStatus?.effectivePlan === "free" &&
    (["monthly", "annual"] as const).some((candidate) =>
      canCheckoutPlan(planCatalog, "pro", candidate),
    )
      ? "pro"
      : "team";
  const teamEntry = planCatalog?.plans[targetPlan];
  // One rule for the whole path: an interval is offered only if the catalog
  // both supports it and has priced it, so checkout can never buy something
  // the card didn't name. `checkout: null` means no self-serve intervals at
  // all rather than "assume both". Before the catalog lands there is nothing
  // to trust yet, so both cards render as placeholders and `isLoadingPrices`
  // keeps checkout closed.
  const supportedIntervals: BillingInterval[] = teamEntry
    ? (teamEntry.checkout?.supportedIntervals ?? []).filter((candidate) =>
        canCheckoutPlan(planCatalog, targetPlan, candidate),
      )
    : ["monthly", "annual"];
  const annualSupported = supportedIntervals.includes("annual");
  const monthlySupported = supportedIntervals.includes("monthly");

  const isSidebar = origin === "sidebar";
  const [localInterval, setInterval] = useState<BillingInterval>(
    !isSidebar && annualSupported ? "annual" : "monthly",
  );
  const rememberInterval = isSidebar && !!userId && !!organizationId;
  const [preferredInterval, setPreference] = useBillingIntervalPreference(
    rememberInterval ? userId : null,
    organizationId,
  );
  const selectedInterval = rememberInterval ? preferredInterval : localInterval;
  const interval =
    resolveUpgradeInterval(selectedInterval, annualSupported, monthlySupported) ??
    selectedInterval;

  const annualPriceLabel = formatSeatMonthlyPrice(
    teamEntry?.prices.annual ?? null,
    planCatalog?.currency,
    "annual",
  );
  const monthlyPriceLabel = formatSeatMonthlyPrice(
    teamEntry?.prices.monthly ?? null,
    planCatalog?.currency,
    "monthly",
  );

  const currentPlan = billingStatus?.plan ?? "free";
  const effectivePlan = billingStatus?.effectivePlan ?? currentPlan;
  const canManageBilling = billingStatus?.canManageBilling ?? false;

  const selectInterval = useCallback(
    (nextInterval: BillingInterval) => {
      if (nextInterval === interval) return;
      // The product choice happens first; telemetry is best-effort and cannot
      // prevent the selection even if the analytics SDK is unavailable.
      if (rememberInterval) setPreference(nextInterval);
      else setInterval(nextInterval);
      track("plan_limit_interval_selected", {
        location: "plan_limit_dialog",
        organization_id: organizationId,
        limit_kind: limitKind,
        origin,
        entry_point: UPGRADE_ENTRY_POINT[origin],
        previous_billing_interval: interval,
        billing_interval: nextInterval,
        current_plan: currentPlan,
        effective_plan: effectivePlan,
        can_manage_billing: canManageBilling,
        annual_supported: annualSupported,
        monthly_supported: monthlySupported,
      });
    },
    [
      annualSupported,
      canManageBilling,
      currentPlan,
      effectivePlan,
      interval,
      limitKind,
      monthlySupported,
      organizationId,
      origin,
      rememberInterval,
      setPreference,
      teamEntry?.prices,
    ],
  );

  const start = useCallback(async (): Promise<UpgradeStartResult> => {
    if (!organizationId) return { redirected: false, shouldDismiss: false };
    // The catalog is a separate query from billingStatus, so the CTA can be
    // live while prices and interval support are still unknown. Never send
    // anyone to checkout on a price we haven't shown them.
    if (isLoadingPlanCatalog || !teamEntry) {
      return { redirected: false, shouldDismiss: false };
    }
    const checkoutInterval = resolveUpgradeInterval(
      interval,
      annualSupported,
      monthlySupported,
    );
    if (!checkoutInterval) {
      toast.error("Checkout is not available for this plan right now.");
      track("plan_limit_upgrade_failed", {
        location: "plan_limit_dialog",
        organization_id: organizationId,
        limit_kind: limitKind,
        origin,
        error_kind: "no_supported_interval",
        current_plan: currentPlan,
        effective_plan: effectivePlan,
        can_manage_billing: canManageBilling,
        annual_supported: annualSupported,
        monthly_supported: monthlySupported,
      });
      return { redirected: false, shouldDismiss: false };
    }

    const back = new URL(window.location.href);
    back.searchParams.set(UPGRADE_RETURN_PARAM, "return");
    back.searchParams.set(UPGRADE_RETURN_ORG_PARAM, organizationId);
    back.searchParams.set(UPGRADE_RETURN_ORIGIN_PARAM, origin);

    track("plan_limit_upgrade_clicked", {
      entry_point: UPGRADE_ENTRY_POINT[origin],
      location: "plan_limit_dialog",
      organization_id: organizationId,
      limit_kind: limitKind,
      origin,
      billing_interval: checkoutInterval,
      current_plan: currentPlan,
      effective_plan: effectivePlan,
      can_manage_billing: canManageBilling,
      annual_supported: annualSupported,
      monthly_supported: monthlySupported,
    });
    // The user is about to change plan: a swarm wave that ran out before this
    // and runs out again after it is news, not a repeat (a create-flow Retry
    // reuses its wave). It is this organization's waves only.
    useMCPJamLimitDialogStore.getState().forgetNotifiedWaves(organizationId);
    // The token is what makes the way back from /upgrade trustworthy. The
    // desktop app pays in the system browser, whose /upgrade shows the
    // receipt, so a token in Electron's storage would never be read.
    if (userId && !window.isElectron && isUpgradePageEnabled())
      stashUpgradeReturnToken(organizationId, origin, userId, currentPlan);
    openUpgradePage(
      buildUpgradeHref({
        tier: targetPlan,
        interval: checkoutInterval,
        source: origin,
        organizationId,
        returnTo: `${back.pathname}${back.search}${back.hash}`,
      }),
    );
    return { redirected: true, shouldDismiss: window.isElectron === true };
  }, [
    annualSupported,
    canManageBilling,
    currentPlan,
    effectivePlan,
    interval,
    isLoadingPlanCatalog,
    limitKind,
    monthlySupported,
    organizationId,
    origin,
    teamEntry,
    targetPlan,
    userId,
  ]);

  return {
    interval,
    setInterval: selectInterval,
    annualPriceLabel,
    monthlyPriceLabel,
    annualDiscountPct: getAnnualDiscountPercent(planCatalog, targetPlan),
    annualSupported,
    monthlySupported,
    priceUnit:
      teamEntry?.billingModel === "flat" ? "per month" : "per seat/month",
    isFlatPlan: teamEntry?.billingModel === "flat",
    teamName: teamEntry?.displayName ?? "Team",
    creditUpgradePlans: [
      planCatalog?.plans.pro,
      planCatalog?.plans.team,
    ].filter(
      (plan): plan is NonNullable<typeof plan> =>
        !!plan && plan.topUp?.eligible === true,
    ),
    /** Team's monthly eval cap, straight from the catalog so it can't go stale
     * in the copy. The backend applies this amount per seat. */
    teamEvalIterations: teamEntry?.limits.maxEvalIterationsPerMonth ?? null,
    // Limit-wall copy and destinations follow the plan whose limits the user
    // is actually receiving. During a Team trial the persisted billing plan is
    // still Free, while the effective plan (and its limits) is Team.
    effectivePlan,
    pricingVersion:
      billingStatus?.pricingVersion ??
      (billingStatus?.catalogPlanId?.endsWith("_v2") ? "v2" : undefined),
    // Keep the persisted plan separate for real billing/checkout decisions.
    currentPlan,
    organizationName: billingStatus?.organizationName ?? "your organization",
    canManageBilling,
    topUpEligible: billingStatus
      ? billingStatus.billingConfigured && billingStatus.topUpEligible !== false
      : undefined,
    isLoadingBilling,
    /** Prices and interval support come from here, so the CTA stays disabled
     * until it can name what the user is about to buy. */
    isLoadingPrices: isLoadingPlanCatalog,
    start,
  };
}
