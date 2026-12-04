/**
 * A web client case's steps go to the vendor's page of the prompt step before
 * them, run once, and close with the next prompt or the end of the case.
 * Drives the real step executor with a recorded claude.ai tree.
 *
 * Evidence: fixture (a recorded claude.ai tree), not a live vendor.
 */
import { describe, expect, it, vi } from "vitest";
import type { RunnerBrowserInteractionStep } from "@/shared/eval-trace";
import type { TestStep } from "@/shared/steps";
import { claudeWebPageModule } from "../../../utils/harness/real-ui/claude-web";
import { CLAUDE_APP_TREE } from "../../../utils/harness/real-ui/__tests__/claude-app-tree.fixture";
import { pollUntil, type PageDriver } from "../../../utils/harness/real-ui/page-driver";
import type { HeldWebTurn } from "../../web-clients/run-web-client-turn";
import type { TurnCall } from "../../web-clients/turn-calls";
import { createStepExecutionState, executeSteps } from "../step-executor";
import { createWebTurnSteps } from "../web-turn-steps";

function heldTurn(turnId: string, calls: TurnCall[] = []) {
  const driver = {
    kind: "playwright",
    canEvaluate: false,
    playwrightSelectors: true,
    navigate: vi.fn(),
    url: async () => "https://claude.ai/chat/1",
    evaluate: vi.fn(),
    waitFor: pollUntil,
    click: vi.fn(),
    type: vi.fn(),
    press: vi.fn(),
    readText: async () => undefined,
    pointer: vi.fn(async () => undefined),
    accessibilityTree: async () => CLAUDE_APP_TREE,
  } satisfies PageDriver;
  const release = vi.fn(async () => undefined);
  const held: HeldWebTurn = { turnId, driver, module: claudeWebPageModule, calls: () => calls, release };
  return { held, driver, release };
}

function evalBrowser() {
  return {
    replayInteractStep: vi.fn(async () => ({ ok: true })),
    evaluateWidgetAssertion: vi.fn(async () => ({ ok: true })),
    setKeepWidgetsMountedForSteps: vi.fn(),
    setActivePromptIndex: vi.fn(),
    setActiveAuthoredStepId: vi.fn(),
    widgetRenderObservations: [],
    drainFollowUps: async () => [] as string[],
    browserInteractionSteps: [] as RunnerBrowserInteractionStep[],
    listAppControls: vi.fn(async () => null),
    readAppText: vi.fn(async () => null),
    clickPersonaAppControl: vi.fn(async () => ({ ok: true })),
    typeInAppControl: vi.fn(async () => ({ ok: true })),
    protectSecrets: vi.fn(),
    scrubSecrets: vi.fn((text: string) => text),
    runAppToolCallsIn: vi.fn(),
  };
}

const EDIT = { kind: "click" as const, target: { role: { role: "button", name: "Edit" } } };

describe("web turn steps", () => {
  it("runs each step once, on the page of the prompt before it, and closes each page", async () => {
    const steps = createWebTurnSteps({ settleMs: 0 });
    const browser = evalBrowser();
    const first = heldTurn("turn-1");
    const second = heldTurn("turn-2");
    const testSteps: TestStep[] = [
      { id: "p1", kind: "prompt", prompt: "draw it" },
      { id: "i1", kind: "interact", toolName: "create_view", action: EDIT },
      { id: "p2", kind: "prompt", prompt: "draw it again" },
      { id: "a2", kind: "assert", assertion: { kind: "textVisible", toolName: "create_view", text: "Server" } },
    ] as TestStep[];
    const handlers = {
      onPrompt: vi.fn(async ({ turnOrdinal }: { turnOrdinal: number }) => {
        // As the eval driver does: the last prompt's page closes before this turn runs.
        await steps.release();
        steps.hold({ ...(turnOrdinal === 0 ? first : second).held, promptIndex: turnOrdinal }, browser);
        return { messages: [], toolCalls: [] };
      }),
      onToolCall: vi.fn(),
    };

    const result = await executeSteps({
      steps: testSteps,
      state: createStepExecutionState(),
      browser: steps.route(browser),
      handlers,
    });
    await steps.release();

    expect(result.iterationError).toBeUndefined();
    expect(browser.replayInteractStep).not.toHaveBeenCalled();
    expect(browser.evaluateWidgetAssertion).not.toHaveBeenCalled();
    expect(first.driver.pointer).toHaveBeenCalledTimes(1);
    expect(second.driver.pointer).not.toHaveBeenCalled();
    expect(browser.browserInteractionSteps.map((step) => [step.turnId, step.promptIndex, step.authoredStepId])).toEqual([
      ["turn-1", 0, "i1"],
      ["turn-2", 1, "a2"],
    ]);
    expect(first.release).toHaveBeenCalled();
    expect(second.release).toHaveBeenCalled();
  });

  it("fails a step when no prompt's page is open", async () => {
    const steps = createWebTurnSteps();
    const outcome = await steps.route(evalBrowser()).replayInteractStep("create_view", EDIT);
    expect(outcome).toEqual({ ok: false, reason: expect.stringContaining("The vendor's page isn't open") });
  });

  it("gives a step the calls MCPJam forwarded while it ran", async () => {
    const steps = createWebTurnSteps({ settleMs: 0 });
    const browser = evalBrowser();
    const calls: TurnCall[] = [];
    const turn = heldTurn("turn-1", calls);
    turn.driver.pointer.mockImplementation(async () => {
      calls.push({
        ledgerEntryId: "l1",
        toolName: "save_checkpoint",
        arguments: { id: "c1" },
        at: Date.now(),
        outcome: { isError: false, result: { content: [] }, at: Date.now() },
      });
    });
    steps.hold({ ...turn.held, promptIndex: 0 }, browser);
    const outcome = await steps.route(browser).replayInteractStep("create_view", EDIT);
    expect(outcome.widgetToolCalls).toEqual([
      expect.objectContaining({ name: "save_checkpoint", args: { id: "c1" }, ok: true, result: { content: [] } }),
    ]);
  });

  it("leaves agent steps to the eval browser, which finds no App for a web turn", async () => {
    const steps = createWebTurnSteps({ settleMs: 0 });
    const browser = evalBrowser();
    await expect(steps.route(browser).listAppControls("create_view")).resolves.toBeNull();
    expect(browser.listAppControls).toHaveBeenCalledWith("create_view");
  });
});
