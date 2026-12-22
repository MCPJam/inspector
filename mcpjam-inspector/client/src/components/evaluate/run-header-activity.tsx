import { Badge } from "@mcpjam/design-system/badge";
import { cn } from "@mcpjam/design-system/cn";
import { Clock3, LoaderCircle } from "lucide-react";
import { isActiveRun } from "../evals/run-metrics";
import type { EvalIteration, EvalSuiteRunListItem } from "../evals/types";
import { queueCountsLabel, runQueueCounts, sumQueueCounts } from "./run-queue-model";
import { IN_FLIGHT_BADGE_TONE } from "./run-result-pages/run-outcome-badge";

const STATUS_LABELS: Record<string, string | undefined> = {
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
    return { label: labels.size === 1 ? [...labels][0] : null, Icon: null };
  }
  const queue = sumQueueCounts(active.map((run) => runQueueCounts(run, iterations)));
  const running = active.some((run) => run.status === "running");
  const grading = active.some((run) => run.status === "grading");
  const working =
    queue.running > 0 || (queue.queued === 0 && (running || grading));
  const status = running ? "Running" : grading ? "Grading" : "Pending";
  const Icon = working ? LoaderCircle : Clock3;
  return { label: queueCountsLabel(queue) ?? status, Icon };
}

export function RunActivity({
  runs,
  iterations = [],
}: {
  runs: readonly EvalSuiteRunListItem[];
  iterations?: readonly EvalIteration[];
}) {
  const { label, Icon } = summarizeRunActivity(runs, iterations);
  const tone = Icon === LoaderCircle ? IN_FLIGHT_BADGE_TONE : "bg-muted/40";
  return label ? (
    <Badge
      variant="outline"
      className={cn("gap-1.5 py-1 text-sm", tone)}
      data-testid="run-header-decision-pill"
    >
      {Icon && <Icon aria-hidden />}
      <span role="status" data-testid="run-header-pairing-decision">
        {label}
      </span>
    </Badge>
  ) : null;
}
