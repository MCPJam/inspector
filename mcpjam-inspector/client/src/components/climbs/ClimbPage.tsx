import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { Card } from "@mcpjam/design-system/card";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { useAppNavigate } from "@/lib/app-navigation";
import { EmptyState } from "@/components/ui/empty-state";
import { toast } from "@/lib/toast";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { Mountain } from "lucide-react";
import { getClimb, getProjectServers, stopClimb } from "./climb-api";
import {
  bestSoFar,
  formatTargetNumber,
  plural,
  runPath,
  targetNoise,
} from "./climb-format";
import { STATE_WORD } from "./ClimbList";
import { RoundDetail, RoundVerdict } from "./ClimbRound";
import { blockersOf, faultsOffCommand, useClimbSignIn } from "./climb-sign-in-api";
import { ClimbSignInLine } from "./ClimbSignInLine";
import { MockSignInSheet } from "./MockSignInSheet";
import {
  ClimbSignInNotice,
  SignedInFromLink,
  SignInLoadError,
  useMockSignIn,
} from "./ClimbSignInNotice";

export function ClimbPage({
  climbId,
  projectId,
  linkMockId,
  onLinkDone,
}: {
  climbId: string;
  projectId: string;
  /** The mock in the agent's sign-in link (`?signIn=`), if any. */
  linkMockId?: string;
  /** Drops the link's mock from the address once rounds can run. */
  onLinkDone?: () => void;
}) {
  const navigate = useAppNavigate();
  const detail = useQuery(getClimb, { climbId });
  const servers = useQuery(getProjectServers, { projectId });
  const stop = useMutation(stopClimb);
  const [picked, setPicked] = useState<number | null>(null);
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

  if (detail === undefined) {
    return (
      <div className="flex flex-col gap-3 p-6" role="status" aria-label="Loading climb">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  const { climb, baseline, rounds } = detail;
  const changes = rounds.filter((r) => r.kind === "change");
  const baselineRound = rounds.find((r) => r.kind === "baseline");
  const selected =
    changes.find((r) => r.number === picked) ?? changes[changes.length - 1];
  const server = servers?.find((s) => s._id === climb.serverId)?.name;
  const baselinePath = runPath(climb.suiteId, climb.baselineRunId);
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
            onClick={() => navigate("/climbs")}
          >
            <ArrowLeft /> Back to climbs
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
      </section>

      {!baselineRound ? (
        <EmptyState
          icon={Mountain}
          className="py-8"
          title="Run the baseline on the mock first"
          description="Run the suite once on a mock with no changes. An agent can submit this as the baseline round. Change rounds start after it."
        />
      ) : changes.length === 0 ? (
        <EmptyState
          icon={Mountain}
          className="py-8"
          title="No rounds yet"
          description="An agent adds a round. It shows here once its run starts."
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
          <ol className="flex flex-col gap-1" aria-label="Rounds">
            <li className="rounded-md border border-dashed p-3 text-sm">
              <span className="font-medium">Baseline on the mock</span>
            </li>
            {changes.map((r) => (
              <li key={r._id}>
                <button
                  type="button"
                  aria-current={r === selected}
                  onClick={() => setPicked(r.number)}
                  className="flex w-full flex-col gap-1 rounded-md border p-3 text-left aria-[current=true]:bg-accent"
                >
                  <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    Round {r.number}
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
          </ol>
          {selected ? <RoundDetail climb={climb} round={selected} /> : null}
        </div>
      )}
    </div>
  );
}
