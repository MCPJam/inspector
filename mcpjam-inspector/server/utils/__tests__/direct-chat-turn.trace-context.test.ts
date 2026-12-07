/**
 * The direct engine sends each MCP tool call the `traceparent` of the tool
 * span it saves: built from the run's `turnId` and the span's id, so the
 * value equals the ids the exporter derives for the saved row. A recording
 * manager stands in for the server; the model is scripted.
 *
 * The same test pins that the trace wrapper's options reach the manager's
 * closure intact, which KES-1072's meter relies on too.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MCPClientManager } from "@mcpjam/sdk";
import { deriveSpanId, deriveTraceId } from "@/shared/trace-identity";

const streamTextMock = vi.hoisted(() => vi.fn());

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    streamText: (...args: unknown[]) => streamTextMock(...args),
    stepCountIs: vi.fn(() => undefined),
  };
});

import {
  consumeDirectChatTurnHeadless,
  runDirectChatTurn,
} from "../direct-chat-turn";

function scripted() {
  return {
    consumeStream: async () => {},
    response: Promise.resolve({ modelId: "m", messages: [] }),
    responseMessages: Promise.resolve([]),
    steps: Promise.resolve([]),
    totalUsage: Promise.resolve({
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
    }),
    finishReason: Promise.resolve("stop"),
    toUIMessageStream: () => ({
      [Symbol.asyncIterator]() {
        return { next: async () => ({ value: undefined, done: true }) };
      },
    }),
  };
}

/** A manager whose one server answers `echo_meta`, recording each call. */
async function recordingTools() {
  const manager = new MCPClientManager();
  vi.spyOn(manager, "listTools").mockResolvedValue({
    tools: [{ name: "echo_meta", inputSchema: { type: "object" } }],
  } as never);
  const executeTool = vi.fn(async () => ({
    content: [{ type: "text", text: "ok" }],
  }));
  vi.spyOn(manager, "executeTool").mockImplementation(executeTool as never);
  return { tools: await manager.getToolsForAiSdk(["srv"]), executeTool };
}

async function runOneCall(toolTraceContext?: {
  chatSessionId: string;
  scheme: "turn";
}) {
  let engine: any;
  streamTextMock.mockImplementationOnce((options: unknown) => {
    engine = options;
    return scripted();
  });
  const { tools, executeTool } = await recordingTools();
  const handle = runDirectChatTurn({
    llmModel: { id: "mock" } as never,
    modelId: "m",
    messageHistory: [{ role: "user", content: "call echo_meta" } as never],
    systemPrompt: "",
    tools: tools as never,
    ...(toolTraceContext ? { toolTraceContext } : {}),
  });
  const history = [{ role: "user", content: "call echo_meta" }];
  await engine.prepareStep({ stepNumber: 0, messages: history });
  await engine.tools.echo_meta.execute(
    {},
    { toolCallId: "call_1", messages: history },
  );
  await engine.onFinish({ steps: [], totalUsage: {}, finishReason: "stop" });
  const result = await consumeDirectChatTurnHeadless(handle);
  return { executeTool, turnTrace: result.turnTrace };
}

afterEach(() => vi.restoreAllMocks());

describe("direct engine: trace context on MCP tool calls", () => {
  it("sends the saved tool span's ids, from the run's turnId", async () => {
    const { executeTool, turnTrace } = await runOneCall({
      chatSessionId: "cs_1",
      scheme: "turn",
    });
    const seed = { scheme: "turn" as const, turnId: turnTrace.turnId };
    const value = `00-${await deriveTraceId("cs_1", seed)}-${await deriveSpanId("cs_1", seed, "tool-call_1")}-01`;
    expect(executeTool.mock.calls[0]![3]).toEqual(
      expect.objectContaining({ metadata: { traceparent: value } }),
    );
    const span = turnTrace.spans.find((s) => s.id === "tool-call_1");
    expect(span).toMatchObject({ category: "tool", traceparent: value });
  });

  it("with no plan, the manager is sent no trace context", async () => {
    const { executeTool, turnTrace } = await runOneCall();
    expect(executeTool.mock.calls[0]?.slice(0, 3)).toEqual([
      "srv",
      "echo_meta",
      {},
    ]);
    // The closure still passes the meter that counts the call's requests.
    expect(executeTool.mock.calls[0]?.[3]).not.toHaveProperty("metadata");
    expect(
      turnTrace.spans.find((s) => s.id === "tool-call_1"),
    ).not.toHaveProperty("traceparent");
  });
});
