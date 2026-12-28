import type { GoalJudgePolicy } from "@/shared/judge-defaults";
import { Label } from "@mcpjam/design-system/label";
import { Switch } from "@mcpjam/design-system/switch";
import type { ModelDefinition } from "@/shared/types";
import {
  MANAGED_DEFAULT_JUDGE_MODEL,
  RESERVED_JUDGE_SLOTS,
  type GoalCompletionJudgeSlot,
  type GoalJudgeConfig as EvalJudgeConfig,
} from "@/components/shared/session-quality/judge-config";
import {
  findModelForStoredChoice,
  selectionBesideLegacyId,
  storedModelChoice,
} from "@/components/chat-v2/shared/model-selection";
import { useModelSelectionsSupported } from "@/hooks/use-project-environment-capability";
import { SelectionEffortControl } from "@/components/effort/selection-effort-control";
import {
  selectionReasoningEffort,
  withReasoningEffort,
} from "@/lib/reasoning-effort-selection";
import {
  reasoningEffortOptions,
  reasoningEffortRouteForRow,
} from "@/lib/reasoning-effort-options";
import type { ModelReasoningEffort } from "@mcpjam/sdk/browser";
import { JudgeModelPicker } from "./judge-model-picker";

/**
 * Suite-level authoritative judge config. Mirrors the `ValidatorsSection`
 * pattern (props: value / onChange / title / description) so the suite
 * settings page can drop it next to ValidatorsSection. V1 carries one
 * judge — Goal Completion — but the envelope is forward-compatible with
 * additional judges (refusal judge, etc.) without a second pass on the
 * surface.
 *
 * The card on the run-detail page reads the snapshotted suite config from
 * `run.configSnapshot.judgeConfig` and displays it read-only; this is the
 * one place a user can change the suite contract.
 */

interface JudgesSectionProps {
  policy?: GoalJudgePolicy;
  value: EvalJudgeConfig | undefined;
  onChange: (next: EvalJudgeConfig | undefined) => void;
  availableModels: ModelDefinition[];
  /**
   * Save the picked row's model selection beside `judgeModel`. Defaults to
   * whether the active project's deployment stores selections
   * (`useModelSelectionsSupported`); when false only the legacy id is
   * written, which every deployment accepts.
   */
  saveModelSelections?: boolean;
  title?: string;
  description?: string;
  /**
   * "panel" (default) renders the full card with title block + nested
   * sub-card chrome. "bare" strips all framing and produces a flat row
   * sequence suitable for hosts that provide their own section header
   * (e.g. the suite settings sheet).
   */
  chrome?: "panel" | "bare";
  /**
   * Bare-chrome auto-grade row copy. Defaults to the eval-suite phrasing
   * ("every run / each case's objective"); other products pass their own so
   * the one shared control reads correctly in context (Swarm journeys grade
   * "every session against the journey goal"). Ignored in panel chrome.
   */
  bareAutoGradeBlurb?: string;
  bareAutoGradeAriaLabel?: string;
  /**
   * The organization requires its own provider keys for AI features: the
   * judge picker offers only organization models and no default (a judge
   * must be chosen before the suite can grade), and the copy stops promising
   * MCPJam credits for the model tokens.
   */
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
}

/**
 * What grading costs, as the judge blurbs say it. Judges run on MCPJam models
 * (MCPJam credits) or on an organization provider; while the organization
 * requires its own keys every judge runs on its providers, which bill the
 * model tokens.
 */
export const JUDGE_CREDITS_COST_NOTE = "Uses credits.";
export const JUDGE_ORG_PROVIDER_COST_NOTE =
  "Runs on your organization’s AI providers.";

/**
 * Drop a judge config that carries no information, keep one that does.
 *
 * Exported for its own test: the rule it encodes — every field that means
 * something counts — is easy to break by adding a field and forgetting this
 * list, and the symptom is a setting silently disappearing on an unrelated
 * edit rather than anything that looks like a bug.
 */
