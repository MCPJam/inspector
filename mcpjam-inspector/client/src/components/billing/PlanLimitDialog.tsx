import { useCallback, useEffect, useRef, useState } from "react";
import { useOrganizationBilling } from "@/hooks/useOrganizationBilling";
import {
  clearUpgradeReturnToken,
  markUpgradeReturnWaited,
  readUpgradeReturnToken,
  resolveUpgradeInterval,
  UPGRADE_RETURN_ORG_PARAM,
  UPGRADE_RETURN_ORIGIN_PARAM,
  UPGRADE_RETURN_PARAM,
  useUpgradeCheckout,
  type UpgradeOrigin,
} from "@/hooks/use-upgrade-checkout";
import { useAuth } from "@workos-inc/authkit-react";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { track } from "@/lib/analytics";
import {
  trackBillingErrorAction,
  trackBillingErrorShown,
} from "@/lib/billing-error-telemetry";
import type { BillingErrorAction } from "@/shared/billing-error-event";
import { toast } from "@/lib/toast";
import { usePlanLimitDialogStore } from "@/stores/plan-limit-dialog-store";
import { useUpgradeRequestRecipients } from "@/hooks/use-upgrade-request-recipients";
import { PlanLimitDialogView } from "@/components/billing/PlanLimitDialogView";
import { formatResetClock, formatResetDistance } from "@/lib/reset-time";

/** Same destination as the pricing page's Enterprise CTA. */
const ENTERPRISE_CONTACT_URL = "https://www.mcpjam.com/contact";

// Stripe redirects before its webhook-backed billing state is guaranteed to
// have reached the client. Keep the return marker alive briefly so the reactive
// billing query can observe a successful plan change before we classify a
// still-Free result as an abandoned checkout.
const UPGRADE_RETURN_SETTLEMENT_GRACE_MS = 30_000;

function formatCount(value: number): string {
  return new Intl.NumberFormat().format(value);
}

/** What the confirmation adds once a return settles, by the wall it began at. */
const UPGRADE_RETURN_NEXT_STEP: Record<UpgradeOrigin, string> = {
  credits: "Your credits are available now.",
  evals: "Run your suite again to pick up where you left off.",
  native_harness: "Native harnesses now run without a turn limit.",
  sidebar: "Your daily credit limit is gone, and you can add credits anytime.",
};

interface UpgradeReturn {
  organizationId: string;
  origin: UpgradeOrigin;
  /** The buyer, carried so the flow can re-read its own ticket. */
  userId: string;
  fromPlan: string;
}

/**
 * Only asks whether there is round-trip bookkeeping to clean off the URL. The
 * params carry no authority any more — the ticket says which org, which
 * origin, and whose checkout it was — so nothing is read out of them.
 */
function hasUpgradeReturnParams(): boolean {
  if (typeof window === "undefined") return false;
  return (
    new URLSearchParams(window.location.search).get(UPGRADE_RETURN_PARAM) ===
    "return"
  );
}

function stripUpgradeReturnParams(): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  params.delete(UPGRADE_RETURN_PARAM);
  params.delete(UPGRADE_RETURN_ORG_PARAM);
  params.delete(UPGRADE_RETURN_ORIGIN_PARAM);
  const search = params.toString();
  window.history.replaceState(
    null,
    "",
    window.location.pathname +
      (search ? `?${search}` : "") +
      window.location.hash,
  );
}

/**
 * Handles the post-checkout return for both limit walls. Mounted app-wide, so
 * it runs wherever the user was blocked rather than on the billing page.
 *
 * The return marker is present whether the user paid or bailed at Stripe, so
 * the confirmation is gated on the plan having actually changed. Never
 * announce a purchase we can't see.
 */
