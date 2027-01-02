import { beforeEach, describe, expect, it, vi } from "vitest";

// Only `streamText` is replaced: the driver, the unified turn and the direct
// engine run for real, so these see what reaches the model and what is kept.
const streamTextMock = vi.fn();
vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    streamText: (...args: unknown[]) => streamTextMock(...args),
  };
});

import { ConvexHttpClient } from "convex/browser";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import { customModelWithProtocol } from "../../../utils/custom-model-tools";
import { applyActingServerSkillGate } from "../../../utils/server-skill-acting-gate";
import { extractToolCallsFromConversation } from "@/shared/eval-tool-call-projection";
import { buildServerSkillBanner } from "@/shared/server-skill-banner";
import { SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import { createToolPolicyGate } from "../tool-policy-gate";
import { withReplySecrets } from "../input-answers";
import { persistEvalTraceFanout } from "../persist-eval-trace";
import { APICallError, NoOutputGeneratedError } from "ai";
import { toolCallMetadataOf } from "@mcpjam/sdk";
import { deriveSpanId, deriveTraceId } from "@/shared/trace-identity";
import { driveLocalEvalTurn, localTraceMessages } from "../drive-local-eval-turn";
import type {
  DriveLocalEvalTurnParams,
  LocalModelCallSettled,
} from "../drive-local-eval-turn";

const ids = { toolCallId: "call-1", toolName: "search" };
const toolCall = { type: "tool-call", ...ids, input: { q: "status" } };
const output = { type: "text", value: "ok" };
const toolResult = { type: "tool-result", ...ids, output };
const usage = { inputTokens: 3, outputTokens: 2, totalTokens: 5 };
const responseMessages = [
  { role: "assistant", content: [toolCall] },
  { role: "tool", content: [toolResult] },
  { role: "assistant", content: "Found it." },
];

function stream(parts: unknown[], failWith?: unknown) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const part of parts) yield part;
      if (failWith !== undefined) throw failWith;
    },
  };
}

function streamResult(fullStream = stream([])) {
  return {
    fullStream,
    consumeStream: async () => {},
    response: Promise.resolve({ modelId: "gpt-x-2026-01-01" }),
    responseMessages: Promise.resolve(responseMessages),
    steps: Promise.resolve([]),
    totalUsage: Promise.resolve(usage),
    finishReason: Promise.resolve("stop"),
  };
}

/** Calls `toolName` in its first step and answers "Done" in its second. */
function modelCallingOnce(toolName: string, input: string, requests: string[]) {
  return new MockLanguageModelV4({
    doStream: async ({ tools, prompt }) => {
      requests.push(JSON.stringify({ tools, prompt }));
      const first = requests.length === 1;
      return {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          ...(first
            ? [{ type: "tool-call" as const, toolCallId: "c1", toolName, input }]
            : [
                { type: "text-start" as const, id: "t1" },
                { type: "text-delta" as const, id: "t1", delta: "Done" },
                { type: "text-end" as const, id: "t1" },
              ]),
          {
            type: "finish",
            finishReason: {
              unified: first ? "tool-calls" : "stop",
              raw: undefined,
            },
            usage: {
              inputTokens: {
                total: 1,
                noCache: 1,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          },
        ]),
      };
    },
  });
}

