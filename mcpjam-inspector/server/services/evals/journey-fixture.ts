import type { TestStep } from "@/shared/steps";
import {
  createStepExecutionState,
  executeSteps,
  type ExecuteStepsArgs,
  type StepExecutorHandlers,
} from "./step-executor";

export interface FixtureControl {
  seed(): Promise<void>;
  checkBaseline(): Promise<boolean>;
  checkOutcome(): Promise<boolean>;
  restore(): Promise<void>;
  checkRestoration(): Promise<boolean>;
}

function unsupported(): never {
  throw new Error("Unsupported fixture step");
}

// No browser session, model driver, event sink, transcript or recording callbacks.
const isolatedBrowser: ExecuteStepsArgs["browser"] = {
  widgetRenderObservations: [],
  setActivePromptIndex: () => undefined,
  setActiveAuthoredStepId: () => undefined,
  drainFollowUps: async () => [],
  setKeepWidgetsMountedForSteps: unsupported,
  replayInteractStep: unsupported,
  evaluateWidgetAssertion: unsupported,
  listAppControls: unsupported,
  readAppText: unsupported,
  clickPersonaAppControl: unsupported,
  typeInAppControl: unsupported,
  protectSecrets: unsupported,
  scrubSecrets: unsupported,
  runAppToolCallsIn: unsupported,
};

function call(toolName: string): TestStep {
  return {
    kind: "toolCall",
    id: toolName,
    serverName: "fixture",
    toolName,
    arguments: {},
  };
}

function evidence(toolName: string, verified: boolean) {
  return {
    toolCalls: [{ toolName, arguments: {} }],
    pinnedCall: {
      isError: false,
      result: { structuredContent: { verified: verified === true } },
    },
  };
}

async function runCheck(
  action: "seed" | "restore" | null,
  read: "baseline" | "outcome" | "restoration",
  onToolCall: StepExecutorHandlers["onToolCall"],
): Promise<boolean> {
  const state = createStepExecutionState();
  const steps: TestStep[] = [
    ...(action ? [call(action)] : []),
    call(read),
    {
      kind: "assert",
      id: "verify",
      assertion: {
        type: "toolResultMatches",
        toolName: read,
        path: "/verified",
        patterns: ["^true$"],
        role: "required",
      },
    },
  ];
  try {
    const result = await executeSteps({
      steps,
      state,
      browser: isolatedBrowser,
      handlers: { onPrompt: unsupported, onToolCall },
    });
    return (
      !result.iterationError &&
      !result.cancelled &&
      state.assertionResults.length === 1 &&
      state.assertionResults[0]?.passed === true
    );
  } catch {
    // Provider failures can contain private responses. Only the lifecycle verdict leaves here.
    return false;
  }
}

function setup(control: Pick<FixtureControl, "seed" | "checkBaseline">) {
  return runCheck("seed", "baseline", async ({ step }) => {
    if (step.toolName === "seed") {
      await control.seed();
      return {};
    }
    if (step.toolName !== "baseline") return unsupported();
    return evidence(step.toolName, await control.checkBaseline());
  });
}

function cleanup(
  control: Pick<FixtureControl, "restore" | "checkRestoration">,
) {
  return runCheck("restore", "restoration", async ({ step }) => {
    if (step.toolName === "restore") {
      await control.restore();
      return {};
    }
    if (step.toolName !== "restoration") return unsupported();
    return evidence(step.toolName, await control.checkRestoration());
  });
}

/** The provider already owns a durable obligation before this runner starts. */
export async function runFixtureIteration(
  control: FixtureControl,
  signal: AbortSignal,
  run: () => Promise<void>,
) {
  let outcome: "blocked" | "failed" | "verified" = "blocked";
  let restored: boolean;
  try {
    if (!signal.aborted && (await setup(control)) && !signal.aborted) {
      await run();
      const passed =
        !signal.aborted &&
        (await runCheck(null, "outcome", async ({ step }) => {
          if (step.toolName !== "outcome") return unsupported();
          return evidence(step.toolName, await control.checkOutcome());
        }));
      outcome = passed ? "verified" : "failed";
    }
  } finally {
    restored = await cleanup(control);
  }
  return { outcome, restored };
}
