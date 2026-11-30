import type { BrowserSessionContext } from "../browser-session-context";
import { sharedInterfaceEnabled } from "../../utils/shared-client-rollout";
import { withQuestionPresenter } from "./input-answers";
import { executeSteps } from "./step-executor";

export async function executeStepsWithClientControls(
  params: Parameters<typeof executeSteps>[0],
  browser: BrowserSessionContext,
  options: {
    bearer: string;
    eligible: boolean;
    hasSavedAnswers: boolean;
    signal?: AbortSignal;
  },
): ReturnType<typeof executeSteps> {
  const hasApprovals = params.steps.some((step) => step.kind === "toolCall" && step.approval);
  if (!options.eligible || (!options.hasSavedAnswers && !hasApprovals) ||
      !await sharedInterfaceEnabled(options.bearer)) {
    return executeSteps(params);
  }
  return withQuestionPresenter(
    options.hasSavedAnswers
      ? (request, expected) => browser.performClientAction({
          control: { kind: "question", request }, expected,
        }, options.signal)
      : undefined,
    () => executeSteps({
      ...params,
      onScriptedApproval: (step, approved) => browser.performClientAction({
        control: {
          kind: "approval",
          requestId: step.id,
          toolName: step.toolName,
          input: step.arguments,
        },
        expected: approved,
      }, options.signal),
    }),
  );
}
