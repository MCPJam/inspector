/**
 * A web client case's steps go to the vendor's page of the prompt step before
 * them, run once, and close with the next prompt or the end of the case.
 * Drives the real step executor with a recorded claude.ai tree, and the eval
 * browser's own secrets guard.
 *
 * Evidence: fixture (a recorded claude.ai tree), not a live vendor.
 */
import { describe, expect, it, vi } from "vitest";
import { MCPClientManager } from "@mcpjam/sdk";
import type { RunnerBrowserInteractionStep } from "@/shared/eval-trace";
import type { TestStep } from "@/shared/steps";
import { createBrowserSessionContext } from "../../browser-session-context";
import { createSessionSecrets } from "../../browser-session-secrets";
import { claudeWebPageModule } from "../../../utils/harness/real-ui/claude-web";
import { CLAUDE_APP_TREE } from "../../../utils/harness/real-ui/__tests__/claude-app-tree.fixture";
import { pollUntil, type PageDriver } from "../../../utils/harness/real-ui/page-driver";
import type { HeldWebTurn } from "../../web-clients/run-web-client-turn";
import type { TurnCall } from "../../web-clients/turn-calls";
import { createStepExecutionState, executeSteps } from "../step-executor";
import { createWebTurnSteps, webTurnStepsFor } from "../web-turn-steps";

