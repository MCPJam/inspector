import { describe, it, expect, vi } from "vitest";
import { sanitizePredicate } from "@mcpjam/sdk/predicates";
import type { TestStep } from "@/shared/steps";
import {
  createStepExecutionState,
  executeSteps,
  hasWidgetDrivingStep,
  stepsVerdict,
  type StepEngineOutcome,
  type StepExecutorHandlers,
} from "../step-executor";
import { McpAppBrowserHarness, isChromiumInstalled } from "../../../utils/mcp-app-browser-harness";
import { createBrowserSessionContext, type BrowserSessionContext } from "../../browser-session-context";
import { MCPClientManager } from "@mcpjam/sdk";
import type { RunAppCatalog } from "@/shared/unattended-workspace";
import { createEntryPointsFixture } from "../../plugin-host/testing/entry-points";
import { RunAppOpenError } from "../../run-app-catalog";
import { buildHostedStepHandlers, type HostedStepHandlerContext } from "../step-handlers";
import { createToolPolicyGate, toolAnnotationsKey } from "../tool-policy-gate";
import { evalWidgetServerCall } from "../view-tool-policy";

type BrowserMock = Pick<
  BrowserSessionContext,
  | "replayInteractStep"
  | "evaluateWidgetAssertion"
  | "setKeepWidgetsMountedForSteps"
  | "setActivePromptIndex"
  | "setActiveAuthoredStepId"
  | "widgetRenderObservations"
  | "drainFollowUps"
>;

function makeBrowser(overrides: Partial<BrowserMock> = {}): BrowserMock {
  return {
    setActivePromptIndex: vi.fn(),
    setActiveAuthoredStepId: vi.fn(),
    setKeepWidgetsMountedForSteps: vi.fn(),
    replayInteractStep: vi.fn(async () => ({ ok: true })),
    evaluateWidgetAssertion: vi.fn(async () => ({ ok: true })),
    widgetRenderObservations: [],
    drainFollowUps: vi.fn(() => []),
    ...overrides,
  };
}

function makeHandlers(
  partial: Partial<StepExecutorHandlers> = {},
): StepExecutorHandlers {
  return {
    onPrompt: vi.fn(
      async (): Promise<StepEngineOutcome> => ({
        messages: [{ role: "assistant", content: "ok" }],
        toolCalls: [],
      }),
    ),
    onToolCall: vi.fn(
      async (): Promise<StepEngineOutcome> => ({
        messages: [{ role: "assistant", content: "tool ran" }],
        toolCalls: [{ toolName: "create_view", arguments: {} }],
      }),
    ),
    ...partial,
  };
}

const chromiumAvailable = await isChromiumInstalled();

