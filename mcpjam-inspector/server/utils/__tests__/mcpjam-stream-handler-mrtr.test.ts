import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  executeToolCallsFromMessages,
  hasUnresolvedToolCalls,
} from "@/shared/http-tool-calls";
import { z } from "zod";
import { SCOPE_STEP_UP_SUSPEND_CODE } from "@/shared/scope-step-up";
import { ScopeStepUpSuspendSignal } from "../scope-step-up-continuation.js";
import { handleMCPJamFreeChatModel, runChatEngineLoop } from "../mcpjam-stream-handler";
import type { MrtrEngineResume } from "../mrtr-hosted-chat.js";
import { MrtrSuspendedSignal } from "../mrtr-hosted-collector.js";
import {
  initInputRequiredState,
  resumeInputRequiredOperation,
  toolCallMetadataOf,
} from "@mcpjam/sdk";
import { deriveSpanId, deriveTraceId } from "@/shared/trace-identity";

let lastExecution: Promise<void> | null = null;
let writtenChunks: any[] = [];

const buildSsePayload = (events: any[]) =>
  `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`;

const createSseResponse = (events: any[]) => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(buildSsePayload(events)));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    createUIMessageStream: vi.fn(({ execute, onFinish }) => {
      const writer = { write: vi.fn((chunk) => writtenChunks.push(chunk)) };
      lastExecution = Promise.resolve(execute({ writer })).then(async () => {
        await onFinish?.();
      });
      return { getReader: vi.fn() };
    }),
    createUIMessageStreamResponse: vi
      .fn()
      .mockReturnValue(
        new Response("{}", { headers: { "Content-Type": "text/event-stream" } }),
      ),
  };
});

vi.mock("@/shared/http-tool-calls", async () => {
  const actual = await vi.importActual<typeof import("@/shared/http-tool-calls")>(
    "@/shared/http-tool-calls",
  );
  return {
    ...actual,
    hasUnresolvedToolCalls: vi.fn().mockReturnValue(false),
    executeToolCallsFromMessages: vi.fn().mockResolvedValue([]),
  };
});

vi.mock("../logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), systemEvent: vi.fn(), event: vi.fn() },
  captureOriginErrorToSentry: vi.fn(),
}));

const managerStub = () =>
  ({
    getAllToolsMetadata: vi.fn().mockReturnValue({}),
    hasServer: vi.fn().mockReturnValue(true),
    listServers: vi.fn().mockReturnValue(["srv"]),
    readResource: vi.fn(),
  }) as any;

const textStep = [
  { type: "text-start", id: "t1" },
  { type: "text-delta", id: "t1", delta: "all done" },
  { type: "text-end", id: "t1" },
  { type: "finish", finishReason: "stop" },
];

const toolCallStep = [
  {
    type: "tool-input-available",
    toolCallId: "call-1",
    toolName: "do_thing",
    input: { x: 1 },
  },
  { type: "finish", finishReason: "stop" },
];

