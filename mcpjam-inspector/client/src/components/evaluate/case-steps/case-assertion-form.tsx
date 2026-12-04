import { useState } from "react";
import {
  areAllChecksValid,
  CheckDraftBoundary,
  CheckRow,
} from "@/components/evals/checks-section";
import type { EvalAddEntry } from "@/components/evals/eval-add-catalog";
import { EvaluatorEditorLayout } from "@/components/evals/evaluator-library/evaluator-editor-layout";
import type { AvailableTool } from "@/components/evals/step-fields";
import { getWidgetAssertionGap } from "@/components/evals/widget-step-validation";
import { isAssertStep, isWidgetAssertion } from "@/shared/steps";
import { safeResolveMatchOptions } from "../case-scorecard/case-scorecard-model";
import { AssertionEditor } from "./case-step-body";
import {
  ROUTE_CHECK_DESCRIPTION,
  setCasePredicates,
  updateStep,
  type CaseStepsDraft,
  type DraftEdit,
  type EditResult,
} from "./case-step-edits";
import { RoleControl } from "./case-step-parts";

function focusFormHeading(heading: HTMLHeadingElement | null) {
  heading?.focus();
}

export function CaseAssertionForm({
  entry,
  result,
  draft,
  suiteDefaultMatchOptions,
  placementLabel,
  availableTools,
  checkPolicy,
  onDirtyChange,
  onBack,
  onAdd,
}: {
  entry: EvalAddEntry;
  result: EditResult;
  draft: CaseStepsDraft;
  suiteDefaultMatchOptions: CaseStepsDraft["matchOptions"];
  placementLabel: string;
  availableTools: AvailableTool[];
  checkPolicy: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onBack: () => void;
  onAdd: (edit: DraftEdit) => void;
}) {
  const [preview] = useState(() => result.edit(draft));
  const [step, setStep] = useState(() => {
    const id = result.routeToolId ?? result.openKey?.split(":")[1];
    const added = preview.steps.find((item) => item.id === id);
    return added && isAssertStep(added) ? added : undefined;
  });
  const [predicate, setPredicate] = useState(() =>
    result.openKey?.startsWith("case:")
      ? preview.predicates?.list.at(-1)
      : undefined,
  );
  const [argumentMatching, setArgumentMatching] = useState(
    () => preview.matchOptions?.argumentMatching,
  );
  const matchingMode =
    safeResolveMatchOptions(suiteDefaultMatchOptions, {
      ...preview.matchOptions,
      argumentMatching,
    }).argumentMatching ?? "partial";
  const [invalidFields, setInvalidFields] = useState(false);
  const [tried, setTried] = useState(false);
  const route =
    entry.choice.kind === "route-check" ? entry.choice.routeKind : null;
  const assertion = step?.assertion ?? predicate;
  const widget =
    assertion && isWidgetAssertion(assertion) ? assertion : undefined;
  const widgetGap = widget ? getWidgetAssertionGap(widget) : null;

  const add = () => {
    setTried(true);
    if (invalidFields || widgetGap) return;
    if (
      assertion &&
      !isWidgetAssertion(assertion) &&
      !areAllChecksValid([assertion])
    )
      return;
    onAdd((current) => {
      let next = result.edit(current);
      if (step) next = updateStep(next, step);
      if (predicate)
        next = setCasePredicates(next, (list) => [
          ...list.slice(0, -1),
          predicate,
        ]);
      if (argumentMatching !== preview.matchOptions?.argumentMatching) {
        next = {
          ...next,
          matchOptions: { ...next.matchOptions, argumentMatching },
        };
      }
      return next;
    });
  };

  return (
    <EvaluatorEditorLayout
      inDialog
      draftNotice="Adds to your case draft."
      cancelLabel="Back to assertions"
      action="Add assertion"
      onCancel={onBack}
      onSubmit={add}
      disabled={invalidFields}
      error={tried ? (widgetGap ?? undefined) : undefined}
    >
      <div className="space-y-1">
        <h3
          ref={focusFormHeading}
          tabIndex={-1}
          className="text-sm font-semibold outline-none"
        >
          {entry.label}
        </h3>
        <p className="text-xs text-muted-foreground">{placementLabel}</p>
      </div>
      {route ? (
        <p className="text-sm text-muted-foreground">
          {ROUTE_CHECK_DESCRIPTION[route]}
        </p>
      ) : null}
      <CheckDraftBoundary
        onValidityChange={(invalid) => {
          setInvalidFields(invalid);
          if (invalid) onDirtyChange(true);
        }}
      >
        {step ? (
          <AssertionEditor
            step={step}
            actionId={null}
            actions={[]}
            fixedPlacement
            availableTools={availableTools}
            readOnly={false}
            checkPolicy={checkPolicy && !result.routeToolId}
            showAllErrors={tried}
            caseMatching={{
              value: matchingMode,
              onChange: (mode) => {
                setArgumentMatching(mode);
                onDirtyChange(true);
              },
            }}
            onChange={(next) => {
              setStep(next);
              onDirtyChange(true);
            }}
          />
        ) : predicate ? (
          <div className="space-y-3">
            {checkPolicy ? (
              <RoleControl
                predicate={predicate}
                readOnly={false}
                onChange={(next) => {
                  setPredicate(next);
                  onDirtyChange(true);
                }}
              />
            ) : null}
            <CheckRow
              noun="assertion"
              embedded
              paper
              predicate={predicate}
              availableTools={[
                ...new Set(availableTools.map((tool) => tool.name)),
              ]}
              readOnly={false}
              showAllErrors={tried}
              onChange={(next) => {
                setPredicate(next);
                onDirtyChange(true);
              }}
            />
          </div>
        ) : null}
      </CheckDraftBoundary>
    </EvaluatorEditorLayout>
  );
}
