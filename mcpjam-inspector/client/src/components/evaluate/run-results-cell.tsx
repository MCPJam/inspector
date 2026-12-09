import { cn } from "@mcpjam/design-system/cn";
import type { EvalIteration } from "../evals/types";
import { resultCounts } from "./run-results-matrix-model";
import { RunOutcomeBadge } from "./run-result-pages/run-outcome-badge";
import { cellStatus } from "./run-queue-model";

/**
 * One case on one client and model in the Results view: its status, the
 * iterations that passed, and a bar of every iteration's outcome.
 *
 * A queued case has no amber anywhere: amber is work in flight, and a case
 * that has not started is not. It gets a neutral badge, a muted count and
 * an empty bar instead.
 */
export function CellResults({ items }: { items: EvalIteration[] }) {
  const counts = resultCounts(items);
  const status = cellStatus(items) ?? "passed";
  const queued = status === "queued";
  const left = counts.leftRecording
    ? `, ${counts.leftRecording} left the recording`
    : "";
  const breakdown = `${counts.passed} passed, ${counts.failed} failed, ${counts.pending} ${queued ? "queued" : "in progress"}, ${counts.cancelled} cancelled${left}`;
  return (
    <span className="w-full space-y-2">
      <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 tabular-nums">
        <RunOutcomeBadge result={status} />
        <span
          className={cn(
            "shrink-0 text-xs font-medium",
            queued ? "text-muted-foreground" : "text-card-foreground",
          )}
          aria-label={`${counts.passed} of ${items.length} iterations passed`}
        >
          {counts.passed}/{items.length}
        </span>
      </span>
      <span
        role="img"
        aria-label={breakdown}
        title={breakdown}
        className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        {(
          ["passed", "failed", "leftRecording", "pending", "cancelled"] as const
        ).map(
          (outcome) =>
            counts[outcome] > 0 &&
            !(queued && outcome === "pending") && (
              <span
                key={outcome}
                aria-hidden="true"
                className={cn(
                  outcome === "passed"
                    ? "bg-muted-foreground/70"
                    : outcome === "failed"
                      ? "bg-muted-foreground/30"
                      : outcome === "pending"
                        ? "bg-pending"
                        : outcome === "leftRecording"
                          ? "bg-warning"
                          : "bg-muted-foreground/40",
                )}
                style={{
                  width: `${(counts[outcome] / items.length) * 100}%`,
                }}
              />
            ),
        )}
      </span>
    </span>
  );
}
