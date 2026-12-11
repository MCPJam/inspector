/**
 * Checkpoint 2's launch settings: the clients the swarm runs in, sessions per
 * goal and the judge model. The controls are the New swarm flow's.
 */
import { ClientsPill } from "@/components/environment-composer/clients-pill";
import { RunIterationControl } from "@/components/evaluate/run-iteration-control";
import { NewSwarmJudgeRow } from "@/components/swarms/new-swarm-judge-row";
import {
  MAX_SWARM_ITERATIONS,
  MIN_SWARM_ITERATIONS,
} from "@/components/swarms/swarm-intensity";
import { MAX_ENVIRONMENTS_PER_JOURNEY } from "@/components/swarms/journey-environments";
import type { GoalsDraft, GoalsSummary } from "./goals-draft";
import { countOf } from "./report-format";

export function LaunchSettings({
  projectId,
  draft,
  summary,
  onChange,
}: {
  projectId: string;
  draft: GoalsDraft;
  summary: GoalsSummary;
  onChange: (patch: Partial<GoalsDraft>) => void;
}) {
  return (
    <div className="space-y-4" data-testid="launch-settings">
      <div className="space-y-2 rounded-lg border border-border p-4">
        <h4 className="text-sm font-semibold text-foreground">Clients</h4>
        <p className="text-xs text-muted-foreground">
          Every goal runs in each client you choose.
        </p>
        <ClientsPill
          projectId={projectId}
          value={draft.hostIds}
          onChange={(hostIds) => onChange({ hostIds })}
          max={MAX_ENVIRONMENTS_PER_JOURNEY}
          showSelection
          testId="report-clients"
        />
      </div>
      <div className="rounded-lg border border-border p-4">
        <RunIterationControl
          value={draft.sessionsPerGoal}
          onChange={(sessionsPerGoal) => onChange({ sessionsPerGoal })}
          label="Sessions per goal"
          fewerLabel="Fewer sessions per goal"
          moreLabel="More sessions per goal"
          min={MIN_SWARM_ITERATIONS}
          max={MAX_SWARM_ITERATIONS}
        />
      </div>
      <NewSwarmJudgeRow
        projectId={projectId}
        value={draft.judge}
        onChange={(judge) => onChange({ judge })}
      />
      <p className="text-sm text-muted-foreground" data-testid="launch-total">
        {countOf(summary.sessions, "session")}:{" "}
        {countOf(summary.runnable.length, "goal")},{" "}
        {countOf(draft.hostIds.length, "client")},{" "}
        {draft.sessionsPerGoal || "0"} each. A conformance run starts at the
        same time.
      </p>
    </div>
  );
}
