import type { BrowserSessionContext } from "../browser-session-context";
import { sharedInterfaceAppsEnabled, sharedInterfaceEnabled } from "../../utils/shared-client-rollout";
import { withQuestionPresenter } from "./input-answers";
import { executeSteps } from "./step-executor";

export async function executeStepsWithClientControls(
  params: Parameters<typeof executeSteps>[0],
  browser: BrowserSessionContext,
  options: {
    bearer: string;
    eligible: boolean;
    hasSavedAnswers: boolean;
    host: Parameters<BrowserSessionContext["startWorkspace"]>[0]["host"];
    servers: readonly { id: string; name: string }[];
    signal?: AbortSignal;
  },
): ReturnType<typeof executeSteps> {
  const hasApprovals = params.steps.some((step) => step.kind === "toolCall" && step.approval);
  if (!options.eligible || !await sharedInterfaceEnabled(options.bearer)) {
    return executeSteps(params);
  }
  const discoverApps = await sharedInterfaceAppsEnabled(options.bearer);
  try {
    await browser.startWorkspace({
      host: options.host,
      servers: options.servers,
      discoverApps,
      hasClientDecisions: options.hasSavedAnswers || hasApprovals,
      signal: options.signal,
    });
  } catch {
    if (options.signal?.aborted || params.isAborted?.()) {
      return { state: params.state, cancelled: true, setupFailure: false };
    }
    return {
      state: params.state,
      iterationError: "Could not open the client workspace for this iteration.",
      setupFailure: false,
    };
  }
  if (!options.hasSavedAnswers && !hasApprovals) return executeSteps(params);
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