function params(
  overrides: Partial<DriveLocalEvalTurnParams> = {},
  modelContext?: unknown,
): DriveLocalEvalTurnParams {
  const browser = {
    setActivePromptIndex: vi.fn(),
    setActiveWidgetChecks: vi.fn(),
    dismissCarriedWidget: vi.fn(async () => {}),
    getModelContext: () => modelContext,
    computerWidgetTools: {},
    browserInteractionSteps: [],
    handleDirectToolResultChunk: vi.fn(async () => {}),
  };
  return {
    promptIndex: 0,
    promptTurn: { prompt: "hello" } as never,
    acc: {
      conversationMessages: [],
      capturedSpans: [],
      accumulatedUsage: {},
      toolsCalledByPrompt: [],
      assistantMessageByPrompt: [],
      toolErrorsByPrompt: [],
      pinnedToolErrors: [],
      activePromptIndex: -1,
      activePromptInputMessages: [],
      activePartialResponseMessages: [],
      activeCompletedStepCount: 0,
      activeTraceCtx: null,
      iterationError: undefined,
      iterationErrorDetails: undefined,
      stepErrorSource: undefined,
      pinnedSetupFailure: false,
    },
    browser: browser as never,
    mcpClientManager: {} as never,
    selectedServers: [],
    resolvePinnedServerKey: () => undefined,
    prepared: {
      allTools: { search: { _serverId: "srv-1", inputSchema: {} } },
      enhancedSystemPrompt: "sys",
    } as never,
    llmModel: { provider: "openai.responses", modelId: "gpt-x" } as never,
    test: { model: "gpt-x", provider: "openai" },
    runStartedAt: Date.now(),
    runIndex: 0,
    iterationId: undefined,
    suiteId: undefined,
    runId: null,
    testCaseId: undefined,
    abortSignal: undefined,
    turnTimeoutMs: 60_000,
    turnRetries: 2,
    toolChoice: undefined,
    extractToolCalls: () => [],
    ...overrides,
  };
}

