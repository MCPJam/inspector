import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { JamIllustration } from "./JamIllustration";
import {
  RequestUpgradeButton,
  type CreditEngagementContext,
  type UpgradeRequestRecipient,
} from "./RequestUpgradeButton";

export interface CreditsLimitDialogViewProps {
  title?: string;
  description: string;
  isFreePlan?: boolean;
  isSwarm?: boolean;
  /**
   * The refusal's recovery is to contact MCPJam support (an invoiced
   * organization, a locked wallet). Buying credits, BYOK and an upgrade
   * request do not clear it, so support is the only control.
   */
  contactSupport?: boolean;
  isKnownNonManager: boolean;
  showRequestUpgrade?: boolean;
  requestRecipients: UpgradeRequestRecipient[];
  organizationId?: string | null;
  organizationName: string;
  teamName: string;
  engagementContext?: CreditEngagementContext;
  onBuyCredits: () => void;
  onExplorePlans: () => void;
  onUseOwnKey: () => void;
  onDismiss: () => void;
  modal?: boolean;
}

/** Shared Eval/Swarm presentation; billing data and navigation stay in the caller. */
export function CreditsLimitDialogView({
  title = "Out of MCPJam credits",
  description,
  isFreePlan = false,
  isSwarm = false,
  contactSupport = false,
  isKnownNonManager,
  showRequestUpgrade = false,
  requestRecipients,
  organizationId,
  organizationName,
  teamName,
  engagementContext,
  onBuyCredits,
  onExplorePlans,
  onUseOwnKey,
  onDismiss,
  modal = true,
}: CreditsLimitDialogViewProps) {
  const showPlansSecondary = isSwarm && !isFreePlan;
  return (
    <Dialog
      open
      modal={modal}
      onOpenChange={(next) => {
        if (!next) onDismiss();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <JamIllustration />
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription
            className="text-pretty"
            data-testid="limit-dialog-description"
          >
            {description}
          </DialogDescription>
        </DialogHeader>
        {contactSupport ? (
          <Button asChild>
            <a href="mailto:founders@mcpjam.com">Contact support</a>
          </Button>
        ) : isKnownNonManager || showRequestUpgrade ? (
          <>
            <RequestUpgradeButton
              recipients={requestRecipients}
              organizationName={organizationName}
              teamName={teamName}
              origin="credits"
              limitKind="credits"
              requestAction={isFreePlan ? "upgrade" : "buyCredits"}
              organizationId={organizationId}
              engagementContext={engagementContext}
            />
            {showRequestUpgrade && (
              <Button variant="link" onClick={onUseOwnKey}>
                Learn more about BYOK
              </Button>
            )}
          </>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              variant="outline"
              onClick={showPlansSecondary ? onExplorePlans : onUseOwnKey}
            >
              {showPlansSecondary ? "Compare plans" : "Learn more about BYOK"}
            </Button>
            <Button onClick={isFreePlan ? onExplorePlans : onBuyCredits}>
              {isFreePlan ? "Compare plans" : "Buy credits"}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
