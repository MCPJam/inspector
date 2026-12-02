// Hosted pinned (`toolCall`) step handling: buildHostedStepHandlers executes
// the pinned turn inspector-side (model-free) and injects a plain-text
// user+assistant pair into the hosted acc's messageHistory. The backend driver
// is mocked — a pinned turn must never reach it; the follow-up test asserts
// the executor drains widget `ui/message` follow-ups into it afterwards.
import { describe, it, expect, vi } from "vitest";
import { buildHostedStepHandlers } from "../step-handlers";
import {
  createStepExecutionState,
  executeSteps,
} from "../step-executor";
import { driveHostedEvalTurn } from "../drive-hosted-eval-turn";
import { nativePinnedToolPromptMessage } from "../native-pinned-tool-prompt";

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
  acc: ReturnType<typeof makeAcc>,
  browser: ReturnType<typeof makeBrowser>,
  overrides: Record<string, unknown> = {},
) {
  return {
    acc,
    browser: browser as any,
    mcpClientManager: {
      executeTool: vi.fn(async () => ({ content: [], isError: false })),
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

  it("forwards public image-result details without changing the saved trace", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const result = {
      _meta: { internal: "result metadata" },
      content: [
        {
          type: "image",
          data: "aGVsbG8=",
          mimeType: "image/png",
          _meta: { internal: "image metadata" },
        },
        {
          type: "resource",
          _meta: { internal: "resource block metadata" },
          resource: {
            uri: "mcp://receipts/latest",
            mimeType: "text/plain",
            text: "public receipt text",
            _meta: { internal: "embedded resource metadata" },
          },
        },
      ],
      structuredContent: { receiptId: "receipt-123" },
    };
    const ctx = makeCtx(acc, browser, {
      harness: "cursor",
      modelVisibleMcpToolResults: {
        directContent: { text: true, image: true },
        embeddedResources: { text: true },
      },
      mcpClientManager: { executeTool: vi.fn(async () => result) },
    });
    const handlers = buildHostedStepHandlers(ctx);

    await handlers.onToolCall({ step: PINNED_STEP, stepIndex: 0, turnOrdinal: 0 });

    const nativeOutput = JSON.stringify(acc.pendingNativeToolResults);
    expect(nativeOutput).toContain("receiptId");
    expect(nativeOutput).toContain("public receipt text");
    expect(nativeOutput).not.toContain("metadata");
    expect(acc.traceMessageHistory).toEqual(acc.messageHistory);
    const rawTrace = JSON.stringify(acc.traceMessageHistory);
    expect(rawTrace).toContain("receiptId");
    expect(rawTrace).toContain("public receipt text");
    expect(rawTrace).toContain("result metadata");
  });

  it("keeps the explicit structured-content rule for pinned results", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const result = {
      _meta: { internal: "result metadata" },
      content: [
        {
          type: "resource",
          resource: {
            uri: "mcp://receipts/latest",
            mimeType: "text/plain",
            text: "public receipt text",
          },
        },
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
      ],
      structuredContent: { receiptId: "receipt-123" },
    };
    const ctx = makeCtx(acc, browser, {
      harness: "cursor",
      modelVisibleMcpToolResults: { structuredContent: "preferred" },
      mcpClientManager: { executeTool: vi.fn(async () => result) },
    });
    const handlers = buildHostedStepHandlers(ctx);

    await handlers.onToolCall({ step: PINNED_STEP, stepIndex: 0, turnOrdinal: 0 });

    const nativeOutput = JSON.stringify(acc.pendingNativeToolResults);
    expect(nativeOutput).toContain("receiptId");
    expect(nativeOutput).not.toContain("public receipt text");
    expect(nativeOutput).not.toContain("metadata");
    const rawTrace = JSON.stringify(acc.traceMessageHistory);
    expect(rawTrace).toContain("public receipt text");
    expect(rawTrace).toContain("result metadata");
  });

  it("keeps permitted PNG typed without exposing a disabled embedded text resource to the model", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const result = {
      content: [
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
        {
          type: "resource",
          resource: {
            uri: "mcp://receipts/hidden",
            text: "private embedded receipt",
            mimeType: "text/plain",
          },
        },
      ],
      structuredContent: { receiptId: "receipt-123" },
    };
    const ctx = makeCtx(acc, browser, {
      harness: "claude-code",
      modelVisibleMcpToolResults: {
        directContent: { image: true },
        embeddedResources: { text: false },
      },
      mcpClientManager: { executeTool: vi.fn(async () => result) },
    });

    await buildHostedStepHandlers(ctx).onToolCall({
      step: PINNED_STEP,
      stepIndex: 0,
      turnOrdinal: 0,
    });

    const modelPrompt = nativePinnedToolPromptMessage(
      acc.pendingNativeToolResults ?? [],
      "Read the screenshot",
    );
    const parts = Array.isArray(modelPrompt.content) ? modelPrompt.content : [];
    expect(parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "file", mediaType: "image/png" }),
      ]),
    );
    const modelText = parts
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    expect(modelText).toContain("receipt-123");
    expect(modelText).not.toContain("aGVsbG8=");
    expect(JSON.stringify(modelPrompt)).not.toContain("text/plain");
    expect(JSON.stringify(modelPrompt)).not.toContain("mcp://receipts/hidden");
    expect(JSON.stringify(modelPrompt)).not.toContain("private embedded receipt");
    const rawTrace = JSON.stringify(acc.traceMessageHistory);
    expect(rawTrace).toContain("mcp://receipts/hidden");
    expect(rawTrace).toContain("private embedded receipt");
    expect(rawTrace).toContain("aGVsbG8=");
  });

  it.each(["fallback", "both"] as const)(
    "matches the existing %s projection when text policy flags are set",
    async (structuredContent) => {
      const acc = makeAcc();
      const browser = makeBrowser();
      const result = {
        content: [{ type: "text", text: "existing rule-visible text" }],
        structuredContent: { receiptId: "receipt-123" },
      };
      const modelVisibleMcpToolResults = {
        structuredContent,
        directContent: { text: false },
      };
      const ctx = makeCtx(acc, browser, {
        harness: "cursor",
        modelVisibleMcpToolResults,
        mcpClientManager: { executeTool: vi.fn(async () => result) },
      });
      const handlers = buildHostedStepHandlers(ctx);

      await handlers.onToolCall({ step: PINNED_STEP, stepIndex: 0, turnOrdinal: 0 });

      const pinnedResult = acc.pendingNativeToolResults?.[0];
      const pinnedOutput = JSON.stringify(pinnedResult.output);
      expect(pinnedOutput).toContain("existing rule-visible text");
      expect(pinnedOutput.includes("receiptId")).toBe(
        structuredContent === "both",
      );
    },
  );

  it("respects disabled image and text visibility for pinned results", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const result = {
      _meta: { internal: "result metadata" },
      content: [
        { type: "text", text: "private direct text" },
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
        {
          type: "resource",
          resource: {
            uri: "mcp://receipts/private",
            text: "private embedded text",
            mimeType: "text/plain",
          },
        },
        {
          type: "resource_link",
          name: "private-link",
          uri: "private://no-mime-type",
        },
      ],
      structuredContent: { receiptId: "receipt-123" },
    };
    const ctx = makeCtx(acc, browser, {
      harness: "cursor",
      modelVisibleMcpToolResults: {
        directContent: { image: false, text: false },
        embeddedResources: { text: false },
        linkedResources: { text: false },
      },
      mcpClientManager: { executeTool: vi.fn(async () => result) },
    });
    const handlers = buildHostedStepHandlers(ctx);

    await handlers.onToolCall({ step: PINNED_STEP, stepIndex: 0, turnOrdinal: 0 });

    const nativeOutput = JSON.stringify(acc.pendingNativeToolResults);
    expect(nativeOutput).toContain("receiptId");
    expect(nativeOutput).not.toContain("aGVsbG8=");
    expect(nativeOutput).not.toContain("private direct text");
    expect(nativeOutput).not.toContain("private embedded text");
    expect(nativeOutput).not.toContain("text/plain");
    expect(nativeOutput).not.toContain("mcp://receipts/private");
    expect(nativeOutput).not.toContain("private://no-mime-type");
    const modelPrompt = nativePinnedToolPromptMessage(
      acc.pendingNativeToolResults ?? [],
      "Read the screenshot",
    );
    expect(JSON.stringify(modelPrompt)).not.toContain("aGVsbG8=");
    expect(JSON.stringify(modelPrompt)).not.toContain("text/plain");
    expect(JSON.stringify(modelPrompt)).not.toContain("mcp://receipts/private");
    expect(JSON.stringify(modelPrompt)).not.toContain("private embedded text");
    const rawTrace = JSON.stringify(acc.traceMessageHistory);
    expect(rawTrace).toContain("aGVsbG8=");
    expect(rawTrace).toContain("private direct text");
    expect(rawTrace).toContain("private embedded text");
    expect(rawTrace).toContain("mcp://receipts/private");
    expect(rawTrace).toContain("private://no-mime-type");
  });

  it("cancels after the first linked image read without reading the next link", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const controller = new AbortController();
    const firstUri = "https://fixture.invalid/first.png";
    const secondUri = "https://fixture.invalid/second.png";
    const readResource = vi.fn(
      async (_serverId: string, { uri }: { uri: string }) => {
        if (uri === firstUri) {
          controller.abort(new DOMException("cancelled", "AbortError"));
        }
        return { contents: [{ uri, mimeType: "image/png", blob: "aGVsbG8=" }] };
      },
    );
    const ctx = makeCtx(acc, browser, {
      harness: "claude-code",
      abortSignal: controller.signal,
      modelVisibleMcpToolResults: {
        linkedResources: { blob: { enabled: true, image: true } },
      },
      mcpClientManager: {
        executeTool: vi.fn(async () => ({
          content: [firstUri, secondUri].map((uri) => ({
            type: "resource_link",
            uri,
            name: uri === firstUri ? "first" : "second",
            mimeType: "image/png",
          })),
        })),
        readResource,
      },
    });

    const outcome = await executeSteps({
      steps: [PINNED_STEP],
      state: createStepExecutionState(),
      browser: ctx.browser,
      handlers: buildHostedStepHandlers(ctx),
    });

    expect(outcome.cancelled).toBe(true);
    expect(outcome.iterationError).toBeUndefined();
    expect(readResource).toHaveBeenCalledTimes(1);
    expect(readResource).toHaveBeenCalledWith(
      "srv-1",
      { uri: firstUri },
      { signal: controller.signal },
    );
    const rawTrace = JSON.stringify(acc.traceMessageHistory);
    expect(rawTrace).toContain(firstUri);
    expect(rawTrace).toContain(secondUri);
  });

  it("cancels after the final linked image read resolves without queuing a model result", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const controller = new AbortController();
    const uri = "https://fixture.invalid/final.png";
    const readResource = vi.fn(async () => {
      controller.abort(new DOMException("cancelled", "AbortError"));
      return {
        contents: [{ uri, mimeType: "image/png", blob: "aGVsbG8=" }],
      };
    });
    const ctx = makeCtx(acc, browser, {
      harness: "claude-code",
      abortSignal: controller.signal,
      modelVisibleMcpToolResults: {
        linkedResources: { blob: { enabled: true, image: true } },
      },
      mcpClientManager: {
        executeTool: vi.fn(async () => ({
          content: [
            {
              type: "resource_link",
              uri,
              name: "final",
              mimeType: "image/png",
            },
          ],
        })),
        readResource,
      },
    });

    const outcome = await executeSteps({
      steps: [PINNED_STEP],
      state: createStepExecutionState(),
      browser: ctx.browser,
      handlers: buildHostedStepHandlers(ctx),
    });

    expect(outcome.cancelled).toBe(true);
    expect(outcome.iterationError).toBeUndefined();
    expect(readResource).toHaveBeenCalledTimes(1);
    expect(acc.pendingNativeToolResults).toBeUndefined();
    const rawTrace = JSON.stringify(acc.traceMessageHistory);
    expect(rawTrace).toContain(uri);
  });

  it("applies the existing image-count limit to pinned results", async () => {
    const acc = makeAcc();
    const browser = makeBrowser();
    const result = {
      content: Array.from({ length: 17 }, () => ({
        type: "image",
        data: "aGVsbG8=",
        mimeType: "image/png",
      })),
      structuredContent: { receiptId: "receipt-123" },
    };
    const ctx = makeCtx(acc, browser, {
      harness: "cursor",
      mcpClientManager: { executeTool: vi.fn(async () => result) },
    });
    const handlers = buildHostedStepHandlers(ctx);

    await handlers.onToolCall({ step: PINNED_STEP, stepIndex: 0, turnOrdinal: 0 });

    const nativeOutput = JSON.stringify(acc.pendingNativeToolResults);
    expect(nativeOutput).toContain("image count exceeds 16 limit");
    expect(nativeOutput.match(/aGVsbG8=/g)).toHaveLength(16);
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
