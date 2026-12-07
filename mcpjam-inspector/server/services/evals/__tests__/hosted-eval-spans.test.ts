import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { InputAnswer } from "@mcpjam/sdk/contract";
import { describe, expect, it } from "vitest";
import {
  createAiSdkEvalTraceContext,
  wrapBackendToolsForTrace,
  wrapToolSetForEvalTrace,
} from "../eval-trace-capture";
import { mergeHostedEvalSpans } from "../hosted-eval-spans";
import {
  createInputAnswerResolver,
  withInputAnswerResolverScope,
} from "../input-answers";

function span(id: string, fields: Partial<EvalTraceSpan> = {}): EvalTraceSpan {
  return {
    id,
    name: id,
    category: "tool",
    startMs: 0,
    endMs: 1,
    promptIndex: 0,
    status: "ok",
    ...fields,
  };
}

const ids = (spans: EvalTraceSpan[]) => spans.map((s) => s.id);

describe("mergeHostedEvalSpans", () => {
  it("keeps the engine's span for a call both wrappers recorded", () => {
    const merged = mergeHostedEvalSpans(
      [span("tool-a", { toolCallId: "a" })],
      [
        span("backend-step-0", { category: "step" }),
        span("backend-tool-a", { toolCallId: "a", traceparent: "00-t-s-01" }),
      ],
    );

    expect(ids(merged)).toEqual(["backend-step-0", "backend-tool-a"]);
  });

  it("drops the driver's error span for a failed call", () => {
    const merged = mergeHostedEvalSpans(
      [
        span("tool-a", { toolCallId: "a", status: "error" }),
        span("tool-err-a", { toolCallId: "a", category: "error" }),
      ],
      [
        span("backend-tool-a", { toolCallId: "a", status: "error" }),
        span("backend-tool-err-a", { toolCallId: "a", category: "error" }),
      ],
    );

    expect(ids(merged)).toEqual(["backend-tool-a", "backend-tool-err-a"]);
  });

  it("moves question and mock-answer spans under the engine's span", () => {
    const merged = mergeHostedEvalSpans(
      [
        span("ask-a-0", { category: "step", parentId: "tool-a" }),
        span("tool-a", { toolCallId: "a" }),
        span("mock-a", { category: "step", parentId: "tool-a" }),
      ],
      [span("backend-tool-a", { toolCallId: "a" })],
    );

    expect(merged.map((s) => [s.id, s.parentId])).toEqual([
      ["ask-a-0", "backend-tool-a"],
      ["mock-a", "backend-tool-a"],
      ["backend-tool-a", undefined],
    ]);
  });

  it("keeps driver spans the engine did not record", () => {
    const driver = [
      span("tool-b", { toolCallId: "b" }),
      span("ask-b-0", { category: "step", parentId: "tool-b" }),
      span("tool-err-b", { toolCallId: "b", category: "error" }),
      span("note", { category: "step" }),
    ];
    const merged = mergeHostedEvalSpans(driver, [
      span("backend-tool-a", { toolCallId: "a" }),
    ]);

    expect(merged.slice(0, 4)).toEqual(driver);
  });

  it("matches only the engine's backend-tool span, not another tool span with the same call id", () => {
    const merged = mergeHostedEvalSpans(
      [span("tool-a", { toolCallId: "a" })],
      [span("web-tool-0", { toolCallId: "a" })],
    );

    expect(ids(merged)).toEqual(["tool-a", "web-tool-0"]);
  });

  it("merges calls in order, a computer-use call like an MCP call", () => {
    const merged = mergeHostedEvalSpans(
      [
        span("tool-a", { toolCallId: "a" }),
        span("tool-c", { toolCallId: "c", toolName: "computer" }),
        span("tool-b", { toolCallId: "b" }),
      ],
      [
        span("backend-tool-a", { toolCallId: "a" }),
        span("backend-tool-c", { toolCallId: "c", toolName: "computer" }),
      ],
    );

    expect(ids(merged)).toEqual(["tool-b", "backend-tool-a", "backend-tool-c"]);
  });
});

describe("a question asked during a hosted call, through both real wrappers", () => {
  it("sits under the one tool span the trace keeps", async () => {
    const answers: InputAnswer[] = [
      {
        tool: "archive_item",
        message: "Archive",
        action: "accept",
        content: {},
      },
    ];
    const resolver = createInputAnswerResolver({ answers });
    const tools = {
      archive_item: {
        _serverId: "srv1",
        execute: async (_input: unknown, _options: { toolCallId: string }) => {
          await resolver.elicitationCallback({
            requestId: "q1",
            message: "Archive it?",
            schema: {},
            serverId: "srv1",
          });
          return { content: [] };
        },
      },
    };
    const ctx = createAiSdkEvalTraceContext(0);
    const engineSpans: EvalTraceSpan[] = [];
    const engine = wrapBackendToolsForTrace(
      wrapToolSetForEvalTrace(tools, ctx, 0),
      {
        runStartedAt: 0,
        promptIndex: 0,
        stepIndex: 1,
        spans: engineSpans,
      },
    );

    await withInputAnswerResolverScope(resolver, () =>
      engine.archive_item.execute({}, { toolCallId: "c1" }),
    );
    const merged = mergeHostedEvalSpans(ctx.recordedSpans, engineSpans);

    expect(
      merged.filter((s) => s.category === "tool").map((s) => s.id),
    ).toEqual(["backend-tool-c1"]);
    expect(merged.find((s) => s.id === "ask-c1-0")?.parentId).toBe(
      "backend-tool-c1",
    );
  });
});
