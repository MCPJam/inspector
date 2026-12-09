import { cn } from "@mcpjam/design-system/cn";
import type { EvalIteration } from "../evals/types";
import { resultCounts } from "./run-results-matrix-model";
import { outcomeTextTone } from "./run-result-pages/outcome";
import { cellStatus, type CellStatus } from "./run-queue-model";

const STATUS_WORD: Record<CellStatus, string> = {
  passed: "Pass",
  failed: "Fail",
  cancelled: "Cancelled",
  running: "Running",
  queued: "Queued",
  left_recording: "Left the recording",
};

/**
 * One case on one client and model in the Results view: its status, the
 * iterations that passed, and a bar of every iteration's outcome.
 *
 * A queued case has no amber anywhere: amber is work in flight, and a case
 * that has not started is not. It gets a hollow muted dot, a muted count and
 * an empty bar instead.
 */
export function CellResults({ items }: { items: EvalIteration[] }) {
  const counts = resultCounts(items);
  const status = cellStatus(items) ?? "passed";
  const queued = status === "queued";
  const statusTone = queued
    ? "text-muted-foreground"
    : status === "passed" || status === "failed"
      ? "text-card-foreground"
      : outcomeTextTone(status === "running" ? "pending" : status);
  const left = counts.leftRecording
    ? `, ${counts.leftRecording} left the recording`
    : "";
  const breakdown = `${counts.passed} passed, ${counts.failed} failed, ${counts.pending} ${queued ? "queued" : "in progress"}, ${counts.cancelled} cancelled${left}`;
  return (
    <span className="w-full space-y-2">
      <span className="flex items-center justify-between gap-3 tabular-nums">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "flex items-center gap-1.5 text-[12px] font-semibold",
              statusTone,
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                queued ? "border border-current" : "bg-current",
              )}
            />
            {STATUS_WORD[status]}
          </span>
        </span>
        <span
          className={cn(
            "shrink-0 text-lg font-semibold leading-6",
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
