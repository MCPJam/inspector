// Hosted pinned (`toolCall`) step handling: buildHostedStepHandlers executes
// the pinned turn inspector-side (model-free) and injects a plain-text
// user+assistant pair into the hosted acc's messageHistory. The backend driver
// is mocked — a pinned turn must never reach it; the follow-up test asserts
// the executor drains widget `ui/message` follow-ups into it afterwards.
import { describe, it, expect, vi } from "vitest";
import { resolvePairedPin } from "../paired-pin";
import { buildHostedStepHandlers } from "../step-handlers";
import {
  createStepExecutionState,
  executeSteps,
} from "../step-executor";
import { driveHostedEvalTurn } from "../drive-hosted-eval-turn";
import { createToolPolicyGate } from "../tool-policy-gate";
import { trackIterationCalls } from "../cancelled-turn-calls";

vi.mock("../drive-hosted-eval-turn", () => ({
  driveHostedEvalTurn: vi.fn(async () => ({ kind: "completed" })),
  MAX_WIDGET_FOLLOWUP_TURNS: 3,
}));

const PINNED_STEP = {
  id: "tc1",
  kind: "toolCall",
  serverName: "Weather",
  toolName: "show_map",
  arguments: { city: "SF" },
} as any;

function makeAcc() {
  return {
    messageHistory: [] as any[],
    traceMessageHistory: [] as any[],
    capturedSpans: [] as any[],
    accumulatedUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    toolsCalledByPrompt: [] as any[][],
  };
}

function makeBrowser() {
  return {
    setActivePromptIndex: vi.fn(),
    setActiveAuthoredStepId: vi.fn(),
    setActiveWidgetChecks: vi.fn(),
    setKeepWidgetsMountedForSteps: vi.fn(),
    dismissCarriedWidget: vi.fn(async () => {}),
    renderPinnedToolResult: vi.fn(async () => {}),
    replayInteractStep: vi.fn(),
    evaluateWidgetAssertion: vi.fn(),
    drainFollowUps: vi.fn(() => [] as string[]),
    widgetRenderObservations: [] as any[],
  };
}

function makeCtx(
  acc: ReturnType<typeof makeAcc> & { iterationCalls?: unknown },
  browser: ReturnType<typeof makeBrowser>,
  overrides: Record<string, unknown> = {},
) {
  return {
    acc,
    browser: browser as any,
    mcpClientManager: {
      executeTool: vi.fn(async () => ({ content: [], isError: false })),
      getToolMetadata: vi.fn(() => undefined),
    } as any,
    selectedServers: ["srv-1"],
    resolvePinnedServerKey: () => "srv-1",
    pinnedToolErrors: [],
    prepared: { allTools: {} } as any,
    modelDefinition: { id: "claude-haiku-4.5", provider: "anthropic" } as any,
    modelId: "anthropic/claude-haiku-4.5",
    evalAuthContext: { kind: "user_bearer", token: "Bearer t" } as any,
    endpointPath: "/stream",
    extraBodyFields: undefined,
    toolChoice: undefined,
    abortSignal: undefined,
    maxSteps: 8,
    runStartedAt: 0,
    isAborted: () => false,
    extractToolCalls: () => [],
    ...overrides,
  } as any;
}