describe("mcpjam-stream-handler — hosted MRTR (§12.5)", () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    writtenChunks = [];
    lastExecution = null;
    vi.clearAllMocks();
    vi.mocked(hasUnresolvedToolCalls).mockReturnValue(false);
    vi.mocked(executeToolCallsFromMessages).mockResolvedValue([]);
    global.fetch = vi.fn().mockResolvedValue(createSseResponse(textStep));
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("suspends WITHOUT blocking the worker when a tool call returns input_required", async () => {
    // Model emits a tool-call; executing it throws the suspend signal.
    global.fetch = vi.fn().mockResolvedValue(createSseResponse(toolCallStep));
    vi.mocked(executeToolCallsFromMessages).mockRejectedValue(
      Object.assign(new Error("suspended"), { code: "MRTR_SUSPENDED" }),
    );
    const onConversationComplete = vi.fn();

    await handleMCPJamFreeChatModel({
      messages: [{ role: "user", content: "do it" }] as any,
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools: { do_thing: { _serverId: "srv" } } as any,
      mcpClientManager: managerStub(),
      onConversationComplete,
    } as any);
    await lastExecution;

    // Worker returned control: the turn finished (persisted) instead of hanging,
    // and no error chunk was emitted for the suspend.
    expect(onConversationComplete).toHaveBeenCalledTimes(1);
    expect(writtenChunks.some((c) => c?.type === "error")).toBe(false);
    // The suspended tool-call is still UNRESOLVED in the persisted history.
    const history = onConversationComplete.mock.calls[0][0] as any[];
    const hasUnresolved =
      history.some(
        (m) =>
          m?.role === "assistant" &&
          Array.isArray(m.content) &&
          m.content.some((p: any) => p.type === "tool-call"),
      ) && !history.some((m) => m?.role === "tool");
    expect(hasUnresolved).toBe(true);
  });

  // KES-1071 (O5): the paused call's span is in the FIRST run, and the leg a
  // later request resumes is rebuilt from the operation state the first leg
  // stored, so it names that same span.
  it("a suspended call's span keeps the value it sent, and the resumed leg carries it", async () => {
    global.fetch = vi.fn().mockResolvedValue(createSseResponse(toolCallStep));
    let sent: unknown;
    const tool = {
      _serverId: "srv",
      execute: vi.fn(async (_input: unknown, options: unknown) => {
        sent = options;
        throw new MrtrSuspendedSignal("op-1", 0);
      }),
    };
    // The call is pending until a tool message answers it.
    vi.mocked(hasUnresolvedToolCalls).mockImplementation(
      (messages: any[]) =>
        messages.some((m) => m?.role === "assistant" && Array.isArray(m.content)) &&
        !messages.some((m) => m?.role === "tool"),
    );
    vi.mocked(executeToolCallsFromMessages).mockImplementation(
      async (messages: any[], options: any) => {
        await options.tools.do_thing.execute({ x: 1 }, { toolCallId: "call-1", messages });
        return [];
      },
    );
    const onConversationComplete = vi.fn();
    await handleMCPJamFreeChatModel({
      messages: [{ role: "user", content: "do it" }] as any,
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools: { do_thing: tool } as any,
      mcpClientManager: managerStub(),
      chatSessionId: "cs_1",
      toolTraceContext: { chatSessionId: "cs_1", scheme: "turn" },
      onConversationComplete,
    } as any);
    await lastExecution;

    const firstRun = onConversationComplete.mock.calls[0]![1];
    const seed = { scheme: "turn" as const, turnId: firstRun.turnId };
    const value = `00-${await deriveTraceId("cs_1", seed)}-${await deriveSpanId("cs_1", seed, "backend-tool-call-1")}-01`;
    expect(toolCallMetadataOf(sent)).toEqual({ traceparent: value });
    expect(
      firstRun.spans.find((s: any) => s.id === "backend-tool-call-1"),
    ).toMatchObject({ traceparent: value });

    // The first leg's params are what the hosted continuation stores; a later
    // request resumes from them as JSON.
    const state = JSON.parse(
      JSON.stringify(
        initInputRequiredState({
          method: "tools/call",
          params: { name: "do_thing", arguments: { x: 1 }, _meta: { traceparent: value } },
        }),
      ),
    );
    const legs: Array<Record<string, any>> = [];
    await resumeInputRequiredOperation({} as never, state, {}, {
      sender: async (request: any) => {
        legs.push(request.params);
        return { content: [] };
      },
    });
    expect(legs).toHaveLength(1);
    expect(legs[0]!._meta).toEqual({ traceparent: value });
  });

  it.each(["saved", "expired", "wrong-call", "unverified"] as const)(
    "reports the initial OAuth pause from its %s continuation", async (kind) => {
      const { hasUnresolvedToolCalls: checkHistory } = await vi.importActual<
        typeof import("@/shared/http-tool-calls")
      >("@/shared/http-tool-calls");
      vi.mocked(hasUnresolvedToolCalls).mockImplementation(checkHistory);
      global.fetch = vi.fn().mockResolvedValue(createSseResponse(toolCallStep));
      const event = new ScopeStepUpSuspendSignal({
        version: 1, kind: "scope_step_up_required", serverId: "srv",
        continuationId: "operation-1", toolCallId: kind === "wrong-call" ? "another-call" : "call-1",
        expiresAt: Date.now() + (kind === "expired" ? -1000 : 60000),
        operation: { method: "tools/call", operation: "do_thing" },
      });
      vi.mocked(executeToolCallsFromMessages).mockRejectedValue(
        kind === "unverified" ? { code: event.code, event: event.event } : event,
      );
      const onStreamComplete = vi.fn();
      const onConversationComplete = vi.fn();
      const { turnResult } = await runChatEngineLoop({
        messages: [{ role: "user", content: "do it" }], modelId: "openai/gpt-5-mini",
        systemPrompt: "sys", tools: { do_thing: { inputSchema: z.object({ x: z.number() }), execute: vi.fn() } },
        mcpClientManager: managerStub(), onConversationComplete, onStreamComplete,
      }, "none");
      expect(turnResult).toEqual({
        state: "awaiting", reason: "scope-step-up", resumable: kind === "saved",
        dispatch: kind === "saved" ? "not-started" : "unknown",
      });
      expect(onStreamComplete).toHaveBeenCalledWith(turnResult);
      expect(onConversationComplete.mock.calls[0]?.[3]).toEqual(turnResult);
    },
  );

  it("reports a handled backend error to the headless caller and completion callbacks", async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response("Unavailable", { status: 503 }));
    const onConversationComplete = vi.fn();
    const onStreamComplete = vi.fn();
    const { turnResult, turnTrace } = await runChatEngineLoop({
      messages: [{ role: "user", content: "hello" }],
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools: {},
      mcpClientManager: managerStub(),
      onConversationComplete,
      onStreamComplete,
    }, "none");
    expect(turnTrace?.finishReason).toBe("error");
    expect(turnResult).toEqual({ state: "failed", dispatch: "not-started" });
    expect(onStreamComplete).toHaveBeenCalledWith(turnResult);
    expect(onConversationComplete.mock.calls[0]?.[3]).toEqual(turnResult);
  });

  it("keeps the finished provider call's llm span and cost when a tool suspends", async () => {
    const cost = {
      calculationVersion: 1,
      currency: "USD",
      completeness: "complete",
      amountUsd: 0.0021,
      source: "provider_reported",
      funding: "mcpjam",
    };
    global.fetch = vi.fn().mockResolvedValue(
      createSseResponse([
        toolCallStep[0],
        {
          type: "finish",
          finishReason: "tool-calls",
          messageMetadata: { inputTokens: 3, outputTokens: 4, cost },
        },
      ]),
    );
    // The step has a call to run, which suspends.
    vi.mocked(hasUnresolvedToolCalls).mockReturnValueOnce(true);
    vi.mocked(executeToolCallsFromMessages).mockRejectedValue(
      Object.assign(new Error("suspended"), { code: "MRTR_SUSPENDED" }),
    );

    await handleMCPJamFreeChatModel({
      messages: [{ role: "user", content: "do it" }] as any,
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools: { do_thing: { _serverId: "srv" } } as any,
      mcpClientManager: managerStub(),
      onConversationComplete: vi.fn(),
    } as any);
    await lastExecution;

    const snapshots = writtenChunks.filter(
      (c) => c?.type === "data-trace-event" && c.data?.type === "trace_snapshot",
    );
    const spans = snapshots[snapshots.length - 1].data.snapshot.spans as any[];
    expect(
      spans
        .filter((span) => span.category === "llm")
        .map((span) => [span.stepIndex, span.cost]),
    ).toEqual([[0, cost]]);
    expect(executeToolCallsFromMessages).toHaveBeenCalled();
  });

  it("resumes: drives the leg, splices the result, and runs the model to a final assistant message", async () => {
    const resolve = vi.fn(async () => ({
      kind: "complete" as const,
      toolResultMessage: {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "do_thing",
            output: { type: "json", value: { ok: true } },
            result: { ok: true },
            serverId: "srv",
          },
        ],
      } as any,
    }));
    const mrtrResume: MrtrEngineResume = { toolCallId: "call-1", resolve };
    const onConversationComplete = vi.fn();

    await handleMCPJamFreeChatModel({
      messages: [
        { role: "user", content: "do it" },
        {
          role: "assistant",
          content: [
            { type: "tool-call", toolCallId: "call-1", toolName: "do_thing", input: {} },
          ],
        },
      ] as any,
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools: { do_thing: { _serverId: "srv" } } as any,
      mcpClientManager: managerStub(),
      mrtrResume,
      onConversationComplete,
    } as any);
    await lastExecution;

    expect(resolve).toHaveBeenCalledTimes(1);
    // The resume knows which of the model's calls it answers.
    expect(resolve).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        call: expect.objectContaining({ toolName: "do_thing", input: {} }),
      }),
    );
    // The model WAS called after the splice (agent loop resumed).
    expect(global.fetch).toHaveBeenCalled();
    const history = onConversationComplete.mock.calls[0][0] as any[];
    // The driven tool-result is spliced in...
    expect(
      history.some(
        (m) =>
          m?.role === "tool" &&
          m.content.some((p: any) => p.toolCallId === "call-1"),
      ),
    ).toBe(true);
    // ...and a final assistant text message followed.
    const finalText = history
      .filter((m) => m?.role === "assistant")
      .flatMap((m: any) => (Array.isArray(m.content) ? m.content : []))
      .some((p: any) => p?.type === "text" && String(p.text).includes("all done"));
    expect(finalText).toBe(true);
  });

  describe("the span of the run a resume drives (KES-1101)", () => {
    const toolResult = {
      kind: "complete" as const,
      toolResultMessage: {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "do_thing",
            output: { type: "json", value: { ok: true } },
          },
        ],
      } as any,
    };
    const pausedHistory = [
      { role: "user", content: "do it" },
      {
        role: "assistant",
        content: [
          { type: "tool-call", toolCallId: "call-1", toolName: "do_thing", input: { x: 1 } },
        ],
      },
    ];
    async function runResume(resolve: MrtrEngineResume["resolve"]) {
      const onConversationComplete = vi.fn();
      await handleMCPJamFreeChatModel({
        messages: pausedHistory as any,
        modelId: "openai/gpt-5-mini",
        systemPrompt: "sys",
        tools: { do_thing: { _serverId: "srv", execute: vi.fn() } } as any,
        mcpClientManager: managerStub(),
        chatSessionId: "cs_1",
        toolTraceContext: { chatSessionId: "cs_1", scheme: "turn" },
        mrtrResume: { toolCallId: "call-1", resolve },
        onConversationComplete,
      } as any);
      await lastExecution;
      const run = onConversationComplete.mock.calls[0]![1];
      return (run.spans as any[]).filter((s) => s.id === "backend-tool-call-1");
    }

    it("a question round gets a span with the first run's traceparent", async () => {
      const first = "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01";
      // Read before the engine reads its clock, so the wait is at least 5s.
      const pausedAt = Date.now() - 5_000;
      const spans = await runResume(async (_emit, run) => {
        run?.paused?.({
          reason: "question",
          pausedAt,
          traceparent: first,
        });
        return toolResult;
      });
      expect(spans).toHaveLength(1);
      expect(spans[0]).toMatchObject({
        category: "tool",
        toolCallId: "call-1",
        toolName: "do_thing",
        status: "ok",
        traceparent: first,
        pause: { reason: "question", resumed: true, waitMs: expect.any(Number) },
      });
      expect(spans[0].pause.waitMs).toBeGreaterThanOrEqual(5_000);
    });

    it("the repeat after a sign-in runs through the trace wrapper with its own traceparent", async () => {
      let sent: unknown;
      const spans = await runResume(async (_emit, run) => {
        run?.paused?.({ reason: "sign_in", pausedAt: Date.now() - 1_000 });
        const tools = run!.traceTools!({
          do_thing: {
            _serverId: "srv",
            execute: async (_input: unknown, options: unknown) => {
              sent = options;
              return { content: [] };
            },
          },
        } as any);
        await tools.do_thing!.execute!({ x: 1 }, { toolCallId: "call-1", messages: [] });
        return toolResult;
      });
      expect(spans).toHaveLength(1);
      const { traceparent } = toolCallMetadataOf(sent) as { traceparent: string };
      expect(spans[0]).toMatchObject({
        traceparent,
        pause: { reason: "sign_in", resumed: true, waitMs: expect.any(Number) },
      });
      expect(spans[0].pause).not.toHaveProperty("paused");
    });
  });

  it("re-suspends on resume (next round) WITHOUT calling the model", async () => {
    const resolve = vi.fn(async () => ({ kind: "suspended" as const, round: 2 }));
    const onConversationComplete = vi.fn();
    const onStreamComplete = vi.fn();

    await handleMCPJamFreeChatModel({
      messages: [
        { role: "user", content: "do it" },
        {
          role: "assistant",
          content: [
            { type: "tool-call", toolCallId: "call-1", toolName: "do_thing", input: {} },
          ],
        },
      ] as any,
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools: { do_thing: { _serverId: "srv" } } as any,
      mcpClientManager: managerStub(),
      scopeStepUpResume: { toolCallId: "call-1", resolve } as MrtrEngineResume,
      onConversationComplete,
      onStreamComplete,
    } as any);
    await lastExecution;

    expect(resolve).toHaveBeenCalledTimes(1);
    // Paused again: the model was NOT run.
    expect(global.fetch).not.toHaveBeenCalled();
    // Still persisted (partial), with the tool-call unresolved.
    expect(onConversationComplete).toHaveBeenCalledTimes(1);
    expect(onStreamComplete).toHaveBeenCalledWith({
      state: "awaiting",
      reason: "scope-step-up",
      resumable: true,
      dispatch: "not-started",
    });
  });

  it("halts on an indeterminate resume WITHOUT fabricating a result or calling the model", async () => {
    const resolve = vi.fn(async () => ({
      kind: "halted" as const,
      outcome: "indeterminate" as const,
      reason: "lease expired",
    }));
    const onConversationComplete = vi.fn();

    await handleMCPJamFreeChatModel({
      messages: [
        { role: "user", content: "do it" },
        {
          role: "assistant",
          content: [
            { type: "tool-call", toolCallId: "call-1", toolName: "do_thing", input: {} },
          ],
        },
      ] as any,
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools: { do_thing: { _serverId: "srv" } } as any,
      mcpClientManager: managerStub(),
      mrtrResume: { toolCallId: "call-1", resolve } as MrtrEngineResume,
      onConversationComplete,
    } as any);
    await lastExecution;

    expect(global.fetch).not.toHaveBeenCalled();
    const history = onConversationComplete.mock.calls[0][0] as any[];
    // No tool-result was fabricated for the indeterminate side-effecting op.
    expect(history.some((m) => m?.role === "tool")).toBe(false);
  });
});

