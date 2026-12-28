import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Info, Gavel, Loader2, RotateCcw } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { Popover, PopoverContent, PopoverTrigger } from "@mcpjam/design-system/popover";
import { ErrorCard } from "@/components/ui/error-card";
import { formatScore, JudgeVerdictCard } from "@/components/shared/session-quality/judge-presentation";
import { sessionMetricSuccess, sessionMetricWarning } from "@/components/shared/session-metric-tones";
import type { SharedChatThread } from "@/hooks/useSharedChatThreads";
import { SWARM_QUERIES } from "@/lib/swarm-api";
import { cn } from "@/lib/utils";
import { useSwarmJudgeRequest } from "./use-swarm-judge";
import { swarmJudgeDisplayReason } from "./swarm-judge-display-reason";
import { isSwarmJudgeRetryable, SwarmJudgeFindings, swarmJudgeFailureMessage, useSwarmJudgeFindings } from "./swarm-judge-findings";

const goalRunQuery = makeFunctionReference<
  "query",
  { runId: string },
  { snapshot?: { goal?: string } } | null
>(SWARM_QUERIES.getJourneyRun);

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
  journeyRunId,
  automatic,
  compact = false,
}: {
  threadId: string;
  goalScore?: SharedChatThread["goalScore"];
  journeyRunId?: string;
  automatic?: boolean;
  compact?: boolean;
}) {
  // Use the same saved run goal the judge reads.
  const goal = useQuery(
    goalRunQuery,
    compact && journeyRunId ? { runId: journeyRunId } : "skip",
  )?.snapshot?.goal;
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
      ) : verdict && !compact ? (
        // Both fields validated — a malformed `passed` must not render as
        // "below threshold" (same guard as the list badge).
        <div className="flex items-start gap-1.5">
          <div className="min-w-0 flex-1">
            <JudgeVerdictCard
              source={goalScore?.generationId ? { sessionId: threadId, generationId: goalScore.generationId } : undefined}
              verdict={verdict}
            />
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
              {swarmJudgeFailureMessage(partial?.reasonCodes, goalScore.error)}
            </span>
            {!requestError && isSwarmJudgeRetryable(partial?.reasonCodes, goalScore.error) && (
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
    return <div className="max-h-[50%] shrink-0 overflow-y-auto space-y-1.5 px-4 pt-2">{details}</div>;
  }

  const value = judging ? "Grading" : verdict ? formatScore(verdict.score) : "Ungraded";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          className="h-auto min-w-0 flex-col items-start justify-start gap-0 self-start px-3 py-2.5 text-left font-normal whitespace-normal"
        >
          <span className="flex h-5 items-center gap-1 whitespace-nowrap text-muted-foreground">
            <span className="text-[9px] leading-none font-semibold uppercase tracking-wider">Goal score</span> <Info aria-hidden className="size-3 shrink-0" />
          </span>
          <span className="mt-1 text-[15px] leading-5! font-semibold tabular-nums tracking-tight">
            {value}
          </span>
          {verdict && (
            <Badge variant="outline" className={cn("mt-1 h-auto max-w-full whitespace-normal px-1.5 text-[10px]", verdict.passed ? `border-transparent bg-success/15 ${sessionMetricSuccess}` : `border-transparent bg-warning/15 ${sessionMetricWarning}`)}>
              {verdict.passed ? "Goal met" : "Goal not met"}
            </Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Goal score details" align="end" className="max-h-[60dvh] w-[min(28rem,calc(100vw-2rem))] space-y-3 overflow-auto bg-card p-3 text-card-foreground shadow-none">
        {goal && (
          <section>
            <h3 className="mb-1.5 text-sm font-semibold">Goal</h3>
            <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{goal}</p>
          </section>
        )}
        {verdict?.reason && verdict.reason !== goal && (
          <div className="whitespace-pre-wrap break-words text-sm">{verdict.reason}</div>
        )}
        {details}
        {verdict && !judging && (
          <div className="flex justify-end">
            <Button type="button" size="sm" onClick={() => void rerun()} disabled={requesting || manualRequestPending}>
              {requesting || manualRequestPending ? "Regrading…" : "Regrade"}
            </Button>
          </div>
        )}
        {!judging && !goalScore && !notGradeable && !requestError && automatic === true && (
          <p className="text-sm text-muted-foreground">This session has no judge result yet.</p>
        )}
      </PopoverContent>
    </Popover>
  );
}
