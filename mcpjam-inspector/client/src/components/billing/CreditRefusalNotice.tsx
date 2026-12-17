import { useState, type ReactNode } from "react";
import { useConvexAuth } from "convex/react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { ErrorCard } from "@/components/ui/error-card";
import { useAutoTopup } from "@/hooks/useAutoTopup";
import { useCreditTopupPresets } from "@/hooks/useCreditTopup";
import { useCanManageOrganizationBilling } from "@/hooks/useOrganizationBilling";
import {
  canManageOrgCredits,
  useOrganizationQueries,
} from "@/hooks/useOrganizations";
import { useUpgradeRequestRecipients } from "@/hooks/use-upgrade-request-recipients";
import { buildOrganizationPath, useAppNavigate } from "@/lib/app-navigation";
import { useOptionalSharedAppState } from "@/state/app-state-context";
import { findProjectByAnyId } from "@/state/app-types";
import { AutoTopupDialogBody } from "./AutoTopupDialogBody";
import { CreditTopupDialog } from "./CreditTopupDialog";
import { RequestUpgradeButton } from "./RequestUpgradeButton";
import {
  creditRefusalError,
  describeCreditRefusal,
  type CreditRefusal,
  type CreditRefusalCopy,
  type CreditRefusalStep,
  type CreditRefusalSurface,
} from "./credit-refusal";

const SUPPORT_MAIL = "mailto:founders@mcpjam.com";

const OWN_KEY = "Eval runs use MCPJam credits, even with your own API key.";

function stepLabel(step: CreditRefusalStep, copy: CreditRefusalCopy) {
  switch (step) {
    case "buy_credits":
      return "Buy credits";
    case "auto_reload":
      return copy.autoReloadLabel;
    case "upgrade_plan":
      return `Upgrade to ${copy.upgradePlanName}`;
    case "raise_budget":
      return "Open Billing";
    case "contact_support":
      return "Contact support";
    default:
      return null;
  }
}

export function CreditRefusalNoticeView({
  copy,
  startedLine,
  request,
  canBuyCredits,
  onStep,
}: {
  copy: CreditRefusalCopy;
  startedLine?: string;
  /** A member's request email; rendered for the request steps only. */
  request?: ReactNode;
  /** False while no credit package resolves, so Buy credits never opens an empty dialog. */
  canBuyCredits: boolean;
  onStep: (step: CreditRefusalStep) => void;
}) {
  const [main, second] = copy.steps.flatMap((step) => {
    const label = stepLabel(step, copy);
    return label && (step !== "buy_credits" || canBuyCredits)
      ? [{ label, onClick: () => onStep(step) }]
      : [];
  });
  const asks = copy.steps.some(
    (step) => step === "request_credits" || step === "request_upgrade",
  );
  const oneLine = [copy.body, copy.explainsOwnKey ? OWN_KEY : "", startedLine]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="space-y-2">
      <ErrorCard
        error={creditRefusalError(copy.headline, oneLine)}
        density="card"
        action={main}
        secondaryAction={second}
      />
      {asks ? request : null}
    </div>
  );
}

/**
 * A credit refusal on an eval surface: what happened and the one step this
 * person can take, from the backend's `recovery` and the viewer's own role.
 */
export function CreditRefusalNotice({
  projectId,
  refusal,
  startedLine,
  surface = "setup",
}: {
  projectId?: string | null;
  refusal: CreditRefusal;
  startedLine?: string;
  surface?: CreditRefusalSurface;
}) {
  const navigate = useAppNavigate();
  const appState = useOptionalSharedAppState();
  const organizationId =
    (projectId
      ? findProjectByAnyId(appState?.projects ?? {}, projectId)?.organizationId
      : null) ?? null;
  const { isAuthenticated } = useConvexAuth();
  const { sortedOrganizations } = useOrganizationQueries({ isAuthenticated });
  const organization =
    sortedOrganizations.find((org) => org._id === organizationId) ?? null;
  const canManageCredits = canManageOrgCredits(organization);
  const canManageBilling = useCanManageOrganizationBilling(
    organizationId,
    Boolean(organizationId),
  );
  const { view } = useAutoTopup(canManageCredits ? organizationId : null);
  const copy = describeCreditRefusal(
    refusal.recovery,
    {
      canManageCredits,
      canManageBilling,
      autoReloadOn: view?.status === "enrolled",
    },
    surface,
  );
  const { presets } = useCreditTopupPresets({
    skip: !copy.steps.includes("buy_credits"),
  });
  const asksForUpgrade = copy.steps.includes("request_upgrade");
  const { recipients } = useUpgradeRequestRecipients(
    asksForUpgrade || copy.steps.includes("request_credits")
      ? organizationId
      : null,
  );
  const [dialog, setDialog] = useState<"topup" | "autoReload" | null>(null);

  const onStep = (step: CreditRefusalStep) => {
    if (step === "buy_credits") setDialog("topup");
    else if (step === "auto_reload") setDialog("autoReload");
    else if (step === "contact_support") window.open(SUPPORT_MAIL, "_self");
    else if (organizationId && step === "upgrade_plan")
      navigate(buildOrganizationPath(organizationId, "plans"));
    else if (organizationId && step === "raise_budget")
      navigate(buildOrganizationPath(organizationId, "billing"));
  };

  return (
    <>
      <CreditRefusalNoticeView
        copy={copy}
        startedLine={startedLine}
        canBuyCredits={Boolean(presets?.length)}
        onStep={onStep}
        request={
          <RequestUpgradeButton
            recipients={recipients}
            organizationName={organization?.name ?? "your organization"}
            teamName={copy.upgradePlanName}
            origin="credits"
            limitKind="credits"
            requestAction={asksForUpgrade ? "upgrade" : "buyCredits"}
            organizationId={organizationId}
          />
        }
      />
      {dialog === "topup" && organizationId ? (
        <CreditTopupDialog
          open
          onOpenChange={(open) => setDialog(open ? "topup" : null)}
          chatSessionId=""
          lastUserMessage=""
          organizationId={organizationId}
          organizationName={organization?.name}
          source="eval_refusal"
        />
      ) : null}
      <Dialog
        open={dialog === "autoReload"}
        onOpenChange={(open) => setDialog(open ? "autoReload" : null)}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Auto-reload</DialogTitle>
            <DialogDescription>
              Automatically purchase credits when you’re running low.
            </DialogDescription>
          </DialogHeader>
          <AutoTopupDialogBody
            organizationId={organizationId}
            canManage={canManageCredits}
            onClose={() => setDialog(null)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
