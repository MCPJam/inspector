import { useEffect, useMemo, useRef } from "react";
import type {
  BillingInterval,
  OrganizationBillingStatus,
} from "@/hooks/useOrganizationBilling";
import { track } from "@/lib/analytics";
import type { BillingEntryPoint } from "@/lib/billing-entry-point";

export function usePlansIntervalAnalytics({
  organizationId,
  entryPoint,
  interval,
  billingStatus,
  visible,
  ready,
}: {
  organizationId: string;
  entryPoint: BillingEntryPoint;
  interval: BillingInterval;
  billingStatus: OrganizationBillingStatus | null | undefined;
  visible: boolean;
  ready: boolean;
}) {
  const trackedOrganization = useRef<string | null>(null);
  const plan = billingStatus?.plan;
  const effectivePlan = billingStatus?.effectivePlan ?? plan;
  const canManageBilling = billingStatus?.canManageBilling;
  const context = useMemo(() => ({
    location: "org_plans",
    organization_id: organizationId,
    entry_point: entryPoint,
    current_plan: plan,
    effective_plan: effectivePlan,
    can_manage_billing: canManageBilling,
  }), [canManageBilling, effectivePlan, entryPoint, organizationId, plan]);

  useEffect(() => {
    if (!visible) {
      trackedOrganization.current = null;
      return;
    }
    if (!ready || !billingStatus || trackedOrganization.current === organizationId)
      return;
    trackedOrganization.current = organizationId;
    track("billing_interval_shown", { ...context, billing_interval: interval });
  }, [billingStatus, context, interval, organizationId, ready, visible]);

  return (next: BillingInterval) => {
    if (!ready || next === interval) return;
    track("billing_interval_switched", {
      ...context,
      previous_billing_interval: interval,
      billing_interval: next,
    });
  };
}