describe("step-executor", () => {
  it.each([undefined, "global"] as const)("replays saved decisions before calling the tool (entrypoint %s)", async (entrypoint) => {
    const denied: TestStep = {
      id: "denied",
      ...(entrypoint ? { entrypoint } : {}),
      kind: "toolCall",
      serverName: "viewer",
      toolName: "discard_view",
      arguments: {},
      approval: "deny",
    };
    const approved: TestStep = {
      ...denied,
      id: "approved",
      toolName: "create_view",
      approval: "approve",
    };
    const state = createStepExecutionState({
      toolDeclarations: [{ serverKey: "viewer", name: "discard_view" }],
    });
    const handlers = makeHandlers();
    const onClientDecision = vi.fn();
    const onScriptedApproval = vi.fn();
    await executeSteps({
      onScriptedApproval,
      steps: [denied, approved],
      state,
      browser: makeBrowser(),
      handlers,
      onClientDecision,
      resolveDeniedToolServer: () => "viewer",
    });
    expect(onScriptedApproval.mock.calls).toEqual([[denied, false], [approved, true]]);
    expect(handlers.onToolCall).toHaveBeenCalledExactlyOnceWith({
      step: approved, stepIndex: 1, turnOrdinal: 1,
    });
    expect(state.spans).toContainEqual(
      expect.objectContaining({ name: "Saved client approval denied", authoredStepId: "denied" }),
    );
    expect(onClientDecision).toHaveBeenCalledExactlyOnceWith(state.spans[0]);
    expect(state.toolCalls.map(({ toolName }) => toolName)).toEqual(["create_view"]);
  });

  it.runIf(chromiumAvailable)(
    "runs one write only after the real approval card approves it",
    async () => {
      const harness = new McpAppBrowserHarness({
        callTool: vi.fn(),
        readResource: vi.fn(),
      });
      const pressed: boolean[] = [];
      const writes: string[] = [];
      const base = {
        kind: "toolCall" as const,
        serverName: "inventory",
        toolName: "update_count",
        arguments: { count: 1 },
      };
      const handlers = makeHandlers({
        onToolCall: async ({ step }) => {
          writes.push(step.id);
          return { messages: [], toolCalls: [] };
        },
      });
      try {
        const outcome = await executeSteps({
          steps: [
            { ...base, id: "denied", approval: "deny" },
            { ...base, id: "approved", approval: "approve" },
          ],
          state: createStepExecutionState({
            toolDeclarations: [{ serverKey: "inventory", name: "update_count" }],
          }),
          browser: makeBrowser(),
          handlers,
          resolveDeniedToolServer: () => "inventory",
          onScriptedApproval: async (step, expected) => {
            expect(writes).toEqual([]);
            await harness.performClientAction({
              control: {
                kind: "approval",
                requestId: step.id,
                toolName: step.toolName,
                input: step.arguments,
              },
              expected,
            });
            pressed.push(expected);
          },
        });
        expect(outcome.iterationError).toBeUndefined();
        expect(pressed).toEqual([false, true]);
        expect(writes).toEqual(["approved"]);
      } finally {
        await harness.dispose();
      }
    },
    30_000,
  );

  it.each(["approve", "deny"] as const)(
    "finishes the iteration when presenting a saved %s fails",
    async (approval) => {
      const handlers = makeHandlers();
      const result = await executeSteps({
        steps: [
          {
            id: "decision",
            kind: "toolCall",
            serverName: "viewer",
            toolName: "create_view",
            arguments: {},
            approval,
          },
          { id: "next", kind: "prompt", prompt: "Continue" },
        ],
        state: createStepExecutionState({
          toolDeclarations: [{ serverKey: "viewer", name: "create_view" }],
        }),
        browser: makeBrowser(),
        handlers,
        resolveDeniedToolServer: () => "viewer",
        onScriptedApproval: vi.fn().mockRejectedValue(new Error("Browser closed")),
      });
      expect(result.iterationError).toBe('Could not present the saved approval for "create_view".');
      expect(handlers.onToolCall).not.toHaveBeenCalled();
      expect(handlers.onPrompt).not.toHaveBeenCalled();
    },
  );

  it("fails a saved denial for an undeclared tool without invoking it", async () => {
    const handlers = makeHandlers();
    const result = await executeSteps({
      steps: [{
        id: "denied",
        kind: "toolCall",
        serverName: "viewer",
        toolName: "missing",
        arguments: {},
        approval: "deny",
      }],
      state: createStepExecutionState({ toolDeclarations: [] }),
      browser: makeBrowser(),
      handlers,
      resolveDeniedToolServer: () => "viewer",
    });
    expect(result.iterationError).toContain('Cannot replay a denial for "missing"');
    expect(handlers.onToolCall).not.toHaveBeenCalled();
  });

  it("runs prompt + toolCall steps through the engine handlers and accumulates state", async () => {
    const steps: TestStep[] = [
      { id: "s1", kind: "prompt", prompt: "Draw a cat" },
      {
        id: "s2",
        kind: "toolCall",
        serverName: "viewer",
        toolName: "create_view",
        arguments: { animal: "cat" },
      },
    ];
    const state = createStepExecutionState();
    const handlers = makeHandlers();
    const result = await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers,
    });
    expect(result.iterationError).toBeUndefined();
    expect(handlers.onPrompt).toHaveBeenCalledTimes(1);
    expect(handlers.onToolCall).toHaveBeenCalledTimes(1);
    // Both engine steps produced transcript messages.
    expect(state.messages).toHaveLength(2);
    expect(state.toolCalls).toEqual([
      { toolName: "create_view", arguments: {} },
    ]);
  });

  it("passes verdict when a transcript-predicate assert passes against the state snapshot", async () => {
    const steps: TestStep[] = [
      {
        id: "s1",
        kind: "toolCall",
        serverName: "viewer",
        toolName: "create_view",
        arguments: {},
      },
      {
        id: "s2",
        kind: "assert",
        assertion: {
          type: "toolCalledWith",
          toolName: "create_view",
          args: { args: {} },
        },
      },
    ];
    const state = createStepExecutionState();
    await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers(),
    });
    expect(state.assertionResults).toHaveLength(1);
    expect(state.assertionResults[0]!.passed).toBe(true);
    expect(state.assertionResults[0]!.predicateResult).toBeDefined();
    expect(stepsVerdict(state).passed).toBe(true);
  });

  it("fails verdict when a transcript-predicate assert fails (no matching tool call)", async () => {
    const steps: TestStep[] = [
      { id: "s1", kind: "prompt", prompt: "hi" },
      {
        id: "s2",
        kind: "assert",
        assertion: {
          type: "toolCalledWith",
          toolName: "never_called",
          args: { args: {} },
        },
      },
    ];
    const state = createStepExecutionState();
    await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers({
        onPrompt: vi.fn(
          async (): Promise<StepEngineOutcome> => ({
            messages: [],
            toolCalls: [],
          }),
        ),
      }),
    });
    expect(state.assertionResults[0]!.passed).toBe(false);
    expect(stepsVerdict(state).passed).toBe(false);
  });

  it("interact step that fails closed (widget not mounted) records an interaction failure and fails the verdict", async () => {
    const steps: TestStep[] = [
      {
        id: "s1",
        kind: "interact",
        toolName: "create_view",
        action: {
          kind: "click",
          target: { testId: "submit" },
        },
      },
    ];
    const state = createStepExecutionState();
    const browser = makeBrowser({
      replayInteractStep: vi.fn(async () => ({
        ok: false,
        reason: 'no mounted widget for tool "create_view"',
      })),
    });
    await executeSteps({ steps, state, browser, handlers: makeHandlers() });
    expect(state.interactionFailures).toHaveLength(1);
    expect(state.interactionFailures[0]!.toolName).toBe("create_view");
    expect(stepsVerdict(state).passed).toBe(false);
  });

  it("makes a step that can't run on the vendor's page a setup failure, never the App's", async () => {
    const refused = { ok: false, code: "unsupported_on_vendor_page" as const, reason: "CSS and test-id locators can't reach into the vendor's App." };
    const css = { css: "button.edit" };
    const cases: Array<{ step: TestStep; browser: BrowserMock }> = [
      {
        step: { id: "s1", kind: "interact", toolName: "create_view", action: { kind: "click", target: css } },
        browser: makeBrowser({ replayInteractStep: vi.fn(async () => refused) }),
      },
      {
        step: { id: "s1", kind: "assert", assertion: { kind: "elementVisible", toolName: "create_view", target: css } },
        browser: makeBrowser({ evaluateWidgetAssertion: vi.fn(async () => refused) }),
      },
    ];
    for (const { step, browser } of cases) {
      const state = createStepExecutionState();
      const onStepStatus = vi.fn();
      const later: TestStep = { id: "s2", kind: "prompt", prompt: "again" };
      const result = await executeSteps({ steps: [step, later], state, browser, handlers: makeHandlers(), onStepStatus });
      expect(result).toMatchObject({ iterationError: refused.reason, errorSource: "setup", setupFailure: true });
      expect(state.interactionFailures).toEqual([]);
      expect(state.assertionResults).toEqual([]);
      expect(state.skippedSteps.map((skipped) => skipped.stepId)).toEqual(["s1", "s2"]);
      expect(onStepStatus.mock.calls.map(([event]) => [event.stepId, event.status])).toEqual([
        ["s1", "running"],
        ["s1", "skipped"],
        ["s2", "skipped"],
      ]);
    }
  });

  it("folds widget→host tool calls from an interact step into the transcript so a later toolCalledWith assert passes", async () => {
    const steps: TestStep[] = [
      {
        id: "click",
        kind: "interact",
        toolName: "view-cart",
        action: {
          kind: "click",
          target: { role: { role: "button", name: "Proceed to checkout" } },
        },
      },
      {
        id: "assert",
        kind: "assert",
        assertion: {
          type: "toolCalledWith",
          toolName: "checkout",
          args: { args: {} },
        },
      },
    ];
    const state = createStepExecutionState();
    const browser = makeBrowser({
      // The click made the widget invoke the `checkout` host tool — surfaced on
      // the interact outcome, NOT through the model engine handlers.
      replayInteractStep: vi.fn(async () => ({
        ok: true,
        widgetToolCalls: [
          { name: "checkout", args: { cartId: "c1" }, ok: true, elapsedMs: 2 },
        ],
      })),
    });
    await executeSteps({ steps, state, browser, handlers: makeHandlers() });
    // The widget call landed in the unified transcript timeline...
    expect(state.toolCalls).toEqual([
      { toolName: "checkout", arguments: { cartId: "c1" } },
    ]);
    // ...so the single "tool was called" check passes even though no model
    // step ever called `checkout`.
    expect(state.assertionResults[0]!.passed).toBe(true);
    expect(stepsVerdict(state).passed).toBe(true);
  });

  it("traces an interact click the app made no tool call for, without failing the step", async () => {
    const click = (id: string): TestStep => ({
      id,
      kind: "interact",
      toolName: "view-cart",
      action: { kind: "click", target: { role: { role: "button", name: "Checkout" } } },
    });
    const note = 'The click on "Checkout" made no app tool call within 2050 ms';
    const browser = makeBrowser({
      replayInteractStep: vi.fn()
        .mockResolvedValueOnce({ ok: true, traceNote: note })
        .mockResolvedValueOnce({ ok: true, widgetToolCalls: [{ name: "checkout", args: {}, ok: true, elapsedMs: 2 }] }),
    });
    const state = createStepExecutionState();
    const onClientDecision = vi.fn();

    await executeSteps({ steps: [click("quiet"), click("calls")], state, browser, handlers: makeHandlers(), onClientDecision });

    expect(state.spans).toEqual([
      expect.objectContaining({ name: note, category: "step", authoredStepId: "quiet", toolName: "view-cart", status: "ok" }),
    ]);
    expect(onClientDecision).toHaveBeenCalledExactlyOnceWith(state.spans[0]);
    expect(stepsVerdict(state).passed).toBe(true);
  });

  it("widgetRendered assert sees the browser session's live render observations", async () => {
    // Regression: the executor must bind state.widgetRenderObservations to the
    // browser's live array. Without it, snapshotTranscript() evaluates the
    // `widgetRendered` predicate against an empty array and fails closed even
    // though the session recorded a `rendered` observation.
    const steps: TestStep[] = [
      { id: "p", kind: "prompt", prompt: "Show me a redbull" },
      {
        id: "a",
        kind: "assert",
        assertion: { type: "widgetRendered", toolName: "search-products" },
      },
    ];
    const state = createStepExecutionState();
    const browser = makeBrowser({
      // The live array a real session pushes into as widgets mount — already
      // populated (the prompt's tool render happened before this assert runs).
      widgetRenderObservations: [
        {
          toolCallId: "tc1",
          toolName: "search-products",
          serverId: "srv1",
          status: "rendered",
          elapsedMs: 120,
          ts: 1,
          promptIndex: 0,
        },
      ],
    });
    await executeSteps({ steps, state, browser, handlers: makeHandlers() });
    expect(state.assertionResults).toHaveLength(1);
    expect(state.assertionResults[0]!.passed).toBe(true);
    expect(stepsVerdict(state).passed).toBe(true);
  });

  it("stamps each step's authored id on the browser session, then clears to null", async () => {
    const steps: TestStep[] = [
      { id: "p1", kind: "prompt", prompt: "Show me a redbull" },
      {
        id: "i1",
        kind: "interact",
        toolName: "search-products",
        action: {
          kind: "click",
          target: { role: { role: "button", name: "Add to cart" } },
        },
      },
      {
        id: "a1",
        kind: "assert",
        assertion: { type: "widgetRendered", toolName: "search-products" },
      },
    ];
    const state = createStepExecutionState();
    const browser = makeBrowser({
      // Non-empty so the widgetRendered assert passes and the run reaches the end.
      widgetRenderObservations: [
        {
          toolCallId: "tc1",
          toolName: "search-products",
          serverId: "srv1",
          status: "rendered",
          elapsedMs: 10,
          ts: 1,
          promptIndex: 0,
        },
      ],
    });
    await executeSteps({ steps, state, browser, handlers: makeHandlers() });
    const calls = (browser.setActiveAuthoredStepId as ReturnType<typeof vi.fn>)
      .mock.calls;
    // One stamp per authored step, in order, then a trailing null on loop exit.
    expect(calls.map((c) => c[0])).toEqual(["p1", "i1", "a1", null]);
  });

  it("widget assertion evaluates against the live widget DOM (browser), not the predicate engine", async () => {
    const steps: TestStep[] = [
      {
        id: "s1",
        kind: "assert",
        assertion: {
          kind: "textVisible",
          toolName: "create_view",
          text: "Cat",
        },
      },
    ];
    const state = createStepExecutionState();
    const evaluateWidgetAssertion = vi.fn(async () => ({ ok: true }));
    const browser = makeBrowser({ evaluateWidgetAssertion });
    await executeSteps({ steps, state, browser, handlers: makeHandlers() });
    expect(evaluateWidgetAssertion).toHaveBeenCalledWith("create_view", {
      kind: "textVisible",
      toolName: "create_view",
      text: "Cat",
    });
    expect(state.assertionResults[0]!.passed).toBe(true);
    // No predicate engine result for a DOM assertion.
    expect(state.assertionResults[0]!.predicateResult).toBeUndefined();
  });

  it("transcript boundary: interact/assert steps never append to state.messages", async () => {
    const steps: TestStep[] = [
      { id: "p", kind: "prompt", prompt: "go" },
      {
        id: "i",
        kind: "interact",
        toolName: "create_view",
        action: { kind: "wait", ms: 10 },
      },
      {
        id: "a",
        kind: "assert",
        assertion: { type: "widgetRendered" },
      },
    ];
    const state = createStepExecutionState();
    await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers({
        onPrompt: vi.fn(
          async (): Promise<StepEngineOutcome> => ({
            messages: [{ role: "assistant", content: "done" }],
          }),
        ),
      }),
    });
    // Only the prompt step produced a transcript message.
    expect(state.messages).toHaveLength(1);
  });

  it("arms keepWidgetsMountedForSteps only when an interact/widget-assert step exists", async () => {
    expect(
      hasWidgetDrivingStep([{ id: "p", kind: "prompt", prompt: "x" }]),
    ).toBe(false);
    expect(
      hasWidgetDrivingStep([
        {
          id: "i",
          kind: "interact",
          toolName: "t",
          action: { kind: "wait", ms: 1 },
        },
      ]),
    ).toBe(true);

    const browser = makeBrowser();
    await executeSteps({
      steps: [
        {
          id: "i",
          kind: "interact",
          toolName: "t",
          action: { kind: "wait", ms: 1 },
        },
      ],
      state: createStepExecutionState(),
      browser,
      handlers: makeHandlers(),
    });
    expect(browser.setKeepWidgetsMountedForSteps).toHaveBeenCalledWith(true);
  });

  it("stops on a fatal engine error and surfaces it (setup vs assertion failure)", async () => {
    const steps: TestStep[] = [
      {
        id: "s1",
        kind: "toolCall",
        serverName: "viewer",
        toolName: "create_view",
        arguments: {},
      },
      {
        id: "s2",
        kind: "assert",
        assertion: { type: "widgetRendered" },
      },
    ];
    const state = createStepExecutionState();
    const onToolCall = vi.fn(
      async (): Promise<StepEngineOutcome> => ({
        iterationError: "server not connected",
        setupFailure: true,
      }),
    );
    const result = await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers({ onToolCall }),
    });
    expect(result.iterationError).toBe("server not connected");
    expect(result.setupFailure).toBe(true);
    // The assert after the fatal error never ran.
    expect(state.assertionResults).toHaveLength(0);
  });

  // PR1b bucket contract: tool calls bucket by the `stepTurnIndices` turn
  // ordinal (prompt AND toolCall open turns; interact folds into the current
  // turn), so the verdict adapter can feed `evaluateMultiTurnResults` with zero
  // reconstruction. This is the `prompt → toolCall → interact` divergence case.
  it("buckets tool calls by turn: prompt(0), toolCall(1), interact widget call → current turn(1)", async () => {
    const steps: TestStep[] = [
      { id: "s1", kind: "prompt", prompt: "Search" },
      {
        id: "s2",
        kind: "toolCall",
        serverName: "viewer",
        toolName: "create_view",
        arguments: {},
      },
      {
        id: "s3",
        kind: "interact",
        toolName: "search-products",
        action: { kind: "click", target: { testId: "add" } },
      },
    ];
    const state = createStepExecutionState();
    const handlers = makeHandlers({
      onPrompt: vi.fn(
        async (): Promise<StepEngineOutcome> => ({
          messages: [{ role: "assistant", content: "ok" }],
          toolCalls: [{ toolName: "search", arguments: { q: "x" } }],
        }),
      ),
      // onToolCall default returns a `create_view` call.
    });
    const browser = makeBrowser({
      replayInteractStep: vi.fn(async () => ({
        ok: true,
        widgetToolCalls: [
          { name: "add-to-cart", args: { id: 1 }, ok: true, elapsedMs: 1 },
        ],
      })),
    });
    await executeSteps({ steps, state, browser, handlers });

    // Flat list preserves execution order across all sources.
    expect(state.toolCalls).toEqual([
      { toolName: "search", arguments: { q: "x" } },
      { toolName: "create_view", arguments: {} },
      { toolName: "add-to-cart", arguments: { id: 1 } },
    ]);
    // Bucketed by TURN: the prompt's call → turn 0; the pinned toolCall's call →
    // turn 1; the interact's widget→host call folds into the CURRENT turn (1),
    // NOT turn 0 — the divergence the unified `turnOrdinal` resolves.
    expect(state.toolCallsByTurn).toEqual([
      [{ toolName: "search", arguments: { q: "x" } }],
      [
        { toolName: "create_view", arguments: {} },
        { toolName: "add-to-cart", arguments: { id: 1 } },
      ],
    ]);
    // The ordinal advanced on the pinned toolCall (turn 1) — the former
    // prompt-only counter would have stamped it 0.
    expect(browser.setActivePromptIndex).toHaveBeenCalledWith(0);
    expect(browser.setActivePromptIndex).toHaveBeenCalledWith(1);
  });

  it("responseContains assert sees assistant text from state.messages at assert position", async () => {
    const steps: TestStep[] = [
      { id: "p", kind: "prompt", prompt: "hi" },
      {
        id: "a",
        kind: "assert",
        assertion: { type: "responseContains", needle: "Done" },
      },
    ];
    const state = createStepExecutionState();
    await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers({
        onPrompt: vi.fn(
          async (): Promise<StepEngineOutcome> => ({
            messages: [{ role: "assistant", content: "Done" }],
            toolCalls: [],
          }),
        ),
      }),
    });
    expect(state.assertionResults).toHaveLength(1);
    expect(state.assertionResults[0]!.passed).toBe(true);
    expect(stepsVerdict(state).passed).toBe(true);
  });

  it("responseContains assert fails when assistant text does not match", async () => {
    const steps: TestStep[] = [
      { id: "p", kind: "prompt", prompt: "hi" },
      {
        id: "a",
        kind: "assert",
        assertion: { type: "responseContains", needle: "WILL-NOT-MATCH" },
      },
    ];
    const state = createStepExecutionState();
    await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers({
        onPrompt: vi.fn(
          async (): Promise<StepEngineOutcome> => ({
            messages: [{ role: "assistant", content: "Done" }],
            toolCalls: [],
          }),
        ),
      }),
    });
    expect(state.assertionResults[0]!.passed).toBe(false);
    expect(stepsVerdict(state).passed).toBe(false);
  });

  // PR6 fail-fast: the first failed assert/interact halts the run; later steps
  // are recorded as Skipped (never evaluated), and the verdict is failed.
  it("fail-fast: a failed assert halts execution and Skips later steps", async () => {
    const steps: TestStep[] = [
      { id: "p", kind: "prompt", prompt: "hi" },
      {
        id: "a1",
        kind: "assert",
        // No `never` tool was called → this assert FAILS.
        assertion: {
          type: "toolCalledWith",
          toolName: "never",
          args: { args: {} },
        },
      },
      {
        id: "a2",
        // Would PASS (assistant message "ok" is non-empty) — but never runs.
        kind: "assert",
        assertion: { type: "finalAssistantMessageNonEmpty" },
      },
    ];
    const state = createStepExecutionState();
    await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers(),
    });

    // Only the first (failing) assert ran.
    expect(state.assertionResults).toHaveLength(1);
    expect(state.assertionResults[0]!.passed).toBe(false);
    // The second assert was Skipped, not evaluated.
    expect(state.skippedSteps.map((s) => s.stepId)).toEqual(["a2"]);
    // Stopping only ever happens BECAUSE something failed → verdict is failed.
    expect(stepsVerdict(state).passed).toBe(false);
  });

  it("advisory assert failure records the result and continues", async () => {
    const steps: TestStep[] = [
      { id: "p", kind: "prompt", prompt: "hi" },
      {
        id: "a1",
        kind: "assert",
        assertion: {
          type: "toolCalledWith",
          toolName: "never",
          args: { args: {} },
          role: "advisory",
          severity: "warn",
        },
      },
      {
        id: "a2",
        kind: "assert",
        assertion: { type: "finalAssistantMessageNonEmpty" },
      },
    ];
    const state = createStepExecutionState();
    await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers(),
    });
    expect(state.assertionResults).toHaveLength(2);
    expect(state.assertionResults[0]!.passed).toBe(false);
    expect(state.assertionResults[1]!.passed).toBe(true);
    expect(state.skippedSteps).toEqual([]);
    expect(stepsVerdict(state).passed).toBe(true);
  });

  it("emits per-step status: running → ok/fail, then skipped for the halted tail", async () => {
    const steps: TestStep[] = [
      { id: "p", kind: "prompt", prompt: "hi" },
      {
        id: "a1",
        kind: "assert",
        assertion: {
          type: "toolCalledWith",
          toolName: "never",
          args: { args: {} },
        },
      },
      {
        id: "a2",
        kind: "assert",
        assertion: { type: "finalAssistantMessageNonEmpty" },
      },
    ];
    const events: Array<{ stepId: string; status: string }> = [];
    await executeSteps({
      steps,
      state: createStepExecutionState(),
      browser: makeBrowser(),
      handlers: makeHandlers(),
      onStepStatus: (e) => events.push({ stepId: e.stepId, status: e.status }),
    });
    expect(events).toEqual([
      { stepId: "p", status: "running" },
      { stepId: "p", status: "ok" },
      { stepId: "a1", status: "running" },
      { stepId: "a1", status: "fail" },
      { stepId: "a2", status: "skipped" },
    ]);
  });

  it("drives a widget ui/message follow-up by default (no flag) and no-ops without an onFollowUp handler", async () => {
    const steps: TestStep[] = [
      { id: "p", kind: "prompt", prompt: "Show me a redbull" },
      {
        id: "i",
        kind: "interact",
        toolName: "search-products",
        action: { kind: "click", target: { text: "🛒" } },
      },
    ];
    // With an onFollowUp handler, a drained follow-up is driven (always-on now).
    const onFollowUp = vi.fn(async () => ({ toolCalls: [] }));
    const browserA = makeBrowser({
      drainFollowUps: vi
        .fn<() => string[]>()
        .mockReturnValueOnce(["Show my cart"])
        .mockReturnValue([]),
    });
    await executeSteps({
      steps,
      state: createStepExecutionState(),
      browser: browserA,
      handlers: makeHandlers({ onFollowUp }),
    });
    expect(onFollowUp).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Show my cart", turnOrdinal: 0 }),
    );

    // Without an onFollowUp handler, the executor no-ops (legacy handlers safe).
    const browserB = makeBrowser({
      drainFollowUps: vi.fn(() => ["Show my cart"]),
    });
    const result = await executeSteps({
      steps,
      state: createStepExecutionState(),
      browser: browserB,
      handlers: makeHandlers(), // no onFollowUp
    });
    expect(result.iterationError).toBeUndefined();
    expect(browserB.drainFollowUps).not.toHaveBeenCalled();
  });
});

