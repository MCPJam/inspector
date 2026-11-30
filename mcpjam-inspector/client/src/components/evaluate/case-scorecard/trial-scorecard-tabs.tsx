import { useState, type ReactNode } from "react";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@mcpjam/design-system/tabs";
import { RoleChip } from "@/components/evals/scorer-role-control";
import {
  isJudgeOutput,
  resultGlyph,
  TrialScorecardRow,
} from "./trial-scorecard-row";
import type { JoinedScorecardRow } from "./trial-results";

type EvaluatorEntry = { key: string; row: JoinedScorecardRow };

export function TrialScorecardTabs({
  iterationId,
  entries,
  summary,
  chainContent,
  scoresSection,
  judgeHidden,
  judgeSlot,
  syncedStepId,
  onSyncStep,
}: {
  iterationId: string | null;
  entries: readonly EvaluatorEntry[];
  summary: ReactNode;
  chainContent: ReactNode;
  scoresSection?: ReactNode | null;
  judgeHidden: boolean;
  judgeSlot?: ReactNode;
  syncedStepId?: string | null;
  onSyncStep?: (stepId: string | null) => void;
}) {
  const [selection, setSelection] = useState<{
    iterationId: string | null;
    key: string;
  } | null>(null);
  const selectedKey =
    selection?.iterationId === iterationId ? selection.key : undefined;
  const selected =
    entries.find((entry) => entry.key === selectedKey) ?? entries[0] ?? null;

  return (
    <Tabs defaultValue="evaluators" className="gap-4">
      <TabsList aria-label="Scorecard views">
        <TabsTrigger value="evaluators">Evaluator results</TabsTrigger>
        <TabsTrigger value="chain">User-value chain</TabsTrigger>
      </TabsList>
      <TabsContent value="evaluators" className="space-y-4">
        {summary}
        {entries.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-[minmax(13rem,0.8fr)_minmax(0,1.2fr)]">
            <ul className="min-w-0 space-y-1" data-testid="evaluator-result-list">
              {entries.map(({ key, row }) => {
                const hidden = judgeHidden && isJudgeOutput(row);
                const glyph = resultGlyph(
                  hidden ? { state: "notMeasured" } : row.result,
                  row.role,
                );
                const Icon = glyph.Icon;
                return (
                  <li key={key}>
                    <button
                      type="button"
                      className={`flex w-full min-w-0 items-center gap-2 rounded-md border px-3 py-2.5 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring ${
                        selected?.key === key
                          ? "border-border bg-muted/50"
                          : "border-transparent hover:bg-muted/40"
                      }`}
                      data-testid="evaluator-result-option"
                      data-result-key={key}
                      aria-pressed={selected?.key === key}
                      onClick={() => setSelection({ iterationId, key })}
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 ${glyph.cls}`}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate text-foreground">
                        {row.label}
                      </span>
                      {row.provenance !== "builtin" ? (
                        <RoleChip role={row.role} />
                      ) : null}
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {hidden ? "Hidden" : glyph.label}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <section
              aria-label="Selected evaluator result"
              className="min-w-0"
              data-testid="evaluator-result-inspector"
            >
              <ul>
                {selected ? (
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
                ) : null}
              </ul>
            </section>
          </div>
        ) : (
          <p className="rounded-md border border-border/50 px-3 py-2 text-sm text-muted-foreground">
            No evaluator results are available for this iteration.
          </p>
        )}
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
