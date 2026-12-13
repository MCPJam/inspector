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

/**
 * One case on one client and model in the Results view: its status, the
 * iterations that passed, and a bar filled by finished iterations.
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
        <RunOutcomeBadge
          result={status}
          className={
            status === "running"
              ? "border-info/25 bg-info/10 text-[color:color-mix(in_oklab,var(--info)_40%,var(--card-foreground))] [&>svg]:text-current"
              : undefined
          }
        />
        <span className="flex flex-wrap items-center gap-x-2 text-xs font-medium">
          <span
            className={
              counts.passed > 0
                ? "text-[color:color-mix(in_oklab,var(--success)_42%,var(--card-foreground))]"
                : "text-foreground/80"
            }
            aria-label={`${counts.passed} of ${items.length} iterations passed`}
          >
            <strong className="font-semibold">
              {counts.passed} of {items.length}
            </strong>{" "}
            passed
          </span>
          {counts.failed > 0 && (
            <span className="text-[color:color-mix(in_oklab,var(--destructive)_52%,var(--card-foreground))]">
              {counts.failed} failed
            </span>
          )}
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
