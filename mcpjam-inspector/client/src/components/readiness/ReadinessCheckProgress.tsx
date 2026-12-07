import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Progress } from "@mcpjam/design-system/progress";
import type { checkProgress } from "./check-progress";

const PHASES = ["Prepare", "Check", "Submit", "Track"];

export function ReadinessCheckProgress({
  blockers,
  progress,
  unavailable,
  status,
  onBack,
}: {
  blockers: number;
  progress?: ReturnType<typeof checkProgress>;
  unavailable?: boolean;
  status: ReactNode;
  onBack: () => void;
}) {
  const original = progress?.original ?? blockers;
  const cleared = progress?.cleared ?? 0;
  return (
    <div className="space-y-4 py-5">
      <div className="grid items-start gap-5 md:grid-cols-[12rem_minmax(0,1fr)]">
        <ol
          aria-label="Submission phases"
          className="space-y-4 border-l border-border pl-4 text-sm"
        >
          {PHASES.map((phase, index) => {
            const current = phase === "Check";
            return (
              <li key={phase} aria-current={current ? "step" : undefined}>
                <p
                  className={current ? "font-medium" : "text-muted-foreground"}
                >
                  <span className="mr-2 tabular-nums" aria-hidden="true">
                    {index + 1}.
                  </span>
                  {phase}
                </p>
                {!current && (
                  <p className="pl-4 text-xs text-muted-foreground">
                    Unavailable
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        <div className="space-y-4">
          <section className="space-y-2">
            <h2 className="text-sm font-semibold">
              {blockers === 0
                ? "No blockers found"
                : `${blockers} ${blockers === 1 ? "blocker" : "blockers"} remaining`}
            </h2>
            {!unavailable && original > 0 && (
              <p className="text-xs text-muted-foreground">
                {cleared} of {original} original blockers cleared
              </p>
            )}
            {!unavailable && original > 0 && (
              <Progress
                aria-label="Original blockers cleared"
                value={(cleared / original) * 100}
              />
            )}
            {progress && (
              <p className="text-sm">
                {progress.added} new{" "}
                {progress.added === 1 ? "blocker" : "blockers"}
              </p>
            )}
            {unavailable && (
              <p className="text-xs text-muted-foreground">
                The original run is unavailable for comparison.
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              The directory decides whether to approve your submission.
            </p>
          </section>
          {status}
        </div>
      </div>
      <Button variant="outline" size="sm" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />
        Back to results
      </Button>
    </div>
  );
}
