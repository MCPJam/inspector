import { Badge } from "@mcpjam/design-system/badge";
import { cn } from "@mcpjam/design-system/cn";
import { Clock3, LoaderCircle } from "lucide-react";
import { isActiveRun } from "../evals/run-metrics";
import type { EvalIteration, EvalSuiteRunListItem } from "../evals/types";
import {
  queueCountsLabel,
  runQueueCounts,
  sumQueueCounts,
} from "./run-queue-model";
import { IN_FLIGHT_BADGE_TONE } from "./run-result-pages/run-outcome-badge";

const STATUS_LABELS: Partial<Record<string, string>> = {
  cancelled: "Cancelled",
  inconclusive: "Inconclusive",
  completed: "Completed",
};

function summarizeRunActivity(
  runs: readonly EvalSuiteRunListItem[],
  iterations: readonly EvalIteration[],
) {
  const active = runs.filter(isActiveRun);
  if (!active.length) {
    const labels = new Set(
      runs.map((run) => STATUS_LABELS[
        !run.result || run.result === "pending" ? run.status : run.result
      ]),
    );
    return {
      label: labels.size === 1 && !labels.has(undefined) ? [...labels][0] : null,
      working: false,
      queued: false,
    };
  }
  const rowsByRun = new Map<string, EvalIteration[]>();
  for (const row of iterations) {
    if (!row.suiteRunId) continue;
    const rows = rowsByRun.get(row.suiteRunId);
    if (rows) rows.push(row);
    else rowsByRun.set(row.suiteRunId, [row]);
  }
  const queue = sumQueueCounts(
    active.map((run) => runQueueCounts(run, rowsByRun.get(run._id) ?? [])),
  );
  const running = active.some((run) => run.status === "running");
  const grading = active.some((run) => run.status === "grading");
  const working =
    queue.running > 0 || (queue.queued === 0 && (running || grading));
  return {
    label:
      queueCountsLabel(queue) ??
      (running ? "Running" : grading ? "Grading" : "Pending"),
    working,
    queued: !working,
  };
}

export function RunActivity({
  runs,
  iterations = [],
}: {
  runs: readonly EvalSuiteRunListItem[];
  iterations?: readonly EvalIteration[];
}) {
  const { label, working, queued } = summarizeRunActivity(runs, iterations);
  return label ? (
    <Badge
      variant="outline"
      className={cn(
        "gap-1.5 py-1 text-sm",
        working ? IN_FLIGHT_BADGE_TONE : "bg-muted/40",
      )}
      data-testid="run-header-decision-pill"
    >
      {working ? <LoaderCircle aria-hidden /> : queued && <Clock3 aria-hidden />}
      <span role="status" data-testid="run-header-pairing-decision">
        {label}
      </span>
    </Badge>
  ) : null;
}
