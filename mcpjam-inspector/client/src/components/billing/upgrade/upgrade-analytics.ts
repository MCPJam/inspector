import { useCallback } from "react";
import { track } from "@/lib/analytics";
import type { ClientAnalyticsEventName } from "@/shared/analytics-events";
import type { BillingInterval } from "@/hooks/useOrganizationBilling";
import type { UpgradeTier } from "./upgrade-params";

type UpgradeEvent = Extract<ClientAnalyticsEventName, `upgrade_${string}`>;

export function useUpgradeTracker(context: {
  organizationId: string | null;
  tier: UpgradeTier;
  interval: BillingInterval;
  orgState: "free" | "trial" | "paid" | "unknown";
  source: string;
}) {
  const { organizationId, tier, interval, orgState, source } = context;
  return useCallback(
    (event: UpgradeEvent, props: Record<string, string | boolean> = {}) => {
      track(event, {
        location: "upgrade_page",
        organization_id: organizationId,
        plan: tier,
        interval,
        org_state: orgState,
        source,
        ...props,
      });
    },
    [organizationId, tier, interval, orgState, source],
  );
}
