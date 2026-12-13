import { tool, type ModelMessage, type ToolSet } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MCP_PRESERVE_RAW_RESULT_FOR_UI } from "@mcpjam/sdk";
import type { StageResultRow } from "@mcpjam/sdk/contract";
import { extractToolCallsFromConversation } from "@/shared/eval-tool-call-projection";
import { executeToolCallsFromMessages } from "@/shared/http-tool-calls";
import { CLIENT_DENIAL_MARKER, RECORDED_APPROVAL_DENIAL, SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import { consumeDirectChatTurnHeadless, runDirectChatTurn } from "../../../utils/direct-chat-turn.js";
import { createClientDecisionLog } from "../client-decisions";
import { buildIterationFinishParams } from "../finalize-iteration";
import { buildIterationErrorMetadata } from "../iteration-error-metadata";
import { buildEvalIterationVerdict } from "../iteration-verdict";
import {
  bindEvalModelToolApprovals,
  InvalidModelToolApprovalsError,
  withModelToolApprovals,
} from "../model-tool-approvals";

const TEXT = [{ type: "text", text: SYNTHETIC_SESSION_APPROVAL_DENIAL }];
/** A call no rule decided: it fails, as it always has. */
const DENIED = { isError: true, content: TEXT, [CLIENT_DENIAL_MARKER]: "refused" };
/** A call a deny rule decided: the case's own decision, so not a failure. */
const RULE_DENIED = { content: [{ type: "text", text: RECORDED_APPROVAL_DENIAL }], [CLIENT_DENIAL_MARKER]: "denied" };

function fixture() {
  const execute = vi.fn(async () => "saved");
  const tools: ToolSet = {
    save: Object.assign(
      tool({
        inputSchema: z.object({ item: z.string(), qty: z.number().optional() }),
        execute,
        // An MCP tool always projects its result for the model.
        toModelOutput: ({ output }) => ({ type: "text", value: String(output) }),
      }),
      { _serverId: "srv-1" },
    ),
  };
  const performClientAction = vi
    .fn<NonNullable<Parameters<typeof withModelToolApprovals>[0]["browser"]>["performClientAction"]>()
    .mockResolvedValue(undefined);
  const onDecision = vi.fn();
  const decisions = createClientDecisionLog();
  /** What the model read for each call. */
  const outputs: unknown[] = [];
  return { tools, execute, performClientAction, onDecision, decisions, outputs };
}

/** One iteration: runs each call through the rules and returns what each one got. */
async function iteration(
  f: ReturnType<typeof fixture>,
  rules: unknown,
  calls: Array<Record<string, unknown>>,
  { card = true }: { card?: boolean } = {},
) {
  return withModelToolApprovals({
    rules,
    selectedServerIds: ["srv-1"],
    serverName: (id) => (id === "srv-1" ? "parts" : undefined),
    requireToolApproval: true,
    browser: card ? f : undefined,
    onDecision: f.onDecision,
    decisions: f.decisions,
  }, async () => {
    const save = bindEvalModelToolApprovals(f.tools, 0).save;
    const results: unknown[] = [];
    for (const [index, input] of calls.entries()) {
      results.push(await save.execute!(input, { toolCallId: `call-${index}`, messages: [], context: {} }));
    }
    for (const [index, output] of results.entries()) {
      f.outputs.push(await save.toModelOutput!({ toolCallId: `call-${index}`, input: calls[index], output }));
    }
    return results;
  });
}

describe("approval rules by tool", () => {
  it("lets the first rule that fits decide, by exact tool, the suite's server name and partial arguments", async () => {
    const f = fixture();
    const results = await iteration(f, [
      { server: "other", tool: "save", action: "deny" },
      { tool: "save_all", action: "deny" },
      { server: "parts", tool: "save", arguments: { item: "part-7" }, action: "approve" },
      { tool: "save", action: "deny" },
    ], [{ item: "part-7", qty: 2 }, { item: "part-8" }]);

    expect(results).toEqual(["saved", RULE_DENIED]);
    // The model reads the denial the way a Playground denial reads: the call never ran.
    expect(f.outputs).toEqual([
      { type: "text", value: "saved" },
      { type: "execution-denied", reason: RECORDED_APPROVAL_DENIAL },
    ]);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.performClientAction.mock.calls.map(([action]) => action.expected)).toEqual([true, false]);
    expect(f.decisions.decisions).toEqual([
      { kind: "approval", server: "parts", tool: "save", outcome: "approved" },
      // A rule denied it: the recording covered the call, so it is not marked.
      { kind: "approval", server: "parts", tool: "save", outcome: "denied" },
    ]);
  });

  it("denies a call no rule fits and marks it off the recording", async () => {
    const f = fixture();
    const results = await iteration(f, [
      { tool: "Save", action: "approve" },
      { server: "parts", tool: "save", arguments: { item: "part-9" }, action: "approve" },
    ], [{ item: "part-7" }]);

    expect(results).toEqual([DENIED]);
    expect(f.outputs).toEqual([{ type: "text", value: SYNTHETIC_SESSION_APPROVAL_DENIAL }]);
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.decisions.decisions).toEqual([
      { kind: "approval", server: "parts", tool: "save", outcome: "denied", offRecording: true },
    ]);
    // The trace says why the run left its recording here.
    expect(f.onDecision.mock.calls.map(([span]) => span.name)).toEqual([
      "Saved client approval denied, no rule fits this call",
    ]);
  });

  it("caps a rule at `times` calls in one iteration and starts again in the next", async () => {
    const f = fixture();
    const rules = [{ tool: "save", action: "approve", times: 1 }];
    expect(await iteration(f, rules, [{ item: "a" }, { item: "b" }])).toEqual(["saved", DENIED]);
    expect(f.decisions.decisions.map((d) => d.kind === "approval" && [d.outcome, d.offRecording]))
      .toEqual([["approved", undefined], ["denied", true]]);

    expect(await iteration(fixture(), rules, [{ item: "c" }])).toEqual(["saved"]);
  });

  it("waits for the rendered approval, and denies when the card can't be answered", async () => {
    const f = fixture();
    const held = Promise.withResolvers<void>();
    f.performClientAction.mockImplementationOnce(() => held.promise);
    f.performClientAction.mockRejectedValueOnce(new Error("Expired"));
    const run = iteration(f, [{ tool: "save", action: "approve" }], [{ item: "a" }, { item: "b" }]);
    await vi.waitFor(() => expect(f.performClientAction).toHaveBeenCalledTimes(1));
    expect(f.execute).not.toHaveBeenCalled();
    held.resolve();
    expect(await run).toEqual(["saved", DENIED]);
    expect(f.onDecision.mock.calls.map(([span]) => [span.name, span.status])).toEqual([
      ["Saved client approval granted", "ok"],
      ["Saved client approval denied", "error"],
    ]);
  });

  it("fails a deny rule's call when its card can't be shown, as it does an approval's", async () => {
    const f = fixture();
    f.performClientAction.mockRejectedValueOnce(new Error("Expired"));
    const results = await iteration(f, [{ tool: "save", action: "deny" }], [{ item: "a" }]);

    // The client never showed the denial, so the run didn't do what the
    // person did: the call fails instead of passing as their denial.
    expect(results).toEqual([DENIED]);
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.onDecision.mock.calls.map(([span]) => [span.name, span.status]))
      .toEqual([["Saved client approval denied", "error"]]);
  });

  it("leaves no off-recording mark for a call whose card never showed, so its failure still counts", async () => {
    const f = fixture();
    f.performClientAction.mockRejectedValueOnce(new Error("Expired"));
    // No rule fits, so the run would deny it off the recording, but the card
    // that should have shown the denial never did.
    const results = await iteration(f, [{ tool: "load", action: "approve" }], [{ item: "a" }]);

    expect(results).toEqual([DENIED]);
    expect(f.decisions.decisions).toEqual([
      { kind: "approval", server: "parts", tool: "save", outcome: "denied" },
    ]);
    expect(f.decisions.details.map((detail) => detail.mark)).toEqual([undefined]);
    expect(f.onDecision.mock.calls.map(([span]) => [span.name, span.status]))
      .toEqual([["Saved client approval denied", "error"]]);
  });

  it("lets the rules decide on their own where the workspace has no approval card", async () => {
    const f = fixture();
    const results = await iteration(f, [
      { tool: "save", action: "approve", times: 1 },
      { tool: "save", action: "deny", times: 1 },
    ], [{ item: "a" }, { item: "b" }, { item: "c" }], { card: false });

    // The deny rule still keeps its call from running, and a call past the
    // recording still fails.
    expect(results).toEqual(["saved", RULE_DENIED, DENIED]);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.performClientAction).not.toHaveBeenCalled();
    expect(f.decisions.decisions.map((d) => d.kind === "approval" && [d.outcome, d.offRecording]))
      .toEqual([["approved", undefined], ["denied", undefined], ["denied", true]]);
    expect(f.onDecision.mock.calls.map(([span]) => [span.name, span.status])).toEqual([
      ["Saved client approval granted", "ok"],
      ["Saved client approval denied", "ok"],
      ["Saved client approval denied, past the rule's limit", "ok"],
    ]);
  });

  it("refuses rules in the old exact-argument shape, and leaves tools alone when the case has none", async () => {
    const f = fixture();
    expect(() => withModelToolApprovals({
      rules: [{ serverId: "srv-1", tool: "save", arguments: {}, action: "approve" }],
      selectedServerIds: ["srv-1"],
      serverName: () => "parts",
      requireToolApproval: true,
      browser: f,
    }, () => undefined)).toThrow(InvalidModelToolApprovalsError);

    await withModelToolApprovals({
      rules: undefined,
      selectedServerIds: ["srv-1"],
      serverName: () => "parts",
      requireToolApproval: true,
      browser: f,
    }, async () => {
      expect(bindEvalModelToolApprovals(f.tools, 0)).toBe(f.tools);
    });
  });
  it("asks on the card for a case with no rules when an agent step of its can approve, and only there", async () => {
    const f = fixture();
    const run = (browser: typeof f | undefined) => withModelToolApprovals({
      rules: undefined,
      selectedServerIds: ["srv-1"],
      serverName: () => "parts",
      requireToolApproval: true,
      browser,
      agentCanApprove: true,
    }, async () => bindEvalModelToolApprovals(f.tools, 0));
    // No rule fits, so the running agent step is asked; with none running, the call is refused.
    expect(await (await run(f)).save.execute!({ item: "bolt" }, { toolCallId: "call-0", messages: [], context: {} })).toEqual(DENIED);
    expect(f.execute).not.toHaveBeenCalled();
    // Without a card the agent can't decide, so the tools are left as they were.
    expect(await run(undefined)).toBe(f.tools);
  });
  it("asks for a tool a rule names even when the client doesn't ask, and leaves other tools alone", async () => {
    const f = fixture();
    const run = (rules: unknown) => withModelToolApprovals({
      rules, selectedServerIds: ["srv-1"], serverName: () => "parts", requireToolApproval: false, browser: f,
      decisions: f.decisions,
    }, async () => bindEvalModelToolApprovals(f.tools, 0).save.execute!({ item: "bolt" }, { toolCallId: "call-0", messages: [] }));

    // The recording approved `save`, so the run asks and the rule approves it.
    expect(await run([{ tool: "save", server: "parts", action: "approve" }])).toBe("saved");
    expect(f.performClientAction).toHaveBeenCalledOnce();
    expect(f.decisions.decisions).toEqual([expect.objectContaining({ kind: "approval", tool: "save", outcome: "approved" })]);
    // A rule for another tool, or the same tool on another server, doesn't make `save` ask.
    f.performClientAction.mockClear();
    expect(await run([{ tool: "load", action: "approve" }])).toBe("saved");
    expect(await run([{ tool: "save", server: "other", action: "approve" }])).toBe("saved");
    expect(f.performClientAction).not.toHaveBeenCalled();
  });
});

