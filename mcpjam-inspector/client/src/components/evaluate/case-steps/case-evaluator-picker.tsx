import type { PredicateKind } from "@mcpjam/sdk/contract";
import type {
  EvalAddChoice,
  EvalAddEntry,
} from "@/components/evals/eval-add-catalog";
import { EVAL_CODE_EVALUATORS_FLAG } from "@/components/evals/code-grading/code-grading-flags";
import { CaseEvaluatorLibraryButton } from "@/components/evals/evaluator-library/evaluator-library-dialog";
import { useEvaluatorLibraryEnabled } from "@/components/evals/evaluator-library/evaluator-library-flag";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { EvalAddChoices, EvalAddDrawer } from "../case-spine/assertion-drawer";
import { ADD_SMALL, ADD_WIDE } from "./case-step-parts";

type Placement =
  | { kind: "rail"; lastStep?: number }
  | { kind: "step"; number: number }
  | { kind: "afterRun" };

export function CaseEvaluatorPicker({
  placement,
  authorableKinds,
  onSelect,
}: {
  placement: Placement;
  authorableKinds?: readonly PredicateKind[];
  onSelect: (choice: EvalAddChoice) => void;
}) {
  const enabled = useEvaluatorLibraryEnabled();
  const codeEnabled = useFeatureFlagEnabled(EVAL_CODE_EVALUATORS_FLAG) === true;
  const rail = placement.kind === "rail";
  const afterRun = placement.kind === "afterRun";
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
        allowRouteChecks={rail || afterRun}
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
          render: (_method, { close }) => (
            <div className="grid min-h-0 pt-4">
              <EvalAddChoices
                searchLabel="Search assertions"
                placementGroups={{
                  inline: inlineLabel,
                  "whole-run": "After run",
                }}
                filter={filter}
                allowRouteChecks={rail || afterRun}
                authorableKinds={authorableKinds}
                onSelect={(choice) => {
                  onSelect(choice);
                  close(true);
                }}
              />
            </div>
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
