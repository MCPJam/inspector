/**
 * KES-1101 on the own-key engine: the call a sign-in paused is repeated in
 * the next request, inside that turn's trace. Its span says which pause it
 * ended and how long the user took, and the repeat sends a `traceparent`
 * naming that span.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV3 } from "ai/test";
import { jsonSchema, simulateReadableStream, type ModelMessage } from "ai";
import { toolCallMetadataOf } from "@mcpjam/sdk";
import { deriveSpanId, deriveTraceId } from "@/shared/trace-identity";
import {
  __resetLocalScopeStepUpContinuationsForTests,
  createLocalAuthChallengeContinuation,
} from "../../../utils/scope-step-up-continuation.js";
import { buildLocalScopeStepUpResume } from "../local-interactions.js";
import { resumeScopeStepUpBeforeDirectTurn } from "../../../utils/direct-chat-scope-step-up.js";
import {
  consumeDirectChatTurnHeadless,
  createDirectChatTurnTrace,
  runDirectChatTurn,
} from "../../../utils/direct-chat-turn.js";
import {
  directResumedCallSink,
  traceResumedCall,
} from "../../../utils/resumed-call-span.js";
import { streamDirectChatWithLiveTrace } from "../direct-stream.js";

vi.mock("../../../utils/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const BINDING = "actor/project/conversation";
const TRACING = { chatSessionId: "cs_1", scheme: "turn" as const };

function model(seen: unknown[]) {
  return new MockLanguageModelV3({
    provider: "mock",
    modelId: "mock",
    doStream: async (options) => {
      seen.push(options.prompt);
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "2 orders." },
            { type: "text-end", id: "t1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: {
                  total: 1,
                  noCache: 1,
                  cacheRead: undefined,
                  cacheWrite: undefined,
                },
                outputTokens: { total: 1, text: 1, reasoning: undefined },
              },
            },
          ],
        }),
      };
    },
  });
}

const history = (): ModelMessage[] => [
  { role: "user", content: "show my orders" },
  {
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "call-1",
        toolName: "get_my_orders",
        input: { since: "2026-01-01" },
      },
    ],
  },
];

function ordersTool(execute: (options: unknown) => unknown) {
  return {
    get_my_orders: {
      inputSchema: jsonSchema({ type: "object" }),
      _serverId: "Orders",
      execute: vi.fn(async (_input: unknown, options: unknown) =>
        execute(options),
      ),
    },
  } as any;
}

/** `streamDirectChatWithLiveTrace`'s order: trace, traced resume, turn. */
async function resumeThenTurn(tools: any) {
  const { continuationId } = createLocalAuthChallengeContinuation({
    bindingKey: BINDING,
    serverId: "Orders",
    serverName: "Orders",
    toolCallId: "call-1",
    toolName: "get_my_orders",
    toolInput: { since: "2026-01-01" },
    challenge: { serverId: "Orders", toolCallId: "call-1" },
  });
  const messageHistory = history();
  const trace = createDirectChatTurnTrace({
    messageHistory,
    toolTraceContext: TRACING,
  });
  const proceed = await resumeScopeStepUpBeforeDirectTurn({
    writer: { write: () => undefined },
    messageHistory,
    resume: traceResumedCall(
      buildLocalScopeStepUpResume({
        request: { continuationId, toolCallId: "call-1" },
        bindingKey: BINDING,
        tools,
      }),
      directResumedCallSink({
        trace,
        tools,
        history: messageHistory,
        toolCallId: "call-1",
      }),
    ),
  });
  const seen: unknown[] = [];
  if (!proceed) return { proceed, seen, trace };
  const result = await consumeDirectChatTurnHeadless(
    runDirectChatTurn({
      llmModel: model(seen) as never,
      modelId: "mock",
      messageHistory,
      systemPrompt: "",
      tools,
      toolTraceContext: TRACING,
      trace,
    }),
  );
  return { proceed, seen, trace, turnTrace: result.turnTrace };
}

describe("own-key engine: the repeat after a sign-in (KES-1101)", () => {
  beforeEach(() => __resetLocalScopeStepUpContinuationsForTests());
  afterEach(() => __resetLocalScopeStepUpContinuationsForTests());

  it("records the repeat in the turn's trace with its pause and traceparent", async () => {
    const sent: unknown[] = [];
    const { seen, turnTrace } = await resumeThenTurn(
      ordersTool((options) => {
        sent.push(options);
        return { content: [{ type: "text", text: "2 orders" }] };
      }),
    );

    expect(seen).toHaveLength(1);
    const seed = { scheme: "turn" as const, turnId: turnTrace!.turnId };
    const traceparent = `00-${await deriveTraceId("cs_1", seed)}-${await deriveSpanId("cs_1", seed, "tool-call-1")}-01`;
    expect(toolCallMetadataOf(sent[0])).toEqual({ traceparent });

    const repeat = turnTrace!.spans.find((s) => s.id === "tool-call-1");
    expect(repeat).toMatchObject({
      category: "tool",
      toolCallId: "call-1",
      status: "ok",
      traceparent,
      pause: { reason: "sign_in", resumed: true, waitMs: expect.any(Number) },
    });
    // Under the turn's first step, which the model's step opens later.
    const firstStep = turnTrace!.spans.find(
      (s) => s.category === "step" && s.stepIndex === 0,
    );
    expect(repeat).toMatchObject({ stepIndex: 0, parentId: firstStep!.id });
  });

  it("a repeat that does not finish runs no model and persists nothing", async () => {
    const { proceed, seen, trace } = await resumeThenTurn(
      ordersTool(() => {
        throw new Error("upstream down");
      }),
    );
    expect(proceed).toBe(false);
    expect(seen).toEqual([]);
    expect(trace.traceTurn.turnSpans).toEqual([]);
  });

  it("streamDirectChatWithLiveTrace persists the repeat's span in the turn", async () => {
    const tools = ordersTool(() => ({ content: [] }));
    const { continuationId } = createLocalAuthChallengeContinuation({
      bindingKey: BINDING,
      serverId: "Orders",
      serverName: "Orders",
      toolCallId: "call-1",
      toolName: "get_my_orders",
      toolInput: { since: "2026-01-01" },
      challenge: { serverId: "Orders", toolCallId: "call-1" },
    });
    let spans: Array<{
      id: string;
      pause?: unknown;
      messageStartIndex?: number;
      messageEndIndex?: number;
    }> = [];
    const response = streamDirectChatWithLiveTrace({
      llmModel: model([]) as never,
      modelId: "mock",
      messageHistory: history(),
      systemPrompt: "",
      tools,
      toolTraceContext: TRACING,
      scopeStepUpResume: buildLocalScopeStepUpResume({
        request: { continuationId, toolCallId: "call-1" },
        bindingKey: BINDING,
        tools,
      }),
      onPersist: (event) => {
        spans = event.turnTrace.spans;
      },
    });
    // Read here rather than by a browser, the response ends in an error: its
    // output part names a call this request did not stream. `main` does the
    // same; the turn still runs and persists.
    await response.text().catch(() => undefined);
    await vi.waitFor(() => expect(spans.length).toBeGreaterThan(0));

    expect(spans.map((span) => span.id)).toContain("tool-call-1");
    const repeat = spans.find((span) => span.id === "tool-call-1");
    expect(repeat?.pause).toMatchObject({
      reason: "sign_in",
      resumed: true,
    });
    // Linked to the result it spliced in (index 2), not the model's reply.
    expect(repeat).toMatchObject({ messageStartIndex: 2, messageEndIndex: 2 });
  });
});
