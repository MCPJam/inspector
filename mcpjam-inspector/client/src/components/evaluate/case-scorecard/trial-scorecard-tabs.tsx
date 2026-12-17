import { useState, type ReactNode } from "react";
import { OutcomeBanner } from "@mcpjam/design-system/outcome-banner";
import { OutcomeIcon } from "@mcpjam/design-system/outcome-icon";
import { IterationResultBadge } from "../run-result-pages/result-page-parts";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@mcpjam/design-system/tabs";
import { ROLE_LEGEND } from "@/components/evals/suite-scorer-table-model";
import { RoleChip } from "@/components/evals/scorer-role-control";
import { cn } from "@/lib/utils";
import {
  isJudgeOutput,
  resultGlyph,
  TrialScorecardRow,
} from "./trial-scorecard-row";
import { ProvenanceChip } from "./provenance-chip";
import {
  summarizeTrialScorecard,
  type JoinedScorecardRow,
  type TrialRowResult,
} from "./trial-results";

type EvaluatorEntry = { key: string; row: JoinedScorecardRow };
type ScorecardView = "evaluators" | "chain";

export function TrialScorecardTabs({
  iterationId,
  entries,
  verdict,
  librarySummary,
  chainContent,
  stageCount,
  scoresSection,
  judgeHidden,
  judgeSlot,
  syncedStepId,
  onSyncStep,
}: {
  iterationId: string | null;
  entries: readonly EvaluatorEntry[];
  verdict: { result: string; label: string };
  librarySummary: ReactNode;
  chainContent: ReactNode;
  stageCount: number;
  scoresSection?: ReactNode | null;
  judgeHidden: boolean;
  judgeSlot?: ReactNode;
  syncedStepId?: string | null;
  onSyncStep?: (stepId: string | null) => void;
}) {
  const [view, setView] = useState<ScorecardView>("evaluators");
  const [selection, setSelection] = useState<{
    iterationId: string | null;
    key: string;
  } | null>(null);
  const evaluatorEntries = entries.filter(
    ({ row }) => row.provenance !== "builtin",
  );
  const selectedKey =
    selection?.iterationId === iterationId ? selection.key : undefined;
  const selected =
    evaluatorEntries.find((entry) => entry.key === selectedKey) ??
    (judgeHidden && judgeSlot
      ? evaluatorEntries.find(({ row }) => row.key === "judge:goalCompletion")
      : undefined) ??
    evaluatorEntries[0] ??
    null;
  const visibleRows = evaluatorEntries
    .filter(({ row }) => !judgeHidden || !isJudgeOutput(row))
    .map(({ row }) => row);
  const resultSummary = summarizeTrialScorecard([{ rows: visibleRows }]);
  const requiredRows = visibleRows.filter((row) => row.role === "required");
  const countRequired = (state: TrialRowResult["state"]) =>
    requiredRows.filter((row) => row.result.state === state).length;
  const additionalCounts = [
    { count: resultSummary.errors, label: "evaluator errors" },
    { count: resultSummary.pending, label: "evaluator results pending" },
    { count: countRequired("notMeasured"), label: "not measured (Must pass)" },
    { count: countRequired("notApplicable"), label: "not applicable (Must pass)" },
    { count: countRequired("uncertain"), label: "uncertain (Must pass)" },
    { count: countRequired("skipped"), label: "skipped (Must pass)" },
    ...(resultSummary.advisory > 0
      ? [{ count: resultSummary.advisory, label: "missed (Report only)" }]
      : []),
  ].filter(({ count }) => count > 0);
  const hiddenRequired =
    judgeHidden &&
    evaluatorEntries.some(
      ({ row }) => row.role === "required" && isJudgeOutput(row),
    );
  const requiredCountLabel =
    resultSummary.required.counted > 0
      ? `${resultSummary.required.passed} / ${resultSummary.required.counted} ${hiddenRequired ? "visible " : ""}passed · ${ROLE_LEGEND.required.label}`
      : hiddenRequired
        ? "Must pass results are hidden during blind review"
        : "No measured Must pass results";
  const verdictPassed = verdict.result === "passed";
  const verdictFailed = ["failed", "timed_out", "setup_failed"].includes(
    verdict.result,
  );
  const failedCheck = verdict.result === "failed"
    ? requiredRows.find((row) => row.result.state === "failed")
    : undefined;
  const countLabel =
    view === "evaluators"
      ? `${evaluatorEntries.length} evaluator ${evaluatorEntries.length === 1 ? "result" : "results"}`
      : `${stageCount} ${stageCount === 1 ? "stage" : "stages"}`;

  return (
    <Tabs
      value={view}
      onValueChange={(value) => setView(value as ScorecardView)}
      className="@container gap-4"
    >
      <div className="flex min-w-0 flex-col gap-1.5 border-b border-border @min-[32rem]:flex-row @min-[32rem]:items-center @min-[32rem]:justify-between">
        <TabsList
          aria-label="Scorecard views"
          className="h-auto w-fit min-w-0 max-w-full justify-start gap-1 overflow-x-auto rounded-none bg-transparent p-0"
        >
          <TabsTrigger
            value="evaluators"
            className="h-auto flex-none rounded-none border-b-2 border-transparent px-2.5 py-2 text-sm text-muted-foreground shadow-none data-[state=active]:border-b-primary data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-x-transparent dark:data-[state=active]:border-t-transparent dark:data-[state=active]:border-b-primary dark:data-[state=active]:bg-transparent"
          >
            Evaluator results
          </TabsTrigger>
          <TabsTrigger
            value="chain"
            className="h-auto flex-none rounded-none border-b-2 border-transparent px-2.5 py-2 text-sm text-muted-foreground shadow-none data-[state=active]:border-b-primary data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-x-transparent dark:data-[state=active]:border-t-transparent dark:data-[state=active]:border-b-primary dark:data-[state=active]:bg-transparent"
          >
            User-value chain
          </TabsTrigger>
        </TabsList>
        <span
          className="shrink-0 self-end pb-1 text-xs text-muted-foreground @min-[32rem]:self-auto @min-[32rem]:pb-2"
          data-testid="scorecard-view-count"
          aria-live="polite"
        >
          {countLabel}
        </span>
      </div>
      <TabsContent value="evaluators" className="space-y-4">
        {!judgeHidden && (
          <OutcomeBanner
            tone={verdictPassed ? "passed" : verdictFailed ? "failed" : "neutral"}
            data-testid="iteration-verdict-band"
            data-verdict={verdict.result}
            heading={failedCheck ? `${failedCheck.label} failed` : (
              <>
                Iteration verdict
                <IterationResultBadge
                  result={verdict.result}
                  label={verdict.label}
                  className={verdictPassed || verdictFailed ? "bg-transparent" : undefined}
                  data-testid="iteration-verdict-label"
                />
              </>
            )}
            description={failedCheck && "reason" in failedCheck.result ? failedCheck.result.reason : undefined}
            summary={
              <div className="min-w-0 @min-[32rem]:text-right">
                <p
                  className="text-sm font-medium text-foreground"
                  data-testid="required-evaluator-count"
                >
                  {requiredCountLabel}
                </p>
                {additionalCounts.length > 0 ? (
                  <p className="mt-1 text-xs text-foreground">
                    {additionalCounts
                      .map(({ count, label }) => `${count} ${label}`)
                      .join(" · ")}
                  </p>
                ) : null}
              </div>
            }
          />
        )}
        <section
          className={cn(
            "flex flex-col gap-3 rounded-lg border border-border @min-[42rem]:grid @min-[42rem]:grid-cols-[minmax(13rem,0.8fr)_minmax(0,1.2fr)] @min-[42rem]:gap-0",
          )}
          data-testid="evaluator-inspector-panel"
        >
          <section
            aria-label="Evaluator results"
            className="min-w-0 border-b border-border/70 p-3 @min-[42rem]:border-b-0 @min-[42rem]:border-r"
          >
            <h3 className="mb-2 text-sm font-semibold text-foreground">
              Evaluator results
            </h3>
            {evaluatorEntries.length > 0 ? (
              <ul className="min-w-0 space-y-1" data-testid="evaluator-result-list">
                {evaluatorEntries.map(({ key, row }) => {
                  const hidden = judgeHidden && isJudgeOutput(row);
                  const glyph = resultGlyph(
                    hidden ? { state: "notMeasured" } : row.result,
                    row.role,
                  );
                  const status = hidden ? "Hidden" : glyph.label;
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        className={cn(
                          "flex w-full min-w-0 items-center gap-2 rounded-md border px-3 py-2.5 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          selected?.key === key
                            ? "border-primary/60 bg-muted/50"
                            : "border-transparent hover:bg-muted/40",
                        )}
                        data-testid="evaluator-result-option"
                        data-result-key={key}
                        data-result-state={hidden ? "notMeasured" : row.result.state}
                        data-role={row.role}
                        data-provenance={row.provenance}
                        aria-pressed={selected?.key === key}
                        title={status}
                        onClick={() => setSelection({ iterationId, key })}
                      >
                        {glyph.badgeTone ? (
                          <OutcomeIcon tone={glyph.badgeTone} />
                        ) : (
                          <glyph.Icon
                            className={cn("size-4 shrink-0", glyph.cls)}
                            aria-hidden
                          />
                        )}
                        <span className="min-w-0 flex-1 truncate text-foreground">
                          {row.label}
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            {ROLE_LEGEND[row.role].label}
                          </span>
                        </span>
                        <ProvenanceChip provenance={row.provenance} />
                        <span className="sr-only">{status}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="rounded-md border border-border/50 px-3 py-2 text-sm text-muted-foreground">
                No evaluator results are available for this iteration.
              </p>
            )}
          </section>
          <section
            aria-label="Selected evaluator detail"
            className="min-w-0"
            data-testid="evaluator-result-inspector"
          >
            {selected ? (
              <>
                <div
                  className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-4 py-3"
                  data-testid="selected-evaluator-metadata"
                >
                  <RoleChip role={selected.row.role} />
                  <ProvenanceChip provenance={selected.row.provenance} />
                </div>
                <ul className="px-4 py-3">
                  <TrialScorecardRow
                    key={selected.key}
                    layout="report"
                    row={selected.row}
                    body={
                      selected.row.provenance === "judge"
                        ? judgeSlot
                        : undefined
                    }
                    hideJudgeResult={judgeHidden}
                    syncedStepId={syncedStepId}
                    onSyncStep={onSyncStep}
                  />
                </ul>
              </>
            ) : (
              <p className="p-4 text-sm text-muted-foreground">
                Select an evaluator result to inspect its evidence.
              </p>
            )}
          </section>
        </section>
        {librarySummary}
        {scoresSection ? (
          <details
            className="rounded-md border border-border/50"
            data-testid="iteration-score-rows"
          >
            <summary className="cursor-pointer px-2.5 py-1.5 text-xs text-muted-foreground">
              Score rows
            </summary>
            <div className="border-t border-border/50">{scoresSection}</div>
          </details>
        ) : null}
      </TabsContent>
      <TabsContent value="chain" className="space-y-4">
        {chainContent}
      </TabsContent>
    </Tabs>
  );
}
