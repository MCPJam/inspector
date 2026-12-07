import { describe, expect, it, vi } from "vitest";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type {
  RunAssistantTurnOptions,
  RunAssistantTurnResult,
} from "../../../utils/assistant-turn.js";

const runAssistantTurnMock =
  vi.fn<(options: RunAssistantTurnOptions) => Promise<unknown>>();
vi.mock("../../../utils/assistant-turn.js", () => ({
  runAssistantTurn: (options: RunAssistantTurnOptions) =>
    runAssistantTurnMock(options),
  runUnifiedAssistantTurn: (options: RunAssistantTurnOptions) =>
    runAssistantTurnMock(options),
}));

import { driveHostedEvalTurn } from "../drive-hosted-eval-turn";
import type { DriveHostedEvalTurnParams } from "../drive-hosted-eval-turn";
import { wrapBackendToolsForTrace } from "../eval-trace-capture";

function params(allTools: Record<string, unknown>): DriveHostedEvalTurnParams {
  const browser = {
    setActivePromptIndex: vi.fn(),
    setActiveWidgetChecks: vi.fn(),
    dismissCarriedWidget: vi.fn(async () => {}),
    computerWidgetTools: {},
    noteToolCallInput: vi.fn(),
    handleEngineToolResult: vi.fn(async () => {}),
    drainFollowUps: vi.fn(() => [] as string[]),
  };
  return {
    promptIndex: 0,
    prompt: "Call echo once with message hi",
    turnTimeoutMs: 5 * 60_000,
    browser: browser as unknown as DriveHostedEvalTurnParams["browser"],
    prepared: {
      allTools,
      enhancedSystemPrompt: "sys",
      resolvedTemperature: undefined,
      progressivePlan: undefined,
      discoveryState: undefined,
    } as unknown as DriveHostedEvalTurnParams["prepared"],
    modelDefinition: { id: "m", provider: "anthropic" } as never,
    modelId: "m",
    selectedServers: [],
    mcpClientManager: { getToolMetadata: vi.fn(() => undefined) } as never,
    evalAuthContext: { kind: "user_bearer", token: "t" },
    endpointPath: "/x",
    extraBodyFields: undefined,
    toolChoice: undefined,
    abortSignal: undefined,
    maxSteps: 5,
    runStartedAt: Date.now(),
    isAborted: () => false,
    extractToolCalls: () => [],
    acc: {
      messageHistory: [],
      traceMessageHistory: [],
      capturedSpans: [],
      traceMessagePromptIndices: new Map(),
      capturedSpanPromptIndices: new Map(),
      accumulatedUsage: {},
      toolsCalledByPrompt: [],
    },
  };
}

const echo = {
  _serverId: "stateless",
  execute: async (input: { message?: string }, _options?: unknown) =>
    input.message === "fail"
      ? { isError: true, content: [{ type: "text", text: "no" }] }
      : { content: [{ type: "text", text: `echo: ${input.message}` }] },
};

/**
 * The engine as a hosted turn meets it: it wraps the tools it receives for its
 * own trace and calls them, as `mcpjam-stream-handler.ts` does per step.
 */
function engineCalling(message: string) {
  return async (
    options: RunAssistantTurnOptions,
  ): Promise<RunAssistantTurnResult> => {
    // The engine times its spans from its own turn start, as the stream
    // handler's `traceTurn.turnStartedAt` does, and reports it as `startedAt`.
    const startedAt = Date.now();
    const spans: EvalTraceSpan[] = [];
    const tools = wrapBackendToolsForTrace(
      options.tools as unknown as Record<string, typeof echo>,
      { runStartedAt: startedAt, promptIndex: 0, stepIndex: 0, spans },
    );
    await tools.echo!.execute({ message }, { toolCallId: "call-1" } as never);
    const reply = { role: "assistant" as const, content: "done" };
    return {
      messages: [...options.messages, reply],
      assistantMessages: [reply],
      toolCalls: [],
      toolResults: [],
      usage: {},
      turnTrace: { startedAt, spans },
      finishReason: "stop",
      turnResult: { state: "finished", dispatch: "not-started" },
    } as unknown as RunAssistantTurnResult;
  };
}

describe("a hosted eval turn's tool spans", () => {
  it("records a tool call once, as the engine's span", async () => {
    runAssistantTurnMock.mockImplementationOnce(engineCalling("hi"));
    const p = params({ echo });

    expect((await driveHostedEvalTurn(p)).kind).toBe("completed");

    const calls = p.acc.capturedSpans.filter((s) => s.category === "tool");
    expect(calls.map((s) => s.id)).toEqual(["backend-tool-call-1"]);
    expect(calls[0]).toMatchObject({ toolCallId: "call-1", status: "ok" });
  });

  it("records a failed call with one tool span and one error span", async () => {
    runAssistantTurnMock.mockImplementationOnce(engineCalling("fail"));
    const p = params({ echo });

    await driveHostedEvalTurn(p);

    expect(p.acc.capturedSpans.map((s) => s.id).sort()).toEqual([
      "backend-tool-call-1",
      "backend-tool-err-call-1",
    ]);
  });

  it("places the engine's span on the run's clock on a later prompt", async () => {
    runAssistantTurnMock.mockImplementationOnce(engineCalling("hi"));
    // A later prompt: the run began a minute before this turn.
    const p = { ...params({ echo }), runStartedAt: Date.now() - 60_000 };

    await driveHostedEvalTurn(p);

    const [call] = p.acc.capturedSpans.filter((s) => s.category === "tool");
    expect(call?.id).toBe("backend-tool-call-1");
    expect(call!.startMs).toBeGreaterThanOrEqual(60_000);
    expect(call!.endMs).toBeGreaterThanOrEqual(call!.startMs);
  });

  it("keeps the driver's span when the engine returns no trace", async () => {
    runAssistantTurnMock.mockImplementationOnce(async (options) => {
      await (
        options.tools as unknown as Record<string, typeof echo>
      ).echo!.execute({ message: "hi" }, { toolCallId: "call-1" } as never);
      return {
        messages: options.messages,
        usage: {},
        turnTrace: undefined,
      } as never;
    });
    const p = params({ echo });

    await driveHostedEvalTurn(p);

    expect(
      p.acc.capturedSpans.filter((s) => s.category === "tool").map((s) => s.id),
    ).toEqual(["tool-call-1"]);
  });
});
