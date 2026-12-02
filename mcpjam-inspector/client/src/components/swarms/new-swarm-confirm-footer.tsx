/**
 * The conversation total and sponsorship estimate, launch feedback and actions.
 */
import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { DisabledReasonTooltip } from "@mcpjam/design-system/tooltip";
import { useUnlimitedCredits } from "@/hooks/useCreditBalance";

export function NewSwarmConfirmFooter({
  personaTotal,
  conversationCount,
  judge,
  sponsoredConversations,
  fundingNotice,
  errorMessage,
  launching,
  launchBlockedReason,
  launchDisabled,
  onBack,
  onContinue,
}: {
  personaTotal: number;
  conversationCount: number;
  judge: ReactNode;
  sponsoredConversations: number;
  fundingNotice: string | null;
  errorMessage: string | null;
  launching: boolean;
  /** Shown as Start swarm's tooltip; any reason also disables it. */
  launchBlockedReason: string | null;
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
        <div className="flex flex-col justify-center gap-1 px-4 py-3">
          <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
            <p>
              <span className="block text-2xl font-medium leading-none tabular-nums">
                {conversationCount.toLocaleString()}
              </span>{" "}
              <span className="mt-1 block text-xs text-muted-foreground">
                {conversationCount === 1 ? "Conversation" : "Conversations"}
              </span>
            </p>
            {!unlimitedCredits && sponsoredConversations > 0 ? (
              <p
                className="border-s border-border ps-3"
                data-testid="new-swarm-sponsored-coverage"
              >
                <span className="block text-2xl font-medium leading-none tabular-nums text-[color:color-mix(in_oklch,var(--success)_51%,var(--card-foreground))] dark:text-[color:color-mix(in_oklch,var(--success)_71%,var(--card-foreground))]">
                  {sponsoredConversations.toLocaleString()}
                </span>{" "}
                <span className="mt-1 block text-xs text-muted-foreground">
                  Covered by MCPJam
                </span>
              </p>
            ) : null}
          </div>
          <p
            className="text-sm text-muted-foreground"
            data-testid="new-swarm-conversation-personas"
          >
            Across{" "}
            <strong className="font-semibold tabular-nums text-foreground">
              {personaTotal}
            </strong>{" "}
            {personaTotal === 1 ? "persona" : "personas"}
          </p>
        </div>
        <div className="flex min-w-0 items-center border-t border-border sm:border-l sm:border-t-0">
          {judge}
        </div>
      </div>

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

      <div className="flex items-center justify-end gap-5 pt-2">
        <Button
          type="button"
          variant="ghost"
          disabled={launching}
          onClick={onBack}
        >
          Back
        </Button>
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