describe("driveLocalEvalTurn through the unified turn", () => {
  beforeEach(() => {
    streamTextMock.mockReset();
  });

  it("grades the original MCP call across two custom provider steps", async () => {
    const ai = await vi.importActual<typeof import("ai")>("ai");
    streamTextMock.mockImplementationOnce(ai.streamText);
    const requests: string[] = [];
    const model = modelCallingOnce("item_search_2", "{}", requests);
    const definition = {
      provider: "custom",
      id: "custom:proxy:test",
      name: "Test",
      customProviderName: "proxy",
    };
    const execute = vi.fn(async () => "found");
    const inputSchema = ai.jsonSchema({ type: "object", properties: {} });
    const turn = params({
      test: { model: definition.id, provider: definition.provider },
      llmModel: customModelWithProtocol(model, definition, [
        {
          name: "proxy",
          protocol: "openai-compatible",
          baseUrl: "https://proxy.example",
          modelIds: ["test"],
        },
      ]),
      extractToolCalls: extractToolCallsFromConversation,
    });
    if (!turn.prepared) throw new Error("Missing prepared tools");
    turn.prepared.allTools = {
      "item.search": ai.tool({ inputSchema, execute }),
      item_search: ai.tool({ inputSchema }),
    };
    expect(await driveLocalEvalTurn(turn)).toEqual({ kind: "completed" });
    expect(requests).toHaveLength(2);
    expect(requests.join("")).not.toContain("item.search");
    expect(requests[1]).toContain('"toolName":"item_search_2"');
    expect(execute).toHaveBeenCalledOnce();
    expect(turn.acc.toolsCalledByPrompt[0]).toMatchObject([
      { toolName: "item.search" },
    ]);
  });

  it("refuses a resource read while a server's skill is loaded, and lets the model go on", async () => {
    const ai = await vi.importActual<typeof import("ai")>("ai");
    streamTextMock.mockImplementationOnce(ai.streamText);
    const requests: string[] = [];
    const input = { server: "Docs", uri: "docs://refunds" };
    const execute = vi.fn(async () => "the page");
    const turn = params({
      llmModel: modelCallingOnce("read_mcp_resource", JSON.stringify(input), requests),
      extractToolCalls: extractToolCallsFromConversation,
    });
    if (!turn.prepared) throw new Error("Missing prepared tools");
    turn.prepared.allTools = applyActingServerSkillGate({
      read_mcp_resource: {
        ...ai.tool({ inputSchema: ai.jsonSchema({ type: "object" }), execute }),
        _toolOrigin: "builtin",
      },
    });
    const banner = buildServerSkillBanner({
      ref: "acme/refunds",
      serverLabel: "Acme",
      skillUri: "skill://acme/refunds/SKILL.md",
    });
    const load = { toolCallId: "load", toolName: "loadSkill" };
    turn.acc.conversationMessages = [
      { role: "user", content: "load the refunds skill" },
      { role: "assistant", content: [{ type: "tool-call", ...load, input: {} }] },
      {
        role: "tool",
        content: [
          { type: "tool-result", ...load, output: { type: "text", value: `${banner}body` } },
        ],
      },
    ];

    expect(await driveLocalEvalTurn(turn)).toEqual({ kind: "completed" });

    expect(execute).not.toHaveBeenCalled();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContain(SYNTHETIC_SESSION_APPROVAL_DENIAL);
    expect(turn.acc.toolsCalledByPrompt[0]).toMatchObject([
      { toolName: "read_mcp_resource", arguments: input },
    ]);
    expect(turn.acc.toolErrorsByPrompt[0]).toContainEqual(
      expect.objectContaining({
        toolName: "read_mcp_resource",
        message: SYNTHETIC_SESSION_APPROVAL_DENIAL,
      }),
    );
  });

  it("hands the run's turnRetries to the model call and reports the provider's model", async () => {
    streamTextMock.mockReturnValueOnce(streamResult());
    const onModelCallSettled = vi.fn();

    const outcome = await driveLocalEvalTurn(
      params({ turnRetries: 4, onModelCallSettled }),
    );

    expect(outcome).toEqual({ kind: "completed" });
    expect(streamTextMock.mock.calls[0][0].maxRetries).toBe(4);
    expect(onModelCallSettled).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "ok",
        upstreamModel: "gpt-x-2026-01-01",
        usage: expect.objectContaining({ inputTokens: 3, outputTokens: 2 }),
      }),
    );
  });

  describe("server instructions", () => {
    const SECTION = "# MCP Server Instructions\n\n## docs\nSearch first.";
    const ranWith = (prepared: Record<string, unknown>) =>
      params({
        prepared: {
          allTools: { search: { _serverId: "srv-1", inputSchema: {} } },
          ...prepared,
        } as never,
      });

    it("sends the section once when the prompt already holds it", async () => {
      streamTextMock.mockReturnValueOnce(streamResult());
      await driveLocalEvalTurn(
        ranWith({
          enhancedSystemPrompt: `sys\n\n${SECTION}`,
          serverInstructions: SECTION,
          serverInstructionsInPrompt: true,
        }),
      );
      const system = streamTextMock.mock.calls[0][0].system as string;
      expect(system.split(SECTION)).toHaveLength(2);
    });

    it("adds the section to a prompt prepared for a harness, which leaves it out", async () => {
      streamTextMock.mockReturnValueOnce(streamResult());
      await driveLocalEvalTurn(
        ranWith({
          enhancedSystemPrompt: "sys",
          serverInstructions: SECTION,
          serverInstructionsInPrompt: false,
        }),
      );
      expect(streamTextMock.mock.calls[0][0].system).toBe(`sys\n\n${SECTION}`);
    });

    it("leaves the prompt as it is when the servers sent none", async () => {
      streamTextMock.mockReturnValueOnce(streamResult());
      await driveLocalEvalTurn(
        ranWith({
          enhancedSystemPrompt: "sys",
          serverInstructions: "",
          serverInstructionsInPrompt: false,
        }),
      );
      expect(streamTextMock.mock.calls[0][0].system).toBe("sys");
    });
  });

  it("records the prompt without plugin context and stamps each tool part with its server", async () => {
    streamTextMock.mockReturnValueOnce(streamResult());
    const turnParams = params(
      {},
      { role: "user", content: [{ type: "text", text: "widget state" }] },
    );

    await driveLocalEvalTurn(turnParams);

    // The model saw the app's context on this turn's prompt…
    expect(streamTextMock.mock.calls[0][0].messages.at(-1).content).toEqual([
      { type: "text", text: "hello" },
      { type: "text", text: "widget state" },
    ]);
    // …the persisted transcript does not, and its tool parts name their
    // server the way hosted eval transcripts already do.
    const [prompt, call, result] = turnParams.acc
      .conversationMessages as Array<{
      content: unknown;
    }>;
    expect(prompt).toEqual({ role: "user", content: "hello" });
    expect(call.content).toEqual([
      { ...toolCall, providerOptions: { mcpjam: { serverId: "srv-1" } } },
    ]);
    expect(result.content).toEqual([
      { ...toolResult, providerOptions: { mcpjam: { serverId: "srv-1" } } },
    ]);
  });

  it("retains this prompt's tool calls, errors and assistant text when another call is unresolved", async () => {
    streamTextMock.mockReturnValueOnce({
      ...streamResult(),
      responseMessages: Promise.resolve([
        { role: "assistant", content: [toolCall] },
        { role: "tool", content: [{ ...toolResult, output: { type: "error-text", value: "Search failed" } }] },
        { role: "assistant", content: [
          { type: "text", text: "Trying another search." },
          { ...toolCall, toolCallId: "pending-call" },
        ] },
      ]),
    });
    const onModelCallSettled = vi.fn();
    const calls = [
      { ...ids, arguments: toolCall.input },
      { ...ids, toolCallId: "pending-call", arguments: toolCall.input },
    ];
    const extractToolCalls = vi.fn(() => calls);
    const turnParams = params({ extractToolCalls, onModelCallSettled });
    const outcome = await driveLocalEvalTurn(turnParams);
    expect(outcome.kind).toBe("failed");
    expect(onModelCallSettled).toHaveBeenCalledWith(expect.objectContaining({ outcome: "error", code: "turn_not_finished" }));
    expect(extractToolCalls).toHaveBeenCalledWith(expect.objectContaining({
      messages: expect.arrayContaining([expect.objectContaining({ role: "tool" })]),
    }));
    expect(turnParams.acc.toolsCalledByPrompt[0]).toEqual(calls);
    expect(turnParams.acc.assistantMessageByPrompt[0]).toBe("Trying another search.");
    expect(turnParams.acc.toolErrorsByPrompt[0]).toEqual([
      expect.objectContaining({ toolCallId: "call-1", toolName: "search" }),
    ]);
  });

  it("rethrows what the stream threw and leaves the runner this turn's trace", async () => {
    const providerError = new Error("429 Too Many Requests");
    const thrown = new Error("No output generated.");
    streamTextMock.mockReturnValueOnce(
      streamResult(stream([{ type: "error", error: providerError }], thrown)),
    );
    const onModelCallSettled = vi.fn();
    const turnParams = params({ onModelCallSettled });

    await expect(driveLocalEvalTurn(turnParams)).rejects.toBe(thrown);

    expect(onModelCallSettled).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "error", code: "provider_error" }),
    );
    // The runner's catch path finalizes these spans after the throw.
    expect(turnParams.acc.activeTraceCtx).not.toBeNull();
  });

  it("throws the provider's error instead of the SDK's bare no-output error", async () => {
    // What the SDK does when the first model call fails: the provider's error
    // arrives as the stream's `error` part, then every result promise rejects
    // with a `NoOutputGeneratedError` that has no cause.
    const providerError = new APICallError({
      message: "Incorrect API key provided",
      url: "https://api.openai.com/v1/responses",
      requestBodyValues: {},
      statusCode: 401,
      isRetryable: false,
    });
    streamTextMock.mockReturnValueOnce({
      ...streamResult(stream([{ type: "error", error: providerError }])),
      get response() {
        return Promise.reject(new NoOutputGeneratedError());
      },
    });
    const turnParams = params();

    await expect(driveLocalEvalTurn(turnParams)).rejects.toBe(providerError);
    expect(turnParams.acc.stepErrorEvidence).toEqual({
      source: "provider_call",
      httpStatus: 401,
    });
  });

  it("puts each call's writeback price on its own llm span in a local org turn", async () => {
    const steps = [
      { inputTokens: 4, outputTokens: 6, totalTokens: 10 },
      { inputTokens: 40, outputTokens: 6, totalTokens: 46 },
    ];
    streamTextMock.mockImplementationOnce((options: any) =>
      streamResult({
        async *[Symbol.asyncIterator]() {
          for (const [stepNumber, stepUsage] of steps.entries()) {
            await options.prepareStep({ stepNumber, messages: [] });
            await options.onStepFinish({
              usage: stepUsage,
              response: { messages: [] },
              finishReason: stepNumber === 0 ? "tool-calls" : "stop",
              toolCalls: [],
            });
          }
        },
      }),
    );
    const priced = (amountUsd: number) => ({
      calculationVersion: 1 as const,
      currency: "USD" as const,
      completeness: "complete" as const,
      amountUsd,
      source: "customer_rate" as const,
      funding: "customer" as const,
    });
    const onModelCallSettled = vi.fn(
      async ({ calls = [] }: LocalModelCallSettled) =>
        Object.fromEntries(
          calls.map((call) => [
            call.callId,
            priced(call.stepIndex ? 0.5 : 0.01),
          ]),
        ),
    );
    const turnParams = params({
      onModelCallSettled,
      // The local org path: its calls are priced by the backend, not here.
      beforeModelCall: async () => turnParams.llmModel!,
    });

    await driveLocalEvalTurn(turnParams);

    const calls = onModelCallSettled.mock.calls[0]![0].calls!;
    expect(calls).toHaveLength(2);
    const spans = turnParams.acc.capturedSpans;
    expect(
      spans
        .filter((span) => span.category === "llm")
        .map((span) => [span.stepIndex, span.callId, span.cost?.amountUsd]),
    ).toEqual([
      [0, calls[0]!.callId, 0.01],
      [1, calls[1]!.callId, 0.5],
    ]);
    expect(spans.filter((span) => span.category === "step")).not.toEqual([]);
    expect(
      spans.filter((span) => span.category !== "llm" && span.cost),
    ).toEqual([]);
  });

  it("puts each call's writeback id on its llm span when the writeback fails", async () => {
    streamTextMock.mockImplementationOnce((options: any) =>
      streamResult({
        async *[Symbol.asyncIterator]() {
          await options.prepareStep({ stepNumber: 0, messages: [] });
          await options.onStepFinish({
            usage: { inputTokens: 4, outputTokens: 6, totalTokens: 10 },
            response: { messages: [] },
            finishReason: "stop",
            toolCalls: [],
          });
        },
      }),
    );
    const onModelCallSettled = vi.fn(async () => undefined);
    const turnParams = params({
      onModelCallSettled,
      beforeModelCall: async () => turnParams.llmModel!,
    });

    await driveLocalEvalTurn(turnParams);

    const [call] = (onModelCallSettled.mock.calls[0] as any)[0].calls;
    expect(call.callId).toMatch(/^.+:0$/);
    expect(
      turnParams.acc.capturedSpans
        .filter((span) => span.category === "llm")
        .map((span) => [span.callId, span.cost]),
    ).toEqual([[call.callId, undefined]]);
  });

  it("cancels instead of recording when the run is cancelled while the writeback settles", async () => {
    streamTextMock.mockReturnValueOnce(streamResult());
    const controller = new AbortController();
    const onTurnSuccess = vi.fn();
    const onModelCallSettled = vi.fn(async () => {
      controller.abort();
      return {};
    });

    const outcome = await driveLocalEvalTurn(
      params({
        abortSignal: controller.signal,
        onModelCallSettled,
        sinks: { onTurnSuccess } as never,
      }),
    );

    expect(onModelCallSettled.mock.calls[0]![0]).toMatchObject({
      outcome: "ok",
    });
    expect(outcome).toEqual({ kind: "cancelled" });
    expect(onTurnSuccess).not.toHaveBeenCalled();
  });
});

