/**
 * Evaluators as one checklist, stage by stage, in user-value-chain order.
 *
 * Configuration only. There is no Last run or Trend — those are a later
 * slice that needs run data this page does not have.
 *
 * ONE LIST, TWO PAGES. The suite settings page and a case's assertions page
 * render this same component. Each stage is a heading over rows of
 * "box · name · one line of detail"; a row's title opens its editor
 * (role, and the assertion's own fields) in place, so the resting page reads
 * like a checklist rather than a grid. The `scope` prop says which list a
 * click writes to:
 *
 *   - `suite`: every rule is the suite's. Off removes it; a preset row
 *     switched on appends the standard check's preset.
 *   - `case`: the suite's rules are listed first as inherited — read-only,
 *     and switchable off only as a whole standard-check family, which is
 *     the one suppression the backend stores. The case's own rules follow
 *     and edit like the suite's. A preset row switched on authors a case
 *     rule, moving an inheriting case to `extend`.
 *
 * Every stage also lists the standard checks nothing authors yet, off, with
 * the preset's criterion and role — so "what could I turn on here" is read
 * in the same place as "what is on".
 */

import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { type UserValueStage } from "@mcpjam/sdk/contract";
import type { Predicate } from "@mcpjam/sdk/predicates";
import type { EvalMatchOptions } from "@/shared/eval-matching";
import { MATCH_OPTIONS_DEFAULTS } from "@/shared/eval-matching";
import { STAGE_CHIP_TONE_CLASS } from "@/components/evaluate/stage-chain-model";
import { cn } from "@/lib/utils";
import { Button } from "@mcpjam/design-system/button";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { Input } from "@mcpjam/design-system/input";
import type { ModelDefinition } from "@/shared/types";
import {
  hasRubricChecksCapability,
  type SuiteCapabilities,
} from "@/hooks/use-suite-capabilities";
import { DEFAULT_JUDGE_THRESHOLD } from "@/components/shared/session-quality/judge-config";
import { ValidatorsSection } from "./validators-section";
import { CheckRow, blankPredicate } from "./checks-section";
import { SuiteScorerLibraryMenu } from "./suite-scorer-library-menu";
import { SuiteEvaluatorLibrary } from "./evaluator-library/suite-evaluator-library";
import { useEvaluatorLibraryEnabled } from "./evaluator-library/evaluator-library-flag";
import { EvaluatorStageRows } from "./evaluator-library/evaluator-stage-rows";
import { CustomJudgesSection } from "./evaluator-library/custom-judges-section";
import { CodeEvaluatorsSection } from "./evaluator-library/code-evaluators-section";
import {
  goalCompletionRequiredRoleRefusal,
  goalCompletionSavedRequiredNotice,
  type SuiteCodeEvaluators,
  type SuiteGradingMode,
} from "./evaluator-library/suite-code-evaluators";
import { DecisionQuestionsSection } from "./evaluator-library/decision-questions-section";
import { customJudgeLimits } from "./evaluator-library/custom-judges-model";
import {
  libraryModelRows,
  librarySuiteEdits,
} from "./evaluator-library/library-suite-edits";
import { RubricChecksJudgeCard } from "./rubric-checks-judge-card";
import type { GroundednessRunEvidence } from "./suite-judge-card";
import { JudgeModelControl } from "./judges-section";
import {
  authorablePredicateKinds,
  buildScorerTable,
  withGoalCompletionRole,
  withPredicateRole,
  type ScorerTableRow,
  type ScorerUiRole,
} from "./suite-scorer-table-model";
import { RoleChip, RoleSegmentGroup } from "./scorer-role-control";
import { ScorerRowBadge } from "./scorer-row-badge";
import { groupGradersByStage, judgeMode } from "./suite-grading-model";
import { rolesForPredicateKind } from "@/shared/predicate-kinds";
import type { EvalJudgeConfig, EvalJudgeRubric } from "./types";
import { withRubricChecks } from "./rubric-checks-model";
import {
  addCaseRule,
  listEffectiveRules,
  removeCaseRule,
  setSuiteFamilySuppressed,
  standardCheckOfKind,
  toggleCaseStandardCheck,
  toggleSuiteStandardCheck,
  updateCaseRule,
  type EffectiveRule,
  type StandardCheckDraft,
} from "./standard-checks-model";

