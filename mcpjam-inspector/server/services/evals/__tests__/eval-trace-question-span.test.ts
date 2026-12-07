import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { InputAnswer } from "@mcpjam/sdk/contract";
import { describe, expect, it } from "vitest";
import {
  createAiSdkEvalTraceContext,
  registerAiSdkPrepareStep,
  wrapBackendToolsForTrace,
  wrapToolSetForEvalTrace,
} from "../eval-trace-capture";
import {
  createInputAnswerResolver,
  withInputAnswerResolverScope,
} from "../input-answers";

const QUESTION = "Archive the QA item named kestrel-7731 for good?";
const answers: InputAnswer[] = [
  {
    tool: "archive_item",
    message: "Archive",
    action: "accept",
    content: { confirm: true },
  },
];

/** A tool whose server asks one form question while the call runs. */
function askingTools() {
  const resolver = createInputAnswerResolver({ answers });
  const tools = {
    archive_item: {
      _serverId: "srv1",
      execute: async (_input: unknown, _options: { toolCallId: string }) => {
        await resolver.elicitationCallback({
          requestId: "q1",
          message: QUESTION,
          schema: {},
          serverId: "srv1",
        });
        return { content: [] };
      },
    },
  };
  return { resolver, tools };
}

function byId(spans: EvalTraceSpan[], id: string): EvalTraceSpan | undefined {
  return spans.find((span) => span.id === id);
}

describe("a question a tool call asked, in the trace", () => {
  it("hosted turn: takes the engine's step, as the call that asked does", async () => {
    const { resolver, tools } = askingTools();
    // The hosted turn's wrap: no `prepareStep` ever runs on this context.
    const ctx = createAiSdkEvalTraceContext(0);
    const hosted = wrapToolSetForEvalTrace(tools, ctx, 0);
    // The engine wraps the hosted tools again for each of its steps.
    const engineSpans: EvalTraceSpan[] = [];
    const engine = wrapBackendToolsForTrace(hosted, {
      runStartedAt: 0,
      promptIndex: 0,
      stepIndex: 2,
      spans: engineSpans,
    });

    await withInputAnswerResolverScope(resolver, () =>
      engine.archive_item.execute({}, { toolCallId: "c1" }),
    );

    const tool = byId(ctx.recordedSpans, "tool-c1");
    const question = byId(ctx.recordedSpans, "ask-c1-0");
    expect(tool?.stepIndex).toBe(2);
    expect(question).toEqual({
      id: "ask-c1-0",
      parentId: "tool-c1",
      name: `Question: "${QUESTION}" -> accept`,
      category: "step",
      promptIndex: 0,
      stepIndex: 2,
      serverId: "srv1",
      status: "ok",
      startMs: expect.any(Number),
      endMs: expect.any(Number),
    });
    expect(byId(engineSpans, "backend-tool-c1")?.stepIndex).toBe(2);
  });

  it("hosted turn: a call outside any engine step keeps the wrap's own step", async () => {
    const { resolver, tools } = askingTools();
    const ctx = createAiSdkEvalTraceContext(0);
    const hosted = wrapToolSetForEvalTrace(tools, ctx, 0);

    await withInputAnswerResolverScope(resolver, () =>
      hosted.archive_item.execute({}, { toolCallId: "c2" }),
    );

    expect(byId(ctx.recordedSpans, "tool-c2")?.stepIndex).toBe(-1);
    expect(byId(ctx.recordedSpans, "ask-c2-0")?.stepIndex).toBe(-1);
  });

  it("local turn: takes the step `prepareStep` opened, even inside an engine wrapper", async () => {
    const { resolver, tools } = askingTools();
    const ctx = createAiSdkEvalTraceContext(0);
    registerAiSdkPrepareStep(ctx, 1, { promptIndex: 0 });
    const local = wrapToolSetForEvalTrace(tools, ctx, 0);
    const engine = wrapBackendToolsForTrace(local, {
      runStartedAt: 0,
      promptIndex: 0,
      stepIndex: 4,
      spans: [],
    });

    await withInputAnswerResolverScope(resolver, () =>
      engine.archive_item.execute({}, { toolCallId: "c3" }),
    );

    const tool = byId(ctx.recordedSpans, "tool-c3");
    expect(tool).toMatchObject({ parentId: "prompt-0-step-1", stepIndex: 1 });
    expect(byId(ctx.recordedSpans, "ask-c3-0")).toMatchObject({
      parentId: "tool-c3",
      stepIndex: 1,
    });
  });

  it("keeps the question span beside the wait the manager charged the call", async () => {
    const { resolver, tools } = askingTools();
    const asking = tools.archive_item;
    const metered = {
      ...asking,
      execute: async (input: unknown, options: { toolCallId: string }) => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return asking.execute(input, options);
      },
      _mcpCallFacts: () => ({
        target: { mcpProtocolVersion: "2025-11-25", mcpTransport: "http" },
        outputSchemaDeclared: false,
        wire: {
          errorCodes: new Set(),
          toolRequestSent: true,
          toolResultArrived: true,
        },
        summary: { requestCount: 1, userWaitMs: 30 },
      }),
    };
    const ctx = createAiSdkEvalTraceContext(0);
    const local = wrapToolSetForEvalTrace({ archive_item: metered }, ctx, 0);

    await withInputAnswerResolverScope(resolver, () =>
      local.archive_item.execute({}, { toolCallId: "c4" }),
    );

    expect(byId(ctx.recordedSpans, "tool-c4")).toMatchObject({
      userWaitMs: 30,
      mcpRequestCount: 1,
    });
    expect(byId(ctx.recordedSpans, "ask-c4-0")).toMatchObject({
      parentId: "tool-c4",
      category: "step",
    });
  });
});
