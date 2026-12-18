import { useSoftQuery } from "@/hooks/use-soft-query";
import { useState } from "react";
import { ArrowLeft, ChevronDown } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { Alert, AlertDescription, AlertTitle } from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import { Card } from "@mcpjam/design-system/card";
import { cn } from "@mcpjam/design-system/cn";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { useHostedModelCatalog } from "@/hooks/use-hosted-model-catalog";
import { useAppNavigate } from "@/lib/app-navigation";
import { EmptyState } from "@/components/ui/empty-state";
import { toast } from "@/lib/toast";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { Mountain } from "lucide-react";
import {
  getClimb,
  getProjectServers,
  stopClimb,
  type ClimbDetail,
  type LeftOutFinding,
  type RunContext,
} from "./climb-api";
import {
  bestSoFar,
  clientAndModelLine,
  formatTargetNumber,
  plural,
  previewClimbPath,
  runPath,
  targetNoise,
} from "./climb-format";
import { STATE_WORD } from "./ClimbList";
import { HandOver } from "./ClimbChanges";
import { RoundDetail, RoundVerdict, roundName } from "./ClimbRound";
import { ClimbStart } from "./ClimbStart";
import { blockersOf, faultsOffCommand, useClimbSignIn } from "./climb-sign-in-api";
import { ClimbSignInLine } from "./ClimbSignInLine";
import { MockSignInSheet } from "./MockSignInSheet";
import {
  ClimbSignInNotice,
  SignedInFromLink,
  SignInLoadError,
  useMockSignIn,
} from "./ClimbSignInNotice";

type ClimbPageProps = {
  preview?: boolean;
  suiteId?: string;
  climbId: string;
  projectId: string;
  /** The mock in the agent's sign-in link (`?signIn=`), if any. */
  linkMockId?: string;
  /** Drops the link's mock from the address once rounds can run. */
  onLinkDone?: () => void;
};