function UpgradeReturnFlow({
  upgradeReturn,
}: {
  upgradeReturn: UpgradeReturn;
}) {
  const [settlementGraceElapsed, setSettlementGraceElapsed] = useState(false);
  const settledRef = useRef(false);
  // Seeded from the ticket: a wait reported before a reload still counts, so
  // the confirmation that lands afterwards is recorded as "late".
  const waitReportedRef = useRef(
    readUpgradeReturnToken(upgradeReturn.userId)?.waited === true,
  );
  const { billingStatus, planCatalog, isLoadingBilling } =
    useOrganizationBilling(upgradeReturn.organizationId);

  useEffect(() => {
    if (
      settledRef.current ||
      isLoadingBilling ||
      billingStatus?.plan !== upgradeReturn.fromPlan
    ) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setSettlementGraceElapsed(true);
    }, UPGRADE_RETURN_SETTLEMENT_GRACE_MS);
    return () => window.clearTimeout(timeoutId);
  }, [billingStatus?.plan, isLoadingBilling, upgradeReturn.fromPlan]);

  useEffect(() => {
    if (settledRef.current) return;
    if (isLoadingBilling || !billingStatus) return;

    const upgraded = billingStatus.plan !== upgradeReturn.fromPlan;
    if (!upgraded && !settlementGraceElapsed) return;
    // A webhook slower than the grace window is still a real purchase. Report
    // the wait once, then keep watching: the plan flip that lands late still
    // owes the user a confirmation, and freezing the record at "abandoned"
    // would misreport a customer who paid.
    if (!upgraded && waitReportedRef.current) return;

    const settlement = upgraded
      ? waitReportedRef.current
        ? "late"
        : "immediate"
      : "pending";
    if (upgraded) {
      settledRef.current = true;
      // Outcome known — this is the only success path that retires the ticket.
      clearUpgradeReturnToken(upgradeReturn.userId);
    } else {
      waitReportedRef.current = true;
      // Kept, deliberately: a webhook slower than the grace window is still a
      // real purchase, and the ticket is what lets a later load confirm it.
      // The TTL retires it if nothing ever settles.
      markUpgradeReturnWaited(upgradeReturn.userId);
    }

    if (upgraded) {
      const teamName =
        planCatalog?.plans[billingStatus.plan]?.displayName ??
        billingStatus.plan;
      toast.success(
        `You're on the ${teamName} plan. ${UPGRADE_RETURN_NEXT_STEP[upgradeReturn.origin]}`,
      );
    }

    track("plan_limit_upgrade_returned", {
      location: "plan_limit_dialog",
      organization_id: upgradeReturn.organizationId,
      origin: upgradeReturn.origin,
      upgraded,
      // "pending" is a checkout we couldn't see settle in time, not a bail.
      // Count conversions on "immediate" + "late".
      settlement,
      plan: billingStatus.plan,
      current_plan: billingStatus.plan,
      effective_plan: billingStatus.effectivePlan ?? billingStatus.plan,
      billing_interval: billingStatus.billingInterval,
      can_manage_billing: billingStatus.canManageBilling ?? false,
    });
  }, [
    billingStatus,
    isLoadingBilling,
    planCatalog,
    settlementGraceElapsed,
    upgradeReturn,
  ]);

  return null;
}