/**
 * One recorded iteration replayed end to end: the model books two flights in
 * one step, the case's rules decide each call, and the run's own trace is
 * graded by the verdict and the stage chain the runner persists.
 */
async function replay(rules: unknown, booked: () => unknown = () => ({ content: [{ type: "text", text: "Booked." }] })) {
  const execute = vi.fn(async () => booked());
  const tools: ToolSet = {
    book_flight: Object.assign(tool({
      inputSchema: z.object({ to: z.string() }),
      execute,
      toModelOutput: ({ output }) => ({ type: "text", value: JSON.stringify(output) }),
    }), { _serverId: "srv-1" }),
  };
  const finish = { unified: "tool-calls", raw: undefined } as const;
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: convertArrayToReadableStream([
        ...["c1", "c2"].map((toolCallId) =>
          ({ type: "tool-call" as const, toolCallId, toolName: "book_flight", input: '{"to":"LIM"}' })),
        {
          type: "finish" as const,
          finishReason: finish,
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
        },
      ]),
    }),
  });
  const decisions = createClientDecisionLog();
  const { messages, spans } = await withModelToolApprovals({
    rules,
    selectedServerIds: ["srv-1"],
    serverName: () => "flights",
    requireToolApproval: true,
    browser: { performClientAction: vi.fn(async () => undefined) },
    decisions,
  }, () => consumeDirectChatTurnHeadless(runDirectChatTurn({
    llmModel: model,
    modelId: "mock-model",
    systemPrompt: "Book what the user asks for.",
    messageHistory: [{ role: "user", content: "Book two flights to Lima." }],
    tools: bindEvalModelToolApprovals(tools, 0),
    maxSteps: 1,
  })));
  const verdict = buildEvalIterationVerdict({
    promptTurns: [{
      id: "p1",
      prompt: "Book two flights to Lima.",
      expectedToolCalls: [
        { toolName: "book_flight", arguments: { to: "LIM" } },
        { toolName: "book_flight", arguments: { to: "LIM" } },
      ],
    }],
    toolsCalledByPrompt: [extractToolCallsFromConversation({ messages })
      .map((call) => ({ ...call, arguments: call.arguments as Record<string, unknown> }))],
    isNegativeTest: false,
    matchOptions: {},
    turnCheckResults: [],
    effectivePredicates: [{ type: "approvalDecided", toolName: "book_flight", decision: "approved" }],
    trace: { messages, spans },
    usage: undefined,
    renderObservations: undefined,
    iterationError: undefined,
    failOnToolError: true,
    pinnedToolErrors: [],
    scriptedCheckFailures: [],
    clientDecisions: decisions.decisions,
  });
  const params = buildIterationFinishParams({
    iterationId: "iter-1",
    passed: verdict.passed,
    platformGates: verdict.platformGates,
    evaluation: verdict.evaluation,
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    messages,
    spans,
    predicateResults: verdict.predicateResults,
    status: "completed",
    startedAt: 0,
    iterationMetadataBase: {},
    stageCase: { mode: "model_driven", expectsToolCall: true, assertionCount: 1 },
  });
  const metadata = params.metadata as { failureCategory?: string; stageResults: StageResultRow[] };
  return {
    execute,
    messages,
    spans,
    decisions: decisions.decisions,
    passed: params.passed,
    failureCategory: metadata.failureCategory,
    response: metadata.stageResults.find((row) => row.stage === "response"),
  };
}

