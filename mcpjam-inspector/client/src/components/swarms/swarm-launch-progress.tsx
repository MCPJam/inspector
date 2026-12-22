/**
 * New Swarm's progress rows: one per planned goal, from Start swarm until the
 * goal's run starts. Once the server launch replies, each row reads its goal
 * from the swarm run's launch (`swarmRuns:getSwarmRun`), so a reload shows
 * how far the launch got.
 */
import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Badge } from "@mcpjam/design-system/badge";
import type { LaunchTarget, ProposedPersona } from "./new-swarm-confirm-step";
import type { SwarmLaunchedRun } from "./new-swarm-running-step";
import { SwarmPersonaPill } from "./swarm-persona-pill";
import { conversationRailClass, swarmRunStatusTone } from "./swarm-conversation-rail";
import {
  alsoFailedNotice,
  fundingStoppedNotice,
  launchOutcomeNotice,
} from "./swarm-funding-plan";
import {
  SWARM_QUERIES,
  type LaunchRecordView,
  type SwarmRunLaunchView,
} from "@/lib/swarm-api";
import { SWARM_FUNDING_CHANGED_CODE } from "@/shared/swarm-sponsorship";
import { STOPPED_BY_USER_CODE } from "./swarm-launch-notice-copy";
import { cn } from "@/lib/utils";

export type SwarmLaunchRow = {
  key: string;
  personaId: string;
  personaName: string;
  avatarShape?: number;
  avatarPalette?: number;
  goal: string;
  status: "queued" | "starting" | "failed" | "not_started";
  error?: string;
  runId?: string;
};

export function swarmLaunchRows(
  proposed: ProposedPersona[],
  reused: LaunchTarget[],
  persisted: LaunchTarget[] | null,
): SwarmLaunchRow[] {
  const targets = (persisted ?? reused).map(
    (target): SwarmLaunchRow => ({
      key: target.launchProgressKey ?? target.journeyId,
      personaId: target.personaId,
      personaName: target.personaName,
      avatarShape: target.avatarShape,
      avatarPalette: target.avatarPalette,
      goal: target.goalLabel ?? target.label,
      status: "queued",
    }),
  );
  if (persisted) return targets;
  return targets.concat(
    proposed.flatMap((persona) =>
      persona.journeys
        .filter((journey) => journey.goal.trim())
        .map((journey) => ({
          key: `${persona.key}:${journey.key}`,
          personaId: persona.key,
          personaName: persona.name,
          avatarShape: persona.avatarShape,
          avatarPalette: persona.avatarPalette,
          goal: journey.name?.trim() || journey.goal.trim(),
          status: "queued" as const,
        })),
    ),
  );
}

/**
 * A restored launch's rows, with the runs the draft knew it had started, until
 * the swarm run's launch loads.
 */
export function restoredLaunchRows(
  targets: LaunchTarget[],
  runs: readonly SwarmLaunchedRun[],
): SwarmLaunchRow[] {
  const runIds = new Map(runs.map((run) => [run.journeyId, run.runId]));
  return swarmLaunchRows([], [], targets).map((row, index) => {
    const runId = runIds.get(targets[index]?.journeyId ?? "");
    return runId ? { ...row, runId } : row;
  });
}

const swarmRunQuery = makeFunctionReference<
  "query",
  { projectId: string; swarmRunId: string },
  SwarmRunLaunchView | null
>(SWARM_QUERIES.getSwarmRun);

/**
 * The live launch of swarm run `swarmRunId`: undefined while it loads or with
 * no swarm run yet, null when the swarm run has no launch record.
 */
export function useSwarmRunLaunch(
  projectId: string,
  swarmRunId: string | null,
): LaunchRecordView | null | undefined {
  const view = useQuery(
    swarmRunQuery,
    swarmRunId ? { projectId, swarmRunId } : "skip",
  );
  return view === undefined ? undefined : (view?.launch ?? null);
}

/** The launch's goal for each planned row, by the row's key. */
function goalsByRow(
  targets: readonly LaunchTarget[] | null,
  launch: LaunchRecordView,
) {
  const goals = new Map(launch.goals.map((goal) => [goal.goalId, goal]));
  const byRow = new Map<string, LaunchRecordView["goals"][number]>();
  for (const target of targets ?? []) {
    const goal = goals.get(target.journeyId);
    if (goal) byRow.set(target.launchProgressKey ?? target.journeyId, goal);
  }
  return byRow;
}

/**
 * The planned rows with where the server's launch has each goal: queued,
 * starting, failed with its error, not started, or started with its run.
 */
