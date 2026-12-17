/**
 * Expected outcome: the goal sentence the judge grades, the hint saying what
 * the judge will read, the judge row with its per-case skip switch, and
 * whether a tool error fails the case.
 */
import { Scale } from "lucide-react";
import type { Predicate } from "@/shared/eval-matching";
import { Button } from "@mcpjam/design-system/button";
import { Label } from "@mcpjam/design-system/label";
import { Switch } from "@mcpjam/design-system/switch";
import { Textarea } from "@mcpjam/design-system/textarea";
import {
  RUBRIC_SOURCE_HINT,
  withCaseJudgeSkipped,
  type CaseScorecard,
} from "../case-scorecard/case-scorecard-model";
import {
  failsOnToolError,
  ownsToolCheck,
  withToolCheck,
  withFailOnToolError,
} from "@/shared/tool-error-policy";
import { ToolErrorSwitch } from "../tool-error-switch";
import { StepSection } from "./case-step-parts";
import type { CaseStepsDraft, DraftEdit } from "./case-step-edits";

export function CaseOutcome({
  outcomePolicy,
  suiteChecks,
  ordinal,
  draft,
  card,
  readOnly,
  caseOverrides = true,
  onEdit,
  onOpenSuiteSettings,
  suiteSettingsDisabled,
}: {
  ordinal: number;
  outcomePolicy?: boolean;
  suiteChecks?: Predicate[];
  draft: CaseStepsDraft;
  card: CaseScorecard;
  readOnly: boolean;
  /** False hides the judge opt-out and the tool error switch. */
  caseOverrides?: boolean;
  onEdit: (edit: DraftEdit) => void;
  onOpenSuiteSettings: () => void;
  suiteSettingsDisabled?: boolean;
}) {
  const facts = card.judge.judge;
  const judgeOff = facts?.suiteMode === "off";
  const judgeReportsOnly =
    facts?.suiteMode !== "manual" && card.judge.role === "advisory";
  return (
    <StepSection
      marker={ordinal}
      id="case-steps-outcome"
      anchor="outcome"
      title="Expected outcome"
    >
      <div className="space-y-2">
        <Textarea
          aria-label="Expected outcome"
          aria-describedby="case-steps-judge-summary"
          value={draft.expectedOutput}
          rows={2}
          readOnly={readOnly}
          placeholder="Describe the outcome you expect…"
          onChange={(event) => {
            const expectedOutput = event.target.value;
            onEdit((current) => ({ ...current, expectedOutput }));
          }}
          className="min-h-[64px] resize-y rounded-lg border-input bg-card px-3.5 py-3 leading-relaxed text-card-foreground"
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
        <div className="flex min-w-0 flex-1 basis-64 items-start gap-2">
          <Scale
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="text-sm font-medium text-card-foreground">
                Judge
              </span>
              {judgeOff || facts?.skippedForCase ? null : (
                <span className="text-xs text-muted-foreground">
                  {facts?.suiteMode === "manual"
                    ? "On request"
                    : judgeReportsOnly
                      ? "Report only"
                      : "Must pass"}
                </span>
              )}
            </div>
            <p id="case-steps-judge-summary" className="text-xs text-muted-foreground">
              {judgeOff
                ? "Judge is off for this suite."
                : facts?.skippedForCase
                  ? "Judge is skipped for this case."
                  : judgeReportsOnly
                    ? "See how well the response met the goal, separately from the case verdict."
                    : facts && RUBRIC_SOURCE_HINT[facts.rubricSource]}
            </p>
          </div>
        </div>
        {judgeOff || !caseOverrides ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={suiteSettingsDisabled}
            onClick={onOpenSuiteSettings}
          >
            Edit in suite settings
          </Button>
        ) : (
          <div className="flex items-center gap-2">
            <Switch
              id="case-steps-judge-skip"
              checked={facts?.skippedForCase ?? false}
              disabled={readOnly}
              aria-label="Skip the judge for this case"
              onCheckedChange={(skipped) =>
                onEdit((current) => ({
                  ...current,
                  judgeConfigOverride: withCaseJudgeSkipped(
                    current.judgeConfigOverride,
                    skipped,
                  ),
                }))
              }
            />
            <Label
              htmlFor="case-steps-judge-skip"
              className="text-xs font-normal text-card-foreground"
            >
              Skip for this case
            </Label>
          </div>
        )}
      </div>
      {readOnly || !caseOverrides ? null : (
        <div className="mt-2">
          <ToolErrorSwitch
            outcomePolicy={outcomePolicy}
            suiteChecks={suiteChecks}
            checked={
              outcomePolicy
                ? ownsToolCheck(draft.predicates)
                : failsOnToolError(draft.advancedConfig)
            }
            onCheckedChange={(failOnToolError) =>
              onEdit((current) =>
                outcomePolicy
                  ? {
                      ...current,
                      predicates:
                        withToolCheck(current.predicates, failOnToolError) ??
                        undefined,
                    }
                  : {
                      ...current,
                      advancedConfig: withFailOnToolError(
                        current.advancedConfig,
                        failOnToolError,
                      ),
                    },
              )
            }
          />
        </div>
      )}
    </StepSection>
  );
}
