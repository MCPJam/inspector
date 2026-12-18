import {
  MAX_SCRIPTED_STEP_TEXT_CHARS,
  MAX_SCRIPTED_WAIT_MS,
  trimmedField,
  type ElementLocator,
} from "@/shared/scripted-steps";
import {
  isAssertStep,
  isInteractStep,
  isWidgetAssertion,
  WIDGET_ASSERTION_LABELS,
  type InteractAction,
  type InteractStep,
  type TestStep,
  type WidgetAssertion,
} from "@/shared/steps";
import { agentStepGap } from "../evaluate/case-steps/agent-step-model";

/**
 * The authoring gap in a widget step (`interact`, or an `assert` carrying a
 * `WidgetAssertion`), or null when it is complete — phrased for the blocked
 * Save/Run tooltip.
 *
 * These mirror the backend `assertValidSteps` rules (mcpjam-backend
 * `convex/lib/steps.ts`). The editor seeds every widget step with placeholder
 * fields it cannot fill for the user — `toolName: ""`, `target: { testId: "" }`
 * — so without this gate an untouched step reaches `createTestCase` and the
 * mutation rejects the whole save with a raw `ConvexError` (Sentry CONVEX-1PD,
 * CONVEX-1P2). Keep in lockstep with `assertValidInteractStep` /
 * `assertValidWidgetAssertion`.
 */
export function getWidgetStepGap(step: TestStep): string | null {
  if (step.kind === "agent") return agentStepGap(step);
  if (isInteractStep(step)) return getInteractStepGap(step);
  if (
    isAssertStep(step) &&
    typeof step.assertion === "object" &&
    step.assertion !== null &&
    isWidgetAssertion(step.assertion)
  ) {
    return getWidgetAssertionGap(step.assertion);
  }
  return null;
}

const tooLong = (value: unknown): boolean =>
  typeof value === "string" && value.length > MAX_SCRIPTED_STEP_TEXT_CHARS;

/**
 * Mirrors the discriminants of `interactActionSchema` (`@mcpjam/sdk/contract`).
 */
const INTERACT_ACTION_KINDS: readonly InteractAction["kind"][] = [
  "click",
  "type",
  "key",
  "scroll",
  "wait",
];

function getInteractStepGap(step: InteractStep): string | null {
  // Stored blobs reach the editor cast, never parsed, so `action` can arrive
  // missing or carrying a kind this editor has no fields for. Settle that
  // before the label reads `action.kind`.
  const a = step.action as InteractAction | undefined;
  if (!a || typeof a !== "object" || !INTERACT_ACTION_KINDS.includes(a.kind)) {
    return "Pick an action for the interact step.";
  }
  const label = `${a.kind} step`;
  if (!trimmedField(step.toolName)) {
    return `Pick a view (tool) for the ${label}.`;
  }
  switch (a.kind) {
    case "click":
      return getLocatorGap(a.target, label);
    case "type":
      return (
        getLocatorGap(a.target, label) ??
        (tooLong(a.text)
          ? `Shorten the typed text to ${MAX_SCRIPTED_STEP_TEXT_CHARS} characters or fewer.`
          : null)
      );
    case "key":
      return trimmedField(a.key) ? null : "Enter a key for the key step.";
    case "scroll":
      return a.amount === undefined ||
        (Number.isInteger(a.amount) && a.amount >= 1)
        ? null
        : "Scroll amount must be a whole number of 1 or more.";
    case "wait":
      return Number.isInteger(a.ms) && a.ms >= 1 && a.ms <= MAX_SCRIPTED_WAIT_MS
        ? null
        : `Wait must be a whole number of milliseconds between 1 and ${MAX_SCRIPTED_WAIT_MS}.`;
  }
}

export function getWidgetAssertionGap(a: WidgetAssertion): string | null {
  // `isWidgetAssertion` only asserts that `kind` is a string, so an unknown one
  // has no label — and would otherwise fall past the switch as "complete".
  const name = WIDGET_ASSERTION_LABELS[a.kind];
  if (!name) return "Pick a type for the widget assertion.";
  const label = name.toLowerCase();
  if (!trimmedField(a.toolName)) {
    return `Pick a view (tool) for the ${label} assertion.`;
  }
  switch (a.kind) {
    case "textVisible":
      if (!trimmedField(a.text))
        return "Enter the text the assertion looks for.";
      return tooLong(a.text)
        ? `Shorten the expected text to ${MAX_SCRIPTED_STEP_TEXT_CHARS} characters or fewer.`
        : null;
    case "elementVisible":
    case "elementHidden":
      return getLocatorGap(a.target, `${label} assertion`);
    case "inputValue":
      return (
        getLocatorGap(a.target, `${label} assertion`) ??
        (tooLong(a.equals)
          ? `Shorten the expected value to ${MAX_SCRIPTED_STEP_TEXT_CHARS} characters or fewer.`
          : null)
      );
    case "widgetToolCalled":
      return trimmedField(a.calledToolName)
        ? null
        : "Enter the tool name the view is expected to call.";
    case "viewToolReturned":
      if (!trimmedField(a.viewToolName))
        return "Enter the name of the view tool to call.";
      return (a.fields === undefined) === (a.contains === undefined)
        ? "Set either the fields or the text the view tool should return."
        : null;
  }
}

/**
 * A locator needs at least one reference point, and every field it does carry
 * must be non-empty. Both halves matter: `{}` fails the backend's
 * "at least one of" check, while `{ testId: "" }` (the editor's placeholder) and
 * `{ role: { role: "" } }` clear that check and fail its per-field non-empty
 * ones — a truthy `role` object satisfies the bundle but an empty ARIA role
 * string does not.
 */
function getLocatorGap(
  loc: ElementLocator | undefined,
  label: string,
): string | null {
  const gap = `Pick an element target for the ${label}.`;
  if (!loc || typeof loc !== "object") return gap;
  for (const value of [loc.text, loc.css, loc.testId]) {
    if (value !== undefined && !trimmedField(value)) return gap;
  }
  if (loc.role !== undefined) {
    if (typeof loc.role !== "object" || loc.role === null) return gap;
    if (!trimmedField(loc.role.role)) return gap;
  }
  // Past those checks a present field is a usable one, so "carries at least
  // one" is just "at least one is set".
  const hasReferencePoint = [loc.role, loc.text, loc.css, loc.testId].some(
    (value) => value !== undefined,
  );
  return hasReferencePoint ? null : gap;
}