export type ScorerTableScope =
  | {
      kind: "suite";
      predicates: Predicate[];
      onPredicatesChange: (
        next: Predicate[] | ((previous: Predicate[]) => Predicate[]),
      ) => void;
    }
  | {
      kind: "case";
      suitePredicates: Predicate[];
      draft: StandardCheckDraft;
      onDraftChange: (next: StandardCheckDraft) => void;
      judgeSkipped: boolean;
      onJudgeSkippedChange: (skipped: boolean) => void;
    };

/** The one sentence a disabled On box gives when the deployment is behind. */
export const BACKEND_SUPPORT_HINT =
  "Requires backend support before this assertion can be changed.";

export function SuiteScorerTable({
  scope,
  matchOptions,
  onMatchOptionsChange,
  judgeConfig,
  onJudgeConfigChange,
  availableModels = [],
  requireOrgKeys = false,
  orgDefaultReady = false,
  onManageOrgProviders,
  onAddProvider,
  scenarioMigrationNotice,
  stageFacts,
  capabilities,
  passOrFailHint,
  judgeRubric,
  headerContent,
  headerDescription,
  headerActions,
  codeEvaluators,
  gradingMode,
}: {
  scope: ScorerTableScope;
  matchOptions?: EvalMatchOptions;
  /** Suite scope only: the match editor is the suite's. */
  onMatchOptionsChange?: (next: EvalMatchOptions | undefined) => void;
  judgeConfig: EvalJudgeConfig | undefined;
  /** Suite scope only: a case reads the judge's config and may only skip it. */
  onJudgeConfigChange?: (next: EvalJudgeConfig | undefined) => void;
  availableModels?: ModelDefinition[];
  /** The organization requires its own provider keys for AI features. */
  requireOrgKeys?: boolean;
  orgDefaultReady?: boolean;
  /**
   * Opens the organization's AI providers, for a viewer who may manage them
   * while the organization requires its own keys (see `useAvailableModels`).
   */
  onManageOrgProviders?: () => void;
  /**
   * The same from a model search with no match, under any key policy, or
   * `null` when the organization offers this viewer none.
   */
  onAddProvider: (() => void) | null;
  scenarioMigrationNotice?: React.ReactNode;
  rubricEditor?: React.ReactNode;
  stageFacts?: Partial<Record<UserValueStage, React.ReactNode>>;
  capabilities?: SuiteCapabilities | null;
  passOrFailHint: string;
  judgeHint: string;
  groundednessEvidence?: GroundednessRunEvidence;
  /** The suite's rubric, whose criteria the rubric-checks card lists. */
  judgeRubric?: EvalJudgeRubric;
  headerContent?: React.ReactNode;
  headerDescription?: React.ReactNode;
  headerActions?: React.ReactNode;
  /** Suite scope: the suite settings draft's code evaluators. */
  codeEvaluators?: SuiteCodeEvaluators;
  /** Suite scope: effective grading engine mode (falls back to `codeEvaluators.gradingMode`, then `"off"`). */
  gradingMode?: SuiteGradingMode;
}) {
  const effectiveGradingMode: SuiteGradingMode =
    gradingMode ?? codeEvaluators?.gradingMode ?? "off";
  const suitePredicates =
    scope.kind === "suite" ? scope.predicates : scope.suitePredicates;
  const draft = scope.kind === "case" ? scope.draft : undefined;
  const rules = useMemo(
    () => listEffectiveRules(suitePredicates, draft),
    [suitePredicates, draft],
  );
  const predicates = useMemo(
    () => rules.map((rule) => rule.predicate),
    [rules],
  );
  const activePredicates = useMemo(
    () =>
      rules.filter((rule) => !rule.suppressed).map((rule) => rule.predicate),
    [rules],
  );
  // Only a deployment that grades rubric checks stores the slot, so the row
  // and its card appear only when the capability says so.
  const rubricChecks = hasRubricChecksCapability(capabilities);
  const evaluatorLibraryEnabled = useEvaluatorLibraryEnabled();
  // The deployment's effective goal-judge policy. A suite that stores no
  // `enabled` inherits it, and rubric checks ride that judge's job, so every
  // "is the goal judge off" question on this page has to read it too.
  const goalPolicy = capabilities?.judges?.goalCompletion.policy;
  const model = useMemo(
    () =>
      groupGradersByStage({
        matchOptions,
        predicates,
        judgeConfig,
        rubricChecks,
      }),
    [matchOptions, predicates, judgeConfig, rubricChecks],
  );
  const activeModel = useMemo(
    () =>
      groupGradersByStage({
        matchOptions,
        predicates: activePredicates,
        judgeConfig,
        rubricChecks,
      }),
    [matchOptions, activePredicates, judgeConfig, rubricChecks],
  );
  const judgeEnabled = scope.kind === "case" ? !scope.judgeSkipped : undefined;
  const table = useMemo(
    () =>
      buildScorerTable({
        model,
        activeModel,
        predicates,
        rules,
        judgeConfig,
        judgeEnabled,
        judgeCapabilities: capabilities?.judge,
        judgePolicy: goalPolicy,
      }),
    [
      model,
      activeModel,
      predicates,
      rules,
      judgeConfig,
      judgeEnabled,
      capabilities?.judge,
      goalPolicy,
    ],
  );
  const [editMode, setEditMode] = useState(false);
  const [matchEditorOpen, setMatchEditorOpen] = useState(false);
  const checkPolicy = capabilities?.scorers?.checkPolicy === true;
  const authorableKinds = authorablePredicateKinds(
    capabilities?.scorers?.predicateKinds,
  );

  /** A rule this page may edit in place: its own list, not an inherited one. */
  const editable = (rule: EffectiveRule | undefined) =>
    rule !== undefined && !rule.suppressed && rule.source === scope.kind;

  const updatePredicate = (index: number, next: Predicate) => {
    const rule = rules[index];
    if (!editable(rule)) return;
    if (scope.kind === "suite") {
      scope.onPredicatesChange((previous) => {
        const copy = previous.slice();
        copy[rule.index] = next;
        return copy;
      });
    } else {
      scope.onDraftChange(updateCaseRule(scope.draft, rule.index, next));
    }
  };
  const removePredicate = (index: number) => {
    const rule = rules[index];
    if (!editable(rule)) return;
    if (scope.kind === "suite") {
      scope.onPredicatesChange((previous) => {
        const copy = previous.slice();
        copy.splice(rule.index, 1);
        return copy;
      });
    } else {
      scope.onDraftChange(removeCaseRule(scope.draft, rule.index));
    }
  };
  const judgeLimit = customJudgeLimits(capabilities).maxJudges;
  const library = librarySuiteEdits(
    scope,
    judgeConfig,
    onJudgeConfigChange,
    judgeLimit,
    codeEvaluators,
  );
  const stackedStages = evaluatorLibraryEnabled && scope.kind === "suite";
  const addPredicate = (predicate: Predicate) => {
    if (scope.kind === "suite") {
      scope.onPredicatesChange((previous) => [...previous, predicate]);
    } else {
      scope.onDraftChange(addCaseRule(scope.draft, predicate));
    }
  };
  const addAssertion = (
    <SuiteScorerLibraryMenu
      primary
      authorableKinds={authorableKinds}
      triggerLabel="Add evaluator"
      onAdd={(kind) => addPredicate(blankPredicate(kind))}
    />
  );

  /**
   * The On column, per row kind.
   *
   * A preset switches on by authoring its preset where this page writes. A
   * rule switches off by removal when this page owns it, and by family
   * suppression when it is inherited. The judge row is the suite's
   * `enabled` flag, or the case's skip flag.
   */
  const onDisabledReason = (row: ScorerTableRow): string | undefined => {
    if (row.kind === "preset") {
      return row.preset && !authorableKinds.includes(row.preset.type)
        ? BACKEND_SUPPORT_HINT
        : undefined;
    }
    if (row.kind === "predicate" && scope.kind === "case") {
      const rule =
        row.predicateIndex !== undefined
          ? rules[row.predicateIndex]
          : undefined;
      if (rule?.source !== "suite") return undefined;
      if (!row.family) {
        return "Only standard assertions can be turned off per case. Edit this one in suite settings.";
      }
      return undefined;
    }
    if (row.kind === "judge" && row.judgeSlot === "rubricChecks") {
      if (scope.kind === "case") {
        return "Rubric checks are turned on or off in suite settings.";
      }
      return judgeMode(judgeConfig, goalPolicy) === "off"
        ? "Rubric checks run with the goal-completion judge, which is off."
        : undefined;
    }
    if (
      row.kind === "judge" &&
      row.judgeSlot === "goalCompletion" &&
      scope.kind === "case"
    ) {
      // A case can skip a judge that runs, never switch on one the suite
      // turned off.
      return judgeMode(judgeConfig) === "off"
        ? "The suite's judge is off."
        : undefined;
    }
    return undefined;
  };
  const setRowEnabled = (row: ScorerTableRow, enabled: boolean) => {
    if (row.kind === "preset") {
      if (!enabled || !row.preset) return;
      const check = standardCheckOfKind(row.preset.type);
      if (!check) return;
      if (scope.kind === "suite") {
        scope.onPredicatesChange((previous) =>
          toggleSuiteStandardCheck(previous, check, true),
        );
      } else {
        scope.onDraftChange(
          toggleCaseStandardCheck(
            scope.suitePredicates,
            scope.draft,
            check,
            true,
          ),
        );
      }
      return;
    }
    if (row.kind === "predicate" && row.predicateIndex !== undefined) {
      const rule = rules[row.predicateIndex];
      if (!rule) return;
      if (rule.source === scope.kind) {
        if (!enabled) removePredicate(row.predicateIndex);
        return;
      }
      if (scope.kind === "case" && row.family) {
        scope.onDraftChange(
          setSuiteFamilySuppressed(scope.draft, row.family.id, !enabled),
        );
      }
      return;
    }
    if (row.kind === "judge" && row.judgeSlot === "rubricChecks") {
      if (scope.kind === "suite") {
        onJudgeConfigChange?.(withRubricChecks(judgeConfig, { enabled }));
      }
      return;
    }
    if (row.kind === "judge" && row.judgeSlot === "goalCompletion") {
      if (scope.kind === "case") {
        scope.onJudgeSkippedChange(!enabled);
        return;
      }
      onJudgeConfigChange?.({
        ...judgeConfig,
        goalCompletion: { ...(judgeConfig?.goalCompletion ?? {}), enabled },
      });
    }
  };

  // The section title and hint are suite settings
  // furniture. A case page has its own title and reads as a plain
  // checklist: stage name on the left, boxes on the right.
  const suiteChrome = scope.kind === "suite";
  const hasMatchEditor = suiteChrome && onMatchOptionsChange !== undefined;
  const hasJudgeEditor = suiteChrome && onJudgeConfigChange !== undefined;
  const editableRowIds = table.groups.flatMap((group) =>
    group.rows.filter(rowOpensEditor).map((row) => row.id),
  );
  const canExpand = editableRowIds.length > 0 || hasMatchEditor;
  const allEditorsOpen =
    canExpand && editMode && (!hasMatchEditor || matchEditorOpen);
  const openAllEditors = () => {
    setEditMode(true);
    if (hasMatchEditor) setMatchEditorOpen(true);
  };
  const toggleAllEditors = () => {
    if (allEditorsOpen) {
      setEditMode(false);
      setMatchEditorOpen(false);
      return;
    }
    openAllEditors();
  };

  return (
    <div>
      <div data-setting-key="checks">
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-4",
            headerDescription ? "mb-2" : "mb-4",
          )}
        >
          {headerContent ??
            (suiteChrome ? (
              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <h3 className="text-lg font-semibold tracking-tight text-foreground">
                    Evaluators
                  </h3>
                </div>
                <p className="text-sm text-muted-foreground">
                  {passOrFailHint}
                </p>
              </div>
            ) : (
              <span />
            ))}
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {headerActions}
            {library && scope.kind === "suite" ? (
              <SuiteEvaluatorLibrary
                predicates={scope.predicates}
                authorableKinds={authorableKinds}
                judgeConfig={judgeConfig}
                capabilities={capabilities}
                codeEvaluators={codeEvaluators}
                onAdd={library.add}
                fallback={addAssertion}
              />
            ) : addAssertion}
          </div>
        </div>
        {headerDescription ? (
          <div className="mb-6">{headerDescription}</div>
        ) : null}
        {scenarioMigrationNotice ? (
          <div className="mb-4">{scenarioMigrationNotice}</div>
        ) : null}
        {scope.kind === "case" && scope.draft.predicates?.mode === "replace" ? (
          <p
            className="mb-4 text-xs text-muted-foreground"
            data-testid="case-replaces-suite-rules"
          >
            This case replaces the suite&apos;s assertions. Only its own are
            listed.
          </p>
        ) : null}

        <div>
          <div
            className={cn(
              "border-b border-border pb-2 text-sm text-muted-foreground",
              stackedStages
                ? "flex flex-wrap items-center justify-between gap-3"
                : "grid grid-cols-1 gap-x-6 sm:grid-cols-[minmax(10rem,1fr)_2fr]",
            )}
          >
            <span>Stage of user value chain</span>
            <div className="flex min-w-0 items-center justify-between gap-3">
              {stackedStages ? null : (
                <span className="hidden sm:block">Evaluators</span>
              )}
              {canExpand ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="ml-auto shrink-0"
                  aria-expanded={allEditorsOpen}
                  onClick={toggleAllEditors}
                >
                  <ChevronRight
                    aria-hidden="true"
                    className={cn("size-4", allEditorsOpen && "rotate-90")}
                  />
                  {allEditorsOpen ? "Collapse all" : "Expand all"}
                </Button>
              ) : null}
            </div>
          </div>
          {table.groups.map((group) => (
            <section
              key={group.stage}
              data-stage-group={group.stage}
              className={cn(
                "grid grid-cols-1 gap-y-3 border-b border-border py-5",
                !stackedStages &&
                  "gap-x-6 sm:grid-cols-[minmax(10rem,1fr)_2fr]",
              )}
            >
              <div>
                <h4 className="font-medium">{group.label}</h4>
              </div>
              <div className="min-w-0 space-y-3">
                {group.rows.length === 0 ? (
                  <p
                    className={cn("text-sm", STAGE_CHIP_TONE_CLASS.unmeasured)}
                    data-stage-empty={group.stage}
                  >
                    No evaluator
                  </p>
                ) : (
                  <EvaluatorStageRows
                    rows={group.rows}
                    stageLabel={group.label}
                    predicateOf={(row) =>
                      row.predicateIndex !== undefined
                        ? rules[row.predicateIndex]?.predicate
                        : undefined
                    }
                    modelRows={
                      group.stage === "userValue"
                        ? libraryModelRows(
                            judgeConfig,
                            library ? onJudgeConfigChange : undefined,
                          )
                        : undefined
                    }
                    onRemoveEvaluator={library?.remove}
                    onUpdateEvaluator={library?.update}
                    updateRefusal={library?.updateRefusal}
                    renderRow={(row) => (
                      <ScorerRow
                        key={row.id}
                        row={row}
                        rule={
                          row.predicateIndex !== undefined
                            ? rules[row.predicateIndex]
                            : undefined
                        }
                        scope={scope.kind}
                        onDisabledReason={onDisabledReason(row)}
                        onEnabledChange={(enabled) => {
                          setRowEnabled(row, enabled);
                          openAllEditors();
                        }}
                        checkPolicy={checkPolicy}
                        gradingMode={effectiveGradingMode}
                        judgeConfig={judgeConfig}
                        expanded={editMode}
                        editable={
                          row.predicateIndex !== undefined &&
                          editable(rules[row.predicateIndex])
                        }
                        onPredicateChange={updatePredicate}
                        onPredicateRemove={removePredicate}
                        onJudgeRoleChange={(role) => {
                          onJudgeConfigChange?.({
                            ...judgeConfig,
                            goalCompletion: withGoalCompletionRole(
                              judgeConfig?.goalCompletion ?? {},
                              role,
                            ),
                          });
                        }}
                        onJudgeThresholdChange={(threshold) => {
                          onJudgeConfigChange?.({
                            ...judgeConfig,
                            goalCompletion: {
                              ...(judgeConfig?.goalCompletion ?? {}),
                              threshold,
                            },
                          });
                        }}
                        facts={
                          row.kind === "observed"
                            ? stageFacts?.[group.stage]
                            : undefined
                        }
                      />
                    )}
                  />
                )}
                {library &&
                group.stage === "userValue" &&
                onJudgeConfigChange &&
                rubricChecks ? (
                  <DecisionQuestionsSection
                    capabilities={capabilities}
                    judgeConfig={judgeConfig}
                    onChange={onJudgeConfigChange}
                  />
                ) : null}
                {library && group.stage === "userValue" ? (
                  <CustomJudgesSection
                    judgeConfig={judgeConfig}
                    onJudgeConfigChange={onJudgeConfigChange}
                    capabilities={capabilities}
                  />
                ) : null}
                {codeEvaluators && group.stage === "userValue" ? (
                  <CodeEvaluatorsSection codeEvaluators={codeEvaluators} />
                ) : null}
                {evaluatorLibraryEnabled &&
                rubricChecks &&
                scope.kind === "suite" &&
                onJudgeConfigChange &&
                group.stage === "userValue" ? (
                  <RubricChecksJudgeCard
                    judgeConfig={judgeConfig}
                    judgesCapabilities={capabilities?.judges}
                    criteria={judgeRubric?.criteria ?? []}
                    goalJudgeOff={judgeMode(judgeConfig, goalPolicy) === "off"}
                  />
                ) : null}
                {scope.kind === "suite" &&
                onMatchOptionsChange &&
                group.stage === "selection" ? (
                  <details
                    className="rounded-md border border-border/50 bg-muted/10 px-3 py-2"
                    data-setting-key="matchOptions"
                    open={matchEditorOpen}
                    onToggle={(event) =>
                      setMatchEditorOpen(
                        (event.currentTarget as HTMLDetailsElement).open,
                      )
                    }
                  >
                    <summary className="cursor-pointer text-xs font-medium text-foreground">
                      Edit tool-call matching
                    </summary>
                    <div className="mt-3 space-y-2">
                      <p className="text-[11px] text-muted-foreground">
                        Arguments is edited here and measured at Tool call.
                      </p>
                      <ValidatorsSection
                        title=""
                        value={matchOptions}
                        inheritedFrom={MATCH_OPTIONS_DEFAULTS}
                        onChange={onMatchOptionsChange}
                      />
                    </div>
                  </details>
                ) : null}
              </div>
            </section>
          ))}
        </div>
      </div>
      {hasJudgeEditor && onJudgeConfigChange ? (
        // Its own section, not a disclosure under User value. Only the model
        // is shown for now: the judge's other settings (gate, grading
        // instructions, groundedness) keep their stored values. The
        // Goal completion row above stays the judge's on/off.
        <section
          className="border-b border-border py-8"
          aria-labelledby="suite-judge-heading"
          data-setting-key="judge"
          data-subsection-id="judge"
        >
          <h3
            id="suite-judge-heading"
            className="text-lg font-semibold tracking-tight text-foreground"
          >
            Judge model
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Choose the model used to grade the outcome of each test run.
          </p>
          <div className="mt-4">
            <JudgeModelControl
              id="suite-judge-model"
              value={judgeConfig}
              onChange={onJudgeConfigChange}
              availableModels={availableModels}
              requireOrgKeys={requireOrgKeys}
              orgDefaultReady={orgDefaultReady}
              onManageOrgProviders={onManageOrgProviders}
              onAddProvider={onAddProvider}
            />
          </div>
        </section>
      ) : null}
    </div>
  );
}