function UpgradeReturnFlowBoundary() {
  // Armed from the ticket, which outlives a reload, rather than from the URL,
  // which does not. Stripe's webhook can land after the user has refreshed or
  // navigated, and the confirmation they paid for must not depend on the tab
  // sitting still until it does.
  //
  // Armed against an identity, not just a tab: sessionStorage outlives a
  // sign-out, so the next person in this tab would otherwise inherit a pending
  // confirmation — and its conversion event — from the previous one.
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [upgradeReturn, setUpgradeReturn] = useState<UpgradeReturn | null>(
    null,
  );
  const armedForRef = useRef<string | null>(null);
  const strippedRef = useRef(false);

  useEffect(() => {
    if (!userId) {
      // Signed out. Drop the in-memory flow rather than leaving it armed for
      // whoever signs in next: it would otherwise stay subscribed to the
      // previous buyer's org, and React runs child effects before parent ones,
      // so a confirmation could fire on the very commit that swaps identity —
      // before this effect got the chance to disarm it.
      //
      // The ticket in storage is deliberately untouched: a token refresh looks
      // exactly like this, and the same user coming back re-arms from it. A
      // different user retires it on the next arm.
      armedForRef.current = null;
      setUpgradeReturn(null);
      return;
    }
    if (armedForRef.current === userId) return;
    armedForRef.current = userId;
    // Retires the ticket itself when it belongs to someone else, so an
    // identity switch inside this tab both disarms and cleans up.
    const ticket = readUpgradeReturnToken(userId);
    setUpgradeReturn(
      ticket
        ? {
            organizationId: ticket.organizationId,
            origin: ticket.origin,
            userId: ticket.userId,
            fromPlan: ticket.fromPlan,
          }
        : null,
    );
  }, [userId]);

  // The params are bookkeeping for the round trip, never the authority: strip
  // them on arrival so a reload, bookmark, or pasted link carries nothing.
  useEffect(() => {
    if (strippedRef.current) return;
    strippedRef.current = true;
    if (hasUpgradeReturnParams()) stripUpgradeReturnParams();
  }, []);

  // Decided during render, not in the effect above. The effect is passive —
  // it commits a render late — and React runs child effects before parent
  // ones, so on the single commit where identity drops and a paid billing
  // update arrive together, the flow's own settle effect would fire the
  // confirmation before the disarm landed. Gating here means the child is
  // simply not rendered on that commit, so it has no effect left to run. The
  // effect above stays for the storage bookkeeping.
  const activeReturn =
    userId && upgradeReturn?.userId === userId ? upgradeReturn : null;
  if (!activeReturn) return null;

  // The org id rides in from a URL, so the billing query can reject it — a
  // deleted org, or membership revoked between checkout and return. Convex
  // rethrows that from `useQuery` during render, and this is mounted app-wide,
  // so without a boundary one bad marker replaces the entire app.
  return (
    <ErrorBoundary name="upgrade-return-flow" fallback={null}>
      <UpgradeReturnFlow upgradeReturn={activeReturn} />
    </ErrorBoundary>
  );
}

/**
 * The free-plan wall for eval iterations. Replaces a dead-end `toast.error`
 * with a decision surface, and starts checkout directly rather than routing
 * through the billing page.
 */
export function PlanLimitDialog() {
  return (
    <>
      <UpgradeReturnFlowBoundary />
      <PlanLimitWall />
    </>
  );
}

