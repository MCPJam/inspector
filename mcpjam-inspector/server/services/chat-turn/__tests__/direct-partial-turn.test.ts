import { describe, expect, it } from "vitest";
import { APICallError, RetryError } from "ai";
import type { RunDirectChatTurnHandle } from "../../../utils/direct-chat-turn.js";
import {
  directPartialTurn,
  providerErrorType,
} from "../direct-partial-turn.js";

const apiError = (fields: { statusCode?: number; data?: unknown }) =>
  new APICallError({
    message: "refused",
    url: "https://provider.example/v1",
    requestBodyValues: {},
    isRetryable: false,
    ...fields,
  });

describe("providerErrorType", () => {
  it.each([
    [
      "the provider's code",
      apiError({
        statusCode: 401,
        data: { error: { code: "invalid_api_key" } },
      }),
      "invalid_api_key",
    ],
    [
      "the provider's error type",
      apiError({
        statusCode: 401,
        data: { error: { type: "authentication_error" } },
      }),
      "authentication_error",
    ],
    ["the HTTP status", apiError({ statusCode: 503 }), "503"],
    [
      "the last attempt of a retried request",
      new RetryError({
        message: "retried",
        reason: "maxRetriesExceeded",
        errors: [apiError({ statusCode: 429 })],
      }),
      "429",
    ],
    [
      "a timeout",
      Object.assign(new Error("slow"), { name: "TimeoutError" }),
      "timeout",
    ],
    ["nothing it can read", new Error("odd"), undefined],
    ["a non-error", "odd", undefined],
  ])("reads %s", (_label, error, expected) => {
    expect(providerErrorType(error)).toBe(expected);
  });
});

/** A handle stopped at 900 ms with step 1 still open and one call running. */
function stoppedHandle(): RunDirectChatTurnHandle {
  const runStartedAt = 10_000;
  return {
    modelId: "mock-model",
    traceTurn: {
      turnId: "turn-1",
      promptIndex: 0,
      turnStartedAt: runStartedAt,
    },
    traceContext: {
      runStartedAt,
      recordedSpans: [],
      openSteps: new Map([
        [
          1,
          {
            spanId: "prompt-0-step-1",
            startAt: 10_200,
            firstToolStartAt: 10_500,
            promptIndex: 0,
          },
        ],
      ]),
      openTools: new Map([
        [
          "call-1",
          {
            toolName: "wait",
            stepNumber: 1,
            startAt: 10_500,
            serverId: "srv-1",
            toolOrigin: "mcp",
            promptIndex: 0,
            traceparent:
              "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
          },
        ],
      ]),
    },
    isAborted: () => true,
    stoppedAt: () => 10_900,
    failure: () => undefined,
  } as unknown as RunDirectChatTurnHandle;
}

describe("directPartialTurn", () => {
  it("adds the open step, its finished model call and the running call, ending at the stop", () => {
    const trace = directPartialTurn(stoppedHandle(), {
      tools: {},
      provider: "openai",
      signalFired: true,
    })!;

    expect(trace).toMatchObject({
      turnId: "turn-1",
      outcome: "stopped",
      startedAt: 10_000,
      endedAt: 10_900,
    });
    const byId = new Map(trace.spans.map((span) => [span.id, span]));
    expect(byId.get("prompt-0-step-1")).toMatchObject({
      category: "step",
      startMs: 200,
      endMs: 900,
      modelId: "mock-model",
      provider: "openai",
    });
    expect(byId.get("prompt-0-step-1-llm")).toMatchObject({
      status: "ok",
      startMs: 200,
      endMs: 500,
    });
    expect(byId.get("tool-call-1")).toMatchObject({
      parentId: "prompt-0-step-1",
      toolCallId: "call-1",
      serverId: "srv-1",
      startMs: 500,
      endMs: 900,
      traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
    });
    expect(byId.get("tool-call-1")!.status).toBeUndefined();
  });

  it("is failed, not stopped, when no request signal fired", () => {
    const handle = stoppedHandle();
    handle.traceContext.recordedSpans.push({
      id: "prompt-0-step-0",
      name: "Step 1",
      category: "step",
      promptIndex: 0,
      stepIndex: 0,
      status: "ok",
      startMs: 0,
      endMs: 200,
    });
    const trace = directPartialTurn(handle, { tools: {}, signalFired: false })!;
    expect(trace.outcome).toBe("failed");
  });
});