describe("mcpjam-stream-handler — a sibling suspends while a step drains before an approval pause", () => {
  // One step, three calls: one that needs approval, one that does not and
  // completes, and one that does not and SUSPENDS (MRTR or scope step-up).
  // The step pauses for the approval, so it first drains the two
  // approval-free calls. The REAL executor is used on purpose: what matters is
  // what it does on a suspend — splice the completed sibling's result into the
  // history, then rethrow.
  const originalFetch = global.fetch;
  let suspendCode = "MRTR_SUSPENDED";
  const suspendSignal = () =>
    Object.assign(new Error("operation suspended"), { code: suspendCode });
  const threeCallStep = [
    {
      type: "tool-input-available",
      toolCallId: "gated-1",
      toolName: "delete_thing",
      input: { id: 7 },
    },
    {
      type: "tool-input-available",
      toolCallId: "free-1",
      toolName: "list_things",
      input: {},
    },
    {
      type: "tool-input-available",
      toolCallId: "ask-1",
      toolName: "ask_user",
      input: {},
    },
    { type: "finish", finishReason: "tool-calls" },
  ];
  const buildTools = () => {
    const gated = vi.fn(async () => ({
      content: [{ type: "text", text: "deleted" }],
    }));
    const free = vi.fn(async () => ({
      content: [{ type: "text", text: "listed" }],
    }));
    const ask = vi.fn(async () => {
      throw suspendSignal();
    });
    return {
      spies: { gated, free, ask },
      tools: {
        delete_thing: { _serverId: "srv", needsApproval: true, execute: gated },
        list_things: { _serverId: "srv", execute: free },
        ask_user: { _serverId: "srv", execute: ask },
      } as any,
    };
  };
  const outputsFor = (toolCallId: string) =>
    writtenChunks.filter(
      (chunk) =>
        chunk?.type === "tool-output-available" &&
        chunk.toolCallId === toolCallId,
    );

  beforeEach(async () => {
    writtenChunks = [];
    lastExecution = null;
    suspendCode = "MRTR_SUSPENDED";
    vi.clearAllMocks();
    const actual = await vi.importActual<
      typeof import("@/shared/http-tool-calls")
    >("@/shared/http-tool-calls");
    vi.mocked(executeToolCallsFromMessages).mockImplementation(
      actual.executeToolCallsFromMessages,
    );
    vi.mocked(hasUnresolvedToolCalls).mockImplementation(
      actual.hasUnresolvedToolCalls,
    );
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("marks a non-abort checkpoint error as failed after emitting an approval", async () => {
    global.fetch = vi.fn().mockResolvedValue(createSseResponse([threeCallStep[0], threeCallStep[3]]));
    const { tools, spies } = buildTools();
    const onStreamComplete = vi.fn();
    const failedCheckpoint = vi.fn(() => { throw new Error("checkpoint failed"); });
    await handleMCPJamFreeChatModel({
      messages: [{ role: "user", content: "clean up" }],
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools,
      mcpClientManager: managerStub(),
      clientSuppliedHistory: true,
      durableCheckpoint: async () => {
        if (writtenChunks.some((chunk) => chunk.type === "tool-approval-request" && chunk.toolCallId === "gated-1")) failedCheckpoint();
      },
      onStreamComplete,
    });
    await lastExecution;
    expect(failedCheckpoint).toHaveBeenCalledOnce();
    expect(spies.gated).not.toHaveBeenCalled();
    expect(onStreamComplete).toHaveBeenCalledWith(expect.objectContaining({ state: "failed" }));
  });

  it.each([
    ["an MRTR", "MRTR_SUSPENDED"],
    ["a scope step-up", SCOPE_STEP_UP_SUSPEND_CODE],
  ])(
    "emits the completed sibling's result when %s suspend interrupts the drain, persists it, and still pauses for the approval",
    async (_label, code) => {
      suspendCode = code;
      global.fetch = vi
        .fn()
        .mockResolvedValue(createSseResponse(threeCallStep));
      const { spies, tools } = buildTools();
      const onConversationComplete = vi.fn();

      await handleMCPJamFreeChatModel({
        messages: [{ role: "user", content: "clean up" }] as any,
        modelId: "openai/gpt-5-mini",
        systemPrompt: "sys",
        tools,
        mcpClientManager: managerStub(),
        clientSuppliedHistory: true,
        onConversationComplete,
      } as any);
      await lastExecution;

      expect(spies.free).toHaveBeenCalledTimes(1);
      expect(spies.ask).toHaveBeenCalledTimes(1);
      expect(spies.gated).not.toHaveBeenCalled();
      // The client is told the completed sibling's result, exactly once.
      expect(outputsFor("free-1")).toHaveLength(1);
      // The suspended call has no result, and the gated call waits for its pill.
      expect(outputsFor("ask-1")).toHaveLength(0);
      expect(
        writtenChunks.some(
          (chunk) =>
            chunk?.type === "tool-approval-request" &&
            chunk.toolCallId === "gated-1",
        ),
      ).toBe(true);
      expect(writtenChunks.some((chunk) => chunk?.type === "error")).toBe(
        false,
      );
      const history = onConversationComplete.mock.calls[0]?.[0] as any[];
      const resultIds = history
        .filter((message) => message?.role === "tool")
        .flatMap((message) => message.content)
        .filter((part: any) => part.type === "tool-result")
        .map((part: any) => part.toolCallId);
      expect(resultIds).toEqual(["free-1"]);
    },
  );

  it("does not leave the turn stuck: the MRTR resume and then the approval resume complete it without re-running or disowning the sibling", async () => {
    // Request 1: the pause above, to learn the approval id the server minted.
    global.fetch = vi.fn().mockResolvedValue(createSseResponse(threeCallStep));
    const first = buildTools();
    await handleMCPJamFreeChatModel({
      messages: [{ role: "user", content: "clean up" }] as any,
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools: first.tools,
      mcpClientManager: managerStub(),
      clientSuppliedHistory: true,
    } as any);
    await lastExecution;
    const approvalId = writtenChunks.find(
      (chunk) => chunk?.type === "tool-approval-request",
    )?.approvalId;
    expect(approvalId).toBeTruthy();
    const freeOutput = outputsFor("free-1")[0]?.output;
    expect(freeOutput).toBeDefined();

    // What the browser now holds: the three calls, the pill, and the
    // completed sibling's result.
    const assistant = {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "gated-1",
          toolName: "delete_thing",
          input: { id: 7 },
        },
        { type: "tool-approval-request", approvalId, toolCallId: "gated-1" },
        {
          type: "tool-call",
          toolCallId: "free-1",
          toolName: "list_things",
          input: {},
        },
        {
          type: "tool-call",
          toolCallId: "ask-1",
          toolName: "ask_user",
          input: {},
        },
      ],
    };
    const freeResult = {
      type: "tool-result",
      toolCallId: "free-1",
      toolName: "list_things",
      output: { type: "json", value: freeOutput },
    };
    const askResult = {
      type: "tool-result",
      toolCallId: "ask-1",
      toolName: "ask_user",
      output: { type: "json", value: { answer: "yes" } },
    };

    // Request 2: the user answers the MRTR prompt first. The resume resolves
    // the suspended call; the turn stays paused ONLY because the approval is
    // still open — the drained sibling is neither re-run nor answered.
    writtenChunks = [];
    lastExecution = null;
    global.fetch = vi.fn().mockResolvedValue(createSseResponse(textStep));
    const second = buildTools();
    const resolve = vi.fn(async () => ({
      kind: "complete" as const,
      toolResultMessage: { role: "tool", content: [askResult] } as any,
    }));
    await handleMCPJamFreeChatModel({
      messages: [
        { role: "user", content: "clean up" },
        assistant,
        { role: "tool", content: [freeResult] },
      ] as any,
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools: second.tools,
      mcpClientManager: managerStub(),
      clientSuppliedHistory: true,
      mrtrResume: { toolCallId: "ask-1", resolve } as MrtrEngineResume,
    } as any);
    await lastExecution;
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(second.spies.free).not.toHaveBeenCalled();
    expect(outputsFor("free-1")).toHaveLength(0);
    expect(outputsFor("ask-1")).toHaveLength(1);

    // Request 3: the user approves. The approved call runs, nothing is
    // answered "not run", and the model finishes the turn.
    writtenChunks = [];
    lastExecution = null;
    global.fetch = vi.fn().mockResolvedValue(createSseResponse(textStep));
    const third = buildTools();
    const onConversationComplete = vi.fn();
    await handleMCPJamFreeChatModel({
      messages: [
        { role: "user", content: "clean up" },
        assistant,
        {
          role: "tool",
          content: [
            freeResult,
            askResult,
            { type: "tool-approval-response", approvalId, approved: true },
          ],
        },
      ] as any,
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools: third.tools,
      mcpClientManager: managerStub(),
      clientSuppliedHistory: true,
      onConversationComplete,
    } as any);
    await lastExecution;
    expect(third.spies.gated).toHaveBeenCalledTimes(1);
    expect(third.spies.free).not.toHaveBeenCalled();
    expect(third.spies.ask).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalled();
    expect(JSON.stringify(writtenChunks)).not.toContain("Not run");
    const finalHistory = onConversationComplete.mock.calls[0]?.[0] as any[];
    expect(
      finalHistory
        .filter((message) => message?.role === "assistant")
        .flatMap((message: any) =>
          Array.isArray(message.content) ? message.content : [],
        )
        .some(
          (part: any) =>
            part?.type === "text" && String(part.text).includes("all done"),
        ),
    ).toBe(true);
  });
});