const resultOf = (messages: Awaited<ReturnType<typeof replay>>["messages"], toolCallId: string) =>
  messages.flatMap((message) => (message.role === "tool" ? message.content : []))
    .find((part) => part.type === "tool-result" && part.toolCallId === toolCallId);

describe("a replayed iteration, graded", () => {
  it("passes when a deny rule denies the second call, as the person did", async () => {
    const run = await replay([
      { server: "flights", tool: "book_flight", action: "approve", times: 1 },
      { server: "flights", tool: "book_flight", action: "deny", times: 1 },
    ]);

    expect(run.execute).toHaveBeenCalledTimes(1);
    // The model is told the call never ran, in the AI SDK's own words for it.
    expect(resultOf(run.messages, "c2")).toMatchObject({
      output: { type: "execution-denied", reason: RECORDED_APPROVAL_DENIAL },
    });
    // A call that never ran is no tool span, as in the Playground.
    expect(run.spans.filter((span) => span.category === "tool" || span.category === "error")
      .map((span) => [span.category, span.toolCallId, span.status])).toEqual([["tool", "c1", "ok"]]);
    expect(run.decisions.map((d) => d.kind === "approval" && [d.outcome, d.offRecording]))
      .toEqual([["approved", undefined], ["denied", undefined]]);
    expect(run.passed).toBe(true);
    expect(run.failureCategory).toBeUndefined();
    expect(run.response?.state).not.toBe("failed");
  });

  it("still fails a call past the rule's limit, marked off the recording", async () => {
    const run = await replay([{ server: "flights", tool: "book_flight", action: "approve", times: 1 }]);

    expect(run.execute).toHaveBeenCalledTimes(1);
    expect(resultOf(run.messages, "c2")).toMatchObject({
      output: { type: "text", value: SYNTHETIC_SESSION_APPROVAL_DENIAL },
    });
    expect(run.decisions.map((d) => d.kind === "approval" && [d.outcome, d.offRecording]))
      .toEqual([["approved", undefined], ["denied", true]]);
    expect(run.passed).toBe(false);
  });

  it("still fails a call the server answered with an error", async () => {
    const run = await replay(
      [{ server: "flights", tool: "book_flight", action: "approve", times: 2 }],
      () => ({ isError: true, content: [{ type: "text", text: "No seats left." }] }),
    );

    expect(run.execute).toHaveBeenCalledTimes(2);
    expect(run.passed).toBe(false);
    expect(run.failureCategory).toBe("serverData");
    expect(run.response).toMatchObject({ state: "failed", reason: "toolError" });
  });
});

