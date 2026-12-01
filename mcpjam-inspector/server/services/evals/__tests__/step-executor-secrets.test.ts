import { describe, expect, it, vi } from "vitest";
import type { InputAnswer } from "@mcpjam/sdk/contract";
import type { TestStep } from "@/shared/steps";
import { createStepExecutionState, executeSteps, type StepExecutorHandlers } from "../step-executor";
import { buildStepResultRecords } from "../step-verdict-adapters";
import type { AgentStepSecrets } from "../agent-step/secrets";

const PIN = "pin-7d2f9c41";
const pinField = { role: { role: "textbox", name: "PIN" } };
const typePin = (text: string): TestStep => ({
  id: "type",
  kind: "interact",
  toolName: "sign_in",
  action: { kind: "type", target: pinField, text },
});
const CALL: TestStep = { id: "call", kind: "toolCall", serverName: "files", toolName: "sign_in", arguments: {} };

function makeBrowser() {
  return {
    setActivePromptIndex: vi.fn(),
    setActiveAuthoredStepId: vi.fn(),
    setKeepWidgetsMountedForSteps: vi.fn(),
    replayInteractStep: vi.fn(async () => ({ ok: true })),
    evaluateWidgetAssertion: vi.fn(async () => ({ ok: true })),
    widgetRenderObservations: [],
    drainFollowUps: vi.fn((): string[] => []),
    protectSecrets: vi.fn(),
  };
}

function makeHandlers(): StepExecutorHandlers {
  return { onPrompt: vi.fn(async () => ({})), onToolCall: vi.fn(async () => ({})) };
}

const reading = (values: Record<string, string>) =>
  vi.fn<AgentStepSecrets>(async (names) => new Map(names.flatMap((name) => (name in values ? [[name, values[name]!]] : []))));

async function run(steps: TestStep[], options: { inputAnswers?: InputAnswer[]; projectSecrets?: AgentStepSecrets; repliesAnsweredElsewhere?: boolean } = {}) {
  const browser = makeBrowser();
  const handlers = makeHandlers();
  const state = createStepExecutionState();
  const onStepStatus = vi.fn();
  const result = await executeSteps({ steps, state, browser, handlers, onStepStatus, ...options });
  return { browser, handlers, state, result, onStepStatus };
}

