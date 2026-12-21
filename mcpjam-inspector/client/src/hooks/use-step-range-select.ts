import { useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";

export type StepRangeCopyState = "idle" | "success" | "error";

interface UseStepRangeSelectOptions<TStep> {
  /** The steps currently rendered, in flow order. */
  orderedSteps: readonly TStep[];
  /** Select mode ends on its own when this turns false (no steps, other tab). */
  available: boolean;
  /** Copies the given steps, already in flow order; resolves to success. */
  copySteps: (steps: TStep[]) => Promise<boolean>;
}

/** What the select-mode toolbar needs from the hook. */
export interface StepRangeSelectControls {
  /** There are steps to select in the current view. */
  available: boolean;
  isSelecting: boolean;
  selectedCount: number;
  copyState: StepRangeCopyState;
  enter: () => void;
  exit: () => void;
  copySelected: () => Promise<void>;
}

interface CopyAttempt {
  state: StepRangeCopyState;
}

interface Selection<TStep> {
  steps: ReadonlySet<TStep>;
  // An anchor step rather than an index, so a step appended mid-selection
  // cannot shift the range.
  anchor: TStep | null;
  copy: CopyAttempt;
}

const NOT_COPIED: CopyAttempt = { state: "idle" };

/** Drops steps that left the list; returns the same object if none did. */
function pruneSelection<TStep>(
  selection: Selection<TStep>,
  orderedSteps: readonly TStep[],
): Selection<TStep> {
  const { anchor } = selection;
  const steps = new Set(
    orderedSteps.filter((step) => selection.steps.has(step)),
  );
  const stepsChanged = steps.size !== selection.steps.size;
  const anchorLeft = anchor !== null && !orderedSteps.includes(anchor);
  if (!stepsChanged && !anchorLeft) return selection;
  return {
    steps: stepsChanged ? steps : selection.steps,
    anchor: anchorLeft ? null : anchor,
    copy: stepsChanged ? NOT_COPIED : selection.copy,
  };
}

/**
 * Select mode for the OAuth and XAA debugger step lists: click a step to
 * toggle it, shift-click to add every step between it and the last one
 * clicked, then copy the selection in flow order. The copy result describes
 * the current selection, so it stays until that selection changes.
 */
export function useStepRangeSelect<TStep>({
  orderedSteps,
  available,
  copySteps,
}: UseStepRangeSelectOptions<TStep>) {
  // Null outside select mode.
  const [storedSelection, setSelection] = useState<Selection<TStep> | null>(
    null,
  );

  // Stored during render, not just derived: a step that leaves the list must
  // not be selected again if it comes back.
  const selection =
    available && storedSelection
      ? pruneSelection(storedSelection, orderedSteps)
      : null;
  if (selection !== storedSelection) setSelection(selection);

  const isSelecting = selection !== null;
  const selectedSteps = selection
    ? orderedSteps.filter((step) => selection.steps.has(step))
    : [];

  const enter = () =>
    setSelection({ steps: new Set(), anchor: null, copy: NOT_COPIED });

  const exit = () => setSelection(null);

  const toggle = (step: TStep, extendRange: boolean) => {
    setSelection((previous) => {
      if (!previous) return previous;
      const steps = new Set(previous.steps);
      const anchorIndex =
        previous.anchor === null ? -1 : orderedSteps.indexOf(previous.anchor);
      const stepIndex = orderedSteps.indexOf(step);
      if (extendRange && anchorIndex !== -1 && stepIndex !== -1) {
        const start = Math.min(anchorIndex, stepIndex);
        const end = Math.max(anchorIndex, stepIndex);
        for (const rangeStep of orderedSteps.slice(start, end + 1)) {
          steps.add(rangeStep);
        }
      } else if (steps.has(step)) {
        steps.delete(step);
      } else {
        steps.add(step);
      }
      return { steps, anchor: step, copy: NOT_COPIED };
    });
  };

  const copySelected = async () => {
    if (selectedSteps.length === 0) return;
    // A new object per attempt: if the selection changes, select mode ends or
    // another copy starts, this attempt is no longer current and is ignored.
    const attempt: CopyAttempt = { state: "idle" };
    setSelection((previous) => previous && { ...previous, copy: attempt });
    const success = await copySteps(selectedSteps);
    setSelection((previous) =>
      previous?.copy === attempt
        ? { ...previous, copy: { state: success ? "success" : "error" } }
        : previous,
    );
  };

  /**
   * Props that turn a step header into a selection checkbox while select mode
   * is on. Spread them after the header's own props; outside select mode they
   * are empty and the header keeps its expand/collapse behaviour.
   */
  const getStepHeaderProps = (step: TStep, label: string) => {
    if (!selection) return {};
    return {
      role: "checkbox",
      "aria-checked": selection.steps.has(step),
      "aria-expanded": undefined,
      "aria-label": `Select step ${label}`,
      onClick: (event: MouseEvent) => toggle(step, event.shiftKey),
      onMouseDown: (event: MouseEvent) => {
        if (event.shiftKey) event.preventDefault();
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.target !== event.currentTarget) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        toggle(step, event.shiftKey);
      },
    };
  };

  return {
    available,
    isSelecting,
    selectedCount: selectedSteps.length,
    copyState: selection?.copy.state ?? "idle",
    enter,
    exit,
    isSelected: (step: TStep) => selection?.steps.has(step) ?? false,
    copySelected,
    getStepHeaderProps,
  };
}
