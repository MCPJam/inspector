import type { EvalIteration } from "../evals/types";
import { resultCounts } from "./run-results-matrix-model";
import { RunOutcomeBadge } from "./run-result-pages/run-outcome-badge";
import { cellStatus } from "./run-queue-model";

const resultFills = [
  ["passed", "bg-[color:color-mix(in_oklab,var(--success)_50%,var(--card-foreground))]"],
  ["failed", "bg-[color:color-mix(in_oklab,var(--destructive)_48%,var(--card-foreground))]"],
  ["leftRecording", "bg-warning/45"],
  ["cancelled", "bg-muted-foreground/40"],
] as const;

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
      <span className="grid grid-cols-[auto_1fr_auto] items-center justify-items-start gap-x-1 tabular-nums">
        <RunOutcomeBadge result={status} />
        {counts.failed > 0 && (
          <span className="col-start-2 justify-self-center text-center text-xs font-medium text-[color:color-mix(in_oklab,var(--destructive)_52%,var(--card-foreground))]">
            {counts.failed} failed
          </span>
        )}
        <span
          className="col-start-3 justify-self-end text-right text-xs font-medium text-foreground/80"
          aria-label={`${counts.passed} of ${items.length} iterations passed`}
        >
          {counts.passed} of {items.length} passed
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
