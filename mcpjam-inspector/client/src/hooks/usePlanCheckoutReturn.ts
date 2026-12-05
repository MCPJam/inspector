import { useEffect, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { useOrganizationBillingStatus } from "@/hooks/useOrganizationBilling";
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
 * What the URL says about a plan checkout this page load returned from:
 * nothing, a checkout started at a limit wall (whose `upgrade=return` marker
 * `UpgradeReturnFlow` owns and confirms), or any other checkout.
 */
function readPlanCheckoutReturn(): "limit_wall" | "other" | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  if (params.get(PLAN_CHECKOUT_RETURN_PARAM) !== "success") return null;
  return params.get(UPGRADE_RETURN_PARAM) === "return" ? "limit_wall" : "other";
}

/**
 * After a completed plan checkout, tell the person to go back to their agent:
 * a credit refusal sends them here with an upgrade link, and the agent waits to
 * be told to continue rather than retrying on its own. Stripe can redirect
 * before its webhook changes the plan, so the confirmation waits for the
 * organization's billing to show a paid plan, and a pending message stands in
 * until then. Mounted once at the app root, because the checkout returns to
 * whichever page started it.
 */
export function usePlanCheckoutReturn(organizationId: string | null): void {
  // Read during render: the limit wall strips its own `upgrade=return` marker
  // in a child effect, which runs before this hook's.
  const [checkoutReturn] = useState(readPlanCheckoutReturn);
  // The organization whose checkout is pending, pinned at the return so that
  // navigating to another, already-paid organization cannot confirm it.
  const [pendingOrgId, setPendingOrgId] = useState<string | null>(null);
  const handledReturnRef = useRef(false);
  const billingStatus = useOrganizationBillingStatus(pendingOrgId);

  useEffect(() => {
    if (!checkoutReturn) return;
    if (!handledReturnRef.current) {
      handledReturnRef.current = true;
      const params = new URLSearchParams(window.location.search);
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
      // `UpgradeReturnFlow` confirms a limit-wall upgrade once billing shows it.
      if (checkoutReturn === "limit_wall") return;
      toast.info(PLAN_CHECKOUT_PENDING_MESSAGE, { id: PLAN_CHECKOUT_TOAST_ID });
      setPendingOrgId(organizationId);
      return;
    }
    if (!pendingOrgId || !billingStatus || billingStatus.plan === "free") {
      return;
    }
    setPendingOrgId(null);
    toast.success(PLAN_CHECKOUT_SUCCESS_MESSAGE, {
      id: PLAN_CHECKOUT_TOAST_ID,
    });
  }, [checkoutReturn, organizationId, pendingOrgId, billingStatus]);
}