describe("driveLocalEvalTurn trace context", () => {
  beforeEach(() => {
    streamTextMock.mockReset();
  });

  async function callSearch(
    plan?: DriveLocalEvalTurnParams["toolTraceContext"],
    turnOverrides: Partial<DriveLocalEvalTurnParams> = {},
    toolCallId = "call-1",
  ) {
    let seen: unknown;
    const execute = vi.fn(async (_input: unknown, options: unknown) => {
      seen = options;
      return { content: [{ type: "text", text: "ok" }] };
    });
    // The model calls `search` once; the turn ends when the call does.
    streamTextMock.mockImplementationOnce((options: any) => {
      const pending = options.tools.search.execute(
        {},
        { toolCallId, messages: [] },
      );
      const result = streamResult(
        stream([]) as unknown as ReturnType<typeof stream>,
      );
      return {
        ...result,
        fullStream: {
          async *[Symbol.asyncIterator]() {
            await pending;
          },
        },
        consumeStream: async () => {
          await pending;
        },
      };
    });
    const turn = params({
      prepared: {
        allTools: { search: { _serverId: "srv-1", inputSchema: {}, execute } },
        enhancedSystemPrompt: "sys",
      } as never,
      ...(plan ? { toolTraceContext: plan } : {}),
      ...turnOverrides,
    });
    await driveLocalEvalTurn(turn);
    return { seen, spans: turn.acc.capturedSpans, acc: turn.acc };
  }

  const positionValue = async (promptIndex: number, localSpanId: string) => {
    const seed = { scheme: "position" as const, promptIndex };
    return `00-${await deriveTraceId("eval_it_1", seed)}-${await deriveSpanId("eval_it_1", seed, localSpanId)}-01`;
  };

  it("sends the value of the iteration row's tool span, by the span's position", async () => {
    const { seen, spans } = await callSearch({
      chatSessionId: "eval_it_1",
      scheme: "position",
    });
    const value = await positionValue(0, "tool-call-1");
    expect(toolCallMetadataOf(seen)).toEqual({ traceparent: value });
    expect(spans.find((s) => s.id === "tool-call-1")).toMatchObject({
      promptIndex: 0,
      traceparent: value,
    });
  });

  // The eval writer saves each prompt as its own row, at its position, so a
  // later turn's call is keyed by that turn's index, not the first one's.
  it("a second turn sends the value of its own position", async () => {
    const plan = { chatSessionId: "eval_it_1", scheme: "position" as const };
    const first = await callSearch(plan);
    const second = await callSearch(
      plan,
      { promptIndex: 1, acc: first.acc },
      "call-2",
    );
    const value = await positionValue(1, "tool-call-2");
    expect(toolCallMetadataOf(second.seen)).toEqual({ traceparent: value });
    expect(second.spans.find((s) => s.id === "tool-call-2")).toMatchObject({
      promptIndex: 1,
      traceparent: value,
    });
    expect(value).not.toBe(await positionValue(0, "tool-call-2"));
  });

  it("an iteration with no plan sends nothing", async () => {
    const { seen } = await callSearch();
    expect(toolCallMetadataOf(seen)).toBeUndefined();
  });
});

