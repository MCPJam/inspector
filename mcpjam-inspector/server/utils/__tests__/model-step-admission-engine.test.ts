import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  executeToolCallsFromMessages,
  hasUnresolvedToolCalls,
} from "@/shared/http-tool-calls";
import {
  journeyFields,
  journeyStepFields,
} from "../../services/evals/journey-dispatch.js";
import { handleMCPJamFreeChatModel } from "../mcpjam-stream-handler";

let lastExecution: Promise<void> | null = null;

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    createUIMessageStream: vi.fn(({ execute, onFinish }) => {
      const writer = { write: vi.fn() };
      lastExecution = Promise.resolve(execute({ writer })).then(async () => {
        await onFinish?.();
      });
      return { getReader: vi.fn() };
    }),
    createUIMessageStreamResponse: vi.fn().mockReturnValue(
      new Response("{}", {
        headers: { "Content-Type": "text/event-stream" },
      }),
    ),
  };
});

vi.mock("@/shared/http-tool-calls", () => ({
  hasUnresolvedToolCalls: vi.fn(),
  executeToolCallsFromMessages: vi.fn(),
}));

vi.mock("../mcpjam-tool-helpers", () => ({
  serializeToolsForConvex: vi.fn(() => []),
}));

// Without `captureOriginErrorToSentry` the non-OK response site throws a
// module error, which the outer catch reports as a stream failure, and the
// final-status assertions below pass without running the code they name.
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

vi.mock("@sentry/node", () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

type EngineErrorEvent = { httpStatus?: number };

async function runTurn(overrides: Record<string, unknown>) {
  const events: EngineErrorEvent[] = [];
  await handleMCPJamFreeChatModel({
    messages: [{ role: "user", content: "Hi." }] as never,
    modelId: "openai/gpt-oss-120b",
    systemPrompt: "You are helpful",
    tools: {},
    mcpClientManager: {
      getAllToolsMetadata: vi.fn().mockReturnValue({}),
      listServers: vi.fn().mockReturnValue([]),
    } as never,
    heartbeatIntervalMs: 0,
    onEngineError: (event: EngineErrorEvent) => events.push(event),
    ...overrides,
  } as never);
  // The admission waits are real backoff sleeps (5-60s with jitter).
  await vi.runAllTimersAsync();
  await lastExecution;
  return events;
}

const busy = () =>
  new Response(
    JSON.stringify({
      code: "spending_reservation_busy",
      isRetryable: true,
      retryAfter: 2_000,
    }),
    { status: 503, headers: { "content-type": "application/json" } },
  );

const answer = () =>
  new Response(
    [
      { type: "text-start", id: "text-1" },
      { type: "text-delta", id: "text-1", delta: "Hello world." },
      { type: "text-end", id: "text-1" },
      {
        type: "finish",
        finishReason: "stop",
        totalUsage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
      },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join("") + "data: [DONE]\n\n",
    { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );

describe("engine resend of a model step refused as busy", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    lastExecution = null;
    process.env.CONVEX_HTTP_URL = "https://test-convex.example.com";
    vi.mocked(hasUnresolvedToolCalls).mockReturnValue(false);
    vi.mocked(executeToolCallsFromMessages).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    global.fetch = originalFetch;
    delete process.env.CONVEX_HTTP_URL;
  });

  const slot = {
    runId: "run",
    iterationId: "iteration",
    planHash: "plan",
    inputHash: "input",
    requestKey: "request",
    cellIndex: 0,
    phase: "simulation",
    turn: 0,
    step: 1,
  } as const;
  const caps = { maxSteps: 1, maxOutputTokens: 512 };

  it("resends the same approved Journey step after busy admission", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(answer());
    global.fetch = fetchSpy;
    const check = vi.fn(async () => {});
    const fields = journeyFields(slot, caps, check);

    const events = await runTurn({
      sourceType: "eval",
      extraBodyFields: fields,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(events).toEqual([]);
    expect(check).toHaveBeenCalledTimes(2);
    const [first, retry] = fetchSpy.mock.calls.map(([, init]) => init.body);
    expect(retry).toBe(first);
    expect(JSON.parse(retry).evalAttempt).toEqual(slot);
    expect(() => journeyStepFields(fields, 0)).toThrow();
  });

  it("stops before resending if Journey access changed during the wait", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(busy());
    const check = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Journey access revoked"));

    const events = await runTurn({
      sourceType: "eval",
      extraBodyFields: journeyFields(slot, caps, check),
    });

    expect(check).toHaveBeenCalledTimes(2);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(1);
  });

  it("resends the same eval step and reports only the failure after the busy ones", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(busy())
      .mockResolvedValue(new Response("Bad Gateway", { status: 502 }));
    global.fetch = fetchSpy;

    const events = await runTurn({ sourceType: "eval" });

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    // The same step each time: never a later step, never a replayed turn.
    const steps = fetchSpy.mock.calls.map(([, init]) => {
      const body = JSON.parse(init.body as string);
      return `${body.turnId}:${body.stepIndex}`;
    });
    expect(new Set(steps).size).toBe(1);
    expect(events).toEqual([expect.objectContaining({ httpStatus: 502 })]);
  });

  it("delivers the answer a busy eval step gets on resend, with no engine error", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(busy())
      .mockResolvedValue(answer());
    global.fetch = fetchSpy;
    const onConversationComplete = vi.fn();

    const events = await runTurn({
      sourceType: "eval",
      onConversationComplete,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(events).toEqual([]);
    expect(onConversationComplete).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(onConversationComplete.mock.calls[0]![0])).toContain(
      "Hello world.",
    );
    // The admission waits belong to the step, not to the model's latency.
    const spans = onConversationComplete.mock.calls[0]![1].spans as Array<{
      category: string;
      startMs: number;
      endMs: number;
    }>;
    const duration = (category: string) => {
      const span = spans.find((s) => s.category === category)!;
      return span.endMs - span.startMs;
    };
    expect(duration("step")).toBeGreaterThan(1_000);
    expect(duration("llm")).toBeLessThan(1_000);
  });

  it("surfaces the busy refusal at once on an interactive chat step", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(busy());
    global.fetch = fetchSpy;

    const events = await runTurn({ sourceType: "chat" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(events).toEqual([expect.objectContaining({ httpStatus: 503 })]);
  });

  it("stops waiting when the turn is aborted", async () => {
    const controller = new AbortController();
    const fetchSpy = vi.fn().mockImplementation(async () => {
      controller.abort(new Error("turn deadline"));
      return busy();
    });
    global.fetch = fetchSpy;

    await runTurn({ sourceType: "eval", abortSignal: controller.signal });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
