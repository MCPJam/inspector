import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Progress } from "@mcpjam/design-system/progress";
import type { checkProgress } from "./check-progress";

export function ReadinessCheckProgress({
  blockers,
  progress,
  comparisonPending,
  unavailable,
  status,
  onBack,
}: {
  blockers: number;
  progress?: ReturnType<typeof checkProgress>;
  comparisonPending: boolean;
  unavailable?: boolean;
  status: ReactNode;
  onBack: () => void;
}) {
  const original = progress?.original ?? blockers;
  const cleared = progress?.cleared ?? 0;
  return (
    <div className="max-w-2xl space-y-4 py-5">
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">
          {blockers === 0
            ? "No blockers found"
            : `${blockers} ${blockers === 1 ? "blocker" : "blockers"} remaining`}
        </h2>
        {!comparisonPending && !unavailable && original > 0 && (
          <>
            <p className="text-xs text-muted-foreground">
              {cleared} of {original} original blockers cleared
            </p>
            <Progress aria-label="Original blockers cleared" value={(cleared / original) * 100} />
          </>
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
      <Button variant="outline" size="sm" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />
        Back to results
      </Button>
    </div>
  );
}
