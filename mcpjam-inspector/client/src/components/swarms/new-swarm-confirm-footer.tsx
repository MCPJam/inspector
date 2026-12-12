/**
 * The conversation total and sponsorship estimate, launch feedback and actions.
 */
import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { DisabledReasonTooltip } from "@mcpjam/design-system/tooltip";
import { useUnlimitedCredits } from "@/hooks/useCreditBalance";
import { CreditRecoveryButton } from "@/components/billing/CreditRecoveryButton";

export function NewSwarmConfirmFooter({
  personaTotal,
  conversationCount,
  judge,
  sponsoredConversations,
  requestLimits,
  fundingNotice,
  errorMessage,
  launching,
  launchBlockedReason,
  organizationId,
  launchDisabled,
  onBack,
  onContinue,
}: {
  personaTotal: number;
  conversationCount: number;
  judge: ReactNode;
  sponsoredConversations: number;
  requestLimits?: ReactNode;
  fundingNotice: string | null;
  errorMessage: string | null;
  launching: boolean;
  /** Credit-exhaustion reason shown as Start swarm's tooltip. */
  launchBlockedReason: string | null;
  organizationId?: string;
  launchDisabled: boolean;
  onBack: () => void;
  onContinue: () => void;
}) {
  const unlimitedCredits = useUnlimitedCredits();
  return (
    <>
      <div
        className="grid rounded-lg border border-border bg-card sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]"
        data-testid="new-swarm-conversation-total"
      >
        <div className="flex items-stretch gap-3 px-4 py-3 sm:gap-4">
          <div className="min-w-0">
            <p>
              <span className="block text-2xl font-medium leading-none tabular-nums">
                {conversationCount.toLocaleString()}
              </span>{" "}
              <span className="mt-1 block text-xs text-foreground">
                {conversationCount === 1 ? "Conversation" : "Conversations"}
              </span>
            </p>
            <p
              className="mt-1 text-xs text-foreground"
              data-testid="new-swarm-conversation-personas"
            >
              Across {personaTotal.toLocaleString()}{" "}
              {personaTotal === 1 ? "persona" : "personas"}
            </p>
          </div>
          {!unlimitedCredits && sponsoredConversations > 0 ? (
            <p
              className="min-w-0 border-s border-border ps-3 sm:ps-4"
              data-testid="new-swarm-sponsored-coverage"
            >
              <span className="block text-2xl font-medium leading-none tabular-nums text-[color:color-mix(in_oklch,var(--success)_51%,var(--card-foreground))] dark:text-[color:color-mix(in_oklch,var(--success)_71%,var(--card-foreground))]">
                {sponsoredConversations.toLocaleString()}
              </span>{" "}
              <span className="mt-1 block text-xs text-foreground">
                Covered by MCPJam
              </span>
            </p>
          ) : null}
        </div>
        <div className="relative flex min-w-0 items-center before:pointer-events-none before:absolute before:inset-x-4 before:top-0 before:border-t before:border-border sm:before:inset-y-3 sm:before:start-0 sm:before:end-auto sm:before:border-s sm:before:border-t-0">
          {judge}
        </div>
      </div>

      {requestLimits}

      {!unlimitedCredits && fundingNotice ? (
        <p
          role="alert"
          className="text-sm leading-relaxed text-foreground"
          data-testid="new-swarm-funding-notice"
        >
          {fundingNotice}
        </p>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="text-sm leading-relaxed text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-x-5 gap-y-2 pt-2">
        <Button
          type="button"
          variant="ghost"
          disabled={launching}
          onClick={onBack}
        >
          Back
        </Button>
        {launchBlockedReason && organizationId && !launching && (
          <CreditRecoveryButton organizationId={organizationId} surface="swarm" />
        )}
        <DisabledReasonTooltip reason={launchBlockedReason} variant="muted">
          <Button
            type="button"
            disabled={launchDisabled || launchBlockedReason !== null}
            data-testid="new-swarm-launch"
            onClick={onContinue}
          >
            {launching ? (
              <>
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                Launching…
              </>
            ) : (
              "Start swarm"
            )}
          </Button>
        </DisabledReasonTooltip>
      </div>
    </>
  );
}
