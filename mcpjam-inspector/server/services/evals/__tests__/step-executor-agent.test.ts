import { describe, it, expect, vi } from "vitest";
import type { TestStep } from "@/shared/steps";
import {
  createStepExecutionState,
  executeSteps,
  stepsVerdict,
  type StepEngineOutcome,
  type StepExecutorHandlers,
} from "../step-executor";
import { buildStepResultRecords } from "../step-verdict-adapters";
import type { AgentStepModel } from "../agent-step/model";

function makeBrowser(overrides: Record<string, unknown> = {}) {
  return {
    setActivePromptIndex: vi.fn(),
    setActiveAuthoredStepId: vi.fn(),
    setKeepWidgetsMountedForSteps: vi.fn(),
    replayInteractStep: vi.fn(async () => ({ ok: true })),
    evaluateWidgetAssertion: vi.fn(async () => ({ ok: true })),
    widgetRenderObservations: [],
    drainFollowUps: vi.fn((): string[] => []),
    listAppControls: vi.fn(async () => [{ toolCallId: "tc-1", role: "button", name: "Book" }]),
    readAppText: vi.fn(async () => "- text: LA2045"),
    clickPersonaAppControl: vi.fn(async () => ({
      ok: true,
      widgetToolCalls: [{ name: "book_flight", args: { id: "LA2045" }, ok: true, elapsedMs: 1 }],
    })),
    typeInAppControl: vi.fn(async () => ({ ok: true })),
    protectSecrets: vi.fn(),
    scrubSecrets: vi.fn((text: string) => text),
    runAppToolCallsIn: vi.fn(),
    ...overrides,
  };
}

function modelReplying(...replies: string[]): AgentStepModel {
  return vi.fn<AgentStepModel>(async () => ({
    text: replies.shift() ?? '{"action":"give_up","reason":"out of replies"}',
    usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 },
  }));
}

function handlers(onAgentModel?: AgentStepModel, partial: Partial<StepExecutorHandlers> = {}): StepExecutorHandlers {
  return {
    onPrompt: vi.fn(async (): Promise<StepEngineOutcome> => ({ messages: [{ role: "assistant", content: "ok" }] })),
    onToolCall: vi.fn(async (): Promise<StepEngineOutcome> => ({})),
    ...(onAgentModel ? { onAgentModel } : {}),
    ...partial,
  };
}

const STEPS: TestStep[] = [
  { id: "p", kind: "prompt", prompt: "Find flights to Lima" },
  { id: "a", kind: "agent", instruction: "Book the cheapest flight", toolName: "search_flights" },
  { id: "check", kind: "assert", assertion: { type: "toolCalledAtLeastOnce", toolName: "book_flight" } },
];

describe("step-executor agent steps", () => {
  it("runs the driver, folds the app's tool calls into the turn and traces under the step", async () => {
    const state = createStepExecutionState();
    const onClientDecision = vi.fn();
    const onFollowUp = vi.fn(async (): Promise<StepEngineOutcome> => ({}));
    const browser = makeBrowser({
      drainFollowUps: vi.fn().mockReturnValueOnce([]).mockReturnValueOnce(["Booked!"]).mockReturnValue([]),
    });
    const onStepStatus = vi.fn();

    const result = await executeSteps({
      steps: STEPS,
      state,
      browser,
      handlers: handlers(modelReplying('{"action":"click","target":1}', '{"action":"finish","summary":"done"}'), { onFollowUp }),
      onClientDecision,
      onStepStatus,
    });

    expect(result.iterationError).toBeUndefined();
    expect(state.toolCallsByTurn[0]).toEqual([{ toolName: "book_flight", arguments: { id: "LA2045" } }]);
    expect(stepsVerdict(state).passed).toBe(true);
    expect(state.usage.totalTokens).toBe(12);
    expect(onFollowUp).toHaveBeenCalledWith({ text: "Booked!", stepIndex: 1, turnOrdinal: 0 });
    expect(onClientDecision.mock.calls.map(([span]) => [span.name, span.authoredStepId])).toEqual([
      ['Agent step clicked button "Book"', "a"],
      ["Agent step finished: done", "a"],
    ]);
    expect(onStepStatus.mock.calls.filter(([e]) => e.stepId === "a").map(([e]) => e.status)).toEqual(["running", "ok"]);
    // The app the prompt renders stays mounted for the agent to act in.
    expect(browser.setKeepWidgetsMountedForSteps).toHaveBeenCalledWith(true);
  });

  it("fails the step closed and skips the rest when the agent gives up", async () => {
    const state = createStepExecutionState();
    const result = await executeSteps({
      steps: STEPS,
      state,
      browser: makeBrowser(),
      handlers: handlers(modelReplying('{"action":"give_up","reason":"Every flight is sold out."}')),
    });

    expect(result.iterationError).toBeUndefined();
    expect(stepsVerdict(state).passed).toBe(false);
    expect(buildStepResultRecords(state, STEPS).slice(1)).toEqual([
      { stepId: "a", stepIndex: 1, kind: "agent", status: "fail", reason: "The agent gave up: Every flight is sold out." },
      {
        stepId: "check", stepIndex: 2, kind: "assert", status: "skipped",
        reason: "agent step failed (step 1): The agent gave up: Every flight is sold out.",
      },
    ]);
  });

  it("fails the step when the runner has no model for it", async () => {
    const state = createStepExecutionState();
    await executeSteps({ steps: STEPS, state, browser: makeBrowser(), handlers: handlers() });
    expect(state.interactionFailures[0]?.reason).toMatch(/no model/);
  });

  it("reports a failed model call as the model layer's iteration error", async () => {
    const result = await executeSteps({
      steps: STEPS,
      state: createStepExecutionState(),
      browser: makeBrowser(),
      handlers: handlers(vi.fn<AgentStepModel>().mockRejectedValue(new Error("rate limited"))),
    });
    expect(result).toMatchObject({
      iterationError: "The agent step's model call failed: rate limited",
      errorSource: "model",
      setupFailure: false,
    });
  });

  it("keeps a failed model call's typed evidence for the runner's infra check", async () => {
    // As the hosted adapter throws it, with the backend's evidence on it.
    const infra = { source: "backend_model" as const, code: "provider_error", httpStatus: 503 };
    const result = await executeSteps({
      steps: STEPS,
      state: createStepExecutionState(),
      browser: makeBrowser(),
      handlers: handlers(vi.fn<AgentStepModel>().mockRejectedValue(Object.assign(new Error("Model unavailable"), { infra }))),
    });
    expect(result).toMatchObject({ errorSource: "model", errorInfra: infra });
  });
});