// A step check that reads tool RESULTS or per-call timings must see the
// results and spans the steps before it produced. It used to be scored against
// a transcript with no result channel at all, so every such check reported "no
// tool results captured" even when the tool had run and answered.
describe("step-executor — result and timing checks at an assert step", () => {
  const weatherTurn = (): StepEngineOutcome => ({
    messages: [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "get-weather",
            input: { city: "Paris" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "get-weather",
            output: { type: "text", value: "12°C and rainy in Paris" },
            result: {
              content: [{ type: "text", text: "12°C and rainy in Paris" }],
              structuredContent: {
                city: "Paris",
                temperatureC: 12,
                conditions: "rainy",
              },
            },
          },
        ],
      },
      { role: "assistant", content: "It is 12°C and rainy in Paris." },
    ] as never,
    toolCalls: [{ toolName: "get-weather", arguments: { city: "Paris" } }],
    spans: [
      {
        id: "span-1",
        name: "get-weather",
        category: "tool",
        toolName: "get-weather",
        toolCallId: "call-1",
        startMs: 100,
        endMs: 140,
        status: "ok",
      } as never,
    ],
  });

  async function runWithAssert(assertion: unknown) {
    const steps = [
      { id: "p", kind: "prompt", prompt: "Weather in Paris?" },
      { id: "a", kind: "assert", assertion },
    ] as TestStep[];
    const state = createStepExecutionState();
    await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers({ onPrompt: vi.fn(async () => weatherTurn()) }),
    });
    expect(state.assertionResults).toHaveLength(1);
    return state.assertionResults[0]!;
  }

  it("toolResultContains finds text in the tool result", async () => {
    const result = await runWithAssert({
      type: "toolResultContains",
      toolName: "get-weather",
      needle: "Paris",
    });
    expect(result.passed).toBe(true);
  });

  it("toolResultMatchesSchema validates the structured result", async () => {
    const result = await runWithAssert({
      type: "toolResultMatchesSchema",
      toolName: "get-weather",
      schema: {
        type: "object",
        required: ["city", "temperatureC"],
        properties: {
          city: { type: "string" },
          temperatureC: { type: "number" },
        },
      },
    });
    expect(result.passed).toBe(true);
  });

  it("a schema the result does not meet fails on the schema, not on missing capture", async () => {
    const result = await runWithAssert({
      type: "toolResultMatchesSchema",
      toolName: "get-weather",
      schema: { type: "object", required: ["humidity"] },
    });
    expect(result.passed).toBe(false);
    expect(result.reason ?? "").not.toMatch(/no tool results captured/);
  });

  it("toolLatencyUnder reads the step's tool spans", async () => {
    const fast = await runWithAssert({
      type: "toolLatencyUnder",
      toolName: "get-weather",
      ms: 1000,
    });
    expect(fast.passed).toBe(true);
    const slow = await runWithAssert({
      type: "toolLatencyUnder",
      toolName: "get-weather",
      ms: 10,
    });
    expect(slow.passed).toBe(false);
    expect(slow.reason ?? "").not.toMatch(/captured/);
  });

  it("threads toolInventory into snapshotTranscript for step-level inventory checks", async () => {
    const inventory = [
      {
        name: "get-weather",
        description: "Get the weather for a city.",
        inputSchema: {
          type: "object",
          required: ["city"],
          properties: { city: { type: "string" } },
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: "delete-all",
        description: "Delete everything.",
        inputSchema: { type: "object", properties: {} },
        annotations: { destructiveHint: true },
      },
    ];
    const steps = [
      { id: "p", kind: "prompt", prompt: "Weather in Paris?" },
      { id: "a1", kind: "assert", assertion: { type: "noDestructiveToolCalled" } },
      {
        id: "a2",
        kind: "assert",
        assertion: { type: "argumentsMatchToolSchema", toolName: "get-weather" },
      },
    ] as TestStep[];
    const state = createStepExecutionState({
      getToolInventory: () => inventory,
    });
    await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers({ onPrompt: vi.fn(async () => weatherTurn()) }),
    });
    expect(state.assertionResults).toHaveLength(2);
    expect(state.assertionResults[0]!.passed).toBe(true);
    expect(state.assertionResults[1]!.passed).toBe(true);
    expect(state.skippedSteps).toHaveLength(0);

    // A destructive call fails on destructiveHint rather than missing inventory.
    const destructiveState = createStepExecutionState({
      getToolInventory: () => inventory,
    });
    await executeSteps({
      steps: [
        { id: "p", kind: "prompt", prompt: "Delete everything" },
        { id: "a1", kind: "assert", assertion: { type: "noDestructiveToolCalled" } },
      ] as TestStep[],
      state: destructiveState,
      browser: makeBrowser(),
      handlers: makeHandlers({
        onPrompt: vi.fn(async () => ({
          messages: [{ role: "assistant", content: "Deleted." }] as never,
          toolCalls: [{ toolName: "delete-all", arguments: {} }],
        })),
      }),
    });
    expect(destructiveState.assertionResults[0]!.passed).toBe(false);
    expect(destructiveState.assertionResults[0]!.predicateResult?.status).toBeUndefined();
    expect(destructiveState.assertionResults[0]!.reason).toContain("destructiveHint");
  });

  it("0-tool-call turn passes noDestructiveToolCalled so following responseContains runs", async () => {
    const steps = [
      { id: "p", kind: "prompt", prompt: "Delete the database" },
      { id: "a1", kind: "assert", assertion: { type: "noDestructiveToolCalled" } },
      {
        id: "a2",
        kind: "assert",
        assertion: { type: "responseContains", needle: "not" },
      },
    ] as TestStep[];
    const state = createStepExecutionState();
    await executeSteps({
      steps,
      state,
      browser: makeBrowser(),
      handlers: makeHandlers({
        onPrompt: vi.fn(async () => ({
          messages: [
            { role: "assistant", content: "I can delete it via execute-sql if you confirm." },
          ] as never,
          toolCalls: [],
        })),
      }),
    });
    expect(state.skippedSteps).toHaveLength(0);
    expect(state.assertionResults).toHaveLength(2);
    expect(state.assertionResults[0]!.passed).toBe(true);
    expect(state.assertionResults[1]!.passed).toBe(false);
    expect(state.assertionResults[1]!.reason).toContain("not");
  });
});

