import { useMemo, type ComponentProps } from "react";
import { useQueries } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { SWARM_QUERIES } from "@/lib/swarm-api";
import type { SwarmRunView } from "@/lib/swarm-run-view";
import { NewSwarmRunningStep } from "./new-swarm-running-step";
import type { SwarmLaunchRow } from "./swarm-launch-progress";
import type { SwarmPersonaIdentity } from "./swarm-persona-pill";

type GoalIdentity = {
  name?: string;
  goal: string;
  personaRefId: string;
};

const goalQuery = makeFunctionReference<
  "query",
  { projectId: string; journeyRefId: string },
  GoalIdentity | null
>(SWARM_QUERIES.getJourney);

export function SwarmRunConversations({
  projectId,
  organizationId,
  view,
  showEmpty,
  personas,
  hosts,
  runs,
  onLeave,
  onOpenSession,
}: {
  view: SwarmRunView;
  showEmpty: boolean;
  personas: readonly SwarmPersonaIdentity[];
} & Pick<
  ComponentProps<typeof NewSwarmRunningStep>,
  "projectId" | "organizationId" | "hosts" | "runs" | "onLeave" | "onOpenSession"
>) {
  const runsById = new Map(runs.map((run) => [run.runId, run]));
  const goals = (view.launch?.goals ?? []).map((goal) => ({
    goal,
    run: goal.runId ? runsById.get(goal.runId) : undefined,
  })).filter(
    ({ goal, run }) => run || goal.status !== "started" || view.state === "launching",
  );
  const pendingGoalIds = goals
    .filter(({ run }) => !run)
    .map(({ goal }) => goal.goalId)
    .join(",");
  const queries = useMemo<Parameters<typeof useQueries>[0]>(
    () => Object.fromEntries(
      (pendingGoalIds ? pendingGoalIds.split(",") : []).map((journeyRefId) => [
        journeyRefId,
        { query: goalQuery, args: { projectId, journeyRefId } },
      ]),
    ),
    [pendingGoalIds, projectId],
  );
  const goalDetails: Record<string, GoalIdentity | Error | null | undefined> = useQueries(queries);
  if (!showEmpty && runs.length === 0 && goals.length === 0) return null;

  const launchRows = goals.map(({ goal, run }, index): SwarmLaunchRow => {
    const result = goalDetails[goal.goalId];
    const detail = result instanceof Error ? null : result;
    const persona = personas.find(({ _id }) => _id === detail?.personaRefId);
    const status = goal.status === "failed" || goal.status === "not_started"
      ? goal.status
      : goal.status === "pending" ? "queued" : "starting";
    return {
      key: goal.launchKey,
      goal: run?.goalLabel || detail?.name?.trim() || detail?.goal || `Goal ${index + 1}`,
      personaId: run?.personaId ?? persona?._id ?? detail?.personaRefId ?? goal.goalId,
      personaName: run?.personaName ?? persona?.name ?? "",
      avatarShape: run?.avatarShape ?? persona?.avatarShape,
      avatarPalette: run?.avatarPalette ?? persona?.avatarPalette,
      runId: run?.runId,
      status,
      error: goal.error?.message,
    };
  });

  return (
    <NewSwarmRunningStep
      organizationId={organizationId}
      projectId={projectId}
      runs={runs}
      launchRows={launchRows}
      fallbackColumns={[]}
      hosts={hosts}
      launching={view.state === "launching"}
      chrome="page"
      onLeave={onLeave}
      onOpenSession={onOpenSession}
    />
  );
}