export function withLaunchProgress(
  rows: SwarmLaunchRow[],
  targets: readonly LaunchTarget[] | null,
  launch: LaunchRecordView | null,
): SwarmLaunchRow[] {
  if (!launch) return rows;
  const byRow = goalsByRow(targets, launch);
  const ended = launch.state !== "launching";
  return rows.map((row): SwarmLaunchRow => {
    const goal = byRow.get(row.key);
    if (!goal) {
      // A goal that was never created is not in the launch; once the launch
      // ends it will not start either.
      return ended && (row.status === "queued" || row.status === "starting")
        ? { ...row, status: "not_started" }
        : row;
    }
    if (goal.status === "started" && goal.runId) {
      return { ...row, runId: goal.runId };
    }
    if (goal.status === "failed") {
      return {
        ...row,
        status: "failed",
        ...(goal.error ? { error: goal.error.message } : {}),
      };
    }
    if (goal.status === "not_started") return { ...row, status: "not_started" };
    return { ...row, status: goal.status === "pending" ? "queued" : "starting" };
  });
}

/** The runs the launch started, in launch order, as the Running step lists them. */
export function launchedRunsOf(
  targets: readonly LaunchTarget[] | null,
  launch: LaunchRecordView,
): SwarmLaunchedRun[] {
  const runIds = new Map(
    launch.goals.flatMap((goal) =>
      goal.status === "started" && goal.runId
        ? [[goal.goalId, goal.runId] as const]
        : [],
    ),
  );
  return (targets ?? []).flatMap((target): SwarmLaunchedRun[] => {
    const runId = runIds.get(target.journeyId);
    if (!runId) return [];
    return [
      {
        runId,
        journeyId: target.journeyId,
        personaId: target.personaId,
        personaName: target.personaName,
        personaRole: target.personaRole,
        ...(target.avatarShape !== undefined
          ? { avatarShape: target.avatarShape }
          : {}),
        ...(target.avatarPalette !== undefined
          ? { avatarPalette: target.avatarPalette }
          : {}),
        label: target.label,
        ...(target.goalLabel ? { goalLabel: target.goalLabel } : {}),
      },
    ];
  });
}

/**
 * What the Running step says, until dismissed, about a launch that ended
 * without starting every goal, or null. `creationIssue` is why a persona or
 * goal of this swarm was not created, which the launch never saw.
 */
export function swarmLaunchNotice({
  launch,
  targets,
  creationIssue,
}: {
  launch: LaunchRecordView | null;
  targets: readonly LaunchTarget[] | null;
  creationIssue: string | null;
}): string | null {
  if (!launch || launch.state === "launching") return null;
  const also = (notice: string, failure: string | null | undefined) =>
    failure ? `${notice} ${alsoFailedNotice(failure)}` : notice;
  if (launch.state === "interrupted") {
    return also(
      "Swarm startup was interrupted. Open findings to review the runs that started.",
      creationIssue,
    );
  }
  const stop = launch.stopReason;
  // Stopped on purpose: the stop already said so.
  if (stop?.code === STOPPED_BY_USER_CODE) return null;
  const total = launch.goals.length;
  const launched = launch.goals.filter(
    (goal) => goal.status === "started",
  ).length;
  const goalFailure = launch.goals.find((goal) => goal.status === "failed")
    ?.error?.message;
  if (stop?.code === SWARM_FUNDING_CHANGED_CODE) {
    const unstarted = new Set(
      launch.goals
        .filter((goal) => goal.status !== "started")
        .map((goal) => goal.goalId),
    );
    const remaining = (targets ?? [])
      .filter((target) => unstarted.has(target.journeyId))
      .map((target) => target.label);
    // A goal that failed without taking its share is often why the split
    // moved, so it is named beside the stop.
    return also(
      fundingStoppedNotice({ launched, total, remaining }),
      goalFailure ?? creationIssue,
    );
  }
  const failure = stop?.message ?? goalFailure;
  if (failure) {
    return also(launchOutcomeNotice({ launched, total, failure }), creationIssue);
  }
  return creationIssue
    ? launchOutcomeNotice({ launched, total, failure: creationIssue })
    : null;
}

/** Planned goals have no run id yet, so they must never mount live queries. */
export function SwarmPendingLaunchRow({ row }: { row: SwarmLaunchRow }) {
  const labels = {
    queued: "Queued",
    starting: "Starting",
    failed: "Failed",
    not_started: "Not started",
  };
  const tones = {
    queued: swarmRunStatusTone.pending,
    starting: swarmRunStatusTone.running,
    failed: swarmRunStatusTone.failed,
    not_started: swarmRunStatusTone.stopped,
  };
  return (
    <div
      data-testid="swarm-pending-launch-row"
      data-outcome={row.status}
      className={conversationRailClass}
    >
      <div className="flex min-w-0 flex-col items-start gap-1.5 text-xs">
        {row.personaName && (
          <SwarmPersonaPill
            name={row.personaName}
            persona={{
              _id: row.personaId,
              name: row.personaName,
              avatarShape: row.avatarShape,
              avatarPalette: row.avatarPalette,
            }}
          />
        )}
        <Badge variant="outline" className={cn("font-normal", tones[row.status])}>
          {labels[row.status]}
        </Badge>
        {row.status === "failed" && !row.error && (
          <p className="text-muted-foreground">
            Couldn't start this goal. Review the launch details before trying again.
          </p>
        )}
        {row.error && <p className="break-words text-muted-foreground">{row.error}</p>}
      </div>
    </div>
  );
}