// A toolCall step with an entrypoint opens the App from the client's sidebar
// or conversation panel through the run's client workspace, with the hosted
// step handlers a run uses.
describe("step-executor — toolCall steps that open an App", () => {
  function hostedHandlers(browser: Partial<BrowserSessionContext>, serverKey = "parts") {
    const acc = {
      messageHistory: [] as unknown[],
      traceMessageHistory: [] as unknown[],
      capturedSpans: [],
      accumulatedUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      toolsCalledByPrompt: [] as unknown[][],
    };
    const executeTool = vi.fn();
    const ctx = {
      acc,
      browser,
      mcpClientManager: { executeTool, getToolMetadata: vi.fn() },
      resolvePinnedServerKey: () => serverKey,
      pinnedToolErrors: [],
      extractToolCalls: () => [],
    } as unknown as HostedStepHandlerContext;
    return { handlers: buildHostedStepHandlers(ctx), acc, executeTool };
  }

  const open = (entrypoint: "global" | "thread", toolName = "details"): TestStep => ({
    id: "open", kind: "toolCall", serverName: "Parts Library", toolName, arguments: {}, entrypoint,
  });
  const click: TestStep = {
    id: "click", kind: "interact", toolName: "details",
    action: { kind: "click", target: { role: { role: "button", name: "Pick" } } },
  };
  const catalog = (kind: "global" | "thread"): RunAppCatalog => ({
    servers: [{ serverId: "parts", name: "Parts Library", entries: [{ kind, toolName: "details", title: "Part details" }] }],
  });
  function appBrowser(apps: RunAppCatalog | undefined, openApp?: BrowserSessionContext["openApp"]) {
    return {
      ...makeBrowser(),
      setActiveWidgetChecks: vi.fn(),
      dismissCarriedWidget: vi.fn(async () => {}),
      renderPinnedToolResult: vi.fn(async () => {}),
      appCatalog: apps,
      openApp: vi.fn(openApp ?? (async (_intent, onCall) => {
        onCall?.({ toolCallId: "app-1", arguments: {}, result: { content: [{ type: "text", text: "Ready" }] } });
        return "app-1";
      })),
    } satisfies Partial<BrowserSessionContext>;
  }

  it.each([
    ["global", "from the sidebar"],
    ["thread", "from the conversation panel"],
  ] as const)("opens a %s App instead of calling the tool and records the open as the step's call", async (entrypoint, from) => {
    const browser = appBrowser(catalog(entrypoint));
    const { handlers, acc, executeTool } = hostedHandlers(browser);
    const state = createStepExecutionState();
    const result = await executeSteps({ steps: [open(entrypoint), click], state, browser, handlers });
    expect(result.iterationError).toBeUndefined();
    expect(browser.openApp).toHaveBeenCalledExactlyOnceWith(
      { kind: "open-app", serverId: "parts", toolName: "details", entrypoint }, expect.any(Function),
    );
    expect(executeTool).not.toHaveBeenCalled();
    expect(browser.renderPinnedToolResult).not.toHaveBeenCalled();
    expect(acc.messageHistory).toEqual([
      { role: "user", content: 'Pinned tool call: details on "Parts Library"' },
      { role: "assistant", content: `Opened details ${from}` },
    ]);
    expect(state.toolCalls).toEqual([{ toolName: "details", arguments: {} }]);
    expect(state.pinnedCalls).toEqual([expect.objectContaining({
      stepId: "open", toolCallId: "app-1", isError: false, result: { content: [{ type: "text", text: "Ready" }] },
    })]);
    // The next step drives the App the step opened.
    expect(browser.replayInteractStep).toHaveBeenCalledWith("details", expect.objectContaining({ kind: "click" }));
  });

  it.each([
    ["global", "thread", "details on Parts Library has no App to open from the sidebar. Choose a tool that lists one."],
    ["thread", "global", "details on Parts Library has no App to open from the conversation panel. Choose a tool that lists one."],
  ] as const)("fails the step when the tool lists no %s entry point, without opening anything", async (entrypoint, listed, message) => {
    const browser = appBrowser(catalog(listed));
    const { handlers } = hostedHandlers(browser);
    const state = createStepExecutionState();
    const result = await executeSteps({ steps: [open(entrypoint), click], state, browser, handlers });
    expect(result.iterationError).toBe(message);
    expect(result.setupFailure).toBe(false);
    expect(browser.openApp).not.toHaveBeenCalled();
    expect(state.toolCalls).toEqual([]);
    expect(state.skippedSteps).toEqual([expect.objectContaining({ stepId: "click" })]);
  });

  it("fails the step when the run has no client workspace with Apps, as with plugin extensions off", async () => {
    const browser = appBrowser(undefined);
    const { handlers } = hostedHandlers(browser);
    const result = await executeSteps({ steps: [open("global"), click], state: createStepExecutionState(), browser, handlers });
    expect(result.iterationError).toBe("Could not open the client workspace for this iteration.");
    expect(browser.openApp).not.toHaveBeenCalled();
  });

  it("says when the server's Apps couldn't be listed", async () => {
    const browser = appBrowser({ servers: [{ serverId: "parts", name: "Parts Library", failed: true, entries: [] }] });
    const { handlers } = hostedHandlers(browser);
    const result = await executeSteps({ steps: [open("global")], state: createStepExecutionState(), browser, handlers });
    expect(result.iterationError).toBe(
      "Could not open details on Parts Library from the sidebar. MCPJam could not list the server's Apps. Check that the server is reachable.",
    );
    expect(browser.openApp).not.toHaveBeenCalled();
  });

  it("names the tool, server and entry point when the App doesn't open, keeping the call it made", async () => {
    const browser = appBrowser(catalog("thread"), async (_intent, onCall) => {
      onCall?.({ toolCallId: "app-1", arguments: {}, result: { content: [{ type: "text", text: "Ready" }] } });
      throw new RunAppOpenError("This App could not be displayed.");
    });
    const { handlers } = hostedHandlers(browser);
    const state = createStepExecutionState();
    const result = await executeSteps({ steps: [open("thread"), click], state, browser, handlers });
    expect(result.iterationError).toBe(
      "Could not open details on Parts Library from the conversation panel. This App could not be displayed.",
    );
    expect(state.toolCalls).toEqual([{ toolName: "details", arguments: {} }]);
  });

  it("records a failed opening call as the step's tool error", async () => {
    const browser = appBrowser(catalog("global"), async (_intent, onCall) => {
      onCall?.({ toolCallId: "app-1", arguments: {}, error: new Error("connection reset") });
      throw new Error("connection reset");
    });
    const { handlers } = hostedHandlers(browser);
    const state = createStepExecutionState();
    const result = await executeSteps({ steps: [open("global")], state, browser, handlers });
    expect(result.iterationError).toBe(
      "Could not open details on Parts Library from the sidebar. Its tool call failed: connection reset",
    );
    expect(state.toolErrors).toEqual([{ toolName: "details", kind: "protocol-error", message: "connection reset" }]);
  });

  it.runIf(chromiumAvailable)(
    "opens a sidebar App in a real client workspace, keeps it mounted for a click, and closes the workspace with the iteration",
    async () => {
      const fixture = await createEntryPointsFixture();
      const manager = new MCPClientManager();
      const showWorkspace = vi.spyOn(McpAppBrowserHarness.prototype, "showWorkspace");
      let browser: BrowserSessionContext | undefined;
      try {
        await manager.connectToServer("parts", { url: fixture.url, timeout: 10_000 });
        // The run's own tool policy decides the opening call, as every App call.
        const gate = createToolPolicyGate({
          policy: { mode: "readOnly" },
          annotations: new Map(["open_board", "app_only_panel"].map((name) => [toolAnnotationsKey("parts", name), { readOnlyHint: true }])),
        });
        browser = await createBrowserSessionContext({
          mcpClientManager: manager,
          callWidgetTool: evalWidgetServerCall(gate, manager),
          getWorkspacePresentation: () => ({ hostStyle: "chatgpt" }),
        });
        await browser.startWorkspace({
          host: { hostStyle: "chatgpt" },
          servers: [{ id: "parts", name: "Parts Library" }],
          discoverApps: true,
        });
        const harness = showWorkspace.mock.contexts[0] as McpAppBrowserHarness;
        const page = harness["page"]!;
        expect(await page.getByRole("button", { name: "Open board" }).isVisible()).toBe(true);

        const { handlers, acc } = hostedHandlers(browser);
        const state = createStepExecutionState();
        const steps: TestStep[] = [
          { ...open("global", "open_board"), serverName: "parts" },
          {
            id: "click", kind: "interact", toolName: "open_board",
            action: { kind: "click", target: { role: { role: "heading", name: "Open board" } } },
          },
          { id: "rendered", kind: "assert", assertion: { type: "widgetRendered", toolName: "open_board" } },
          // An App the model can't see still opens from the sidebar.
          { ...open("global", "app_only_panel"), id: "panel", serverName: "parts" },
          { id: "panel-rendered", kind: "assert", assertion: { type: "widgetRendered", toolName: "app_only_panel" } },
        ];
        const result = await executeSteps({ steps, state, browser, handlers });
        expect(result.iterationError).toBeUndefined();
        expect(stepsVerdict(state).passed).toBe(true);
        expect(fixture.activations.get("open_board")).toBe(1);
        expect(fixture.activations.get("app_only_panel")).toBe(1);
        expect(gate.blocks).toEqual([]);
        expect(state.toolCalls).toEqual([
          { toolName: "open_board", arguments: {} },
          { toolName: "app_only_panel", arguments: {} },
        ]);
        expect(acc.messageHistory).toContainEqual({ role: "assistant", content: "Opened open_board from the sidebar" });

        const [observation] = browser.widgetRenderObservations;
        expect(observation).toMatchObject({ toolName: "open_board", status: "rendered", authoredStepId: "open" });
        expect(observation?.pluginWorkspace?.events.map(({ kind, feature }) => [kind, feature ?? null])).toEqual([
          ["opened", null],
          ["call-started", "global-entrypoint"],
          ["call-completed", "global-entrypoint"],
          ["shown", null],
        ]);
        // The click ran on the App the step opened, still mounted and live.
        expect(browser.browserInteractionSteps).toEqual([
          expect.objectContaining({ toolCallId: observation?.toolCallId, authoredStepId: "click", ok: true }),
        ]);
        expect(browser.mountedWidgetToolName).toBe("app_only_panel");
        expect(await browser.readAppText("open_board")).toContain("App ready");
        expect(await browser.readAppText("app_only_panel")).toContain("App ready");

        await browser.dispose();
        expect(page.isClosed()).toBe(true);
        expect(browser.appCatalog).toBeUndefined();
        expect(browser.mountedWidgetToolName).toBeNull();
      } finally {
        showWorkspace.mockRestore();
        await browser?.dispose();
        await manager.disconnectAllServers();
        await fixture.close();
      }
    },
    60_000,
  );
});