/** Whether a row has an On box at all. Observed and match rows are facts. */
function hasOnControl(row: ScorerTableRow): boolean {
  if (row.kind === "predicate" || row.kind === "preset") return true;
  return (
    row.kind === "judge" &&
    (row.judgeSlot === "goalCompletion" || row.judgeSlot === "rubricChecks")
  );
}

/**
 * Rows opened by “Expand all”. Built-in runner checks and match rows stay
 * closed: their settings are either absent or live in the stage's own
 * disclosure. An off check still opens — the checkbox and “Expand all”
 * reveal every check, selected or not. The title itself is not a control.
 */
function rowOpensEditor(row: ScorerTableRow): boolean {
  return row.kind !== "observed" && row.kind !== "match";
}

function ScorerRow({
  row,
  rule,
  scope,
  onDisabledReason,
  onEnabledChange,
  checkPolicy,
  gradingMode,
  judgeConfig,
  expanded,
  editable,
  onPredicateChange,
  onPredicateRemove,
  onJudgeRoleChange,
  onJudgeThresholdChange,
  facts,
}: {
  row: ScorerTableRow;
  rule: EffectiveRule | undefined;
  scope: ScorerTableScope["kind"];
  onDisabledReason: string | undefined;
  onEnabledChange: (enabled: boolean) => void;
  checkPolicy: boolean;
  gradingMode: SuiteGradingMode;
  judgeConfig: EvalJudgeConfig | undefined;
  expanded: boolean;
  /** This page may change the row's threshold, role and body in place. */
  editable: boolean;
  onPredicateChange: (index: number, next: Predicate) => void;
  onPredicateRemove: (index: number) => void;
  onJudgeRoleChange: (role: ScorerUiRole) => void;
  onJudgeThresholdChange: (threshold: number) => void;
  facts?: React.ReactNode;
}) {
  const predicate = rule?.predicate;
  // The family name names what the box switches; a rule outside any family
  // is named by its criterion, the only name it has.
  const onLabel = row.family?.name ?? row.name;
  const title = onLabel;
  const inherited = scope === "case" && rule?.source === "suite";
  // A row that is off says only its name until its settings are opened.
  // “Expand all” opens every check, including ones that are still off.
  const on = hasOnControl(row) ? row.enabled : true;
  // Muted text is for a row the reader cannot toggle (a required runner
  // fact, or a check this deployment will not accept). An off check they
  // can still tick stays in foreground text, so an empty box does not read
  // as disabled.
  const canToggle = hasOnControl(row) && onDisabledReason === undefined;
  // The suite page opens the judge's threshold and role; a case reads them.
  const judgeEditable =
    row.kind === "judge" &&
    row.judgeSlot === "goalCompletion" &&
    scope === "suite";
  const judgeRoleRefusal = judgeEditable
    ? goalCompletionRequiredRoleRefusal(gradingMode)
    : undefined;
  const judgeSavedMustPassNote = judgeEditable
    ? goalCompletionSavedRequiredNotice(gradingMode, row.role)
    : undefined;
  const opensEditor = rowOpensEditor(row);
  // An off preset previews the catalog rule. A check this page owns can be
  // edited in place; everything else is shown read-only.
  const editorPredicate = row.kind === "preset" ? row.preset : predicate;
  const editorWritable =
    row.kind === "predicate" && editable && row.predicateIndex !== undefined;
  // Owned checks edit in place. A check that is off previews its fields
  // here, because “Expand all” opens it before the box is ticked. An
  // inherited check that is already on keeps its number on the title line.
  const showEditorFields = Boolean(editorPredicate) && (editorWritable || !on);
  // Inherited suite checks stay unlabeled for now. A case-authored check
  // still says so, because that is the only row the case itself wrote.
  const sourceLine =
    scope === "case" &&
    row.kind === "predicate" &&
    !inherited &&
    !row.suppressed
      ? "This case"
      : null;
  const familyLine =
    inherited && row.family && row.family.suiteRules > 1
      ? `Turns off all ${row.family.suiteRules} suite assertions of this kind for this case.`
      : null;

  // The family description is the one line under the name, on or off. The
  // configured number lives in the field, so it is not repeated here. A
  // judge has no family description; its threshold is that one line.
  let detail: string | null = null;
  if (row.kind === "judge" && row.thresholdKind === "judge") {
    detail = `Threshold ${
      judgeConfig?.goalCompletion?.threshold ?? DEFAULT_JUDGE_THRESHOLD
    }`;
  }

  return (
    <li
      data-scorer-row={row.kind}
      data-scorer-id={row.id}
      data-scorer-source={rule?.source}
      data-scorer-enabled={hasOnControl(row) ? String(row.enabled) : undefined}
      data-stage-empty={row.kind === "observed" ? row.observedStage : undefined}
      className={cn(
        "text-sm",
        canToggle ? "text-foreground" : row.muted && "text-muted-foreground",
      )}
    >
      <div className="flex items-start gap-2">
        {hasOnControl(row) ? (
          <Checkbox
            className="mt-0.5"
            aria-label={onLabel}
            checked={row.enabled}
            disabled={onDisabledReason !== undefined}
            onCheckedChange={(next) => onEnabledChange(next === true)}
          />
        ) : row.kind === "observed" || row.kind === "match" ? (
          <Checkbox className="mt-0.5" aria-label={title} checked disabled />
        ) : (
          <span aria-hidden className="mt-0.5 inline-block size-4 shrink-0" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <div className="min-w-0 flex-1">
              <span>{title}</span>
              {row.family && row.family.label !== title ? (
                <span className="block text-xs text-muted-foreground">
                  {row.family.label}
                </span>
              ) : null}
              {on && detail ? (
                <span className="block text-xs text-muted-foreground">
                  {detail}
                </span>
              ) : null}
            </div>
            <ScorerRowBadge kind={row.kind} />
          </div>
          {sourceLine ? (
            <span className="block text-xs text-muted-foreground">
              {sourceLine}
            </span>
          ) : null}
          {familyLine ? (
            <span className="block text-xs text-muted-foreground">
              {familyLine}
            </span>
          ) : null}
          {onDisabledReason ? (
            <span
              className="block text-xs text-muted-foreground"
              data-testid="on-disabled-reason"
            >
              {onDisabledReason}
            </span>
          ) : null}
          {judgeSavedMustPassNote ? (
            <p
              role="status"
              className="mt-1 rounded-sm border border-warning/40 bg-warning/15 px-2 py-1 text-xs text-foreground"
            >
              {judgeSavedMustPassNote}
            </p>
          ) : null}
          {row.kind === "observed" && facts ? (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-muted-foreground">
                How this stage is decided
              </summary>
              <div className="mt-2">{facts}</div>
            </details>
          ) : null}
        </div>
      </div>
      {expanded && opensEditor ? (
        <div
          className="ml-6 mt-2 space-y-3 rounded-md border border-border/50 bg-muted/10 p-3"
          data-scorer-editor={row.id}
        >
          <RoleCell
            row={row}
            predicate={predicate}
            checkPolicy={checkPolicy}
            judgeEditable={judgeEditable}
            judgeRoleRefusal={judgeRoleRefusal}
            editable={editable}
            onPredicateChange={onPredicateChange}
            onJudgeRoleChange={onJudgeRoleChange}
          />
          {judgeEditable && row.thresholdKind === "judge" ? (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Threshold
              <JudgeThresholdInput
                judgeConfig={judgeConfig}
                onJudgeThresholdChange={onJudgeThresholdChange}
              />
            </label>
          ) : null}
          {showEditorFields && editorPredicate ? (
            <CheckRow
              noun="assertion"
              embedded
              readOnly={!editorWritable}
              predicate={editorPredicate}
              onChange={(next) => {
                if (editorWritable && row.predicateIndex !== undefined) {
                  onPredicateChange(row.predicateIndex, next);
                }
              }}
              onRemove={
                editorWritable && row.predicateIndex !== undefined
                  ? () => onPredicateRemove(row.predicateIndex!)
                  : undefined
              }
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/**
 * The judge's threshold. Every other number an evaluator turns on is edited in
 * its own `CheckRow` body, opened from the row's title.
 */
function JudgeThresholdInput({
  judgeConfig,
  onJudgeThresholdChange,
}: {
  judgeConfig: EvalJudgeConfig | undefined;
  onJudgeThresholdChange: (threshold: number) => void;
}) {
  const value =
    judgeConfig?.goalCompletion?.threshold ?? DEFAULT_JUDGE_THRESHOLD;
  return (
    <Input
      type="number"
      min={0}
      max={1}
      step={0.05}
      value={value}
      aria-label="Judge threshold"
      className="h-7 w-20 text-xs"
      onChange={(event) => {
        // `Number("")` is 0. An emptied field is someone retyping, not a
        // threshold of zero — which on a gating judge would pass any score.
        const raw = event.target.value.trim();
        if (raw === "") return;
        const next = Number(raw);
        if (!Number.isFinite(next)) return;
        onJudgeThresholdChange(Math.min(1, Math.max(0, next)));
      }}
    />
  );
}

function RoleCell({
  row,
  predicate,
  checkPolicy,
  judgeEditable,
  judgeRoleRefusal,
  editable,
  onPredicateChange,
  onJudgeRoleChange,
}: {
  row: ScorerTableRow;
  predicate: Predicate | undefined;
  checkPolicy: boolean;
  /** The suite page edits the judge's role; a case only reads it. */
  judgeEditable: boolean;
  judgeRoleRefusal?: string;
  /** This page owns the assertion; an inherited one reads its role. */
  editable: boolean;
  onPredicateChange: (index: number, next: Predicate) => void;
  onJudgeRoleChange: (role: ScorerUiRole) => void;
}) {
  if (row.kind === "observed") return null;
  if (row.kind === "match") {
    return <RoleChip role="required" />;
  }
  if (row.kind === "preset") {
    return <RoleChip role={row.role} />;
  }
  if (row.kind === "judge") {
    if (row.judgeSlot === "groundedness" || !judgeEditable) {
      return <RoleChip role={row.role} />;
    }
    const roles: ScorerUiRole[] = ["required", "advisory"];
    return (
      <div className="space-y-1">
        <RoleSegmentGroup
          value={row.role}
          roles={roles}
          disabledRoles={judgeRoleRefusal ? ["required"] : undefined}
          ariaLabel="Judge role"
          onChange={onJudgeRoleChange}
        />
        {judgeRoleRefusal && row.role !== "required" ? (
          <p role="status" className="text-xs text-muted-foreground">
            {judgeRoleRefusal}
          </p>
        ) : null}
      </div>
    );
  }
  if (
    row.kind === "predicate" &&
    predicate &&
    row.predicateIndex !== undefined
  ) {
    if (!editable) {
      return <RoleChip role={row.role} />;
    }
    if (!checkPolicy) {
      // Read-only, but honest: an SDK- or CLI-authored advisory check still
      // reads Advisory here rather than being relabelled Required — and the
      // chip says why it is not a control.
      return <RoleChip role={row.role} note={BACKEND_SUPPORT_HINT} />;
    }
    // Observations get one segment, the same way groundedness does: a
    // heuristic must not decide a release, and offering a Required the schema
    // is going to refuse is a control that lies.
    return (
      <RoleSegmentGroup
        value={row.role}
        // An observation is a heuristic, so it is offered as Advisory only and
        // never as Required — the same rule the Zod schema enforces at the
        // save, surfaced as an absent segment rather than a refused save.
        roles={rolesForPredicateKind(predicate.type)}
        ariaLabel="Assertion role"
        onChange={(role) =>
          onPredicateChange(
            row.predicateIndex!,
            withPredicateRole(predicate, role),
          )
        }
      />
    );
  }
  return <RoleChip role={row.role} />;
}
