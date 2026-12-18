import { useContext, useState } from "react";
import {
  modelDisplayName,
  ModelDisplayNamesContext,
} from "@/lib/model-display-name";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Label } from "@mcpjam/design-system/label";
import { cn } from "@/lib/utils";
import { computeIterationResult } from "./pass-criteria";
import {
  costUnavailableReason,
  evalStatusLeftBorderClasses,
  formatCostOrDash,
  isRunnerReportedCost,
} from "./helpers";
import { IterationDetails } from "./iteration-details";
import {
  iterationReasoningEffort,
  runMetricsFromIterations,
} from "./run-metrics";
import { reasoningEffortLabel } from "@/components/effort/effort-control";
import type { ModelReasoningEffort } from "@mcpjam/sdk/browser";
import { summarizeTrialChain } from "@/components/evaluate/stage-trial-model";
import type { EvalCase, EvalIteration } from "./types";
import type { EvalRunDecisionChain } from "@mcpjam/sdk/contract";

interface TestCaseIterationsTableProps {
  initialIterationId?: string | null;
  testCase: EvalCase;
  iterations: EvalIteration[];
  onViewRun?: (runId: string) => void;
  serverNames?: string[];
  /** Override the "Iterations" header. Pass empty string to omit. */
  label?: string;
  emptyState?: string;
  /**
   * `failing-first` (default): triage order — failures float to the top.
   * `chronological`: newest first, regardless of result. Use this in
   * editor / live-iteration views where "what did I just run" is the
   * primary question.
   */
  sortMode?: "failing-first" | "chronological";
  /**
   * Where each trial's chain stopped, by iteration id.
   *
   * A LOOKUP the caller supplies, not a read this table performs: the chain is
   * scoped by RUN, and only the run-scoped host of this table knows which run
   * its rows belong to. The cross-run view passes nothing rather than issuing
   * one read per run to fill a column.
   *
   * Returning `undefined` means "not loaded", which is not "no chain" — an
   * unloaded row renders no chip rather than a false absence.
   */
  chainFor?: (iterationId: string) => EvalRunDecisionChain | undefined;
}

function formatTimeAgo(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatDuration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs ? `${minutes}m ${secs}s` : `${minutes}m`;
}