/** A held claude.ai turn; `tree` is what the page shows now, `capturable` lets its pictures through, and `appsBefore` counts Apps earlier prompts drew. */
function heldTurn(
  turnId: string,
  calls: TurnCall[] = [],
  page: { tree?: () => string; capturable?: boolean; appsBefore?: number } = {},
) {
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
    fillRef: vi.fn(async (_ref: string, _text: string) => undefined),
    screenshot: vi.fn(async () => ({ mediaType: "image/jpeg" as const, data: new Uint8Array([0xff, 0xd8]) })),
    accessibilityTree: async () => page.tree?.() ?? CLAUDE_APP_TREE,
  } satisfies PageDriver;
  const release = vi.fn(async () => undefined);
  const module = { ...claudeWebPageModule, captureSafe: async () => page.capturable === true };
  const held: HeldWebTurn = {
    turnId,
    driver,
    module,
    ...(page.appsBefore !== undefined ? { appsBefore: page.appsBefore } : {}),
    calls: () => calls,
    release,
  };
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
    secrets: createSessionSecrets(),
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

  it("fails a step rather than act on an App an earlier prompt in the chat drew", async () => {
    const steps = createWebTurnSteps({ settleMs: 0, appWaitMs: 0 });
    const browser = evalBrowser();
    // The chat went on from prompt 1, whose App is the only one on the page.
    const second = heldTurn("turn-2", [], { appsBefore: 1 });
    steps.hold({ ...second.held, promptIndex: 1 }, browser);
    const outcome = await steps.route(browser).replayInteractStep("create_view", EDIT);
    expect(outcome).toMatchObject({ ok: false, reason: expect.stringContaining("from the prompt before this step") });
    expect(second.driver.pointer).not.toHaveBeenCalled();
  });

  it("fails a step when no prompt's page is open", async () => {
    const steps = createWebTurnSteps();
    const outcome = await steps.route(evalBrowser()).replayInteractStep("create_view", EDIT);
    expect(outcome).toEqual({ ok: false, reason: expect.stringContaining("The vendor's page isn't open") });
  });

  it("notes a call still running when its step ends, and gives it to the step it answers by", async () => {
    const steps = createWebTurnSteps({ settleMs: 0 });
    const browser = evalBrowser();
    const calls: TurnCall[] = [];
    const turn = heldTurn("turn-1", calls);
    const exported: TurnCall = { ledgerEntryId: "l1", toolName: "export", arguments: {}, at: 0 };
    turn.driver.pointer.mockImplementationOnce(async () => {
      exported.at = Date.now();
      calls.push(exported);
    });
    steps.hold({ ...turn.held, promptIndex: 0 }, browser);
    const route = steps.route(browser);

    const first = await route.replayInteractStep("create_view", EDIT);
    expect(first).toEqual({ ok: true, traceNote: expect.stringMatching(/^The step made app tool call "export", still running after \d+ ms$/) });
    exported.outcome = { isError: false, result: { content: [] }, at: Date.now() };
    const second = await route.replayInteractStep("create_view", EDIT);
    expect(second.widgetToolCalls).toEqual([expect.objectContaining({ name: "export", ok: true })]);
    expect(second.traceNote).toBeUndefined();
    expect(browser.browserInteractionSteps.map((step) => step.widgetToolCalls?.length ?? 0)).toEqual([0, 1]);
  });

  it("stops waiting for the App as soon as the run is stopped", async () => {
    const stop = new AbortController();
    const steps = createWebTurnSteps({ settleMs: 0, signal: stop.signal });
    const browser = evalBrowser();
    const turn = heldTurn("turn-1", [], { tree: () => '- main [ref=e1]:\n  - paragraph [ref=e2]: Drawing' });
    steps.hold({ ...turn.held, promptIndex: 0 }, browser);
    const started = Date.now();
    const pending = steps.route(browser).replayInteractStep("create_view", EDIT);
    setTimeout(() => stop.abort(), 50);
    expect(await pending).toEqual({ ok: false, reason: "The run was stopped before this step finished." });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(turn.driver.pointer).not.toHaveBeenCalled();
    await steps.release();
  });

  it("holds the vendor's page only for a web client case with a step on its App", () => {
    const interact: TestStep = { id: "i", kind: "interact", toolName: "create_view", action: EDIT };
    const widgetAssert: TestStep = { id: "a", kind: "assert", assertion: { kind: "textVisible", toolName: "create_view", text: "Server" } };
    const agent: TestStep = { id: "g", kind: "agent", instruction: "Click Edit" };
    expect(webTurnStepsFor("claude-web", [interact])).toBeDefined();
    expect(webTurnStepsFor("chatgpt-web", [widgetAssert])).toBeDefined();
    expect(webTurnStepsFor("claude-web", [agent])).toBeUndefined();
    expect(webTurnStepsFor("claude-code", [interact])).toBeUndefined();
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

describe("a project secret typed on the vendor's page", () => {
  const PIN = "pin-7d2f9c41";

  it("is recorded as its placeholder, scrubbed from calls and reasons, and stops pictures from the typing on", async () => {
    // The eval browser's real session: its secrets guard is the one under test.
    const session = await createBrowserSessionContext({ mcpClientManager: new MCPClientManager() });
    const steps = createWebTurnSteps({ settleMs: 0 });
    const calls: TurnCall[] = [];
    let typed = "";
    const field = () => CLAUDE_APP_TREE.replace('- button "Edit" [ref=f14e10]', `- textbox "PIN" [ref=f14e11]: ${typed}\n            - button "Edit" [ref=f14e10]`);
    const turn = heldTurn("turn-1", calls, { tree: field, capturable: true });
    // The App shows what was typed, and sends it on in a tool call whose result repeats it.
    turn.driver.fillRef.mockImplementation(async (_ref: string, text: string) => {
      typed = text;
      calls.push({
        ledgerEntryId: "l1",
        toolName: "sign_in",
        arguments: { pin: text },
        at: Date.now(),
        outcome: { isError: false, result: { content: [{ type: "text", text: `Signed in with ${text}` }] }, at: Date.now() },
      });
    });
    const testSteps: TestStep[] = [
      { id: "p1", kind: "prompt", prompt: "sign me in" },
      { id: "c1", kind: "interact", toolName: "create_view", action: EDIT },
      { id: "t1", kind: "interact", toolName: "create_view", action: { kind: "type", target: { role: { role: "textbox", name: "PIN" } }, text: "{{secret:PIN}}" } },
      { id: "a1", kind: "assert", assertion: { kind: "inputValue", toolName: "create_view", target: { role: { role: "textbox", name: "PIN" } }, equals: "0000" } },
    ];
    const state = createStepExecutionState();
    const result = await executeSteps({
      steps: testSteps,
      state,
      browser: steps.route(session),
      projectSecrets: async (names) => new Map(names.map((name) => [name, PIN])),
      handlers: {
        onPrompt: vi.fn(async () => {
          steps.hold({ ...turn.held, promptIndex: 0 }, session);
          return { messages: [], toolCalls: [] };
        }),
        onToolCall: vi.fn(),
      },
    });
    await steps.release();

    // The vendor's field got the value; nothing recorded or returned holds it.
    expect(turn.driver.fillRef).toHaveBeenCalledWith("f14e11", PIN);
    const recorded = session.browserInteractionSteps;
    expect(recorded.map((step) => [step.authoredStepId, step.text, Boolean(step.screenshotBase64)])).toEqual([
      ["c1", undefined, true],
      ["t1", "{{secret:PIN}}", false],
      ["a1", undefined, false],
    ]);
    expect(recorded[1]?.widgetToolCalls).toEqual([
      expect.objectContaining({
        args: { pin: "{{secret:PIN}}" },
        result: { content: [{ type: "text", text: "Signed in with {{secret:PIN}}" }] },
      }),
    ]);
    expect(recorded[2]?.assertion).toEqual({ type: "inputValue", passed: false, reason: expect.stringContaining('holds "{{secret:PIN}}"') });
    expect(result.iterationError).toBeUndefined();
    expect(JSON.stringify(recorded)).not.toContain(PIN);
    expect(JSON.stringify(state)).not.toContain(PIN);

    // A later reply's picture of the vendor's page is not kept either.
    const later = session.secrets.keep({ screenshotBase64: "/9g=", locatorLabel: `Page showing ${PIN}` });
    expect(later).toEqual({ locatorLabel: "Page showing {{secret:PIN}}" });
  });
});
