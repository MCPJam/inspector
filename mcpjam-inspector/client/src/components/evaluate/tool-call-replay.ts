import { promptTurnsToSteps } from "@/shared/steps";
import type { EvalCase } from "../evals/types";

/** Mirrors the runner's eligibility for replay without a model. */
export function canReplayToolCalls(
  testCase: Pick<EvalCase, "steps" | "promptTurns">,
): boolean {
  const steps = testCase.steps ?? promptTurnsToSteps(testCase.promptTurns ?? []);
  return (
    !steps.some((step) => step.kind === "agent") &&
    steps.some(
      (step) =>
        step.kind === "toolCall" ||
        (step.kind === "prompt" && (step.recordedToolCalls?.length ?? 0) > 0),
    )
  );
}
