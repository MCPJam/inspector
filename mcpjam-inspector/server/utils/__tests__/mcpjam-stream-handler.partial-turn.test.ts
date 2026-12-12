/**
 * The hosted engine's partial-turn hook (KES-1073): a stopped turn, or one
 * that threw, calls `onPartialTurn` once with its trace and saves no
 * conversation; a turn saved the usual way states its outcome only when the
 * chat screen passed the hook, because headless callers copy this trace into
 * saves that state none (F1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  executeToolCallsFromMessages,
  hasUnresolvedToolCalls,
} from "@/shared/http-tool-calls";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { handleMCPJamFreeChatModel } from "../mcpjam-stream-handler";
import { handleHostedOrgChatModel } from "../org-model-stream-handler";
import type { PartialTurnTrace } from "../../services/chat-turn/partial-turn-save.js";
import { prepareHostedContextCompactionStep } from "../context-compaction/hosted-runtime.js";

let lastExecution: Promise<void> | null = null;
let writtenChunks: Array<{ type?: string }> = [];

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    createUIMessageStream: vi.fn(({ execute, onFinish }) => {
      const writer = {
        write: vi.fn((chunk) => {
          writtenChunks.push(chunk);
        }),
      };
      lastExecution = Promise.resolve(execute({ writer })).then(async () => {
        await onFinish?.();
      });
      return { getReader: vi.fn() };
    }),
    createUIMessageStreamResponse: vi.fn().mockReturnValue(new Response("{}")),
  };
});

vi.mock("@/shared/http-tool-calls", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasUnresolvedToolCalls: vi.fn().mockReturnValue(false),
  executeToolCallsFromMessages: vi.fn(),
}));

// Passes through; a test makes one step's compaction fail before its request.
vi.mock("../context-compaction/hosted-runtime.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../context-compaction/hosted-runtime.js")
    >();
  return {
    ...actual,
    prepareHostedContextCompactionStep: vi.fn(
      actual.prepareHostedContextCompactionStep,
    ),
  };
});

// Pulls in an optional package at load time; no harness turn runs here.
vi.mock("../harness/run-harness-turn", () => ({ runHarnessTurn: vi.fn() }));

vi.mock("../logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    event: vi.fn(),
    systemEvent: vi.fn(),
  },
  captureOriginErrorToSentry: vi.fn(),
}));

const encoder = new TextEncoder();
const sse = (events: unknown[]) =>
  `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}`;

/** A model answer that finishes. */
const finishedAnswer = () =>
  new Response(
    sse([
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "done" },
      { type: "text-end", id: "t1" },
      {
        type: "finish",
        finishReason: "stop",
        totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      },
    ]) + "data: [DONE]\n\n",
  );

/** A model answer that streams until the request is aborted. */
const answerCutByStop = (signal: AbortSignal) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(sse([{ type: "start" }])));
        signal.addEventListener("abort", () =>
          controller.error(new DOMException("aborted", "AbortError")),
        );
      },
    }),
  );

function turn(options: Record<string, unknown> = {}) {
  return {
    messages: [{ role: "user" as const, content: "call wait" }],
    modelId: "test-model",
    systemPrompt: "",
    tools: {},
    heartbeatIntervalMs: 0,
    mcpClientManager: {
      getAllToolsMetadata: vi.fn().mockReturnValue({}),
    } as never,
    ...options,
  };
}

const chunkTypes = () => writtenChunks.map((chunk) => chunk?.type);
const savedTrace = (fn: ReturnType<typeof vi.fn>) =>
  fn.mock.calls[0]?.[1] as { outcome?: string; spans: EvalTraceSpan[] };

