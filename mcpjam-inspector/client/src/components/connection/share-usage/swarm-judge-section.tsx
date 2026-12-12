import { ChevronDown, Gavel, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Popover, PopoverContent, PopoverTrigger } from "@mcpjam/design-system/popover";
import { ErrorCard } from "@/components/ui/error-card";
import { formatScore, JudgeVerdictCard } from "@/components/shared/session-quality/judge-presentation";
import { sessionMetricSuccess, sessionMetricWarning } from "@/components/shared/session-metric-tones";
import type { SharedChatThread } from "@/hooks/useSharedChatThreads";
import { cn } from "@/lib/utils";
import { useSwarmJudgeRequest } from "./use-swarm-judge";
import { swarmJudgeDisplayReason } from "./swarm-judge-display-reason";
import { SwarmJudgeFindings, swarmJudgeFailureMessage, useSwarmJudgeFindings } from "./swarm-judge-findings";

/**
 * Goal-completion judge section for SWARM sessions — auto-runs on open when
 * the saved run policy allows it and no verdict exists yet. States:
 * pending/running → judging placeholder;
 * completed → shared JudgeVerdictCard + Re-judge; failed → "Ungraded"
 * + Retry. A session that is not gradeable is a skip, not a failure: no toast,
 * no stuck spinner. Automatic grading uses the
 * non-forcing action; explicit Grade/Re-grade uses `requestSwarmSessionJudge`.
 * The reactive thread subscription refreshes the score.
 */
export function SwarmJudgeSection({
  threadId,
  goalScore,
  automatic,
  compact = false,
}: {
  threadId: string;
  goalScore?: SharedChatThread["goalScore"];
  automatic?: boolean;
  compact?: boolean;
}) {
  const {
    requesting,
    manualRequestPending,
    notGradeable,
    requestError,
    rerun,
    retry,
  } =
    useSwarmJudgeRequest({ threadId, goalScore, automatic });

  const partial = useSwarmJudgeFindings(
    threadId,
    goalScore?.status === "failed" ? goalScore.generationId : undefined,
  );
  const judging = goalScore?.status === "running" || (requesting && !goalScore);
  const notGradeableNotice = (
    <div
      role="status"
      className="flex items-center gap-2 rounded-lg border border-border/50 bg-muted/15 px-3 py-2 text-xs text-muted-foreground"
    >
      <Gavel className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">This session isn’t ready for grading.</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="ml-auto shrink-0 rounded-xl"
        onClick={() => void retry()}
      >
        <RotateCcw className="mr-1.5 size-3.5" />
        Retry
      </Button>
    </div>
  );

  const verdict =
    goalScore?.status === "completed" &&
    typeof goalScore.score === "number" &&
    Number.isFinite(goalScore.score) &&
    typeof goalScore.passed === "boolean"
      ? {
          score: goalScore.score,
          passed: goalScore.passed,
          reason: swarmJudgeDisplayReason(goalScore.reason),
        }
      : null;
  const details = (
    <>
      {judging ? (
        <div className="flex items-center gap-2 rounded-lg border border-border/50 bg-muted/15 px-3 py-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          Judging against the journey goal…
        </div>
      ) : !goalScore && notGradeable ? (
        notGradeableNotice
      ) : !goalScore && requestError ? (
        <ErrorCard error={requestError} onRetry={() => void retry()} />
      ) : !goalScore && automatic !== true ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="rounded-xl"
          onClick={() => void rerun()}
        >
          <Gavel className="mr-1.5 size-3.5" />
          Grade
        </Button>
      ) : verdict ? (
        // Both fields validated — a malformed `passed` must not render as
        // "below threshold" (same guard as the list badge).
        <div className="flex items-start gap-1.5">
          <div className="min-w-0 flex-1">
            <JudgeVerdictCard verdict={verdict} />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0 rounded-xl"
            onClick={() => void rerun()}
            disabled={requesting || manualRequestPending}
            title="Re-run the judge on this session"
          >
            <RotateCcw className="size-3.5" />
          </Button>
        </div>
      ) : goalScore?.status === "failed" ? (
        <div className="space-y-1 rounded-lg border border-border/50 bg-muted/15 px-3 py-2">
          <div className="flex items-center gap-2 text-xs">
            <Gavel
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span className="font-medium">Ungraded</span>
            <span className="min-w-0 flex-1 text-muted-foreground">
              {swarmJudgeFailureMessage(partial?.reasonCodes)}
            </span>
            {!requestError && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void rerun()}
                disabled={manualRequestPending}
              >
                <RotateCcw className="mr-1.5 size-3.5" />
                Retry
              </Button>
            )}
          </div>
          {partial && partial.findings.length > 0 && (
            <SwarmJudgeFindings
              findings={partial.findings}
              key={goalScore.generationId}
            />
          )}
        </div>
      ) : null}
      {goalScore && requestError ? (
        <ErrorCard error={requestError} onRetry={() => void retry()} />
      ) : null}
      {goalScore && notGradeable ? notGradeableNotice : null}
    </>
  );

  if (!compact) {
    return <div className="shrink-0 space-y-1.5 px-4 pt-2">{details}</div>;
  }

  const value = judging ? "Grading" : verdict ? formatScore(verdict.score) : "Ungraded";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          className="h-auto min-w-0 flex-col items-start justify-start gap-0 p-0 text-left font-normal whitespace-normal group-data-[expanded=true]/metrics:px-3 group-data-[expanded=true]/metrics:py-2.5"
        >
          <span className="text-[10px] font-medium text-muted-foreground group-data-[expanded=true]/metrics:text-[9px] group-data-[expanded=true]/metrics:font-semibold group-data-[expanded=true]/metrics:tracking-wider group-data-[expanded=true]/metrics:uppercase">
            Goal score
          </span>
          <span className={cn(
            "flex items-center gap-1 text-xs font-semibold tabular-nums tracking-tight group-data-[expanded=true]/metrics:mt-1 group-data-[expanded=true]/metrics:text-[15px] group-data-[expanded=true]/metrics:leading-none",
            verdict && (verdict.passed ? sessionMetricSuccess : sessionMetricWarning),
          )}>
            {value}
            <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          </span>
          {verdict && (
            <span className="sr-only text-[10.5px] text-muted-foreground group-data-[expanded=true]/metrics:not-sr-only group-data-[expanded=true]/metrics:mt-1">
              {verdict.passed ? "Goal met" : "Goal not met"}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[60dvh] w-[min(28rem,calc(100vw-2rem))] space-y-1.5 overflow-auto bg-card p-3 text-card-foreground shadow-none">
        {details}
        {!judging && !goalScore && !notGradeable && !requestError && automatic === true && (
          <p className="text-sm text-muted-foreground">This session has no judge result yet.</p>
        )}
      </PopoverContent>
    </Popover>
  );
}
