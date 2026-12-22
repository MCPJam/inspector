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
  type UpgradeRequestAction,
  type UpgradeRequestRecipient,
} from "./RequestUpgradeButton";

/**
 * The one control a refusal's recovery calls for, chosen from its action and
 * actor. `none`: the description already carries the step and its link, and
 * no control here clears it.
 */
export type CreditRecoveryControl =
  | { kind: "contact_support" }
  | {
      kind: "request_owner";
      requestAction: UpgradeRequestAction;
      /** The recovery's link and plan, carried into the request email. */
      link?: string;
      planName?: string;
    }
  | { kind: "explore_plans"; url?: string }
  | { kind: "buy_credits"; url?: string }
  | { kind: "raise_budget"; url: string }
  | { kind: "none" };

export interface CreditsLimitDialogViewProps {
  title?: string;
  description: string;
  isFreePlan?: boolean;
  isSwarm?: boolean;
  /**
   * Set when the refusal carried a recovery: its control replaces the ones
   * guessed from client billing, and BYOK is not offered because it does not
   * clear an MCPJam credit refusal.
   */
  recoveryControl?: CreditRecoveryControl;
  isKnownNonManager: boolean;
  showRequestUpgrade?: boolean;
  requestRecipients: UpgradeRequestRecipient[];
  organizationId?: string | null;
  organizationName: string;
  teamName: string;
  engagementContext?: CreditEngagementContext;
  onBuyCredits: () => void;
  onExplorePlans: () => void;
  /** A recovery's link opened in a new tab, bypassing the two handlers above. */
  onRecoveryLinkOpened?: (action: "buy_credits" | "explore_plans") => void;
  onUseOwnKey: () => void;
  onRequestUpgrade?: () => void;
  onDismiss: () => void;
  modal?: boolean;
}

/** Shared Eval/Swarm presentation; billing data and navigation stay in the caller. */
export function CreditsLimitDialogView({
  title = "Out of MCPJam credits",
  description,
  isFreePlan = false,
  isSwarm = false,
  recoveryControl,
  isKnownNonManager,
  showRequestUpgrade = false,
  requestRecipients,
  organizationId,
  organizationName,
  teamName,
  engagementContext,
  onBuyCredits,
  onExplorePlans,
  onRecoveryLinkOpened,
  onUseOwnKey,
  onRequestUpgrade,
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
        {recoveryControl ? (
          <RecoveryControl
            control={recoveryControl}
            requestRecipients={requestRecipients}
            organizationId={organizationId}
            organizationName={organizationName}
            teamName={teamName}
            engagementContext={engagementContext}
            onBuyCredits={onBuyCredits}
            onExplorePlans={onExplorePlans}
            onRecoveryLinkOpened={onRecoveryLinkOpened}
          />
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
              onRequested={onRequestUpgrade}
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

function RecoveryControl({
  control,
  requestRecipients,
  organizationId,
  organizationName,
  teamName,
  engagementContext,
  onBuyCredits,
  onExplorePlans,
  onRecoveryLinkOpened,
}: Pick<
  CreditsLimitDialogViewProps,
  | "requestRecipients"
  | "organizationId"
  | "organizationName"
  | "teamName"
  | "engagementContext"
  | "onBuyCredits"
  | "onExplorePlans"
  | "onRecoveryLinkOpened"
> & { control: CreditRecoveryControl }) {
  switch (control.kind) {
    case "contact_support":
      return (
        <Button asChild>
          <a href="mailto:founders@mcpjam.com">Contact support</a>
        </Button>
      );
    case "request_owner":
      return (
        <RequestUpgradeButton
          recipients={requestRecipients}
          organizationName={organizationName}
          teamName={control.planName ?? teamName}
          origin="credits"
          limitKind="credits"
          requestAction={control.requestAction}
          link={control.link}
          organizationId={organizationId}
          engagementContext={engagementContext}
        />
      );
    case "explore_plans":
      return control.url ? (
        <Button asChild>
          <a
            href={control.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => onRecoveryLinkOpened?.("explore_plans")}
          >
            Compare plans
          </a>
        </Button>
      ) : (
        <Button onClick={onExplorePlans}>Compare plans</Button>
      );
    case "buy_credits":
      return control.url ? (
        <Button asChild>
          <a
            href={control.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => onRecoveryLinkOpened?.("buy_credits")}
          >
            Buy credits
          </a>
        </Button>
      ) : (
        <Button onClick={onBuyCredits}>Buy credits</Button>
      );
    case "raise_budget":
      return (
        <Button asChild>
          <a href={control.url} target="_blank" rel="noopener noreferrer">
            Raise spend budget
          </a>
        </Button>
      );
    case "none":
      return null;
  }
}
