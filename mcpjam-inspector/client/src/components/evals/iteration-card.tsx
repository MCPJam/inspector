import { formatTime } from "./helpers";
import { IterationDetails } from "./iteration-details";
import { EvalCase, EvalIteration } from "./types";
import {
  CheckCircle,
  XCircle,
  Clock,
  AlertCircle,
  MinusCircle,
} from "lucide-react";

export function IterationCard({
  iteration,
  testCase,
  isOpen,
  onToggle,
}: {
  iteration: EvalIteration;
  testCase: EvalCase | null;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const isPending =
    iteration.status === "pending" ||
    iteration.status === "running" ||
    (iteration.result === "pending" && iteration.status !== "setup_failed");

  return (
    <div
      className={`transition-colors ${isOpen ? "bg-muted/50" : "bg-background"}`}
    >
      <button
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      >
        <div className="flex items-center gap-4 flex-1">
          <div className="flex items-center gap-2">
            {isPending ? (
              <Clock className="h-4 w-4 text-warning" />
            ) : iteration.status === "setup_failed" ? (
              // The trial never ran, so neither the green check nor the red X
              // below applies: nothing about the case was measured.
              <AlertCircle
                className="h-4 w-4 text-warning"
                aria-label="Setup failed"
              />
            ) : iteration.status === "skipped" ? (
              <MinusCircle
                className="h-4 w-4 text-muted-foreground"
                aria-label="Skipped"
              />
            ) : iteration.status === "left_recording" ? (
              // Failed after the run met a question or approval its
              // recording didn't cover: the journey changed, so it isn't
              // the red X of a server failure.
              <AlertCircle
                className="h-4 w-4 text-warning"
                aria-label="Left the recording"
              />
            ) : iteration.result === "failed" ? (
              <XCircle className="h-4 w-4 text-destructive" />
            ) : (
              <CheckCircle className="h-4 w-4 text-success" />
            )}
            {iteration.error && (
              <AlertCircle
                className="h-3.5 w-3.5 text-destructive"
                aria-label="Error occurred"
              />
            )}
          </div>
          <div className="space-y-1 flex-1">
            <div className="flex items-center gap-2">
              {testCase ? (
                <div className="font-semibold">{testCase.title}</div>
              ) : (
                <div className="font-semibold">
                  Iteration #{iteration.iterationNumber}
                </div>
              )}
              {testCase ? (
                <span className="text-xs text-muted-foreground">
                  Iteration #{iteration.iterationNumber}
                </span>
              ) : null}
            </div>
            <div className="text-xs text-muted-foreground">
              {iteration.startedAt
                ? `Started ${formatTime(iteration.startedAt)}`
                : "Not started yet"}{" "}
              · Tokens {Number(iteration.tokensUsed || 0).toLocaleString()} ·
              Tools {iteration.actualToolCalls.length}
            </div>
          </div>
        </div>
      </button>
      {isOpen ? (
        <div className="px-4 pb-4">
          <IterationDetails iteration={iteration} testCase={testCase} />
        </div>
      ) : null}
    </div>
  );
}
