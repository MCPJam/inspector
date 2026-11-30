import type { BrowserSessionContext } from "../browser-session-context";
import { sharedInterfaceAppsEnabled, sharedInterfaceEnabled } from "../../utils/shared-client-rollout";
import { withQuestionPresenter } from "./input-answers";
import { withModelToolApprovals } from "./model-tool-approvals";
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
    modelToolApprovals?: unknown;
    requireToolApproval: boolean;
    signal?: AbortSignal;
  },
): ReturnType<typeof executeSteps> {
  const hasApprovals = params.steps.some((step) => step.kind === "toolCall" && step.approval);
  const hasModelApprovals = options.modelToolApprovals !== undefined;
  if ((!options.eligible && !hasModelApprovals) || !await sharedInterfaceEnabled(options.bearer)) {
    return executeSteps(params);
  }
  await browser.startWorkspace({
    host: options.host,
    servers: options.servers,
    discoverApps: options.eligible && await sharedInterfaceAppsEnabled(options.bearer),
    hasClientDecisions: options.hasSavedAnswers || hasApprovals || hasModelApprovals,
    signal: options.signal,
  });
  if (!options.hasSavedAnswers && !hasApprovals && !hasModelApprovals) return executeSteps(params);
  return withQuestionPresenter(
    options.eligible && options.hasSavedAnswers
      ? (request, expected) => browser.performClientAction({
          control: { kind: "question", request }, expected,
        }, options.signal)
      : undefined,
    () => withModelToolApprovals({
      rules: options.modelToolApprovals,
      selectedServerIds: options.servers.map(({ id }) => id),
      requireToolApproval: options.requireToolApproval,
      browser,
      onDecision: params.onClientDecision,
    }, () => executeSteps({
      ...params,
      ...(options.eligible && { onScriptedApproval: (step, approved) => browser.performClientAction({
        control: {
          kind: "approval",
          requestId: step.id,
          toolName: step.toolName,
          input: step.arguments,
        },
        expected: approved,
      }, options.signal) }),
    })),
  );
}
