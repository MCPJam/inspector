import { Badge } from "@mcpjam/design-system/badge";
import { Clock3, LoaderCircle } from "lucide-react";
import { isActiveRun } from "../evals/run-metrics";
import type { EvalIteration, EvalSuiteRunListItem } from "../evals/types";
import {
  NO_QUEUE,
  queueCountsLabel,
  runQueueCounts,
  sumQueueCounts,
} from "./run-queue-model";

const STATUS_LABELS: Record<string, string> = {
  running: "Running",
  grading: "Grading",
  pending: "Pending",
  cancelled: "Cancelled",
  inconclusive: "Inconclusive",
  completed: "Completed",
};

export function RunActivity({
  runs,
  iterations = [],
}: {
  runs: readonly EvalSuiteRunListItem[];
  iterations?: readonly EvalIteration[];
}) {
  const rowsByRun = new Map<string, EvalIteration[]>();
  for (const row of iterations) {
    if (!row.suiteRunId) continue;
    const rows = rowsByRun.get(row.suiteRunId);
    if (rows) rows.push(row);
    else rowsByRun.set(row.suiteRunId, [row]);
  }
  const targets = runs.map((run) => {
    const inFlight = isActiveRun(run);
    const outcome =
      inFlight || !run.result || run.result === "pending"
        ? run.status
        : run.result;
    return {
      statusLabel: STATUS_LABELS[outcome],
      inFlight,
      queue: inFlight
        ? runQueueCounts(run, rowsByRun.get(run._id) ?? [])
        : NO_QUEUE,
    };
  });
  const inFlight = targets.filter((target) => target.inFlight);
  const queue = sumQueueCounts(inFlight.map((target) => target.queue));
  const active =
    inFlight.find((target) => target.statusLabel === "Running") ??
    inFlight.find((target) => target.statusLabel === "Grading");
  const labels = new Set(
    targets.flatMap((target) =>
      target.statusLabel ? [target.statusLabel] : [],
    ),
  );
  const label =
    queueCountsLabel(queue) ??
    active?.statusLabel ??
    (inFlight.length ? "Pending" : labels.size === 1 ? [...labels][0] : null);
  const working = queue.running > 0 || (queue.queued === 0 && Boolean(active));

  return label ? (
    <Badge
      variant="outline"
      className="gap-1.5 bg-muted/40 py-1 text-sm"
      data-testid="run-header-decision-pill"
    >
      {working ? (
        <LoaderCircle
          aria-hidden
          className="text-pending motion-safe:animate-spin"
        />
      ) : inFlight.length ? (
        <Clock3 aria-hidden />
      ) : null}
      <span role="status" data-testid="run-header-pairing-decision">
        {label}
      </span>
    </Badge>
  ) : null;
}