export function pruneEmpty(
  value: EvalJudgeConfig,
): EvalJudgeConfig | undefined {
  const gc = value.goalCompletion;
  const hasGoalCompletion = Boolean(
    gc &&
    (gc.enabled !== undefined ||
      (gc.judgeModel !== undefined && gc.judgeModel !== "") ||
      gc.threshold !== undefined ||
      gc.autoRun !== undefined ||
      // `role` counts, and it is the one field here that must never be dropped
      // by accident: a suite carrying only `role: "gating"` — legal, because an
      // absent `enabled` already resolves to on — would otherwise have its whole
      // judge config discarded the moment someone reset the model to the managed
      // default, silently erasing a gate the organization had to earn.
      gc.role !== undefined ||
      // Same for presentation severity: a suite whose only authored field is
      // `severity: "warn"` would otherwise vanish on an unrelated model reset.
      gc.severity !== undefined),
  );
  // Every other slot is kept whenever it is present: this section edits goal
  // completion only, and dropping a slot it does not own would read as a
  // deliberate clear of that judge's settings.
  const reserved = Object.fromEntries(
    RESERVED_JUDGE_SLOTS.filter((slot) => value[slot] !== undefined).map(
      (slot) => [slot, value[slot]],
    ),
  ) as Partial<Pick<EvalJudgeConfig, (typeof RESERVED_JUDGE_SLOTS)[number]>>;
  if (!hasGoalCompletion && Object.keys(reserved).length === 0)
    return undefined;
  return {
    ...(hasGoalCompletion ? { goalCompletion: gc } : {}),
    ...reserved,
  };
}

/**
 * The goal-completion patch for a judge-model pick: the id plus, when the
 * picked row can be saved as one beside that id, its model selection. Both
 * are always written together (a stale selection naming the previous judge
 * would be refused), and both clear for the managed default.
 */
export function judgeModelPatch(
  /** The picked row itself, or a bare id (resolved like a stored choice). */
  next: string | ModelDefinition,
  availableModels: readonly ModelDefinition[],
  /** The deployment stores selections (`modelSelectionsSupported`). */
  saveModelSelection = true,
  /**
   * The effort saved on the previous judge. It follows the pick only when the
   * picked row lists it (an effort belongs to the model it was chosen for).
   */
  previousEffort?: ModelReasoningEffort,
): Pick<GoalCompletionJudgeSlot, "judgeModel" | "judgeSelection"> {
  const nextId = typeof next === "string" ? next : String(next.id);
  if (nextId === MANAGED_DEFAULT_JUDGE_MODEL) {
    return { judgeModel: undefined, judgeSelection: undefined };
  }
  // The picked row when the picker hands it over; otherwise the row a stored
  // choice of this id resolves to (`findModelForStoredChoice`, which prefers
  // the hosted row), never simply the first row that happens to share the id
  // (an org row of the same id would save a different judge than the one
  // meant).
  const row = !saveModelSelection
    ? undefined
    : typeof next !== "string"
      ? next
      : findModelForStoredChoice({ modelId: nextId }, availableModels, undefined);
  // An organization row (the BYOK judge) is saved WITH its connection,
  // under the selection's canonical id: its bare row id alone (`gpt-4o`)
  // would read back as a hosted judge of that id.
  if (row?.orgProvider && row.hosted !== true) {
    const choice = storedModelChoice(row, undefined, "judge");
    if (choice.selection) {
      const keeps =
        previousEffort !== undefined &&
        reasoningEffortOptions(row, reasoningEffortRouteForRow(row)).includes(
          previousEffort,
        );
      return {
        judgeModel: choice.modelId,
        judgeSelection: keeps
          ? withReasoningEffort(choice.selection, previousEffort)
          : choice.selection,
      };
    }
  }
  const base = row ? selectionBesideLegacyId(row, "judge") : undefined;
  const keepsEffort =
    row !== undefined &&
    base !== undefined &&
    previousEffort !== undefined &&
    reasoningEffortOptions(row, reasoningEffortRouteForRow(row)).includes(
      previousEffort,
    );
  return {
    judgeModel: nextId,
    judgeSelection:
      base && keepsEffort ? withReasoningEffort(base, previousEffort) : base,
  };
}

