import { useFeatureFlagVariantKey } from "@/lib/feature-flags";
import { useOrganizationBilling } from "@/hooks/useOrganizationBilling";
import { useUpgradeCheckout } from "@/hooks/use-upgrade-checkout";
import { track } from "@/lib/analytics";
import { canCheckoutPlan } from "@/lib/pricing-catalog";
import {
  SidebarPromptCard,
  sidebarPromptPage,
  useSidebarPromptShown,
} from "./sidebar-prompt-card";

const LOCATION = "sidebar_prompt";
export const SIDEBAR_PRO_CARD_FLAG = "sidebar-pro-upgrade-card";

function useProCheckout(organizationId: string) {
  const upgrade = useUpgradeCheckout({
    organizationId,
    origin: "sidebar",
    limitKind: "sidebar_prompt",
  });
  const { planCatalog } = useOrganizationBilling(organizationId);
  const entry = planCatalog?.plans.pro;
  const canBuyPro = (["monthly", "annual"] as const).some((interval) =>
    canCheckoutPlan(planCatalog, "pro", interval),
  );
  const context = {
    location: LOCATION,
    organization_id: organizationId,
    target_plan: "pro",
    current_plan: upgrade.currentPlan,
  };
  return {
    upgrade,
    planCatalog,
    entry: canBuyPro ? entry : undefined,
    context,
  };
}

/**
 * Free org, billing rights: opens /upgrade on Pro, where the checklist sits
 * beside payment. Its "Go to MCPJam" returns here and the app-wide upgrade
 * return flow shows the paid-plan toast once billing settles.
 */
export function SidebarProUpgradePrompt({
  organizationId,
}: {
  organizationId: string;
}) {
  const checkout = useProCheckout(organizationId);
  if (!checkout.entry || !checkout.planCatalog) return null;
  return <ProUpgradeCard organizationId={organizationId} checkout={checkout} />;
}

// A/B test: `control` keeps today's sidebar. The flag is read only for owners
// who could buy Pro, so exposures count only people the card could reach.
function ProUpgradeCard({
  organizationId,
  checkout: { upgrade, context },
}: {
  organizationId: string;
  checkout: ReturnType<typeof useProCheckout>;
}) {
  const show = useFeatureFlagVariantKey(SIDEBAR_PRO_CARD_FLAG) === "test";
  useSidebarPromptShown(show ? "pro_upgrade" : null, organizationId);
  if (!show) return null;

  return (
    <SidebarPromptCard
      kind="pro_upgrade"
      onClick={() => {
        track("upgrade_button_clicked", {
          ...context,
          prompt: "pro_upgrade",
          plan: upgrade.currentPlan,
          page: sidebarPromptPage(),
        });
        void upgrade.start();
      }}
    />
  );
}
