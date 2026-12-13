import { useEffect, useRef, useSyncExternalStore } from "react";
import { useFeatureFlagVariantKey } from "@/lib/feature-flags";
import { PlanChangeConfirmDialog } from "@/components/organization/PlanChangeConfirmDialog";
import { useOrganizationBilling } from "@/hooks/useOrganizationBilling";
import { useUpgradeCheckout } from "@/hooks/use-upgrade-checkout";
import { track } from "@/lib/analytics";
import { buildOrganizationPath, useAppNavigate } from "@/lib/app-navigation";
import { buildPlansEntryPath } from "@/lib/billing-entry-point";
import { canCheckoutPlan } from "@/lib/pricing-catalog";
import {
  SidebarPromptCard,
  sidebarPromptPage,
  useSidebarPromptShown,
} from "./sidebar-prompt-card";

const LOCATION = "sidebar_prompt";
export const SIDEBAR_PRO_CARD_FLAG = "sidebar-pro-upgrade-card";

// The Plans page hides the sidebar, so the confirm dialog's open state lives
// outside the card and the Plans page renders the dialog once it has painted.
let confirmOrganizationId: string | null = null;
const listeners = new Set<() => void>();

function setConfirmOrganizationId(next: string | null) {
  confirmOrganizationId = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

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
    entry_point: "sidebar_pro_card",
  };
  return {
    upgrade,
    planCatalog,
    entry: canBuyPro ? entry : undefined,
    context,
  };
}

/**
 * Free org, billing rights: opens the Plans page with the confirm dialog on
 * top, so closing it leaves the plan comparison in view. Stripe returns to the
 * Plans page and the app-wide upgrade return flow shows the paid-plan toast
 * once billing settles.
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
  const navigate = useAppNavigate();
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
        navigate(buildPlansEntryPath(organizationId, "sidebar_pro_card"));
        setConfirmOrganizationId(organizationId);
      }}
    />
  );
}

export function SidebarProConfirmDialog({
  organizationId,
}: {
  organizationId: string;
}) {
  const requested = useSyncExternalStore(
    subscribe,
    () => confirmOrganizationId,
    () => null,
  );
  // Leaving the Plans page leaves the offer behind. StrictMode's re-mount
  // stays on Plans, so it keeps the offer.
  useEffect(
    () => () => {
      const plansPath = buildOrganizationPath(organizationId, "plans");
      if (window.location.pathname !== plansPath) {
        setConfirmOrganizationId(null);
      }
    },
    [organizationId],
  );
  if (requested !== organizationId) return null;
  return <ProConfirmDialog organizationId={organizationId} />;
}

function ProConfirmDialog({ organizationId }: { organizationId: string }) {
  const { upgrade, planCatalog, entry, context } =
    useProCheckout(organizationId);
  const impressionTracked = useRef(false);
  useEffect(() => {
    if (!entry || !planCatalog || impressionTracked.current) return;
    impressionTracked.current = true;
    track("plans_upgrade_confirm_shown", {
      ...context,
      billing_interval: upgrade.interval,
    });
  }, [context, entry, planCatalog, upgrade.interval]);
  if (!entry || !planCatalog) return null;

  return (
    <PlanChangeConfirmDialog
      open
      onOpenChange={(next) => {
        if (next || upgrade.isStarting) return;
        track("plans_upgrade_confirm_dismissed", {
          ...context,
          billing_interval: upgrade.interval,
        });
        setConfirmOrganizationId(null);
      }}
      plan="pro"
      entry={entry}
      currency={planCatalog.currency}
      interval={upgrade.interval}
      onIntervalChange={(interval) => {
        if (interval === upgrade.interval) return;
        upgrade.setInterval(interval);
        track("plans_upgrade_confirm_interval_selected", {
          ...context,
          previous_billing_interval: upgrade.interval,
          billing_interval: interval,
          price_cents: entry.prices[interval] ?? null,
        });
      }}
      annualDiscountPct={upgrade.annualDiscountPct}
      currentPlanName={
        planCatalog.plans[upgrade.currentPlan]?.displayName ??
        upgrade.currentPlan
      }
      seatQuantity={null}
      isNewSubscription
      isStarting={upgrade.isStarting}
      onConfirm={() => {
        track("plans_upgrade_confirm_submitted", {
          ...context,
          billing_interval: upgrade.interval,
          price_cents: entry.prices[upgrade.interval] ?? null,
        });
        void upgrade.start().then((result) => {
          if (result.shouldDismiss) setConfirmOrganizationId(null);
        });
      }}
    />
  );
}
