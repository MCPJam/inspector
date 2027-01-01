import { describe, expect, it } from "vitest";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import {
  endedTurnOutcome,
  settleSpansForStop,
  stampFailedSpans,
} from "../partial-turn-spans.js";
import { partialTurnTrace } from "../partial-turn-save.js";

const step: EvalTraceSpan = {
  id: "eval-backend-prompt-0-step-0",
  name: "Step 1",
  category: "step",
  promptIndex: 0,
  stepIndex: 0,
  startMs: 0,
  endMs: 900,
  status: "ok",
  messageStartIndex: 0,
  messageEndIndex: 2,
};

const toolCutByStop: EvalTraceSpan = {
  id: "backend-tool-call-1",
  parentId: step.id,
  name: "wait",
  category: "tool",
  promptIndex: 0,
  stepIndex: 0,
  toolCallId: "call-1",
  toolName: "wait",
  startMs: 1_000,
  endMs: 3_200,
  status: "error",
  errorType: "cancelled",
  messageStartIndex: 2,
  messageEndIndex: 3,
};

const toolErrorSpan: EvalTraceSpan = {
  id: "backend-tool-err-call-1",
  parentId: step.id,
  name: "wait error",
  category: "error",
  promptIndex: 0,
  stepIndex: 0,
  toolCallId: "call-1",
  startMs: 1_000,
  endMs: 3_200,
  status: "error",
};

describe("endedTurnOutcome", () => {
  it("is stopped only when the request signal fired", () => {
    expect(endedTurnOutcome(true, true)).toEqual({ outcome: "stopped" });
    expect(endedTurnOutcome(false, true)).toEqual({
      outcome: "failed",
      errorType: "cancelled",
    });
    expect(endedTurnOutcome(false, false)).toEqual({ outcome: "failed" });
  });
});

describe("settleSpansForStop", () => {
  it("ends a tool call the stop cut at the stop, with no status, and drops its error span", () => {
    const spans = settleSpansForStop({
      spans: [step, toolCutByStop, toolErrorSpan],
      stopMs: 3_000,
    });
    expect(spans.map((span) => span.id)).toEqual([step.id, toolCutByStop.id]);
    const tool = spans[1]!;
    expect(tool.endMs).toBe(3_000);
    expect(tool.status).toBeUndefined();
    expect(tool.errorType).toBeUndefined();
    expect(tool.messageStartIndex).toBeUndefined();
    expect(spans[0]!.messageEndIndex).toBeUndefined();
  });

  it("keeps a tool call that failed on its own before the stop", () => {
    const failed = { ...toolCutByStop, endMs: 2_000, errorType: "tool_error" };
    const spans = settleSpansForStop({
      spans: [failed, { ...toolErrorSpan, endMs: 2_000 }],
      stopMs: 3_000,
    });
    expect(spans).toHaveLength(2);
    expect(spans[0]!.status).toBe("error");
    expect(spans[0]!.errorType).toBe("tool_error");
  });

  it("adds the open step with an interrupted model call", () => {
    const spans = settleSpansForStop({
      spans: [],
      stopMs: 2_500,
      openSteps: [
        {
          spanId: "eval-backend-prompt-1-step-0",
          promptIndex: 1,
          stepIndex: 0,
          startMs: 100,
          llmStartMs: 150,
          modelId: "m",
        },
      ],
    });
    expect(spans.map((span) => span.id)).toEqual([
      "eval-backend-prompt-1-step-0",
      "eval-backend-prompt-1-step-0-llm",
    ]);
    expect(spans[1]).toMatchObject({
      category: "llm",
      startMs: 150,
      endMs: 2_500,
      finishReason: "interrupted",
    });
    expect(spans[1]!.status).toBeUndefined();
  });

  it("adds an open tool call with the fields its wrapper would have written", () => {
    const spans = settleSpansForStop({
      spans: [],
      stopMs: 4_000,
      openToolCalls: [
        {
          spanId: "tool-call-9",
          promptIndex: 0,
          stepIndex: 1,
          startMs: 1_000,
          toolCallId: "call-9",
          toolName: "wait",
          fields: { traceparent: "00-abc-def-01", status: "error" },
        },
      ],
    });
    expect(spans).toEqual([
      expect.objectContaining({
        id: "tool-call-9",
        category: "tool",
        traceparent: "00-abc-def-01",
        endMs: 4_000,
      }),
    ]);
    expect(spans[0]!.status).toBeUndefined();
  });
});

describe("stampFailedSpans", () => {
  it("gives the spans the failure closed their cause", () => {
    const llm: EvalTraceSpan = {
      id: "eval-backend-prompt-0-step-0-llm",
      name: "llm",
      category: "llm",
      promptIndex: 0,
      startMs: 0,
      endMs: 500,
      status: "error",
    };
    const [stamped, untouched] = stampFailedSpans({
      spans: [llm, { ...step, endMs: 400 }],
      failMs: 500,
      errorType: "invalid_api_key",
      stripMessageRanges: true,
    });
    expect(stamped).toMatchObject({
      errorType: "invalid_api_key",
      finishReason: "error",
    });
    expect(untouched!.errorType).toBeUndefined();
    expect(untouched!.messageStartIndex).toBeUndefined();
  });

  it("finds a span the failure closed in the millisecond it opened", () => {
    // Recorded as 1 ms long: an empty interval is stretched by 1 ms.
    const [stamped] = stampFailedSpans({
      spans: [{ ...step, startMs: 500, endMs: 501, status: "error" }],
      failMs: 500,
      errorType: "provider_unavailable",
      stripMessageRanges: false,
    });
    expect(stamped!.errorType).toBe("provider_unavailable");
  });
});