/**
 * The judge-model picker alone, writing the same goal-completion patch as
 * `JudgesSection`. The suite settings page shows only this for now; the
 * judge's other settings keep their stored values and stay editable through
 * the API.
 */
export function JudgeModelControl({
  id,
  inModal = false,
  value,
  onChange,
  availableModels,
  saveModelSelections,
  requireOrgKeys = false,
  orgDefaultReady = false,
  onManageOrgProviders,
  onAddProvider,
}: {
  id: string;
  inModal?: boolean;
  value: EvalJudgeConfig | undefined;
  onChange: (next: EvalJudgeConfig | undefined) => void;
  availableModels: ModelDefinition[];
  saveModelSelections?: boolean;
  requireOrgKeys?: boolean;
  orgDefaultReady?: boolean;
  onManageOrgProviders?: () => void;
  /**
   * The same from a model search with no match, under any key policy, or
   * `null` when the organization offers this viewer none.
   */
  onAddProvider: (() => void) | null;
}) {
  const deploymentStoresSelections = useModelSelectionsSupported();
  const saveSelections = saveModelSelections ?? deploymentStoresSelections;
  const gc = value?.goalCompletion;
  return (
    <JudgeModelPicker
      id={id}
      inModal={inModal}
      variant="pill"
      className="w-fit max-w-full"
      value={gc?.judgeModel ?? MANAGED_DEFAULT_JUDGE_MODEL}
      selection={gc?.judgeSelection}
      requireOrgKeys={requireOrgKeys}
      orgDefaultReady={orgDefaultReady}
      onManageOrgProviders={onManageOrgProviders}
      onAddProvider={onAddProvider}
      availableModels={availableModels}
      selectionsSupported={saveSelections}
      managedDefaultModelId={MANAGED_DEFAULT_JUDGE_MODEL}
      onChange={(row) =>
        onChange(
          pruneEmpty({
            ...value,
            goalCompletion: {
              ...(gc ?? {}),
              ...judgeModelPatch(
                row,
                availableModels,
                saveSelections,
                selectionReasoningEffort(gc?.judgeSelection),
              ),
            },
          }),
        )
      }
    />
  );
}

