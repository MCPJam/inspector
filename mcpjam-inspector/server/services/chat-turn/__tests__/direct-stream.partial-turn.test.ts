/**
 * The direct engine's partial-turn hook (KES-1073), on the real AI SDK: a
 * stopped turn, or one that failed without its conversation saved, calls
 * `onPartialTurn` once after the drain loop; a turn saved with its
 * conversation states its outcome only when the chat screen passed the hook.
 * These also pin the AI SDK's callback order the hook relies on: it still
 * finishes a turn whose later step failed, and skips that after an abort or
 * when no step was recorded.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV3 } from "ai/test";
import {
  APICallError,
  jsonSchema,
  simulateReadableStream,
  tool,
  type ToolSet,
} from "ai";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { streamDirectChatWithLiveTrace } from "../direct-stream.js";
import type { PartialTurnTrace } from "../partial-turn-save.js";
import type { PersistChatOutcome } from "../../../utils/chat-ingestion.js";

vi.mock("../../../utils/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    event: vi.fn(),
  },
}));

type Chunk = Record<string, unknown>;
const USAGE = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const finish = (unified: string): Chunk => ({
  type: "finish",
  finishReason: { unified, raw: unified },
  usage: USAGE,
});
const answer: Chunk[] = [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "t1" },
  { type: "text-delta", id: "t1", delta: "done" },
  { type: "text-end", id: "t1" },
  finish("stop"),
];
const callWait: Chunk[] = [
  { type: "stream-start", warnings: [] },
  { type: "tool-call", toolCallId: "call-1", toolName: "wait", input: "{}" },
  finish("tool-calls"),
];

const refusal = (statusCode: number) =>
  new APICallError({
    message: "refused",
    url: "https://provider.example/v1",
    requestBodyValues: {},
    statusCode,
    responseBody: "{}",
    data: { error: { type: "authentication_error" } },
    isRetryable: false,
  });

/** Each model call in turn: chunks to stream, or an error to throw. */
function model(calls: Array<Chunk[] | Error | "until-abort">) {
  let n = 0;
  return new MockLanguageModelV3({
    provider: "mock",
    modelId: "mock-model",
    doStream: async ({ abortSignal }) => {
      const next = calls[Math.min(n++, calls.length - 1)]!;
      if (next instanceof Error) throw next;
      if (next === "until-abort") {
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({ type: "text-start", id: "t1" });
              controller.enqueue({
                type: "text-delta",
                id: "t1",
                delta: "Hel",
              });
              abortSignal?.addEventListener("abort", () =>
                controller.error(new DOMException("aborted", "AbortError")),
              );
            },
          }),
        };
      }
      return { stream: simulateReadableStream({ chunks: next as never[] }) };
    },
  });
}

const waitTool = (execute: (signal?: AbortSignal) => Promise<unknown>) =>
  ({
    wait: tool({
      description: "waits",
      inputSchema: jsonSchema({ type: "object", properties: {} }),
      execute: (_input, options) => execute(options.abortSignal),
    }),
  }) as ToolSet;

const SAVED: PersistChatOutcome = { outcome: "saved", version: 2 };

async function run(options: {
  calls: Array<Chunk[] | Error | "until-abort">;
  tools?: ToolSet;
  abort?: AbortController;
  hook?: boolean;
  /** What the save returns; the local organization runtime saves nothing after a failure. */
  persist?: PersistChatOutcome | undefined;
}) {
  const onPartialTurn = vi.fn(async (_trace: PartialTurnTrace) => {});
  const onPersist = vi.fn(async () => options.persist);
  const response = streamDirectChatWithLiveTrace({
    llmModel: model(options.calls),
    modelId: "mock-model",
    provider: "mock",
    messageHistory: [{ role: "user", content: "call wait" }],
    systemPrompt: "",
    tools: options.tools ?? {},
    abortSignal: options.abort?.signal,
    reportError: vi.fn(),
    chatSessionId: "cs-1",
    onPersist,
    ...(options.hook === false ? {} : { onPartialTurn }),
  });
  await response.text();
  const saved = onPersist.mock.calls[0]?.[0] as
    { turnTrace: { outcome?: string; spans: EvalTraceSpan[] } } | undefined;
  return {
    onPartialTurn,
    onPersist,
    partial: onPartialTurn.mock.calls[0]?.[0],
    saved: saved?.turnTrace,
  };
}