describe("buildHostedStepHandlers — pinned toolCall", () => {
  it("notes a scripted call before it is sent, and settles it once answered", async () => {
    const iterationCalls = trackIterationCalls({
      getAllToolAnnotations: () => ({}),
    });
    const during: unknown[] = [];
    const ctx = makeCtx({ ...makeAcc(), iterationCalls }, makeBrowser());
    ctx.mcpClientManager.executeTool = async () => {
      during.push(...iterationCalls.uncertainWrites());
      return { content: [] };
    };
    await buildHostedStepHandlers(ctx).onToolCall({
      step: PINNED_STEP,
      turnOrdinal: 0,
    } as any);
    expect(during).toMatchObject([{ toolName: "show_map", serverId: "srv-1" }]);
    expect(iterationCalls.uncertainWrites()).toEqual([]);
  });

  it.each([
    ["Fixed search", undefined, 1],
    ["Old display name", "original", 1],
    ["Fixed search", "unrelated", 0],
    ["srv-1", undefined, 0],
  ] as const)(
    "binds hosted %s (%s) to the reviewed candidate only",
    async (serverName, serverId, calls) => {
      const preview = {
        kind: "preview" as const,
        buildId: "one",
        catalogHash: "hash",
        serverId: "original",
      };
      const ctx = makeCtx(makeAcc(), makeBrowser(), {
        resolvePinnedServerKey: (pin: Parameters<typeof resolvePairedPin>[1]) =>
          resolvePairedPin(
            {
              experiment: {
                number: 2,
                climbId: "climb",
                version: 1,
                requestKey: "key",
                serverId: "original",
                baselineRunId: "source",
                parentRunId: "control",
                kind: "change",
                mockServerId: "srv-1",
                mockVersion: 0,
                summary: "Reviewed candidate",
                removals: [],
                pair: {
                  planHash: "plan",
                  control: preview,
                  controlRunId: "control",
                  candidate: { ...preview, serverId: "srv-1", buildId: "two" },
                },
              },
              armExecution: { ownsExecution: true },
              climbServerInstructionLabel: {
                serverId: "srv-1",
                label: "Fixed search",
              },
            },
            pin,
          ),
      });
      const step = Object.freeze({
        kind: "toolCall" as const,
        id: "call0",
        toolName: "search",
        serverName,
        ...(serverId && { serverId }),
        arguments: { query: "MCPJam" },
      });
      await buildHostedStepHandlers(ctx).onToolCall({
        step,
        stepIndex: 0,
        turnOrdinal: 0,
      });
      expect(ctx.mcpClientManager.executeTool).toHaveBeenCalledTimes(calls);
      if (calls)
        expect(ctx.mcpClientManager.executeTool).toHaveBeenCalledWith(
          "srv-1",
          "search",
          step.arguments,
        );
    },
  );

  it("executes the pinned tool, appends the text pair, and never touches the backend", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    // Pre-existing bucket at the same ordinal (e.g. a widget call) — the
    // handler must get-or-create-and-push, not clobber (the sparse-array trap).
    acc.toolsCalledByPrompt[1] = [{ toolName: "widget_click", arguments: {} }];
    const ctx = makeCtx(acc, browser);
    const handlers = buildHostedStepHandlers(ctx);

    const outcome = await handlers.onToolCall({
      step: PINNED_STEP,
      stepIndex: 2,
      turnOrdinal: 1,
    });

    expect(ctx.mcpClientManager.executeTool).toHaveBeenCalledWith(
      "srv-1",
      "show_map",
      { city: "SF" },
    );
    expect(vi.mocked(driveHostedEvalTurn)).not.toHaveBeenCalled();
    // Plain-text user+assistant pair injected for the next /stream turn.
    expect(acc.messageHistory).toEqual([
      { role: "user", content: 'Pinned tool call: show_map on "Weather"' },
      { role: "assistant", content: "Pinned tool call show_map executed" },
    ]);
    expect(acc.toolsCalledByPrompt[1]).toEqual([
      { toolName: "widget_click", arguments: {} },
      { toolName: "show_map", arguments: { city: "SF" } },
    ]);
    expect(browser.renderPinnedToolResult).toHaveBeenCalledWith(
      expect.objectContaining({
        toolCallId: expect.stringMatching(/^pinned-1-/),
        toolName: "show_map",
        serverId: "srv-1",
      }),
    );
    expect(browser.dismissCarriedWidget).toHaveBeenCalledOnce();
    expect(browser.setActiveWidgetChecks).toHaveBeenCalledWith([]);
    expect(outcome.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    });
    expect(outcome.iterationError).toBeUndefined();
    expect(outcome.toolCalls).toEqual([
      { toolName: "show_map", arguments: { city: "SF" } },
    ]);
  });

  it("records a content-error into the iteration-level sink without failing the run", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const ctx = makeCtx(acc, browser, {
      mcpClientManager: {
        executeTool: vi.fn(async () => ({
          isError: true,
          content: [{ type: "text", text: "boom" }],
        })),
      },
    });
    const handlers = buildHostedStepHandlers(ctx);

    const outcome = await handlers.onToolCall({
      step: PINNED_STEP,
      stepIndex: 0,
      turnOrdinal: 0,
    });

    expect(outcome.toolErrors).toEqual([
      { toolName: "show_map", kind: "content-error", message: "boom" },
    ]);
    expect(ctx.pinnedToolErrors).toEqual(outcome.toolErrors);
    // A tool error is a graded failure, not a fatal one — the run continues.
    expect(outcome.iterationError).toBeUndefined();
    expect(outcome.setupFailure).toBeUndefined();
    expect(browser.renderPinnedToolResult).not.toHaveBeenCalled();
  });

  it("delivers a native pinned string result to model history with its declared server", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const ctx = makeCtx(acc, browser, {
      harness: "claude-code",
      mcpClientManager: {
        executeTool: vi.fn(async () => "plain pinned result"),
      },
    });
    const handlers = buildHostedStepHandlers(ctx);

    await handlers.onToolCall({
      step: PINNED_STEP,
      stepIndex: 0,
      turnOrdinal: 0,
    });

    expect(acc.messageHistory).toHaveLength(3);
    expect(JSON.stringify(acc.messageHistory)).toContain("plain pinned result");
    expect(acc).toMatchObject({
      pendingNativeToolResults: [
        expect.objectContaining({
          server: "srv-1",
          tool: "show_map",
          isError: false,
        }),
      ],
    });
  });

  it("delivers a native pinned protocol error instead of dropping its result", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const ctx = makeCtx(acc, browser, {
      harness: "claude-code",
      mcpClientManager: {
        executeTool: vi.fn(async () => {
          throw new Error("pinned protocol failed");
        }),
      },
    });
    const handlers = buildHostedStepHandlers(ctx);

    await handlers.onToolCall({
      step: PINNED_STEP,
      stepIndex: 0,
      turnOrdinal: 0,
    });

    expect(acc.messageHistory).toHaveLength(3);
    expect(JSON.stringify(acc.messageHistory)).toContain("pinned protocol failed");
    expect(acc).toMatchObject({
      pendingNativeToolResults: [
        expect.objectContaining({
          server: "srv-1",
          tool: "show_map",
          isError: true,
        }),
      ],
    });
  });

  it.each([
    ["App default", { "ui/resourceUri": "ui://app" }, undefined, false, true],
    ["App preferred", { "ui/resourceUri": "ui://app" }, { structuredContent: "preferred" }, true, false],
    ["App fallback", { "ui/resourceUri": "ui://app" }, { structuredContent: "fallback" }, false, true],
    ["ordinary default", { title: "ordinary tool" }, undefined, true, true],
    ["unknown default", undefined, undefined, true, true],
  ] as const)("projects pinned %s results by canonical visibility rules", async (_label, metadata, policy, showStructured, showContent) => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const getToolMetadata = vi.fn(() => metadata);
    const ctx = makeCtx(acc, browser, {
      harness: "claude-code",
      ...(policy ? { modelVisibleMcpToolResults: policy } : {}),
      mcpClientManager: {
        executeTool: vi.fn(async () => ({
          content: [{ type: "text", text: "content fallback" }],
          structuredContent: { value: "structured value" },
          _meta: { ownerReceipt: "owner-only" },
        })),
        getToolMetadata,
      },
    });

    await buildHostedStepHandlers(ctx).onToolCall({
      step: PINNED_STEP,
      stepIndex: 0,
      turnOrdinal: 0,
    });

    expect(getToolMetadata).toHaveBeenCalledWith("srv-1", "show_map");
    const modelHistory = JSON.stringify(acc.messageHistory);
    expect(modelHistory.includes("structured value")).toBe(showStructured);
    expect(modelHistory.includes("content fallback")).toBe(showContent);
    expect(JSON.stringify(acc.messageHistory)).not.toContain("owner-only");
    expect(JSON.stringify(acc.traceMessageHistory)).toContain("owner-only");
  });

  it("queues policy refusal status without fabricating a native tool result", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const executeTool = vi.fn();
    const toolPolicyGate = createToolPolicyGate({
      policy: { mode: "default", deny: ["show_map"] },
      annotations: new Map(),
    });
    const ctx = makeCtx(acc, browser, {
      harness: "claude-code",
      toolPolicyGate,
      mcpClientManager: { executeTool, getToolMetadata: vi.fn() },
    });

    const outcome = await buildHostedStepHandlers(ctx).onToolCall({
      step: PINNED_STEP,
      stepIndex: 0,
      turnOrdinal: 0,
    });

    expect(executeTool).not.toHaveBeenCalled();
    expect(outcome.toolCalls).toBeUndefined();
    expect(acc.pendingNativeToolResults).toBeUndefined();
    expect(acc.pendingNativeStatusMessages).toEqual([
      expect.stringContaining("blocked by tool policy"),
    ]);
  });

  it("maps a not-connected server to iterationError + setupFailure with no phantom call", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const ctx = makeCtx(acc, browser, {
      resolvePinnedServerKey: () => undefined,
    });
    const handlers = buildHostedStepHandlers(ctx);

    const outcome = await handlers.onToolCall({
      step: PINNED_STEP,
      stepIndex: 0,
      turnOrdinal: 0,
    });

    expect(outcome.iterationError).toMatch(/not connected/i);
    expect(outcome.setupFailure).toBe(true);
    expect(outcome.toolCalls).toBeUndefined();
    // Transcript honesty: the pair is still appended on failure.
    expect(acc.messageHistory).toHaveLength(2);
  });

  it("emits the pinned SSE payload when streaming", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const emitPinnedTurn = vi.fn();
    const ctx = makeCtx(acc, browser, { emitPinnedTurn });
    const handlers = buildHostedStepHandlers(ctx);

    await handlers.onToolCall({
      step: PINNED_STEP,
      stepIndex: 1,
      turnOrdinal: 2,
    });

    expect(emitPinnedTurn).toHaveBeenCalledOnce();
    expect(emitPinnedTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        turnIndex: 2,
        prompt: 'Pinned tool call: show_map on "Weather"',
        messages: acc.messageHistory,
        toolCall: { toolName: "show_map", arguments: { city: "SF" } },
        toolCallId: expect.stringMatching(/^pinned-2-/),
      }),
    );
  });

  // Nothing wraps executeSteps on the hosted path (local has a broad
  // iteration catch) — a throw from dismiss/render must be mapped to a failed
  // outcome, not escape persistence.
  it("maps a dismissCarriedWidget throw to a failed outcome instead of escaping", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    browser.dismissCarriedWidget.mockRejectedValue(
      new Error("host page crashed"),
    );
    const handlers = buildHostedStepHandlers(makeCtx(acc, browser));

    const outcome = await handlers.onToolCall({
      step: PINNED_STEP,
      stepIndex: 0,
      turnOrdinal: 0,
    });

    expect(outcome.iterationError).toContain("host page crashed");
    expect(outcome.setupFailure).toBeUndefined();
  });

  it("maps a renderPinnedToolResult throw to a failed outcome instead of escaping", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    browser.renderPinnedToolResult.mockRejectedValue(
      new Error("render timed out hard"),
    );
    const handlers = buildHostedStepHandlers(makeCtx(acc, browser));

    const outcome = await handlers.onToolCall({
      step: PINNED_STEP,
      stepIndex: 0,
      turnOrdinal: 0,
    });

    expect(outcome.iterationError).toContain("render timed out hard");
    expect(outcome.setupFailure).toBeUndefined();
  });
});