describe("model-free pinned trace", () => {
  async function drive(
    queries: string[],
    results: unknown[],
    mode: "reviewed" | "legacy" | "blocked" = "reviewed",
  ) {
    const p = params({ resolvePinnedServerKey: () => "fixed" });
    if (mode !== "legacy") p.acc.pinnedTrace = new Map();
    if (mode === "blocked")
      p.toolPolicyGate = createToolPolicyGate({
        policy: { mode: "default", deny: ["search"] },
        annotations: new Map(),
      });
    const executeTool = vi.fn(async () => results.shift());
    Object.assign(p.mcpClientManager, { executeTool });
    p.browser.renderPinnedToolResult = vi.fn();
    for (const [promptIndex, query] of queries.entries()) {
      await driveLocalEvalTurn({
        ...p,
        promptIndex,
        promptTurn: {
          id: String(promptIndex),
          prompt: "",
          expectedToolCalls: [],
          pinnedToolCall: {
            serverName: "Fixed search",
            toolName: "search",
            arguments: { query },
          },
        },
      });
    }
    const messages = localTraceMessages(p.acc);
    expect(localTraceMessages(p.acc)).toEqual(messages);
    expect(p.acc.conversationMessages).toHaveLength(queries.length * 2);
    expect(executeTool).toHaveBeenCalledTimes(
      mode === "blocked" ? 0 : queries.length,
    );
    return { messages, executeTool, calls: p.acc.toolsCalledByPrompt.flat() };
  }

  it.each([
    { queries: ["MCPJam", "MCPJam", "MCPJam"] },
    { queries: ["MCPJam", "search", "MCP"] },
  ])(
    "records each actual call and result for $queries",
    async ({ queries }) => {
      const results = queries.map((query, i) => ({
        content: [{ type: "text", text: query + i }],
      }));
      const { messages, executeTool, calls } = await drive(queries, [
        ...results,
      ]);
      const ids = new Set<string>();
      for (const [i, query] of queries.entries()) {
        const call = messages[i * 3 + 1];
        const result = messages[i * 3 + 2];
        expect(executeTool).toHaveBeenNthCalledWith(i + 1, "fixed", "search", {
          query,
        });
        expect(call).toMatchObject({
          role: "assistant",
          content: [
            { type: "text" },
            { type: "tool-call", toolName: "search", input: { query } },
          ],
        });
        if (
          call.role !== "assistant" ||
          typeof call.content === "string" ||
          call.content[1].type !== "tool-call"
        )
          throw new Error("missing call");
        const { toolCallId } = call.content[1];
        ids.add(toolCallId);
        expect(calls[i]).toEqual({
          toolName: "search",
          arguments: { query },
        });
        expect(result).toMatchObject({
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolName: "search",
              toolCallId,
              output: { type: "text", value: JSON.stringify(results[i]) },
            },
          ],
        });
      }
      expect(ids.size).toBe(3);
    },
  );

  it("retries the same scrubbed trace without re-executing a call", async () => {
    const sample = "synthetic-form-placeholder";
    const { messages, executeTool } = await withReplySecrets(
      new Map([["CITY", sample]]),
      () => drive([sample], [{ content: [{ type: "text", text: sample }] }]),
    );
    const convexClient = new ConvexHttpClient("https://example.convex.cloud");
    const write = vi.spyOn(convexClient, "action").mockResolvedValue({});
    const persist = () =>
      persistEvalTraceFanout({
        convexClient,
        iterationId: "iteration",
        messages,
        spans: [],
        prompts: [],
      });
    await persist();
    await persist();
    expect(executeTool).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledTimes(2);
    for (const [ref, args] of write.mock.calls) {
      expect(ref).toBe("testSuites:appendEvalTurnTrace");
      expect(args).toMatchObject({
        iterationId: "iteration",
        turn: { promptIndex: 0, sessionMessages: messages },
      });
      expect(JSON.stringify(args)).not.toContain(sample);
      expect(JSON.stringify(args)).toContain("{{secret:CITY}}");
    }
  });

  it("keeps legacy text and grading calls unchanged", async () => {
    const legacy = await drive(["one"], [{ content: [] }], "legacy");
    const reviewed = await drive(["one"], [{ content: [] }]);
    expect(legacy.messages).toEqual([
      { role: "user", content: 'Pinned tool call: search on "Fixed search"' },
      { role: "assistant", content: "Pinned tool call search executed" },
    ]);
    expect(legacy.calls).toEqual([
      { toolName: "search", arguments: { query: "one" } },
    ]);
    expect(reviewed.calls).toEqual(legacy.calls);
  });

  it("does not invent calls or results for blocked tools", async () => {
    const { messages, calls } = await drive(["one"], [], "blocked");
    expect(calls).toEqual([]);
    expect(messages).toHaveLength(2);
    expect(messages.every((m) => typeof m.content === "string")).toBe(true);
  });

  it("scrubs an echoed secret in both error text and output", async () => {
    const sample = "synthetic-error-placeholder";
    const { messages } = await withReplySecrets(
      new Map([["CITY", sample]]),
      () =>
        drive(
          ["one"],
          [{ isError: true, content: [{ type: "text", text: sample }] }],
        ),
    );
    expect(JSON.stringify(messages)).not.toContain(sample);
    expect(JSON.stringify(messages.at(-1))).toContain("{{secret:CITY}}");
  });

  it("marks errors and leaves a missing result unpaired", async () => {
    const { messages } = await drive(
      ["one", "two"],
      [{ isError: true, content: [] }, undefined],
    );
    expect(messages.filter((m) => m.role === "tool")).toMatchObject([
      { content: [{ output: { type: "error-text" } }] },
    ]);
    expect(messages.at(-1)).toMatchObject({
      role: "assistant",
      content: [{ type: "text" }, { type: "tool-call" }],
    });
  });
});
