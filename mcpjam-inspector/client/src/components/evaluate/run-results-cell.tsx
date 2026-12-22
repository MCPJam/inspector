import type { EvalIteration } from "../evals/types";
import { resultCounts } from "./run-results-matrix-model";
import { RunOutcomeBadge } from "./run-result-pages/run-outcome-badge";
import { cellStatus } from "./run-queue-model";

const resultFills = [
  ["passed", "bg-[color:color-mix(in_oklab,var(--success)_50%,var(--card-foreground))]"],
  ["failed", "bg-[color:color-mix(in_oklab,var(--destructive)_48%,var(--card-foreground))]"],
  ["stopped", "bg-warning/45"],
  ["leftRecording", "bg-warning/45"],
  ["setupFailed", "bg-warning/45"],
  ["cancelled", "bg-muted-foreground/40"],
] as const;

export function CellResults({ items }: { items: EvalIteration[] }) {
  const counts = resultCounts(items);
  const total = items.length - counts.setupFailed;
  const status = cellStatus(items) ?? "passed";
  const queued = status === "queued";
  const left = counts.leftRecording
    ? `, ${counts.leftRecording} left the recording`
    : "";
  const stopped = counts.stopped ? `, ${counts.stopped} stopped` : "";
  const setup = counts.setupFailed ? `, ${counts.setupFailed} setup failed` : "";
  const breakdown = `${counts.passed} passed, ${counts.failed} failed${stopped}, ${counts.pending} ${queued ? "queued" : "in progress"}, ${counts.cancelled} cancelled${left}${setup}`;
  return (
    <span className="w-full space-y-2">
      <span className="flex items-center justify-between gap-1 tabular-nums">
        <RunOutcomeBadge
          result={status}
          failureCount={counts.failed}
          stoppedCount={counts.stopped}
        />
        <span
          className="text-right text-xs font-medium text-foreground/80"
          aria-label={total ? `${counts.passed} of ${total} iterations passed` : "No verdict"}
        >
          {total ? `${counts.passed} of ${total} passed` : "—"}
        </span>
      </span>
      <span
        role="img"
        aria-label={breakdown}
        title={breakdown}
        className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        {resultFills.map(
          ([outcome, fill]) =>
            counts[outcome] > 0 && (
              <span
                key={outcome}
                data-outcome={outcome}
                aria-hidden="true"
                className={fill}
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