export function ClimbPage(props: ClimbPageProps) {
  const { climbId, projectId, preview, suiteId } = props;
  const navigate = useAppNavigate();
  const detail = useQuery(getClimb, { climbId });
  const backToExperiments = () =>
    navigate(previewClimbPath(projectId, undefined, undefined, suiteId));

  if (detail === undefined) {
    return (
      <div className="flex flex-col gap-3 p-6" role="status" aria-label="Loading climb">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  if (
    preview &&
    (!suiteId ||
      detail?.climb._id !== climbId ||
      detail.climb.projectId !== projectId ||
      detail.climb.suiteId !== suiteId)
  ) {
    return (
      <EmptyState
        icon={Mountain}
        title="Choose an experiment from this Benchmark"
        description="The linked experiment isn't available here. Check that you opened the right project and Benchmark."
      >
        <Button variant="outline" onClick={backToExperiments}>
          Back to Experiments
        </Button>
      </EmptyState>
    );
  }
  return (
    <ClimbContent
      key={climbId}
      {...props}
      detail={detail}
      backToExperiments={backToExperiments}
    />
  );
}

function ClimbContent({
  climbId,
  projectId,
  linkMockId,
  onLinkDone,
  preview,
  detail,
  backToExperiments,
}: ClimbPageProps & {
  detail: ClimbDetail;
  backToExperiments: () => void;
}) {
  const navigate = useAppNavigate();
  const reason = useSoftQuery<string | null>(
    "climbs:findingReason",
    preview && detail?.climb.objective ? { projectId, climbId } : "skip",
  );
  const servers = useQuery(getProjectServers, { projectId });
  const stop = useMutation(stopClimb);
  const [picked, setPicked] = useState<number | null>(null);
  // Hosted models' ids, such as provider/model, read better by name.
  const { hostedCatalog } = useHostedModelCatalog();
  // The mock's sign-in, only while mocks are on: the line, and a notice for
  // each reason rounds can't run.
  const mocksOn = useFeatureFlagEnabled("mock-servers-enabled") === true;
  const signInRead = useClimbSignIn(
    climbId,
    mocksOn ? linkMockId : undefined,
    mocksOn ? detail : undefined,
  );
  const ready = signInRead?.status === "ready" ? signInRead : undefined;
  const signIn = useMockSignIn(ready?.mock.id ?? "");
  const blockers = ready
    ? blockersOf(ready.mock.signIn, ready.list, Boolean(linkMockId))
    : [];
  const roundsCanRun =
    ready?.mock.signIn.yours.state === "live" && blockers.length === 0;
  // Back from signing in through the agent's link: say what to do next, and
  // drop the link once the person has read it.
  const signedInFromLink = Boolean(linkMockId) && roundsCanRun;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const openDetails = ready ? () => setDetailsOpen(true) : undefined;
  const { climb, baseline, rounds } = detail;
  const changes = rounds.filter((r) => r.kind === "change");
  const baselineRound = rounds.find((r) => r.kind === "baseline");
  // The baseline round is listed as soon as its run starts, like any round.
  const listed = baselineRound ? [baselineRound, ...changes] : changes;
  const selected =
    listed.find((r) => r.number === picked) ?? listed[listed.length - 1];
  const server = servers?.find((s) => s._id === climb.serverId)?.name;
  const baselinePath = runPath(climb, climb.baselineRunId, preview);
  const best = bestSoFar(climb, rounds);

  const onStop = async () => {
    try {
      await stop({ climbId });
    } catch {
      toast.error("Could not stop the climb. Check your connection and try again.");
    }
  };

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 w-fit text-muted-foreground"
            onClick={preview ? backToExperiments : () => navigate("/climbs")}
          >
            <ArrowLeft /> {preview ? "Back to Experiments" : "Back to climbs"}
          </Button>
          <h1 className="text-xl font-semibold tracking-tight">
            Climb on {server ?? "a server"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {STATE_WORD[climb.state]} ·{" "}
            <a
              href={baselinePath}
              className="underline underline-offset-2"
              onClick={(e) => {
                e.preventDefault();
                navigate(baselinePath);
              }}
            >
              Baseline run
            </a>
          </p>
          {climb.objective && (
            <p className="text-sm font-medium">
              Objective: {climb.objective === "tokens" ? "Lower tokens per task" : "Higher pass rate"}
            </p>
          )}
          {reason.data && <p className="max-w-prose break-words text-sm">Finding: {reason.data}</p>}
          {reason.error && (
            <p role="status" className="text-sm text-muted-foreground">
              Couldn’t load the finding. Check the original review before starting a round.
            </p>
          )}
          {/* Every round runs with the baseline run's client and models, so a keep holds for them alone. */}
          <p className="text-sm text-muted-foreground">
            {clientAndModelLine(climb.runContext, hostedCatalog)}
          </p>
          {signInRead ? (
            <ClimbSignInLine
              read={signInRead}
              realServerId={climb.serverId}
              onOpenDetails={openDetails}
            />
          ) : null}
        </div>
        {climb.state !== "stopped" ? (
          <Button variant="outline" size="sm" onClick={onStop}>
            Stop climb
          </Button>
        ) : null}
      </div>

      {signedInFromLink ? (
        <SignedInFromLink onDismiss={() => onLinkDone?.()} />
      ) : signInRead?.status === "error" ? (
        <SignInLoadError error={signInRead.error} onRetry={signInRead.retry} />
      ) : ready && blockers.length ? (
        <div className="flex flex-col gap-2">
          {blockers.map((blocker) => (
            <ClimbSignInNotice
              key={blocker.kind === "fault" ? blocker.fault : blocker.kind}
              blocker={blocker}
              signIn={signIn}
              realServerId={climb.serverId}
              faultsCommand={faultsOffCommand(projectId, ready.mock)}
              // While the line is hidden, the notice leads to Sign-in details.
              onOpenDetails={
                ready.mock.signIn.yours.state === "live" ? undefined : openDetails
              }
            />
          ))}
          {signIn.failure ? (
            <p role="alert" className="text-sm text-destructive">
              {signIn.failure}
            </p>
          ) : null}
        </div>
      ) : null}

      {ready ? (
        <MockSignInSheet
          open={detailsOpen}
          onOpenChange={setDetailsOpen}
          read={ready}
          server={server ?? ready.mock.signIn.yours.realAccount?.serverName ?? "the real server"}
          faultsCommand={faultsOffCommand(projectId, ready.mock)}
          signIn={signIn}
        />
      ) : null}

      <EveryToolWarning context={climb.runContext} />

      <section className="flex flex-col gap-2" aria-label="Climb for">
        <h2 className="text-lg font-semibold tracking-tight">Climb for</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {climb.targets.map((t) => {
            const noise = targetNoise(climb.noise, t);
            const bestNumber = best?.numbers[t.key];
            return (
              <Card key={t.key} className="gap-1 px-4 py-3 shadow-none">
                <span className="text-sm font-medium">{t.title}</span>
                {best && bestNumber?.value !== undefined ? (
                  <span className="text-sm">
                    Best so far ({best.label}):{" "}
                    <span>{formatTargetNumber(t, bestNumber)}</span>
                  </span>
                ) : null}
                <span className="text-sm text-muted-foreground">
                  Baseline run: <span>{formatTargetNumber(t, baseline[t.key])}</span>
                </span>
                {noise !== undefined ? (
                  <span className="text-xs text-muted-foreground">
                    Noise: {plural(noise, "iteration")}
                  </span>
                ) : null}
              </Card>
            );
          })}
        </div>
        {climb.leftOutFindings?.length ? (
          <LeftOutFindings findings={climb.leftOutFindings} />
        ) : null}
      </section>

      <HandOver
        preview={preview}
        climb={climb}
        rounds={rounds}
        serverName={server ?? "the server"}
      />

      {!baselineRound && climb.state === "stopped" ? (
        <EmptyState
          icon={Mountain}
          className="py-8"
          title="No rounds ran"
          description="This climb was stopped before its baseline round. Start a new climb from the baseline run to try changes."
        />
      ) : !baselineRound ? (
        <ClimbStart
          objective={climb.objective}
          preview={preview}
          climbId={climbId}
          projectId={projectId}
          serverId={climb.serverId}
          serverName={server}
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
          <ol className="flex flex-col gap-1" aria-label="Rounds">
            {listed.map((r) => (
              <li key={r._id}>
                <button
                  type="button"
                  aria-current={r === selected}
                  onClick={() => setPicked(r.number)}
                  className="flex w-full flex-col gap-1 rounded-md border p-3 text-left aria-[current=true]:bg-accent"
                >
                  <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    {roundName(r)}
                    <RoundVerdict round={r} />
                  </span>
                  <span className="text-sm">{r.summary}</span>
                  {r.aimKey ? (
                    <span className="text-xs text-muted-foreground">
                      Aims at {climb.targets.find((t) => t.key === r.aimKey)?.title ?? r.aimKey}
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
            {changes.length === 0 ? (
              <li className="p-3 text-sm text-muted-foreground">
                {climb.state === "stopped"
                  ? "This climb was stopped after its baseline round, so no change rounds will run."
                  : "Change rounds show here once their run starts. They start after the baseline round settles."}
              </li>
            ) : null}
          </ol>
          {selected ? (
            <RoundDetail climb={climb} round={selected} rounds={rounds} knownModels={hostedCatalog} preview={preview} />
          ) : null}
        </div>
      )}
    </div>
  );
}

/**
 * The accepted findings the climb did not take as targets, each with why, so
 * one a member accepted does not go missing without a word.
 */
function LeftOutFindings({ findings }: { findings: LeftOutFinding[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="-ml-2 w-fit text-muted-foreground">
          {plural(findings.length, "accepted finding")} left out
          <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="flex flex-col gap-2 pt-1" aria-label="Findings left out">
          {findings.map((f) => (
            <li key={f.findingId} className="flex flex-col text-sm">
              <span className="font-medium">{f.title}</span>
              <span className="text-muted-foreground">{f.reason}</span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Every round runs on the baseline run's client. One that sends every tool's
 * definition on every step is not what many users have, so its gains may not
 * hold for them.
 */
function EveryToolWarning({ context }: { context?: RunContext }) {
  if (context?.progressiveTools !== "off") return null;
  const client = context.clientName?.trim() || "The baseline run's client";
  return (
    <Alert variant="warning" role="note" aria-label="Every round sends every tool">
      <AlertTitle>Every round sends every tool</AlertTitle>
      <AlertDescription>
        <p>
          {client} has Progressive tools off, so every round sends the model
          all tool definitions on every step. Clients such as Claude Code,
          Cursor and ChatGPT load tools as the model needs them, so gains here
          may not hold there.
        </p>
        <p>
          To measure what their users see, climb from a run on a client with
          Progressive tools on or Auto.
        </p>
      </AlertDescription>
    </Alert>
  );
}
