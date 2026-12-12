import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import type { BillingInterval } from "@/hooks/useOrganizationBilling";
import type { UpgradeOrigin } from "@/hooks/use-upgrade-checkout";
import { UpgradeIntervalPicker } from "@/components/billing/UpgradeIntervalPicker";
import {
  RequestUpgradeButton,
  type UpgradeRequestRecipient,
} from "@/components/billing/RequestUpgradeButton";
import { LegalConsentNotice } from "@/components/legal/LegalConsentNotice";

export interface PlanLimitDialogViewProps {
  title: string;
  description: string;
  /** Self-serve checkout: free orgs whose user can manage billing. */
  showUpgrade: boolean;
  /** Sales path: paid orgs below Enterprise that hit their own ceiling. */
  showEnterprise: boolean;
  /** Owner-request path: free orgs whose user can't manage billing. Defaults
   * to "neither of the other two", which is wrong for an Enterprise org at its
   * own ceiling — there is nothing to ask an owner for. The container decides.
   */
  showRequest?: boolean;
  requestRecipients: UpgradeRequestRecipient[];
  organizationId: string;
  organizationName: string;
  origin: UpgradeOrigin;
  limitKind: string;
  interval: BillingInterval;
  onIntervalChange: (interval: BillingInterval) => void;
  annualPriceLabel: string | null;
  monthlyPriceLabel: string | null;
  annualDiscountPct: number;
  annualSupported: boolean;
  monthlySupported: boolean;
  teamName: string;
  priceUnit?: string;
  isStarting: boolean;
  isLoadingPrices?: boolean;
  onUpgrade: () => void;
  onRequestEnterprise: () => void;
  onRequestUpgrade?: () => void;
  onDismiss: () => void;
  /**
   * Escape hatch for the dev preview only. Non-modal drops the overlay and the
   * body pointer-events lock so the preview's own variant switcher stays
   * clickable behind the dialog. Production always renders modal.
   */
  modal?: boolean;
}

/**
 * Presentation for the eval-iteration wall, with no data dependencies, so the
 * dev preview at `/__preview/plan-limit` can render every variant with dummy
 * props and no Convex client. `PlanLimitDialog` owns the data and the copy
 * assembly.
 */
export function PlanLimitDialogView({
  title,
  description,
  showUpgrade,
  showEnterprise,
  showRequest,
  requestRecipients,
  organizationId,
  organizationName,
  origin,
  limitKind,
  interval,
  onIntervalChange,
  annualPriceLabel,
  monthlyPriceLabel,
  annualDiscountPct,
  annualSupported,
  monthlySupported,
  teamName,
  priceUnit = "per seat/month",
  isStarting,
  isLoadingPrices = false,
  onUpgrade,
  onRequestEnterprise,
  onRequestUpgrade,
  onDismiss,
  modal = true,
}: PlanLimitDialogViewProps) {
  const showRequestPath = showRequest ?? (!showUpgrade && !showEnterprise);

  return (
    <Dialog
      open
      modal={modal}
      onOpenChange={(next) => {
        if (!next) onDismiss();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {/* text-pretty keeps the last line from stranding a single word
              ("upgrade." on its own), which no amount of copy tuning fixes
              across every viewport width. */}
          <DialogDescription
            className="text-pretty"
            data-testid="plan-limit-dialog-description"
          >
            {description}
          </DialogDescription>
        </DialogHeader>
        {showUpgrade ? (
          <>
            <UpgradeIntervalPicker
              priceUnit={priceUnit}
              interval={interval}
              onIntervalChange={onIntervalChange}
              annualPriceLabel={annualPriceLabel}
              monthlyPriceLabel={monthlyPriceLabel}
              annualDiscountPct={annualDiscountPct}
              annualSupported={annualSupported}
              monthlySupported={monthlySupported}
              teamName={teamName}
              isStarting={isStarting}
              isLoadingPrices={isLoadingPrices}
              onUpgrade={onUpgrade}
            />
            <LegalConsentNotice />
          </>
        ) : null}
        {showEnterprise ? (
          <DialogFooter>
            <Button
              type="button"
              onClick={onRequestEnterprise}
              data-testid="plan-limit-enterprise-cta"
            >
              Request upgrade
            </Button>
          </DialogFooter>
        ) : null}
        {showRequestPath ? (
          <RequestUpgradeButton
            recipients={requestRecipients}
            organizationId={organizationId}
            organizationName={organizationName}
            teamName={teamName}
            origin={origin}
            limitKind={limitKind}
            onRequested={onRequestUpgrade}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
