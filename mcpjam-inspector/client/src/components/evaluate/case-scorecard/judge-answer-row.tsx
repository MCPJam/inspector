/**
 * "Did it accomplish the goal?" — in a word, with its role.
 *
 * This is the first grader a case has, and on the observe-first flow it is the
 * only one until a run produces evidence to harden from. So it says what it
 * decided in words, and it says what that decides: an advisory judge does NOT
 * move the trial's verdict, and the header keeps saying what the checks said.
 *
 * The honest states matter as much as the answer. A quick run can never be
 * judged — every judge surface is keyed by `suiteRunId`, and a quick run has
 * none — so rather than showing "not run" and letting a reader conclude the
 * judge is broken, it names the reason and points at the control that works.
 */

import { Gavel } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@/lib/utils";
import { RoleChip } from "@/components/evals/scorer-role-control";
import { JudgeEvidence } from "@/components/shared/session-quality/judge-evidence";
import {
  JUDGE_JOB_CAP_MESSAGE,
  requiredJudgeRecoveryMessage,
  type JudgeAnswerState,
} from "@/components/shared/session-quality/goal-judge-display";

/** The band a score falls in, in the words a reader would use. */
function answerWord(passed: boolean, score: number, threshold: number): string {
  if (passed) return "Yes";
  // The backend's own partial floor: a near miss is not the same claim as a
  // flat no, and calling it one would misreport what the judge said.
  return score >= threshold * 0.6 ? "Partly" : "No";
}

export function JudgeAnswerRow({
  iterationId,
  state,
  model,
  inline = false,
  onRetry,
  onOpenSuiteSettings,
  children,
}: {
  iterationId?: string;
  state: JudgeAnswerState;
  /** The judge model's display name, when the run recorded one. */
  model?: string;
  /** Sits in the scorecard row's Judge cell: no box, no question. */
  inline?: boolean;
  onRetry?: () => void;
  onOpenSuiteSettings?: () => void;
  /** The existing verdict/review panel, hosted as this row's body. */
  children?: React.ReactNode;
}) {
  if (inline) {
    return (
      <JudgeEvidence
        source={
          state.kind === "scored" && iterationId ? { iterationId } : undefined
        }
      >
        {({ warning, disclosure }) => (
          <div
            data-testid="judge-answer-row"
            data-judge-state={state.kind}
            className="space-y-1.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Gavel className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <Body
                state={state}
                model={model}
                onRetry={onRetry}
                onOpenSuiteSettings={onOpenSuiteSettings}
              />
              {warning}
            </div>
            {disclosure}
            {state.kind === "withheld" ? children : null}
          </div>
        )}
      </JudgeEvidence>
    );
  }
  return (
    <div
      data-testid="judge-answer-row"
      data-judge-state={state.kind}
      className="space-y-1.5 rounded-md border border-border/60 bg-background/40 px-2.5 py-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Gavel className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="text-xs font-medium text-foreground">
          Did it accomplish the goal?
        </span>
        <Body
          state={state}
          onRetry={onRetry}
          onOpenSuiteSettings={onOpenSuiteSettings}
        />
      </div>
      {state.kind === "scored" || state.kind === "withheld" ? children : null}
    </div>
  );
}

function Body({
  state,
  model,
  onRetry,
  onOpenSuiteSettings,
}: {
  state: JudgeAnswerState;
  model?: string;
  onRetry?: () => void;
  onOpenSuiteSettings?: () => void;
}) {
  if (state.kind === "scored") {
    const { score, passed, threshold, gating } = state;
    const word = answerWord(passed, score, threshold);
    return (
      <>
        <span
          className={cn(
            "text-xs font-semibold",
            passed ? "text-success" : "text-muted-foreground",
          )}
          data-testid="judge-answer-word"
        >
          {word}
        </span>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {Math.round(score * 100)}%{model ? ` · ${model}` : null}
        </span>
        {/* The chip's tooltip says what the role decides. */}
        <RoleChip role={gating ? "required" : "advisory"} />
      </>
    );
  }
  if (state.kind === "judging") {
    return <span className="text-xs text-muted-foreground">Judging…</span>;
  }
  if (state.kind === "needsOrgModel" || state.kind === "jobCapReached") {
    const capped = state.kind === "jobCapReached";
    const message = state.gating
      ? requiredJudgeRecoveryMessage(capped, Boolean(onOpenSuiteSettings))
      : capped
        ? JUDGE_JOB_CAP_MESSAGE
        : "Grading needs an organization judge model. Choose one on the run results to grade this run.";
    return (
      <>
        <span className="text-xs text-muted-foreground">
          {capped ? (
            <>
              <span>Not graded</span>:{" "}
            </>
          ) : null}
          {message}
        </span>
        {state.gating && onOpenSuiteSettings ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[11px] text-muted-foreground"
            onClick={onOpenSuiteSettings}
          >
            Open suite settings
          </Button>
        ) : null}
      </>
    );
  }
  if (state.kind === "failed") {
    return (
      <>
        <span className="text-xs text-muted-foreground">
          {state.notGradedReason ? (
            <>
              <span>Not graded</span>: {state.notGradedReason}
            </>
          ) : (
            "The judge could not grade this iteration"
          )}
        </span>
        {onRetry ? <RetryButton onRetry={onRetry} /> : null}
      </>
    );
  }
  if (state.kind === "withheld") {
    return (
      <span className="text-xs text-muted-foreground">
        Hidden until you label this iteration
      </span>
    );
  }
  if (state.kind === "quickRun") {
    return (
      <span className="text-xs text-muted-foreground">
        Quick runs are not graded. Use Run test to grade this case.
      </span>
    );
  }
  if (state.kind === "suiteOff") {
    return (
      <>
        <span className="text-xs text-muted-foreground">
          Judge is off for this suite
        </span>
        {onOpenSuiteSettings ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[11px] text-muted-foreground"
            onClick={onOpenSuiteSettings}
          >
            Edit in suite settings
          </Button>
        ) : null}
      </>
    );
  }
  if (state.kind === "skipped") {
    return (
      <span className="text-xs text-muted-foreground">
        Skipped for this case
      </span>
    );
  }
  return (
    <span className="text-xs text-muted-foreground">
      Not run for this iteration
    </span>
  );
}

function RetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-6 px-1.5 text-[11px] text-muted-foreground"
      onClick={onRetry}
    >
      Retry
    </Button>
  );
}