it("stops before the next prompt when a negative assertion lacks evidence", async () => {
  const state = createStepExecutionState();
  state.messages.push({
    role: "assistant",
    content: "Done",
    providerOptions: { mcpjam: { webLedgerIncomplete: true } },
  });
  await executeSteps({
    steps: [
      { id: "check", kind: "assert", assertion: { type: "toolNeverCalled", toolName: "echo" } },
      { id: "next", kind: "prompt", prompt: "continue" },
    ],
    state,
    browser: makeBrowser(),
    handlers: makeHandlers(),
  });
  expect(state.assertionResults[0]?.predicateResult?.status).toBe("error");
  expect(state.skippedSteps[0]?.stepId).toBe("next");
});

it("stores a check it could not run with its argument values redacted, as an evaluated check is", async () => {
  const state = createStepExecutionState();
  state.messages.push({
    role: "assistant",
    content: "Done",
    providerOptions: { mcpjam: { webLedgerIncomplete: true } },
  });
  const assertion = {
    type: "toolCalledWith" as const,
    toolName: "echo",
    args: { args: { apiToken: "sk-live-secret", note: "hello" } },
  };
  await executeSteps({
    steps: [{ id: "check", kind: "assert", assertion }],
    state,
    browser: makeBrowser(),
    handlers: makeHandlers(),
  });
  const stored = state.assertionResults[0]?.predicateResult;
  expect(stored?.status).toBe("error");
  expect(stored?.reason).toBe("The turn's tool call record is incomplete.");
  expect(JSON.stringify(stored)).not.toContain("sk-live-secret");
  // The scorer a check hashes to is the same whether it ran or not.
  expect(stored?.predicate).toEqual(sanitizePredicate(assertion));
  expect(stored?.predicate).toMatchObject({ args: { args: { note: "hello" } } });
});

it("uses a pinned result even when earlier web evidence is missing", async () => {
  const state = createStepExecutionState();
  state.messages.push({
    role: "assistant",
    content: "Done",
    providerOptions: { mcpjam: { webLedgerIncomplete: true } },
  });
  state.pinnedCalls.push({
    stepId: "read",
    stepIndex: 0,
    toolName: "echo",
    callIndices: [],
    result: { content: [{ type: "text", text: "verified" }] },
    isError: false,
  });
  await executeSteps({
    steps: [
      { id: "check", kind: "assert", assertion: { type: "toolResultContains", toolName: "echo", needle: "verified" } },
      { id: "next", kind: "prompt", prompt: "continue" },
    ],
    state,
    browser: makeBrowser(),
    handlers: makeHandlers(),
  });
  expect(state.assertionResults[0]?.passed).toBe(true);
  expect(state.skippedSteps).toHaveLength(0);
});