describe("a case's project secrets", () => {
  it("types a named secret's value, with the placeholder as what the step records", async () => {
    const projectSecrets = reading({ PIN });
    const { browser, result } = await run([typePin("{{secret:PIN}}")], { projectSecrets });

    expect(result.iterationError).toBeUndefined();
    expect(projectSecrets).toHaveBeenCalledExactlyOnceWith(["PIN"]);
    // Typed, it is protected but images are kept until it is.
    expect(browser.protectSecrets).toHaveBeenCalledExactlyOnceWith([{ name: "PIN", value: PIN }], undefined);
    expect(browser.replayInteractStep).toHaveBeenCalledExactlyOnceWith(
      "sign_in",
      { kind: "type", target: pinField, text: PIN },
      "{{secret:PIN}}",
    );
  });

  it.each([
    {
      label: "a typed value",
      steps: [typePin("{{secret:?}}")],
      inputAnswers: [],
      message: 'The value typed into "PIN" is still {{secret:?}}. Replace it with {{secret:NAME}}, naming a project secret, then run the case again.',
    },
    {
      label: "a reply",
      steps: [CALL],
      inputAnswers: [{ message: "PIN?", action: "accept", content: { pin: "{{secret:?}}" } }] satisfies InputAnswer[],
      message: 'The reply to "PIN?" is still {{secret:?}}. Replace it with {{secret:NAME}}, naming a project secret, then run the case again.',
    },
  ])("fails the iteration before any step when $label is still {{secret:?}}", async ({ steps, inputAnswers, message }) => {
    const projectSecrets = reading({ PIN });
    const { browser, handlers, state, result, onStepStatus } = await run(steps, { inputAnswers, projectSecrets });

    expect(result).toMatchObject({ iterationError: message, errorSource: "setup", setupFailure: true });
    expect(handlers.onToolCall).not.toHaveBeenCalled();
    expect(browser.replayInteractStep).not.toHaveBeenCalled();
    expect(projectSecrets).not.toHaveBeenCalled();
    expect(buildStepResultRecords(state, steps)).toEqual([
      expect.objectContaining({ stepId: steps[0]!.id, status: "skipped", reason: message }),
    ]);
    expect(onStepStatus).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ stepId: steps[0]!.id, status: "skipped" }));
  });

  it.each([
    {
      label: "the run can't read project secrets",
      options: {},
      message: "This run can't read project secrets, so the case can't use {{secret:PIN}}. Run the case on MCPJam from a project environment that has PIN.",
    },
    {
      label: "the environment has no such secret",
      options: { projectSecrets: reading({}) },
      message: "The project environment has no secret named PIN, so the case can't use {{secret:PIN}}. Add it to the environment, then run the case again.",
    },
    {
      label: "a harness answers the reply",
      options: { projectSecrets: reading({ PIN }), repliesAnsweredElsewhere: true },
      message: "The reply to \"PIN?\" uses {{secret:PIN}}, which MCPJam can't fill in for a harness yet. Run the case on a host without a harness.",
    },
  ])("fails the iteration before any call when $label", async ({ options, message }) => {
    const inputAnswers: InputAnswer[] = [{ message: "PIN?", action: "accept", content: { pin: "{{secret:PIN}}" } }];
    const { handlers, result } = await run([CALL], { inputAnswers, ...options });

    expect(result).toMatchObject({ iterationError: message, setupFailure: true });
    expect(handlers.onToolCall).not.toHaveBeenCalled();
  });

  it("leaves a case with no placeholders as it was", async () => {
    const projectSecrets = reading({ PIN });
    const steps = [typePin("window seat"), CALL];
    const inputAnswers: InputAnswer[] = [{ message: "PIN?", action: "accept", content: { pin: "1234" } }];
    const { browser, handlers, result } = await run(steps, { inputAnswers, projectSecrets, repliesAnsweredElsewhere: true });

    expect(result).toEqual({ state: expect.anything(), setupFailure: false });
    expect(projectSecrets).not.toHaveBeenCalled();
    expect(browser.protectSecrets).not.toHaveBeenCalled();
    expect(browser.replayInteractStep).toHaveBeenCalledExactlyOnceWith("sign_in", (steps[0] as Extract<TestStep, { kind: "interact" }>).action);
    expect(handlers.onToolCall).toHaveBeenCalledOnce();
  });
});

describe("an assert step on a pinned call that echoes a reply's secret", () => {
  it("keeps the secret out of the reason it records", async () => {
    const state = createStepExecutionState();
    const echoed = { content: [{ type: "text", text: `signed in with ${PIN}` }] };
    await executeSteps({
      steps: [CALL, { id: "check", kind: "assert", assertion: { type: "toolResultMatches", toolName: "sign_in", patterns: ["^approved$"] } }],
      state,
      browser: makeBrowser(),
      inputAnswers: [{ tool: "sign_in", action: "accept", content: { pin: "{{secret:PIN}}" } }],
      projectSecrets: reading({ PIN }),
      handlers: {
        onPrompt: vi.fn(async () => ({})),
        onToolCall: vi.fn(async () => ({
          toolCalls: [{ toolName: "sign_in", arguments: {} }],
          pinnedCall: { toolCallId: "pinned-0", result: echoed, isError: false },
        })),
      },
    });
    const [check] = state.assertionResults;
    expect(check).toMatchObject({ stepId: "check", passed: false });
    expect(check!.reason).toContain("{{secret:PIN}}");
    expect(JSON.stringify(state.assertionResults)).not.toContain(PIN);
  });
});