describe("hosted engine: partial turns", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    lastExecution = null;
    writtenChunks = [];
    process.env.CONVEX_HTTP_URL = "https://test-convex.example.com";
    vi.mocked(hasUnresolvedToolCalls).mockReturnValue(false);
    vi.mocked(executeToolCallsFromMessages).mockResolvedValue([]);
    global.fetch = vi.fn().mockImplementation(async () => finishedAnswer());
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.CONVEX_HTTP_URL;
  });

  it("a stop mid-answer saves the trace alone: interrupted, no status, no conversation", async () => {
    const controller = new AbortController();
    const onPartialTurn = vi.fn(async (_trace: PartialTurnTrace) => {});
    const onConversationComplete = vi.fn();
    global.fetch = vi.fn().mockImplementation(async () => {
      setTimeout(() => controller.abort(), 5);
      return answerCutByStop(controller.signal);
    });

    await handleMCPJamFreeChatModel(
      turn({
        abortSignal: controller.signal,
        onPartialTurn,
        onConversationComplete,
      }),
    );
    await lastExecution;

    expect(onConversationComplete).not.toHaveBeenCalled();
    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    const trace = onPartialTurn.mock.calls[0]![0];
    expect(trace.outcome).toBe("stopped");
    expect(trace).not.toHaveProperty("usage");
    const llm = trace.spans.find((span) => span.category === "llm");
    expect(llm).toMatchObject({ finishReason: "interrupted" });
    expect(trace.spans.every((span) => span.status === undefined)).toBe(true);
    expect(trace.endedAt - trace.startedAt).toBe(llm!.endMs);
    expect(chunkTypes()).not.toContain("finish");
    expect(chunkTypes()).not.toContain("error");
  });

  it("a stop mid-tool clears the failure the stop caused and keeps no error span", async () => {
    const controller = new AbortController();
    const onPartialTurn = vi.fn(async (_trace: PartialTurnTrace) => {});
    const onConversationComplete = vi.fn();
    vi.mocked(hasUnresolvedToolCalls).mockReturnValue(true);
    vi.mocked(executeToolCallsFromMessages).mockImplementationOnce(async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });

    await handleMCPJamFreeChatModel(
      turn({
        abortSignal: controller.signal,
        onPartialTurn,
        onConversationComplete,
      }),
    );
    await lastExecution;

    expect(onConversationComplete).not.toHaveBeenCalled();
    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    const { outcome, spans } = onPartialTurn.mock.calls[0]![0];
    expect(outcome).toBe("stopped");
    expect(spans.length).toBeGreaterThan(0);
    expect(spans.filter((span) => span.status === "error")).toEqual([]);
    expect(spans.filter((span) => span.category === "error")).toEqual([]);
    expect(spans.some((span) => span.messageStartIndex !== undefined)).toBe(
      false,
    );
  });

  it("a stop before the first step posts nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    const onPartialTurn = vi.fn(async (_trace: PartialTurnTrace) => {});

    await handleMCPJamFreeChatModel(
      turn({ abortSignal: controller.signal, onPartialTurn }),
    );
    await lastExecution;

    expect(onPartialTurn).not.toHaveBeenCalled();
  });

  it("a refused model request saves with its conversation, failed, with the refusal's code", async () => {
    const onPartialTurn = vi.fn(async (_trace: PartialTurnTrace) => {});
    const onConversationComplete = vi.fn();
    global.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: false,
            code: "invalid_api_key",
            error: "bad key",
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
      );

    await handleMCPJamFreeChatModel(
      turn({ onPartialTurn, onConversationComplete }),
    );
    await lastExecution;

    expect(onPartialTurn).not.toHaveBeenCalled();
    expect(onConversationComplete).toHaveBeenCalledTimes(1);
    const trace = savedTrace(onConversationComplete);
    expect(trace.outcome).toBe("failed");
    const failing = trace.spans.filter((span) => span.status === "error");
    expect(failing.length).toBeGreaterThan(0);
    expect(failing.every((span) => span.errorType === "invalid_api_key")).toBe(
      true,
    );
  });

  it("a refusal whose code is not a string falls back to the HTTP status", async () => {
    const onConversationComplete = vi.fn();
    global.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: "bad key", code: 401 }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
      );

    await handleMCPJamFreeChatModel(
      turn({ onPartialTurn: vi.fn(async () => {}), onConversationComplete }),
    );
    await lastExecution;

    const trace = savedTrace(onConversationComplete);
    expect(trace.outcome).toBe("failed");
    const failing = trace.spans.filter((span) => span.status === "error");
    expect(failing.length).toBeGreaterThan(0);
    expect(failing.every((span) => span.errorType === "401")).toBe(true);
  });

  it("a failed tool phase saves with its conversation, failed, with the thrower's code", async () => {
    const onPartialTurn = vi.fn(async (_trace: PartialTurnTrace) => {});
    const onConversationComplete = vi.fn();
    vi.mocked(hasUnresolvedToolCalls).mockReturnValue(true);
    vi.mocked(executeToolCallsFromMessages).mockImplementationOnce(async () => {
      throw Object.assign(new Error("server went away"), {
        failureCode: "mcp_server_unreachable",
      });
    });

    await handleMCPJamFreeChatModel(
      turn({ onPartialTurn, onConversationComplete }),
    );
    await lastExecution;

    expect(onPartialTurn).not.toHaveBeenCalled();
    const trace = savedTrace(onConversationComplete);
    expect(trace.outcome).toBe("failed");
    expect(trace.spans).toContainEqual(
      expect.objectContaining({
        status: "error",
        errorType: "mcp_server_unreachable",
      }),
    );
  });

  it("a thrown model request saves the trace alone, failed, with the thrower's code", async () => {
    const onPartialTurn = vi.fn(async (_trace: PartialTurnTrace) => {});
    const onConversationComplete = vi.fn();
    global.fetch = vi.fn().mockRejectedValue(
      Object.assign(new Error("upstream reset"), {
        failureCode: "provider_unavailable",
      }),
    );

    await handleMCPJamFreeChatModel(
      turn({ onPartialTurn, onConversationComplete }),
    );
    await lastExecution;

    expect(onConversationComplete).not.toHaveBeenCalled();
    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    const trace = onPartialTurn.mock.calls[0]![0];
    expect(trace.outcome).toBe("failed");
    expect(trace.spans).toContainEqual(
      expect.objectContaining({
        status: "error",
        errorType: "provider_unavailable",
      }),
    );
    // The catch adds only a run-level error span; the step it cut is kept too.
    expect(trace.spans).toContainEqual(
      expect.objectContaining({
        category: "llm",
        stepIndex: 0,
        status: "error",
        errorType: "provider_unavailable",
        finishReason: "error",
      }),
    );
    expect(
      trace.spans.some((span) => span.messageStartIndex !== undefined),
    ).toBe(false);
  });

  it("an abort-shaped error with no stop is a failure, not a stop", async () => {
    const onPartialTurn = vi.fn(async (_trace: PartialTurnTrace) => {});
    vi.mocked(hasUnresolvedToolCalls)
      .mockReturnValueOnce(true)
      .mockReturnValue(false);
    let calls = 0;
    global.fetch = vi.fn().mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return finishedAnswer();
      throw new DOMException("aborted", "AbortError");
    });

    await handleMCPJamFreeChatModel(turn({ onPartialTurn }));
    await lastExecution;

    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    const trace = onPartialTurn.mock.calls[0]![0];
    expect(trace.outcome).toBe("failed");
    // The catch closes no span, so the save closes the step in flight.
    const cancelled = trace.spans.filter(
      (span) => span.stepIndex === 1 && span.errorType === "cancelled",
    );
    expect(cancelled.map((span) => span.category).sort()).toEqual([
      "llm",
      "step",
    ]);
    expect(cancelled).toContainEqual(
      expect.objectContaining({
        category: "llm",
        status: "error",
        finishReason: "error",
      }),
    );
  });

  it("a step that fails before its model request has no model span", async () => {
    const onPartialTurn = vi.fn(async (_trace: PartialTurnTrace) => {});
    global.fetch = vi.fn();
    vi.mocked(prepareHostedContextCompactionStep).mockRejectedValueOnce(
      new Error("summary failed"),
    );

    await handleMCPJamFreeChatModel(turn({ onPartialTurn }));
    await lastExecution;

    expect(global.fetch).not.toHaveBeenCalled();
    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    const trace = onPartialTurn.mock.calls[0]![0];
    expect(trace.outcome).toBe("failed");
    expect(trace.spans).toContainEqual(
      expect.objectContaining({
        category: "step",
        stepIndex: 0,
        status: "error",
      }),
    );
    expect(trace.spans.some((span) => span.category === "llm")).toBe(false);
  });

  it("an abort-shaped error on the first model call saves its step, failed and cancelled", async () => {
    const onPartialTurn = vi.fn(async (_trace: PartialTurnTrace) => {});
    global.fetch = vi
      .fn()
      .mockRejectedValue(new DOMException("aborted", "AbortError"));

    await handleMCPJamFreeChatModel(turn({ onPartialTurn }));
    await lastExecution;

    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    const trace = onPartialTurn.mock.calls[0]![0];
    expect(trace.outcome).toBe("failed");
    expect(trace.spans).toContainEqual(
      expect.objectContaining({
        category: "llm",
        stepIndex: 0,
        status: "error",
        errorType: "cancelled",
      }),
    );
  });

  describe("labels on a saved turn (F1)", () => {
    it("a completed turn is labelled only when the hook is passed", async () => {
      const withHook = vi.fn();
      await handleMCPJamFreeChatModel(
        turn({ onConversationComplete: withHook, onPartialTurn: vi.fn() }),
      );
      await lastExecution;
      expect(savedTrace(withHook).outcome).toBe("completed");

      const headless = vi.fn();
      await handleMCPJamFreeChatModel(
        turn({ onConversationComplete: headless }),
      );
      await lastExecution;
      expect(savedTrace(headless)).not.toHaveProperty("outcome");
    });

    it("a hosted organization key forwards the hook", async () => {
      const onConversationComplete = vi.fn();
      await handleHostedOrgChatModel({
        ...turn({ onConversationComplete, onPartialTurn: vi.fn() }),
        projectId: "project-1",
        providerKey: "openai",
        hostedMode: true,
        isGuest: false,
      } as never);
      await lastExecution;
      expect(savedTrace(onConversationComplete).outcome).toBe("completed");
    });
  });
});