function PlanLimitWall() {
  const isOpen = usePlanLimitDialogStore((s) => s.isOpen);
  const limit = usePlanLimitDialogStore((s) => s.limit);
  const close = usePlanLimitDialogStore((s) => s.close);
  const impressionTrackedRef = useRef(false);
  const intervalTrackedRef = useRef(false);

  const organizationId = limit?.organizationId ?? null;
  const upgrade = useUpgradeCheckout({
    organizationId,
    origin: "evals",
    limitKind: limit?.kind ?? "evalIterations",
  });
  const {
    recipients: requestRecipients,
    isLoading: isLoadingRequestRecipients,
  } = useUpgradeRequestRecipients(organizationId);

  // Derived once, for both the impression event and the render. Two copies of
  // this rule drift, and then the funnel reports a variant nobody saw.
  //
  // Nothing plan-specific renders until billing resolves: the hook defaults to
  // free/can't-manage, which would flash the member wall at an owner (whose
  // "email your owner" draft is addressed to themself) and the Free pitch at a
  // paid org.
  const isPricingV2 = upgrade.pricingVersion === "v2";
  const isBillingReady = !upgrade.isLoadingBilling;

  // All eval launch paths share this wall. Ignore stale legacy limit signals
  // for V2, and wait for billing before showing any legacy pricing content.
  useEffect(() => {
    if (isOpen && isBillingReady && isPricingV2) close();
  }, [isOpen, isBillingReady, isPricingV2, close]);
  const isFreePlan = upgrade.effectivePlan === "free";
  const isEnterprisePlan = upgrade.effectivePlan === "enterprise";
  const showUpgrade = isBillingReady && isFreePlan && upgrade.canManageBilling;
  // A paid org at its own ceiling has no self-serve step left, so it gets the
  // sales path instead of a checkout button.
  const showEnterprise = isBillingReady && !isFreePlan && !isEnterprisePlan;
  // Enterprise is excluded deliberately: asking an owner to "upgrade to Team"
  // is a downgrade pitch, and there is nothing above Enterprise to ask for.
  const showRequest =
    isBillingReady && !showUpgrade && !showEnterprise && !isEnterprisePlan;

  useEffect(() => {
    if (!isOpen || !limit) {
      impressionTrackedRef.current = false;
      intervalTrackedRef.current = false;
      return;
    }
    if (upgrade.isLoadingBilling || isPricingV2 || (showRequest && isLoadingRequestRecipients)) return;

    const interval = showUpgrade && !upgrade.isLoadingPrices
      ? resolveUpgradeInterval(
          upgrade.interval,
          upgrade.annualSupported,
          upgrade.monthlySupported,
        )
      : null;
    const pricing = {
      billing_interval: interval,
      annual_supported: upgrade.isLoadingPrices ? null : upgrade.annualSupported,
      monthly_supported: upgrade.isLoadingPrices ? null : upgrade.monthlySupported,
    };
    if (!impressionTrackedRef.current) {
      impressionTrackedRef.current = true;
      track("plan_limit_dialog_shown", {
        ...pricing,
        location: "plan_limit_dialog",
        organization_id: organizationId,
        wall_kind: "eval_iterations",
        entry_point: "evals",
        limit_kind: limit.kind,
        origin: limit.origin,
        used: limit.used,
        allowed: limit.allowed,
        window_kind: limit.windowKind,
        current_plan: upgrade.currentPlan,
        effective_plan: upgrade.effectivePlan,
        can_manage_billing: upgrade.canManageBilling,
        audience: upgrade.canManageBilling ? "billing_manager" : "member",
        primary_action: showUpgrade
          ? "upgrade"
          : showEnterprise
            ? "enterprise"
            : requestRecipients.length > 0
              ? "request_owner"
              : "none",
        request_recipient_count: requestRecipients.length,
      });
      // Only the Run pre-check opens this wall, so every opening is a refusal.
      trackBillingErrorShown({
        errorCode: "billing_limit_reached",
        limitKind: "eval_iterations",
        display: "dialog",
        activity: "eval_run",
        organizationId,
        plan: upgrade.effectivePlan,
      });
    }
    if (interval && !intervalTrackedRef.current) {
      intervalTrackedRef.current = true;
      track("billing_interval_shown", {
        ...pricing,
        location: "plan_limit_dialog",
        organization_id: organizationId,
        entry_point: "evals",
        current_plan: upgrade.currentPlan,
        effective_plan: upgrade.effectivePlan,
        can_manage_billing: upgrade.canManageBilling,
      });
    }
  }, [
    isOpen,
    isLoadingRequestRecipients,
    isPricingV2,
    limit,
    organizationId,
    requestRecipients.length,
    showEnterprise,
    showRequest,
    showUpgrade,
    upgrade.annualSupported,
    upgrade.canManageBilling,
    upgrade.currentPlan,
    upgrade.effectivePlan,
    upgrade.interval,
    upgrade.isLoadingBilling,
    upgrade.isLoadingPrices,
    upgrade.monthlySupported,
  ]);

  // New tab, not a same-tab navigation or a mailto. The user is mid-task with a
  // blocked eval run; sending them away from the app (or into a mail client
  // that may not be configured) loses their place for no reason.
  const reportAction = useCallback(
    (action: BillingErrorAction) =>
      trackBillingErrorAction({
        errorCode: "billing_limit_reached",
        action,
        activity: "eval_run",
        organizationId,
      }),
    [organizationId],
  );

  const handleRequestEnterprise = useCallback(() => {
    reportAction("contact_sales");
    window.open(ENTERPRISE_CONTACT_URL, "_blank", "noopener,noreferrer");
    close();
    track("plan_limit_enterprise_cta_clicked", {
      location: "plan_limit_dialog",
      organization_id: organizationId,
      limit_kind: limit?.kind ?? "evalIterations",
      origin: limit?.origin,
      plan: upgrade.effectivePlan,
      current_plan: upgrade.currentPlan,
      effective_plan: upgrade.effectivePlan,
      can_manage_billing: upgrade.canManageBilling,
    });
  }, [
    close,
    limit,
    organizationId,
    reportAction,
    upgrade.canManageBilling,
    upgrade.currentPlan,
    upgrade.effectivePlan,
  ]);

  const handleDismiss = useCallback(() => {
    reportAction("dismissed");
    close();
    if (limit) {
      track("plan_limit_dialog_dismissed", {
        location: "plan_limit_dialog",
        organization_id: organizationId,
        wall_kind: "eval_iterations",
        limit_kind: limit.kind,
        origin: limit.origin,
        current_plan: upgrade.currentPlan,
        effective_plan: upgrade.effectivePlan,
        audience: upgrade.canManageBilling ? "billing_manager" : "member",
      });
    }
  }, [
    close,
    limit,
    organizationId,
    upgrade.canManageBilling,
    upgrade.currentPlan,
    reportAction,
    upgrade.effectivePlan,
  ]);

  const handleUpgrade = useCallback(async () => {
    reportAction("upgrade");
    const result = await upgrade.start();
    if (result.shouldDismiss) close();
  }, [close, reportAction, upgrade]);

  if (
    !isOpen ||
    !limit ||
    limit.kind !== "evalIterations" ||
    !isBillingReady ||
    isPricingV2
  )
    return null;

  const windowLabel = limit.windowKind === "day" ? "today" : "this month";
  const perWindow = limit.windowKind === "day" ? "a day" : "a month";

  // An org already on a paid plan can hit its own ceiling. Naming "Free" there
  // would be wrong, and so would pitching the plan they're already on. While
  // billing loads we don't know which, so the neutral name stands in.
  const planName = isBillingReady && isFreePlan ? "Free" : "Your plan";
  const allowanceClause =
    limit.allowed != null
      ? `${planName} includes ${formatCount(limit.allowed)} ${perWindow}`
      : "";
  const resetDistance = limit.resetsAt
    ? formatResetDistance(limit.resetsAt)
    : null;
  const resetClause = limit.resetsAt
    ? `${allowanceClause ? "yours reset" : "Yours reset"} at ${formatResetClock(
        limit.resetsAt,
      )}${resetDistance ? `, ${resetDistance} from now` : ""}`
    : "";
  // The conjunction belongs to the pair, not to the allowance. Baking ", and"
  // into the allowance clause left the copy dangling on it whenever the limit
  // carries no `resetsAt`.
  const planSentence = [allowanceClause, resetClause]
    .filter(Boolean)
    .join(", and ");

  // The eval figure comes from the plan catalog, never a hardcoded string, so
  // it tracks whatever billing actually enforces. Credits deliberately have no
  // figure: they aren't in the catalog, so the only source would be the
  // hardcoded marketing table, which is exactly what goes stale.
  const upgradeSentence = !isBillingReady
    ? ""
    : isFreePlan
      ? `The ${upgrade.teamName} plan includes ${
          upgrade.teamEvalIterations
            ? `${formatCount(upgrade.teamEvalIterations)} ${
                upgrade.isFlatPlan ? "each month" : "per seat each month"
              }`
            : upgrade.isFlatPlan
              ? "metered eval usage"
              : "a monthly allowance instead of a daily cap"
        }, so evals can run smoothly on every PR instead of limiting your daily quality checks.`
      : showEnterprise
        ? "Enterprise adds negotiated usage and a custom LLM budget."
        : "";

  return (
    <PlanLimitDialogView
      title={`You're out of eval iterations ${windowLabel}`}
      description={`${`${
        planSentence ? `${planSentence}.` : ""
      } ${upgradeSentence}`.trim()}${
        isBillingReady && isFreePlan && !upgrade.canManageBilling
          ? " Only an owner can upgrade this organization."
          : ""
      }`}
      showUpgrade={showUpgrade}
      showEnterprise={showEnterprise}
      showRequest={showRequest}
      requestRecipients={requestRecipients}
      organizationId={limit.organizationId}
      organizationName={upgrade.organizationName}
      origin="evals"
      limitKind={limit.kind}
      interval={upgrade.interval}
      onIntervalChange={upgrade.setInterval}
      annualPriceLabel={upgrade.annualPriceLabel}
      monthlyPriceLabel={upgrade.monthlyPriceLabel}
      annualDiscountPct={upgrade.annualDiscountPct}
      annualSupported={upgrade.annualSupported}
      monthlySupported={upgrade.monthlySupported}
      priceUnit={upgrade.priceUnit}
      teamName={upgrade.teamName}
      isLoadingPrices={upgrade.isLoadingPrices}
      onUpgrade={() => void handleUpgrade()}
      onRequestEnterprise={handleRequestEnterprise}
      onRequestUpgrade={() => reportAction("request_owner")}
      onDismiss={handleDismiss}
    />
  );
}
