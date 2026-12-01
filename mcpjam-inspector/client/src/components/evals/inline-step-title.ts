import {
  isAssertStep,
  isPromptStep,
  isToolCallStep,
  isWidgetAssertion,
  type TestStep,
} from "@/shared/steps";

export function inlineStepTitle(
  step: TestStep,
  inlineInspector: boolean,
  fallbackTitle: string,
): string {
  if (isPromptStep(step)) return "Prompt";
  if (isToolCallStep(step)) return step.toolName;
  if (
    isAssertStep(step) &&
    !isWidgetAssertion(step.assertion) &&
    step.assertion.type === "toolCalledWith"
  ) {
    return "Exact argument match";
  }
  if (
    inlineInspector &&
    isAssertStep(step) &&
    !isWidgetAssertion(step.assertion) &&
    step.assertion.type === "responseContains"
  ) {
    return "Response contains expected text";
  }
  return fallbackTitle;
}
