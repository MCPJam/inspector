import type { PredicateKind } from "@mcpjam/sdk/contract";
import { useState, type ComponentProps } from "react";
import type { EvalAddChoice, EvalAddEntry } from "@/components/evals/eval-add-catalog";
import { EVAL_CODE_EVALUATORS_FLAG } from "@/components/evals/code-grading/code-grading-flags";
import { CaseEvaluatorLibraryButton } from "@/components/evals/evaluator-library/evaluator-library-dialog";
import { useEvaluatorLibraryEnabled } from "@/components/evals/evaluator-library/evaluator-library-flag";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { isModelFree } from "@/shared/steps";
import { EvalAddChoices, EvalAddDrawer } from "../case-spine/assertion-drawer";
import { CaseAssertionForm } from "./case-assertion-form";
import type { DraftEdit, EditResult } from "./case-step-edits";
import { ADD_SMALL, ADD_WIDE } from "./case-step-parts";

type Placement =
  | { kind: "rail"; lastStep?: number }
  | { kind: "step"; number: number }
  | { kind: "afterRun" };

export function CaseEvaluatorPicker({
  placement,
  authorableKinds,
  editor,
  createEdit,
  onEdit,
  onOpen,
}: {
  placement: Placement;
  authorableKinds?: readonly PredicateKind[];
  editor: Pick<ComponentProps<typeof CaseAssertionForm>, "draft" | "availableTools" | "suiteDefaultMatchOptions" | "checkPolicy">;
  createEdit: (choice: EvalAddChoice) => EditResult | null;
  onEdit: (edit: DraftEdit) => void;
  onOpen: (key: string | null) => void;
}) {
  const enabled = useEvaluatorLibraryEnabled();
  const codeEnabled = useFeatureFlagEnabled(EVAL_CODE_EVALUATORS_FLAG) === true;
  const rail = placement.kind === "rail";
  const afterRun = placement.kind === "afterRun";
  const allowRouteChecks = (rail || afterRun) && !isModelFree(editor.draft.steps);
  const stepNumber =
    placement.kind === "step"
      ? placement.number
      : placement.kind === "rail"
        ? placement.lastStep
        : undefined;
  const inlineLabel = stepNumber
    ? `After step ${stepNumber}`
    : "Before the first step";
  const description = rail
    ? "Choose what to check in this test case."
    : afterRun
      ? "Choose what to check after the run."
      : `Choose what to check after step ${stepNumber}.`;
  const filter = (entry: EvalAddEntry) =>
    entry.choice.kind !== "step" &&
    entry.scope !== "outcome" &&
    (rail || entry.scope === (afterRun ? "whole-run" : "inline"));
  const onSelect = (choice: EvalAddChoice) => {
    const result = createEdit(choice);
    if (!result) return;
    onEdit(result.edit);
    onOpen(result.openKey);
  };

  if (!enabled) {
    return (
      <EvalAddDrawer
        triggerLabel={
          rail
            ? "Add actions or assertions"
            : afterRun
              ? "Add after-run assertion"
              : "Add assertion"
        }
        ariaLabel={
          placement.kind === "step"
            ? `Add assertion after step ${placement.number}`
            : undefined
        }
        title={
          rail
            ? undefined
            : afterRun
              ? "Add an after-run assertion"
              : "Add an assertion"
        }
        description={
          rail
            ? undefined
            : afterRun
              ? "Graded once, over the finished transcript."
              : `Graded after step ${stepNumber}.`
        }
        className={rail ? ADD_WIDE : ADD_SMALL}
        allowRouteChecks={allowRouteChecks}
        agentSteps={rail}
        filter={rail ? undefined : filter}
        authorableKinds={authorableKinds}
        onSelect={onSelect}
      />
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <CaseEvaluatorLibraryButton
        placement={{
          description,
          scopedTrigger: rail
            ? undefined
            : {
                ariaLabel: afterRun
                  ? "Add evaluator after the run"
                  : `Add evaluator after step ${stepNumber}`,
                className: ADD_SMALL,
              },
        }}
        authoring={{
          methods: {
            assertions: null,
            decision: "Add decision questions from Suite settings.",
            judge: "Add judge prompts from Suite settings.",
            code: codeEnabled
              ? "Add code evaluators from Suite settings."
              : undefined,
          },
          render: (_method, { close, onDirtyChange }) => (
            <CaseAssertionAuthoring
              editor={editor}
              createEdit={createEdit}
              inlineLabel={inlineLabel}
              filter={filter}
              allowRouteChecks={allowRouteChecks}
              authorableKinds={authorableKinds}
              onDirtyChange={onDirtyChange}
              onAdd={(edit) => {
                onEdit(edit);
                close(true);
              }}
            />
          ),
        }}
      />
      {rail ? (
        <EvalAddDrawer
          triggerLabel="Add action"
          title="Add an action"
          description="Choose what happens next."
          searchLabel="Search actions"
          agentSteps
          filter={(entry) => entry.choice.kind === "step"}
          onSelect={onSelect}
        />
      ) : null}
    </div>
  );
}

function CaseAssertionAuthoring({
  editor,
  createEdit,
  inlineLabel,
  filter,
  allowRouteChecks,
  authorableKinds,
  onDirtyChange,
  onAdd,
}: {
  editor: ComponentProps<typeof CaseEvaluatorPicker>["editor"];
  createEdit: (choice: EvalAddChoice) => EditResult | null;
  inlineLabel: string;
  filter: (entry: EvalAddEntry) => boolean;
  allowRouteChecks: boolean;
  authorableKinds?: readonly PredicateKind[];
  onDirtyChange: (dirty: boolean) => void;
  onAdd: (edit: DraftEdit) => void;
}) {
  const [selection, setSelection] = useState<{ entry: EvalAddEntry; result: EditResult } | null>(null);
  if (selection) {
    return (
      <CaseAssertionForm
        {...editor}
        {...selection}
        placementLabel={selection.entry.scope === "inline" ? inlineLabel : "After run"}
        onDirtyChange={onDirtyChange}
        onBack={() => {
          setSelection(null);
          onDirtyChange(false);
        }}
        onAdd={onAdd}
      />
    );
  }
  return (
    <div className="grid min-h-0 pt-4">
      <EvalAddChoices
        searchLabel="Search assertions"
        placementGroups={{ inline: inlineLabel, "whole-run": "After run" }}
        filter={filter}
        allowRouteChecks={allowRouteChecks}
        authorableKinds={authorableKinds}
        onSelect={(entry) => {
          const result = createEdit(entry.choice);
          if (result) setSelection({ entry, result });
        }}
      />
    </div>
  );
}