describe("partialTurnTrace", () => {
  const trace = {
    turnId: "turn-1",
    promptIndex: 0,
    startedAt: 10_000,
    modelId: "m",
    spans: [step, toolCutByStop, toolErrorSpan],
  };

  it("labels a fired signal stopped and ends at the stop", () => {
    const partial = partialTurnTrace({
      trace,
      signalFired: true,
      abortShaped: true,
      stopAt: 13_000,
    });
    expect(partial).toMatchObject({ outcome: "stopped", endedAt: 13_000 });
    expect(partial!.spans.map((span) => span.id)).toEqual([
      step.id,
      toolCutByStop.id,
    ]);
    expect(partial).not.toHaveProperty("usage");
  });

  it("labels an abort-shaped error with no signal failed and cancelled", () => {
    const partial = partialTurnTrace({
      trace: { ...trace, spans: [{ ...step, status: "error", endMs: 3_200 }] },
      signalFired: false,
      abortShaped: true,
      failure: { atMs: 3_200 },
    });
    expect(partial!.outcome).toBe("failed");
    expect(partial!.spans[0]!.errorType).toBe("cancelled");
  });

  it("closes what was open as cancelled when no failure path recorded one", () => {
    const partial = partialTurnTrace({
      trace: { ...trace, spans: [] },
      signalFired: false,
      abortShaped: true,
      openSteps: [
        {
          spanId: "eval-backend-prompt-0-step-1",
          promptIndex: 0,
          stepIndex: 1,
          startMs: 1_000,
          llm: { endMs: 1_500, finishReason: "tool-calls" },
        },
      ],
      openToolCalls: [
        {
          spanId: "tool-call-2",
          parentId: "eval-backend-prompt-0-step-1",
          promptIndex: 0,
          stepIndex: 1,
          startMs: 1_600,
          toolCallId: "call-2",
          toolName: "wait",
        },
      ],
    });
    expect(partial!.outcome).toBe("failed");
    const byCategory = Object.fromEntries(
      partial!.spans.map((span) => [span.category, span]),
    );
    expect(byCategory.step).toMatchObject({
      status: "error",
      errorType: "cancelled",
      endMs: partial!.endedAt - trace.startedAt,
    });
    expect(byCategory.tool).toMatchObject({
      status: "error",
      errorType: "cancelled",
    });
    // The model call had answered before the failure, so it stays `ok`.
    expect(byCategory.llm).toMatchObject({
      status: "ok",
      endMs: 1_500,
      finishReason: "tool-calls",
    });
    expect(byCategory.llm).not.toHaveProperty("errorType");
  });

  it("ends an open step at the turn's end, not at a failure it was retried past", () => {
    const refused: EvalTraceSpan = {
      id: "eval-backend-prompt-0-step-0-llm",
      name: "LLM",
      category: "llm",
      promptIndex: 0,
      stepIndex: 0,
      startMs: 100,
      endMs: 500,
      status: "error",
    };
    const partial = partialTurnTrace({
      trace: { ...trace, spans: [refused] },
      signalFired: false,
      abortShaped: true,
      failure: { atMs: 500, errorType: "context_length_exceeded" },
      openSteps: [
        {
          spanId: "eval-backend-prompt-0-step-1",
          promptIndex: 0,
          stepIndex: 1,
          startMs: 2_000,
          llmStartMs: 2_000,
        },
      ],
    });
    const endMs = partial!.endedAt - trace.startedAt;
    expect(partial!.spans).toContainEqual(
      expect.objectContaining({
        id: refused.id,
        endMs: 500,
        errorType: "context_length_exceeded",
      }),
    );
    expect(partial!.spans).toContainEqual(
      expect.objectContaining({
        id: "eval-backend-prompt-0-step-1-llm",
        endMs,
        errorType: "cancelled",
      }),
    );
  });

  it("gives an open step no model span before its request went out", () => {
    const partial = partialTurnTrace({
      trace: { ...trace, spans: [] },
      signalFired: false,
      abortShaped: false,
      openSteps: [
        {
          spanId: "eval-backend-prompt-0-step-0",
          promptIndex: 0,
          stepIndex: 0,
          startMs: 0,
        },
      ],
    });
    expect(partial!.spans.map((span) => span.category)).toEqual(["step"]);
    expect(partial!.spans[0]).toMatchObject({
      status: "error",
      errorType: "_OTHER",
    });
  });

  it("posts nothing when no span is left", () => {
    expect(
      partialTurnTrace({
        trace: { ...trace, spans: [] },
        signalFired: true,
        abortShaped: true,
        stopAt: 10_500,
      }),
    ).toBeUndefined();
  });
});
