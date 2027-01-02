import { Cpu, Eye, KeyRound, Loader2, LogOut } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { getScenarioOAuthRowCopy } from "@/components/hosted/scenario-oauth-copy";
import type { useScenarioHostIntroGate } from "@/components/hosted/useScenarioHostIntroGate";
import type { HostedOAuthServerDescriptor } from "@/hooks/hosted/use-hosted-oauth-gate";
import type { HostedOAuthState } from "@/lib/hosted-oauth-resume";
import { StudyStageCard } from "./StudyStageCard";
import { useFinishingTimedOut } from "./use-finishing-timed-out";

export type StudyStepName =
  "consent" | "left" | "server-sign-in" | "model-repair" | "connecting";

interface StudyStepProps {
  step: StudyStepName;
  hasTasks: boolean;
  introGate: ReturnType<typeof useScenarioHostIntroGate>;
  onLeave: () => void;
  oauth: {
    pendingOAuthServers: Array<{
      server: HostedOAuthServerDescriptor;
      state: HostedOAuthState;
    }>;
    authorizeServer: (server: HostedOAuthServerDescriptor) => Promise<void>;
    isFinishingOAuth: boolean;
  };
}

/** One study step, in the chat's place: today's steps, answers and copy. */
export function StudyStep(props: StudyStepProps) {
  const { step, hasTasks, introGate, onLeave } = props;
  if (step === "server-sign-in") return <StudyServerSignInStep {...props} />;
  if (step === "connecting") {
    return (
      <div
        role="status"
        className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-sm text-muted-foreground"
      >
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        Connecting to this session&apos;s tools…
      </div>
    );
  }
  if (step === "model-repair") {
    return (
      <StudyStageCard
        icon={Cpu}
        titleId="study-model-repair-title"
        title="This study's model cannot run with its current connection"
        body="Ask the study owner or an editor to choose an approved organization model in the study settings, then reload this link."
      />
    );
  }
  if (step === "left") {
    return (
      <StudyStageCard
        icon={LogOut}
        titleId="study-left-title"
        title="You left this session"
        body="Nothing was sent, so there is nothing for the team to read. You can close this tab, or rejoin if you changed your mind."
        actions={
          <Button
            size="lg"
            variant="outline"
            onClick={introGate.rejoinAfterDecline}
          >
            Rejoin this session
          </Button>
        }
      />
    );
  }
  return (
    <StudyStageCard
      icon={Eye}
      titleId="study-consent-title"
      title="This session will be recorded"
      body={`The team conducting the study will be able to read it later.${hasTasks ? " What to try is in the top right." : ""}`}
      actions={
        <>
          <Button size="lg" onClick={introGate.acceptConsent}>
            Continue
          </Button>
          <Button size="lg" variant="outline" onClick={onLeave}>
            Leave
          </Button>
        </>
      }
    />
  );
}

/**
 * Today's authorization layer: Authorize per server, today's skip once one
 * fails, and a reload once finishing outlasts its wait. Two of today's row
 * descriptions are reworded here only (ui-copy).
 */
function StudyServerSignInStep({
  introGate,
  oauth: { pendingOAuthServers, authorizeServer, isFinishingOAuth },
}: StudyStepProps) {
  const timedOut = useFinishingTimedOut(isFinishingOAuth, pendingOAuthServers);
  const optional = pendingOAuthServers.every(({ server }) => server.optional);
  const failed = pendingOAuthServers.some(
    ({ state }) => state.status === "error",
  );
  const servers = optional ? "optional servers" : "the required servers";
  return (
    <StudyStageCard
      icon={KeyRound}
      titleId="study-server-sign-in-title"
      title={
        isFinishingOAuth ? "Finishing authorization" : "Authorization required"
      }
      body={
        isFinishingOAuth
          ? `Finishing authorization for ${servers}.`
          : optional
            ? "Authorize below to connect optional servers to this chat."
            : "Authorize the required servers to continue."
      }
      actions={
        timedOut ? (
          <Button variant="outline" onClick={() => window.location.reload()}>
            Retry
          </Button>
        ) : failed ? (
          <Button variant="ghost" onClick={introGate.dismissAuthPanel}>
            Continue without authorizing
          </Button>
        ) : undefined
      }
      footnote={
        timedOut
          ? "This is taking longer than expected."
          : failed
            ? "Tools from servers you don't authorize won't work in this session."
            : undefined
      }
    >
      <ul className="mt-6 space-y-3 text-left">
        {pendingOAuthServers.map(({ server, state }) => {
          const row = getScenarioOAuthRowCopy(state.status);
          const description =
            state.status === "error"
              ? state.errorMessage ||
                "Couldn't complete authorization. Try again."
              : state.status === "needs_auth"
                ? "You'll return here after you authorize."
                : row.description;
          return (
            <li
              key={server.serverId}
              className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">
                  {server.serverName}
                </p>
                <p className="text-xs text-muted-foreground">{description}</p>
              </div>
              {row.buttonLabel ? (
                <Button size="sm" onClick={() => void authorizeServer(server)}>
                  {row.buttonLabel}
                </Button>
              ) : (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
              )}
            </li>
          );
        })}
      </ul>
    </StudyStageCard>
  );
}