export function TestCaseIterationsTable({
  initialIterationId = null,
  testCase,
  iterations,
  onViewRun,
  serverNames = [],
  label = "Iterations",
  emptyState = "No iterations found for this test.",
  sortMode = "failing-first",
  chainFor,
}: TestCaseIterationsTableProps) {
  const [openIterationId, setOpenIterationId] = useState(initialIterationId);

  const availableModels = useContext(ModelDisplayNamesContext);
  const sortedIterations = (() => {
    if (sortMode === "chronological") {
      return [...iterations].sort(
        (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0),
      );
    }
    const failing = iterations.filter(
      (i) => computeIterationResult(i) === "failed",
    );
    const passing = iterations.filter(
      (i) => computeIterationResult(i) === "passed",
    );
    const other = iterations.filter((i) => {
      const r = computeIterationResult(i);
      return r !== "failed" && r !== "passed";
    });
    return [...failing, ...passing, ...other];
  })();
  // One entry per target (model × effort), from the same fold the run rollup
  // uses. Summarized only when the rows span more than one target.
  const targets =
    iterations.length > 0 ? runMetricsFromIterations(iterations).models : [];
  // The fold keys by bare model id; the display name needs the provider too,
  // or one id shared by two providers resolves to the wrong one.
  const targetModelName = (model: string) => {
    const provider = iterations.find(
      (row) => row.testCaseSnapshot?.model?.trim() === model,
    )?.testCaseSnapshot?.provider;
    return modelDisplayName(
      provider ? `${provider}/${model}` : model,
      availableModels,
    );
  };
  const effortSuffix = (effort: string | undefined) =>
    effort ? ` · ${reasoningEffortLabel(effort as ModelReasoningEffort)}` : "";

  return (
    <div className="space-y-2">
      {label ? (
        <Label className="text-xs font-medium text-muted-foreground">
          {label}
        </Label>
      ) : null}
      {targets.length > 1 ? (
        <div
          className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground"
          data-testid="iteration-target-summary"
        >
          {targets.map((target) => (
            <span
              key={`${target.model}::${target.reasoningEffort ?? "default"}`}
              data-testid="iteration-target"
            >
              <span className="font-mono text-foreground">
                {targetModelName(target.model)}
                {effortSuffix(target.reasoningEffort)}
              </span>
              {` ${target.passed}/${target.total} passed · ${formatCostOrDash(
                target.costUsd,
              )}`}
              {typeof target.reasoningTokens === "number"
                ? ` · ${target.reasoningTokens.toLocaleString()} reasoning`
                : ""}
            </span>
          ))}
        </div>
      ) : null}
      {iterations.length === 0 ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          {emptyState}
        </div>
      ) : (
        <div className="rounded-md border bg-card text-card-foreground divide-y overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-3 py-1.5 bg-muted/30 text-[10px] font-medium text-muted-foreground uppercase tracking-wide">
            <div className="flex min-w-0 flex-1 items-center gap-3 pl-2">
              <div className="w-3.5" />
              <span>Result</span>
            </div>
            <div className="flex items-center gap-4 shrink-0">
              <div className="min-w-[120px] text-left">Model</div>
              <div className="min-w-[50px] text-center">Calls</div>
              <div className="min-w-[60px] text-center">Tokens</div>
              <div className="min-w-[70px] text-center">Reasoning</div>
              <div className="min-w-[70px] text-right">Cost</div>
              <div className="min-w-[40px] text-right">Time</div>
              <div className="min-w-[80px] text-right">When</div>
              {onViewRun && <div className="min-w-[60px]">Run</div>}
            </div>
          </div>
          {sortedIterations.map((iteration) => {
            const snapshot = iteration.testCaseSnapshot;
            const startedAt = iteration.startedAt ?? iteration.createdAt;
            const completedAt = iteration.updatedAt ?? iteration.createdAt;
            const durationMs =
              startedAt && completedAt
                ? Math.max(completedAt - startedAt, 0)
                : null;
            const actualToolCalls = iteration.actualToolCalls || [];
            const computedResult = computeIterationResult(iteration);
            const isPending = iteration.result === "pending";
            const isLive =
              iteration.status === "pending" ||
              iteration.status === "running" ||
              computedResult === "pending";
            const isOpen = openIterationId === iteration._id;
            // The target is model × effort: two efforts of one model are two
            // targets, so the effort rides beside the model name.
            const modelLabel = snapshot
              ? `${modelDisplayName(
                  `${snapshot.provider}/${snapshot.model}`,
                  availableModels,
                )}${effortSuffix(iterationReasoningEffort(iteration))}`
              : "—";
            const reasoningTokens = iteration.usage?.reasoningTokens;

            return (
              <div
                key={iteration._id}
                className={cn(
                  "relative border-l-2",
                  evalStatusLeftBorderClasses(
                    isLive ? "running" : computedResult,
                  ),
                  isPending && "opacity-60",
                )}
              >
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={isOpen}
                  title={`Iteration ${computedResult}`}
                  onClick={() =>
                    setOpenIterationId(isOpen ? null : iteration._id)
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setOpenIterationId(isOpen ? null : iteration._id);
                    }
                  }}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 cursor-pointer hover:bg-muted/50"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3 pl-2">
                    <div className="text-muted-foreground shrink-0">
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </div>
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="text-xs font-medium truncate">
                        {snapshot?.title ?? "Iteration"}
                      </span>
                      {(() => {
                        // Where value stopped, in one line. Absent for a row
                        // whose chain has not loaded, and for one the chain
                        // says nothing about.
                        const chain = chainFor?.(iteration._id);
                        const summary = chain
                          ? summarizeTrialChain(chain)
                          : null;
                        return summary ? (
                          <span
                            className={cn(
                              "shrink-0 text-[10px]",
                              summary.toneClass,
                            )}
                            data-testid="iteration-chain-summary"
                          >
                            {summary.label}
                          </span>
                        ) : null;
                      })()}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 text-xs text-muted-foreground shrink-0">
                    <div
                      className="min-w-[120px] text-left truncate"
                      title={snapshot ? modelLabel : undefined}
                    >
                      <span className="font-mono text-xs">{modelLabel}</span>
                    </div>
                    <div className="min-w-[50px] text-center">
                      <span className="font-mono">
                        {isPending ? "—" : actualToolCalls.length}
                      </span>
                    </div>
                    <div className="min-w-[60px] text-center">
                      <span className="font-mono">
                        {isPending
                          ? "—"
                          : Number(iteration.tokensUsed || 0).toLocaleString()}
                      </span>
                    </div>
                    <div className="min-w-[70px] text-center">
                      <span className="font-mono">
                        {isPending || typeof reasoningTokens !== "number"
                          ? "—"
                          : reasoningTokens.toLocaleString()}
                      </span>
                    </div>
                    <div
                      className="font-mono min-w-[70px] text-right"
                      title={
                        isPending
                          ? undefined
                          : (costUnavailableReason(
                              iteration.usage?.costBasis,
                              iteration.usage?.estimatedCostUsd,
                            ) ?? undefined)
                      }
                    >
                      {isPending
                        ? "—"
                        : formatCostOrDash(iteration.usage?.estimatedCostUsd)}
                      {!isPending &&
                      isRunnerReportedCost(iteration.usage?.costBasis) ? (
                        <span className="ml-1 text-[10px] text-muted-foreground">
                          runner
                        </span>
                      ) : null}
                    </div>
                    <div className="font-mono min-w-[40px] text-right">
                      {isPending
                        ? "—"
                        : durationMs !== null
                          ? formatDuration(durationMs)
                          : "—"}
                    </div>
                    <div className="min-w-[80px] text-right text-xs text-muted-foreground">
                      {formatTimeAgo(iteration.createdAt)}
                    </div>
                    {onViewRun ? (
                      <div className="min-w-[60px]">
                        {iteration.suiteRunId && !isPending ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-5 text-[11px] px-2"
                            onClick={(e) => {
                              e.stopPropagation();
                              onViewRun(iteration.suiteRunId!);
                            }}
                          >
                            View run
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                    {isPending && (
                      <div className="w-3.5 flex items-center justify-center">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-warning" />
                      </div>
                    )}
                  </div>
                </div>
                {isOpen && (
                  <div className="border-t bg-muted/20 px-4 pb-4 pt-3 pl-8">
                    <IterationDetails
                      iteration={iteration}
                      testCase={testCase}
                      serverNames={serverNames}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