describe("direct engine: partial turns", () => {
  afterEach(() => vi.useRealTimers());

  it("a stop mid-answer saves the trace alone: interrupted, no status, no conversation", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 20);
    const { onPartialTurn, onPersist, partial } = await run({
      calls: ["until-abort"],
      abort,
    });

    expect(onPersist).not.toHaveBeenCalled();
    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    expect(partial!.outcome).toBe("stopped");
    expect(partial).not.toHaveProperty("usage");
    expect(
      partial!.spans.find((span) => span.category === "llm"),
    ).toMatchObject({ finishReason: "interrupted" });
    expect(
      partial!.spans.find((span) => span.category === "step"),
    ).toBeDefined();
    expect(partial!.spans.every((span) => span.status === undefined)).toBe(
      true,
    );
  });

  it("a stop mid-tool clears the failure the stop caused and ends the call at the stop", async () => {
    const abort = new AbortController();
    const tools = waitTool(
      (signal) =>
        new Promise((_resolve, reject) => {
          setTimeout(() => abort.abort(), 10);
          signal?.addEventListener("abort", () =>
            setTimeout(
              () => reject(new DOMException("aborted", "AbortError")),
              5,
            ),
          );
        }),
    );
    const { onPersist, partial } = await run({
      calls: [callWait, answer],
      tools,
      abort,
    });

    expect(onPersist).not.toHaveBeenCalled();
    expect(partial!.outcome).toBe("stopped");
    const call = partial!.spans.find((span) => span.id === "tool-call-1");
    expect(call).toBeDefined();
    expect(call!.status).toBeUndefined();
    expect(call!.endMs).toBe(partial!.endedAt - partial!.startedAt);
    expect(partial!.spans.filter((span) => span.status === "error")).toEqual(
      [],
    );
    expect(partial!.spans.filter((span) => span.category === "error")).toEqual(
      [],
    );
    expect(
      partial!.spans.some((span) => span.messageStartIndex !== undefined),
    ).toBe(false);
  });

  it("a first-step error saves the trace alone, failed, with the provider's code", async () => {
    const { onPersist, onPartialTurn, partial } = await run({
      calls: [refusal(401)],
      persist: SAVED,
    });

    expect(onPersist).not.toHaveBeenCalled();
    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    expect(partial!.outcome).toBe("failed");
    const failing = partial!.spans.filter((span) => span.status === "error");
    expect(failing.length).toBeGreaterThan(0);
    expect(
      failing.every((span) => span.errorType === "authentication_error"),
    ).toBe(true);
  });

  it("a later-step error on a personal key saves with its conversation, failed, and posts no partial turn", async () => {
    const tools = waitTool(async () => ({ content: [] }));
    const { onPersist, onPartialTurn, saved } = await run({
      calls: [callWait, refusal(401)],
      tools,
      persist: SAVED,
    });

    expect(onPersist).toHaveBeenCalledTimes(1);
    expect(onPartialTurn).not.toHaveBeenCalled();
    expect(saved!.outcome).toBe("failed");
    expect(saved!.spans).toContainEqual(
      expect.objectContaining({
        status: "error",
        errorType: "authentication_error",
      }),
    );
  });

  it("a later-step error on the local organization runtime, which saves nothing, posts the trace alone", async () => {
    const tools = waitTool(async () => ({ content: [] }));
    const { onPersist, onPartialTurn, partial } = await run({
      calls: [callWait, refusal(401)],
      tools,
      persist: undefined,
    });

    expect(onPersist).toHaveBeenCalledTimes(1);
    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    expect(partial!.outcome).toBe("failed");
    expect(
      partial!.spans.find((span) => span.id === "tool-call-1"),
    ).toMatchObject({ status: "ok" });
  });

  it("an abort-shaped error with no stop saves the step in flight, failed and cancelled", async () => {
    const { onPartialTurn, partial } = await run({
      calls: [new DOMException("aborted", "AbortError")],
      persist: SAVED,
    });

    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    expect(partial!.outcome).toBe("failed");
    expect(partial!.spans).toContainEqual(
      expect.objectContaining({
        category: "llm",
        stepIndex: 0,
        status: "error",
        errorType: "cancelled",
      }),
    );
  });

  it("an abort-shaped error after a tool call keeps the later step, cancelled", async () => {
    const tools = waitTool(async () => ({ content: [] }));
    const { onPartialTurn, partial } = await run({
      calls: [callWait, new DOMException("aborted", "AbortError")],
      tools,
      persist: undefined,
    });

    expect(onPartialTurn).toHaveBeenCalledTimes(1);
    expect(partial!.outcome).toBe("failed");
    expect(partial!.spans).toContainEqual(
      expect.objectContaining({ id: "tool-call-1", status: "ok" }),
    );
    expect(partial!.spans).toContainEqual(
      expect.objectContaining({
        category: "llm",
        stepIndex: 1,
        status: "error",
        errorType: "cancelled",
      }),
    );
  });

  it("an empty last step, which the screen shows as an error, is saved labelled failed", async () => {
    const empty: Chunk[] = [
      { type: "stream-start", warnings: [] },
      finish("stop"),
    ];
    const { onPersist, onPartialTurn, saved } = await run({
      calls: [empty],
      persist: SAVED,
    });

    expect(onPersist).toHaveBeenCalledTimes(1);
    expect(onPartialTurn).not.toHaveBeenCalled();
    expect(saved!.outcome).toBe("failed");
  });

  it("a completed turn is labelled only when the hook is passed", async () => {
    const withHook = await run({ calls: [answer], persist: SAVED });
    expect(withHook.saved!.outcome).toBe("completed");
    expect(withHook.onPartialTurn).not.toHaveBeenCalled();

    const headless = await run({
      calls: [answer],
      persist: SAVED,
      hook: false,
    });
    expect(headless.saved).not.toHaveProperty("outcome");
  });
});
