import type { BrowserSessionContext } from "../browser-session-context";
import { sharedInterfaceAppsEnabled, sharedInterfaceEnabled } from "../../utils/shared-client-rollout";
import { ClientPageSetupError } from "../../utils/browser-harness/client-page-run";
import { clientPageAppsEnabled } from "./eval-client-page.js";
import {
  createClientDecisionLog,
  withClientDecisionLog,
  type ClientDecisionLog,
} from "./client-decisions";
import { withQuestionPresenter } from "./input-answers";
import { InvalidModelToolApprovalsError, withModelToolApprovals } from "./model-tool-approvals";
import { executeSteps } from "./step-executor";

type ClientControlOptions = {
  bearer: string;
  eligible: boolean;
  /**
   * The iteration is on the client page, which builds on the shared client
   * interface: its run read both at its start (`eval-client-page.ts`), so
   * the iteration doesn't read the interface again.
   */
  clientPage?: true;
  hasSavedAnswers: boolean;
  host: Parameters<BrowserSessionContext["startWorkspace"]>[0]["host"];
  servers: readonly { id: string; name: string }[];
  /** The case's `toolApprovals`, as the run payload carries them. */
  toolApprovals?: unknown;
  requireToolApproval: boolean;
  signal?: AbortSignal;
};

/**
 * Runs one iteration's steps with the client's side of it: saved replies,
 * approval rules and the decisions channel the decision checks grade. The
 * channel is opened only where the runner answers every question itself; a
 * harness host answers through its own proxy, so its checks fail closed.
 */
export async function executeStepsWithClientControls(
  params: Parameters<typeof executeSteps>[0],
  browser: BrowserSessionContext,
  options: ClientControlOptions,
): ReturnType<typeof executeSteps> {
  params = { ...params, abortSignal: options.signal ?? params.abortSignal };
  // A harness host answers questions through its own proxy, not this runner.
  if (!options.eligible) params = { ...params, repliesAnsweredElsewhere: true };
  const decisions = options.eligible ? createClientDecisionLog() : undefined;
  if (decisions) params.state.clientDecisionLog = decisions;
  return withClientDecisionLog(decisions, () =>
    runWithClientControls(
      {
        ...params,
        ...(decisions && {
          // A scripted toolCall step's approval is a decision too.
          onScriptedApproval: async (step, approved) => {
            decisions.approval({ server: step.serverName, tool: step.toolName, approved }, 0);
            await params.onScriptedApproval?.(step, approved);
          },
          // Each decision belongs to the step that was running when it came.
          onStepStatus: (event) => {
            if (event.status === "running") decisions.setActiveStep(event.stepId);
            params.onStepStatus?.(event);
          },
          onClientDecision: (span) => {
            const stepId = decisions.activeStep();
            params.onClientDecision?.(
              stepId && !span.authoredStepId ? { ...span, authoredStepId: stepId } : span,
            );
          },
        }),
      },
      browser,
      options,
      decisions,
    ));
}

async function runWithClientControls(
  params: Parameters<typeof executeSteps>[0],
  browser: BrowserSessionContext,
  options: ClientControlOptions,
  decisions: ClientDecisionLog | undefined,
): ReturnType<typeof executeSteps> {
  const hasApprovals = params.steps.some((step) => step.kind === "toolCall" && step.approval);
  const hasRules = options.toolApprovals !== undefined;
  // An agent step that can approve decides on the card the calls no rule
  // fits, so its case needs the card and the rules' driver without rules.
  const hasModelApprovals = hasRules || agentCanApprove(params.steps, options);
  if (!options.eligible && !hasModelApprovals) return executeSteps(params);
  if (!options.clientPage && !await sharedInterfaceEnabled(options.bearer)) {
    // No client interface to show a card on, but the case's rules still
    // decide its calls: a deny rule must keep its tool from running.
    return hasRules
      ? withCaseToolApprovals(params, undefined, options, decisions, () => executeSteps(params))
      : executeSteps(params);
  }
  const appsEnabled = options.clientPage ? clientPageAppsEnabled : sharedInterfaceAppsEnabled;
  const discoverApps = options.eligible && await appsEnabled(options.bearer);
  try {
    await browser.startWorkspace({
      host: options.host,
      servers: options.servers,
      discoverApps,
      hasClientDecisions: options.hasSavedAnswers || hasApprovals || hasModelApprovals,
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted || params.isAborted?.()) {
      return { state: params.state, cancelled: true, setupFailure: false };
    }
    // A run stops rather than show its client another way, as a swarm session does.
    if (error instanceof ClientPageSetupError) {
      return { state: params.state, iterationError: error.message, setupFailure: true };
    }
    return {
      state: params.state,
      iterationError: "Could not open the client workspace for this iteration.",
      setupFailure: false,
    };
  }
  if (!options.hasSavedAnswers && !hasApprovals && !hasModelApprovals) return executeSteps(params);
  return withQuestionPresenter(
    options.eligible && options.hasSavedAnswers
      ? (request, expected) => browser.performClientAction({
          control: { kind: "question", request }, expected,
        }, options.signal)
      : undefined,
    () => withCaseToolApprovals(params, browser, options, decisions, () => executeSteps({
      ...params,
      ...(options.eligible && {
        onScriptedApproval: async (step, approved) => {
          await browser.performClientAction({
            control: {
              kind: "approval",
              requestId: step.id,
              toolName: step.toolName,
              input: step.arguments,
            },
            expected: approved,
          }, options.signal);
          // Recorded once the card took the decision.
          await params.onScriptedApproval?.(step, approved);
        },
      }),
    })),
  );
}

/** Only where the runner makes the client's decisions itself, which a harness host makes through its own proxy. */
const agentCanApprove = (steps: Parameters<typeof executeSteps>[0]["steps"], options: ClientControlOptions) =>
  options.eligible && steps.some((step) => step.kind === "agent" && step.canApprove === true);

/** Runs the steps with the case's approval rules deciding the model's calls. */
function withCaseToolApprovals(
  params: Parameters<typeof executeSteps>[0],
  browser: BrowserSessionContext | undefined,
  options: ClientControlOptions,
  decisions: ClientDecisionLog | undefined,
  run: () => ReturnType<typeof executeSteps>,
): ReturnType<typeof executeSteps> {
  const names = new Map(options.servers.map(({ id, name }) => [id, name]));
  try {
    return withModelToolApprovals({
      rules: options.toolApprovals,
      selectedServerIds: options.servers.map(({ id }) => id),
      serverName: (serverId) => names.get(serverId),
      requireToolApproval: options.requireToolApproval,
      browser,
      onDecision: params.onClientDecision,
      ...(decisions && { decisions }),
      agentCanApprove: agentCanApprove(params.steps, options),
    }, run);
  } catch (error) {
    if (!(error instanceof InvalidModelToolApprovalsError)) throw error;
    return Promise.resolve({
      state: params.state,
      iterationError: error.message,
      setupFailure: false,
    });
  }
}