export function JudgesSection({
  policy,
  value,
  onChange,
  availableModels,
  title = "LLM as Judge",
  description = "Advisory grading of run results against rubric anchors. Calibrate per suite. Scores aren't comparable across domains.",
  chrome = "panel",
  bareAutoGradeBlurb,
  bareAutoGradeAriaLabel = "Auto-grade every run with LLM as Judge",
  saveModelSelections,
  requireOrgKeys = false,
  orgDefaultReady = false,
  onManageOrgProviders,
  onAddProvider,
}: JudgesSectionProps) {
  const costNote = requireOrgKeys
    ? JUDGE_ORG_PROVIDER_COST_NOTE
    : JUDGE_CREDITS_COST_NOTE;
  const autoGradeBlurb =
    bareAutoGradeBlurb ??
    `Grade every run automatically against each case’s objective. ${costNote}`;
  // Explicit prop wins; otherwise ask the active project's deployment.
  const deploymentStoresSelections = useModelSelectionsSupported();
  const saveSelections = saveModelSelections ?? deploymentStoresSelections;
  const isBare = chrome === "bare";
  const gc = value?.goalCompletion;
  // Default-on: GOAL_COMPLETION_DEFAULTS.enabled = true. Only an explicit
  // `enabled: false` flips the toggle off, matching what the resolver
  // does at run time.
  const enabled = gc?.enabled !== false;
  const judgeModel = gc?.judgeModel ?? MANAGED_DEFAULT_JUDGE_MODEL;
  // The row the saved judge names; none for the managed default (no explicit
  // model to set an effort on).
  const judgeRow =
    gc?.judgeModel && gc.judgeModel !== MANAGED_DEFAULT_JUDGE_MODEL
      ? // The saved selection names the row (its source and connection), else
        // the legacy id does, hosted first.
        findModelForStoredChoice(
          { modelId: gc.judgeModel, selection: gc.judgeSelection },
          availableModels,
          undefined,
        )
      : undefined;
  const autoRun = gc?.autoRun ?? policy?.effective.autoRun;

  const stateUnknown = enabled && autoRun === undefined;
  const sectionOn = enabled && autoRun === true;
  const handleMainToggle = (checked: boolean) => {
    update({ enabled: checked, autoRun: checked });
  };

  const update = (
    patch: Partial<NonNullable<EvalJudgeConfig["goalCompletion"]>>,
  ) => {
    const nextGC = { ...(gc ?? {}), ...patch };
    const nextConfig: EvalJudgeConfig = { ...value, goalCompletion: nextGC };
    onChange(pruneEmpty(nextConfig));
  };

  const body = (
    <>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          {isBare ? (
            // Parent `SettingsSection` already labels "LLM as Judge" and
            // describes it; surfacing the same name + blurb here would just
            // repeat the section header. In `panel` chrome there's no outer
            // label, so we keep the sub-heading + description.
            <p className="text-[12px] text-muted-foreground">
              {autoGradeBlurb}
            </p>
          ) : (
            <>
              <span className="text-sm font-medium text-foreground">
                LLM as Judge
              </span>
              <p className="mt-0.5 text-[11px] text-muted-foreground/80">
                Automatically grades the full recorded trace against each
                case&apos;s objective. {costNote}
              </p>
            </>
          )}
        </div>
        {stateUnknown ? (
          <span className="text-xs text-muted-foreground">
            Grading state unavailable
          </span>
        ) : (
          <Switch
            checked={sectionOn}
            onCheckedChange={handleMainToggle}
            aria-label={
              isBare
                ? bareAutoGradeAriaLabel
                : "Enable LLM as Judge for this suite"
            }
          />
        )}
      </div>

      {sectionOn ? (
        <div className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 pt-1">
          <Label
            htmlFor="suite-goal-judge-model"
            className="text-sm text-muted-foreground"
          >
            Judge model
          </Label>
          <div className="flex items-center gap-1.5">
            <JudgeModelPicker
              id="suite-goal-judge-model"
              className="w-[14rem]"
              value={judgeModel}
              selection={gc?.judgeSelection}
              requireOrgKeys={requireOrgKeys}
              orgDefaultReady={orgDefaultReady}
              onManageOrgProviders={onManageOrgProviders}
              onAddProvider={onAddProvider}
              availableModels={availableModels}
              selectionsSupported={saveSelections}
              managedDefaultModelId={MANAGED_DEFAULT_JUDGE_MODEL}
              onChange={(row) =>
                update(
                  judgeModelPatch(
                    row,
                    availableModels,
                    saveSelections,
                    selectionReasoningEffort(gc?.judgeSelection),
                  ),
                )
              }
            />
            <SelectionEffortControl
              variant="suffix"
              row={judgeRow}
              selection={gc?.judgeSelection}
              purpose="judge"
              selectionsSupported={saveSelections}
              hint="Applies to the judge model"
              onChange={(write) =>
                update({
                  judgeModel: write.modelId,
                  judgeSelection: write.selection,
                })
              }
            />
          </div>
        </div>
      ) : null}
    </>
  );

  if (isBare) {
    return (
      <div aria-label={title} className="space-y-3">
        {body}
      </div>
    );
  }

  return (
    <section
      aria-label={title}
      className="rounded-lg border border-border/40 bg-card/30 p-4 space-y-4"
    >
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {description ? (
          <p className="text-[12px] text-muted-foreground">{description}</p>
        ) : null}
      </div>

      <div className="space-y-3 rounded-md border border-border/30 bg-background/60 p-3">
        {body}

        {sectionOn ? (
          <p className="text-[11px] text-muted-foreground/70">
            Runs grade against this config. Individual runs can apply a one-off
            override from the run detail page. Overridden runs show a banner on
            the run card so their scores aren&apos;t mistaken for suite-contract
            calibration.
          </p>
        ) : null}
      </div>
    </section>
  );
}