describe("the run's error summary", () => {
  it("files only the server's own errors, not the calls the case's decisions kept from running", async () => {
    // MCPJam's engine keeps an MCP tool's own result beside the model's copy.
    const tools: ToolSet = {
      book_flight: Object.assign(tool({
        inputSchema: z.object({ to: z.string() }),
        execute: async () => ({ isError: true, content: [{ type: "text", text: "No seats left." }] }),
        toModelOutput: ({ output }) => ({ type: "text", value: JSON.stringify(output) }),
      }), { _serverId: "srv-1", [MCP_PRESERVE_RAW_RESULT_FOR_UI]: true }),
    };
    const calls: ModelMessage = {
      role: "assistant",
      content: ["approved", "denied", "past-limit"].map((toolCallId) =>
        ({ type: "tool-call", toolCallId, toolName: "book_flight", input: { to: "LIM" } })),
    };
    const results = await withModelToolApprovals({
      rules: [
        { tool: "book_flight", action: "approve", times: 1 },
        { tool: "book_flight", action: "deny", times: 1 },
      ],
      selectedServerIds: ["srv-1"],
      serverName: () => "flights",
      requireToolApproval: true,
      browser: { performClientAction: vi.fn(async () => undefined) },
    }, () => executeToolCallsFromMessages([calls], { tools: bindEvalModelToolApprovals(tools, 0) }));

    expect(buildIterationErrorMetadata({ messages: [calls, ...results], status: "completed" }).evalErrors)
      .toEqual([{ reason: "toolError", message: "No seats left." }]);
  });
});
