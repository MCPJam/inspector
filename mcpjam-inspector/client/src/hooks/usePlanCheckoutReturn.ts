import { useState } from "react";
import { toast } from "@/lib/toast";
import {
  useOrganizationBillingStatus,
  type BillingInterval,
  type OrganizationPlan,
} from "@/hooks/useOrganizationBilling";
import { UPGRADE_RETURN_PARAM } from "@/hooks/use-upgrade-checkout";

/**
 * The query param the backend adds to a plan checkout's success URL (never
 * to its cancel URL), so a return can tell a finished upgrade from a
 * cancelled one.
 */
export const PLAN_CHECKOUT_RETURN_PARAM = "plan_checkout";

export const PLAN_CHECKOUT_PENDING_MESSAGE =
  "Confirming your plan change. Wait for the confirmation before you tell an agent to continue.";

export const PLAN_CHECKOUT_SUCCESS_MESSAGE =
  "Plan upgraded. If an agent sent you here, go back and tell it to continue.";

/** One toast, updated in place from pending to confirmed. */
const PLAN_CHECKOUT_TOAST_ID = "plan-checkout-return";

/**
 * Consume the plan checkout this page load returned from, once: clear its
 * marker so a reload says nothing, post the pending message, and return the
 * organization to confirm. Returns `null` for no checkout, and for one started
 * at a limit wall, whose `upgrade=return` marker `UpgradeReturnFlow` owns and
 * confirms once billing shows it. Outside an organization's pages there is no
 * organization to confirm, so the marker is left for the page that landed
 * (`/upgrade` reads it as its own return). Safe to call twice: the second call
 * finds the marker gone.
 */
function takePlanCheckoutReturn(organizationId: string | null): string | null {
  if (typeof window === "undefined" || !organizationId) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.get(PLAN_CHECKOUT_RETURN_PARAM) !== "success") return null;
  params.delete(PLAN_CHECKOUT_RETURN_PARAM);
  const search = params.toString();
  // Kept, not nulled: the router stores its key, index and caller state here.
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname +
      (search ? `?${search}` : "") +
      window.location.hash,
  );
  if (params.get(UPGRADE_RETURN_PARAM) === "return") return null;
  toast.info(PLAN_CHECKOUT_PENDING_MESSAGE, { id: PLAN_CHECKOUT_TOAST_ID });
  return organizationId;
}

/** The plan and interval billing showed when the checkout returned. */
type BillingAtReturn = {
  plan: OrganizationPlan;
  billingInterval: BillingInterval | null;
};

/**
 * After a completed plan checkout, tell the person to go back to their agent:
 * a credit refusal sends them here with an upgrade link, and the agent waits to
 * be told to continue rather than retrying on its own. Stripe can redirect
 * before its webhook changes the plan, and a paid organization's plan change
 * returns with the same marker, so the confirmation waits for billing to show a
 * plan or interval other than the one it showed at the return. A pending
 * message stands in until then. Mounted once at the app root, because the
 * checkout returns to whichever page started it.
 */
export function usePlanCheckoutReturn(organizationId: string | null): void {
  // Taken during the first render: the limit wall strips its own
  // `upgrade=return` marker in a child effect, which would run before any
  // effect here. The organization is pinned at the return so that navigating
  // to another, already-paid organization cannot confirm it.
  const [pendingOrgId, setPendingOrgId] = useState(() =>
    takePlanCheckoutReturn(organizationId),
  );
  const [atReturn, setAtReturn] = useState<BillingAtReturn | null>(null);
  const billingStatus = useOrganizationBillingStatus(pendingOrgId);
  // Adjusted during render: clearing the pin ends the check on this pass, and
  // the fixed toast id makes a repeated call update the same toast.
  if (pendingOrgId && billingStatus) {
    const current: BillingAtReturn = {
      plan: billingStatus.plan,
      billingInterval: billingStatus.billingInterval ?? null,
    };
    if (!atReturn) {
      setAtReturn(current);
    } else if (
      current.plan !== atReturn.plan ||
      current.billingInterval !== atReturn.billingInterval
    ) {
      setPendingOrgId(null);
      toast.success(PLAN_CHECKOUT_SUCCESS_MESSAGE, {
        id: PLAN_CHECKOUT_TOAST_ID,
      });
    }
  }
}