describe("executeSteps + hosted handlers — widget follow-ups after a pinned step", () => {
  it("drains ui/message follow-ups from the pinned widget into the hosted model driver", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    browser.drainFollowUps
      .mockReturnValueOnce(["hi from widget"])
      .mockReturnValue([]);
    const handlers = buildHostedStepHandlers(makeCtx(acc, browser));
    vi.mocked(driveHostedEvalTurn).mockClear();

    const result = await executeSteps({
      steps: [PINNED_STEP],
      state: createStepExecutionState(),
      browser: browser as any,
      handlers,
    });

    expect(result.iterationError).toBeUndefined();
    expect(vi.mocked(driveHostedEvalTurn)).toHaveBeenCalledOnce();
    expect(vi.mocked(driveHostedEvalTurn)).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "hi from widget", promptIndex: 0 }),
      "widget-follow-up",
    );
  });

  it("bounds follow-up drains to MAX_WIDGET_FOLLOWUP_TURNS", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    browser.drainFollowUps
      .mockReturnValueOnce(["a", "b", "c", "d"])
      .mockReturnValue([]);
    const handlers = buildHostedStepHandlers(makeCtx(acc, browser));
    vi.mocked(driveHostedEvalTurn).mockClear();

    await executeSteps({
      steps: [PINNED_STEP],
      state: createStepExecutionState(),
      browser: browser as any,
      handlers,
    });

    expect(vi.mocked(driveHostedEvalTurn)).toHaveBeenCalledTimes(3);
  });
});
