import { afterEach, describe, expect, test, vi } from "vitest";
import { ConvexHttpStatusError } from "../../../routes/v1/convex-read-errors.js";
import type { ConvexHttpClient } from "convex/browser";
import type { HarnessMcpAtTurn } from "@mcpjam/sdk/host-config/internal";
import type { ModelMessage } from "ai";
import type {
  EvalTraceSpan,
  PromptTraceSummary,
  RunnerBrowserInteractionStep,
  RunnerWidgetRenderObservation,
} from "@/shared/eval-trace";

// Mock screenshot + video upload so the serializers don't hit Convex storage.
// Tests that pass no browser artifacts never call them (the serializers /
// video block short-circuit).
const { uploadScreenshotBlob, uploadVideoBlob } = vi.hoisted(() => ({
  uploadScreenshotBlob: vi.fn(),
  uploadVideoBlob: vi.fn(),
}));
vi.mock("../../../utils/mcp-app-widget-capture.js", () => ({
  uploadScreenshotBlob,
  uploadVideoBlob,
}));

import {
  buildIterationFinishParams,
  finalizeEvalIteration as finalizeEvalIterationWithStatus,
  type FinalizeEvalIterationParams,
} from "../finalize-iteration.js";

// Keep the historical fixtures compact while making the production API require
// an explicit lifecycle status. Individual tests override this default when
// they exercise a terminal or failed lifecycle.
function finalizeEvalIteration(
  params: Omit<FinalizeEvalIterationParams, "status"> & {
    status?: FinalizeEvalIterationParams["status"];
  },
): Promise<void> {
  return finalizeEvalIterationWithStatus({
    ...params,
    status: params.status ?? "completed",
  });
}

type Call = { ref: string; args: Record<string, unknown> };

function makeClient(opts: {
  /** When set, the first call to `testSuites:updateTestIteration` throws. */
  updateThrows?: Error;
  update?: (args: Record<string, unknown>) => void;
  /** When set, ALL calls to `testSuites:appendEvalTurnTrace` throw (fanout
   *  fails before any turn lands → triggers the W1 fallback). */
  appendThrows?: Error;
  /** When set, returns this `status` from `testSuites:getTestIteration`. */
  iterationStatus?: string;
}): {
  client: ConvexHttpClient;
  calls: Call[];
} {
  const calls: Call[] = [];
  const query = vi.fn(async (ref: string, args: Record<string, unknown>) => {
    calls.push({ ref, args });
    if (ref === "testSuites:getTestIteration") {
      if (opts.iterationStatus) {
        return { status: opts.iterationStatus };
      }
      return { status: "running" };
    }
    throw new Error(`unexpected query ${ref}`);
  });
  const action = vi.fn(async (ref: string, args: Record<string, unknown>) => {
    calls.push({ ref, args });
    if (ref === "testSuites:appendEvalTurnTrace") {
      if (opts.appendThrows) throw opts.appendThrows;
      return { skipped: false };
    }
    if (ref === "testSuites:updateTestIteration") {
      if (opts.updateThrows) throw opts.updateThrows;
      opts.update?.(args);
      return undefined;
    }
    if (ref === "testSuites:lockEvalSession") {
      return { skipped: false, locked: true, alreadyLocked: false };
    }
    throw new Error(`unexpected action ${ref}`);
  });
  return {
    client: { query, action } as unknown as ConvexHttpClient,
    calls,
  };
}

const messages: ModelMessage[] = [
  { role: "user", content: "q0" } as ModelMessage,
  { role: "assistant", content: "a0" } as ModelMessage,
];
const usageZero = {
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("finalizeEvalIteration", () => {
  test("falls back once without replay on a backend without the terminal guard", async () => {
    const { client, calls } = makeClient({
      update(args) {
        if (args.onlyIfActive)
          throw new Error(
            "ArgumentValidationError: extra field 'onlyIfActive'",
          );
        throw new Error("Mutation timed out after 1s");
      },
    });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
    });
    const writes = calls.filter(
      (call) => call.ref === "testSuites:updateTestIteration",
    );
    expect(writes).toHaveLength(2);
    expect(writes[1].args).not.toHaveProperty("onlyIfActive");
  });

  test.each([true, false])(
    "replays only the result after timeout (committed: %s)",
    async (committed) => {
      let saved = 0;
      let attempts = 0;
      const { client, calls } = makeClient({
        update(args) {
          attempts++;
          if (attempts === 1) {
            if (committed) saved++;
            throw new Error("Function execution timed out (maximum duration: 1s)");
          }
          if (!saved || !args.onlyIfActive) saved++;
        },
      });
      vi.mocked(client.query).mockRejectedValueOnce(
        new Error("Query timed out after 1s"),
      );
      await finalizeEvalIteration({
        convexClient: client,
        iterationId: "iter1",
        attemptId: "attempt1",
        passed: true,
        toolsCalled: [],
        usage: usageZero,
        messages,
      });
      expect(calls.map((call) => call.ref)).toEqual([
        "testSuites:appendEvalTurnTrace",
        "testSuites:updateTestIteration",
        "testSuites:updateTestIteration",
        "testSuites:lockEvalSession",
      ]);
      expect(calls[1].args).toEqual(calls[2].args);
      expect(calls[1].args).toMatchObject({
        attemptId: "attempt1",
        onlyIfActive: true,
        result: "passed",
      });
      expect(saved).toBe(1);
    },
  );

  test.each([
    [new ConvexHttpStatusError(502, "Bad Gateway"), 4],
    [new ConvexHttpStatusError(401, "timeout"), 1],
    ["OptimisticConcurrencyControlFailure", 4],
    ["Function execution timed out (maximum duration: 1s) effort left_recording videoMeta", 4],
    ["ArgumentValidationError: extra field timeout", 1],
  ] as const)("bounds result writes for %s", async (message, count) => {
    const { client, calls } = makeClient({
      updateThrows: typeof message === "string" ? new Error(message) : message,
    });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      effort: { questions: 1, approvals: 2, clicks: 3, decisionMs: 450 },
      status: "left_recording",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
    });
    expect(
      calls.filter((c) => c.ref === "testSuites:updateTestIteration"),
    ).toHaveLength(count);
    for (const call of calls.filter((c) => c.ref === "testSuites:updateTestIteration")) {
      expect(call.args).toMatchObject({
        onlyIfActive: true,
        status: "left_recording",
        effort: { decisionMs: 450 },
      });
    }
    expect(calls.at(-1)?.ref).toBe("testSuites:lockEvalSession");
  });

  test("preserves authored associations through finish-param span copying and fanout", async () => {
    const { client, calls } = makeClient({});
    const authoredPrompt: ModelMessage = {
      role: "user",
      content: "authored prompt",
    };
    const secondPrompt: ModelMessage = {
      role: "user",
      content: "second authored prompt",
    };
    const span: EvalTraceSpan = {
      id: "follow-up-span",
      name: "follow-up",
      category: "step",
      startMs: 1,
      endMs: 2,
      promptIndex: 2,
    };
    const traceMessagePromptIndices = new Map<ModelMessage, number>([
      [authoredPrompt, 0],
      [secondPrompt, 1],
    ]);
    const capturedSpanPromptIndices = new Map([[span, 0]]);
    const finishParams = buildIterationFinishParams({
      iterationId: "iter1",
      passed: true,
      evaluation: {
        toolsCalled: [],
        missing: [],
        unexpected: [],
        argumentMismatches: [],
        promptSummaries: [],
      },
      usage: usageZero,
      messages: [authoredPrompt, secondPrompt],
      traceMessagePromptIndices,
      spans: [span],
      capturedSpanPromptIndices,
      status: "completed",
      startedAt: 1,
      iterationMetadataBase: {},
    });

    expect(finishParams.spans?.[0]).toBe(span);
    expect(finishParams.capturedSpanPromptIndices?.get(finishParams.spans![0]!))
      .toBe(0);
    await finalizeEvalIteration({ convexClient: client, ...finishParams });

    const turns = calls
      .filter((call) => call.ref === "testSuites:appendEvalTurnTrace")
      .map((call) => call.args.turn);
    expect(turns).toEqual([
      expect.objectContaining({
        promptIndex: 0,
        spans: [expect.objectContaining({ id: "follow-up-span", promptIndex: 0 })],
        sessionMessages: [expect.objectContaining({ content: "authored prompt" })],
      }),
      expect.objectContaining({
        promptIndex: 1,
        spans: [],
        sessionMessages: [
          expect.objectContaining({ content: "authored prompt" }),
          expect.objectContaining({ content: "second authored prompt" }),
        ],
      }),
    ]);
  });

  test("early-returns when iterationId is absent", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
    });
    expect(calls).toHaveLength(0);
  });

  test("writes each call as the iteration row accepts it, leaving grading-only fields out", async () => {
    const { client, calls } = makeClient({});
    // A web client call read back from the log sink, as the grader sees it.
    const sinkCopy = {
      toolName: "draw",
      arguments: { _truncated: true },
      toolCallId: "e1",
      inexactArguments: true,
    };
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [sinkCopy, { toolName: "read_me", arguments: {} }],
      usage: usageZero,
      messages,
    });
    const update = calls.find((call) => call.ref === "testSuites:updateTestIteration");
    expect(update?.args.actualToolCalls).toEqual([
      { toolName: "draw", arguments: { _truncated: true }, toolCallId: "e1" },
      { toolName: "read_me", arguments: {} },
    ]);
  });

  test("skips update when the iteration is already cancelled", async () => {
    const { client, calls } = makeClient({ iterationStatus: "cancelled" });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
    });
    // Only the pre-check `getTestIteration` query should have happened.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.ref).toBe("testSuites:getTestIteration");
  });

  test("skips update when the iteration already timed out (keeps it terminal)", async () => {
    // A timed-out iteration whose original work ignores the abort and finishes
    // late must NOT overwrite the `timed_out` row with completed/failed.
    const { client, calls } = makeClient({ iterationStatus: "timed_out" });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.ref).toBe("testSuites:getTestIteration");
  });

  test("does not write a verdict when the native client never loaded tools", async () => {
    const { client, calls } = makeClient();
    await finalizeEvalIteration({
      convexClient: client, iterationId: "iter1", status: "setup_failed",
      incompleteToolListing: true, passed: false, toolsCalled: [], usage: usageZero, messages: [],
    });
    expect(calls.find(call => call.ref === "testSuites:updateTestIteration")?.args)
      .toMatchObject({status: "setup_failed", result: "pending"});
  });

  test.each([true, false])("setup failure with incomplete listing: %s", async (incompleteSkillListing) => {
    const { client, calls } = makeClient();
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      status: "setup_failed",
      incompleteSkillListing,
      passed: incompleteSkillListing,
      toolsCalled: [],
      usage: usageZero,
      messages: [],
    });
    expect(calls.find(call => call.ref === "testSuites:updateTestIteration")?.args)
      .toMatchObject({status: "setup_failed", result: incompleteSkillListing ? "pending" : "failed"});
  });

  test.each(["setup_failed", "skipped"] as const)(
    "skips update when the iteration is already %s (keeps it terminal)",
    async (iterationStatus) => {
      const { client, calls } = makeClient({ iterationStatus });
      await finalizeEvalIteration({
        convexClient: client,
        iterationId: "iter1",
        passed: true,
        toolsCalled: [],
        usage: usageZero,
        messages,
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.ref).toBe("testSuites:getTestIteration");
    },
  );

  test("W1 fallback includes systemPrompt when set (regression: systemPrompt-slot)", async () => {
    // Fanout fails before any turn lands → W1 fallback path. systemPrompt
    // must round-trip into `updateTestIteration` so the resolved system
    // prompt isn't dropped. This is the load-bearing bug class this PR
    // prevents (the Cursor follow-ups had to fix it in BOTH paths).
    const { client, calls } = makeClient({
      appendThrows: new Error("fanout pre-turn failure"),
    });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
      systemPrompt: "You are a careful assistant.",
    });
    const update = calls.find(
      (c) => c.ref === "testSuites:updateTestIteration",
    );
    expect(update).toBeDefined();
    expect(update!.args.systemPrompt).toBe("You are a careful assistant.");
    // Messages forwarded too (W1 single-call save).
    expect(update!.args.messages).toBeDefined();
  });

  test("sends the structured usage field alongside tokensUsed", async () => {
    // Hosted finalize historically sent only `tokensUsed` + metadata, so
    // `testIteration.usage` stayed undefined on every hosted iteration and
    // the run-vs-run diff fell back to trace tokens with no cost at all.
    const { client, calls } = makeClient();
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: { inputTokens: 120, outputTokens: 80, totalTokens: 200 },
      messages,
    });
    const update = calls.find(
      (c) => c.ref === "testSuites:updateTestIteration",
    );
    expect(update).toBeDefined();
    expect(update!.args.usage).toEqual({
      inputTokens: 120,
      outputTokens: 80,
      totalTokens: 200,
    });
    // Beside, never instead of — old readers keep working unchanged.
    expect(update!.args.tokensUsed).toBe(200);
    expect(update!.args.metadata).toMatchObject({
      inputTokens: 120,
      outputTokens: 80,
    });
  });

  test("omits usage entirely when the iteration reported no tokens", async () => {
    // An empty object would claim the iteration reported usage when it
    // reported nothing, and would be stored verbatim by the backend.
    const { client, calls } = makeClient();
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: {},
      messages,
    });
    const update = calls.find(
      (c) => c.ref === "testSuites:updateTestIteration",
    );
    expect(update).toBeDefined();
    expect("usage" in update!.args).toBe(false);
  });

  test("W1 fallback omits systemPrompt when unset", async () => {
    const { client, calls } = makeClient({
      appendThrows: new Error("fanout pre-turn failure"),
    });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
    });
    const update = calls.find(
      (c) => c.ref === "testSuites:updateTestIteration",
    );
    expect(update).toBeDefined();
    expect("systemPrompt" in update!.args).toBe(false);
  });

  test("W1 fallback omits empty spans/prompts/widgetSnapshots", async () => {
    const { client, calls } = makeClient({
      appendThrows: new Error("fanout pre-turn failure"),
    });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
      spans: [],
      prompts: [],
      widgetSnapshots: [],
    });
    const update = calls.find(
      (c) => c.ref === "testSuites:updateTestIteration",
    );
    expect(update).toBeDefined();
    expect("spans" in update!.args).toBe(false);
    expect("prompts" in update!.args).toBe(false);
    expect("widgetSnapshots" in update!.args).toBe(false);
  });

  test("terminalReason: completed + passed:false → eval_completed (verdict-only failure is not a cycle failure)", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: false,
      toolsCalled: [],
      usage: usageZero,
      messages,
      status: "completed",
    });
    const lock = calls.find((c) => c.ref === "testSuites:lockEvalSession");
    expect(lock).toBeDefined();
    expect(lock!.args.reason).toBe("eval_completed");
  });

  test("terminalReason: completed + error set → eval_failed (cycle failure)", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: false,
      toolsCalled: [],
      usage: usageZero,
      messages,
      status: "completed",
      error: "provider rejected request",
    });
    const lock = calls.find((c) => c.ref === "testSuites:lockEvalSession");
    expect(lock).toBeDefined();
    expect(lock!.args.reason).toBe("eval_failed");
  });

  test("terminalReason: cancelled → eval_cancelled", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: false,
      toolsCalled: [],
      usage: usageZero,
      messages,
      status: "cancelled",
    });
    const lock = calls.find((c) => c.ref === "testSuites:lockEvalSession");
    expect(lock).toBeDefined();
    expect(lock!.args.reason).toBe("eval_cancelled");
  });

  test("fanout-mid-stream-fail (persisted:false, turnsWritten>0) → no W1 spread, no re-attempt", async () => {
    // Turn 0 succeeds, turn 1 throws. `turnsWritten > 0` so we must NOT
    // re-send trace fields to `updateTestIteration` — would overwrite
    // turn 0 and orphan later turns.
    let appendCount = 0;
    const calls: Call[] = [];
    const query = vi.fn(async (ref: string, args: Record<string, unknown>) => {
      calls.push({ ref, args });
      return { status: "running" };
    });
    const action = vi.fn(async (ref: string, args: Record<string, unknown>) => {
      calls.push({ ref, args });
      if (ref === "testSuites:appendEvalTurnTrace") {
        appendCount += 1;
        if (appendCount === 2) throw new Error("network blip on turn 1");
        return { skipped: false };
      }
      if (ref === "testSuites:updateTestIteration") return undefined;
      if (ref === "testSuites:lockEvalSession") {
        return { skipped: false, locked: true, alreadyLocked: false };
      }
      throw new Error(`unexpected ${ref}`);
    });
    const client = { query, action } as unknown as ConvexHttpClient;

    const spans: EvalTraceSpan[] = [
      {
        id: "s0",
        name: "step",
        category: "step",
        startMs: 1,
        endMs: 2,
        promptIndex: 0,
      },
      {
        id: "s1",
        name: "step",
        category: "step",
        startMs: 3,
        endMs: 4,
        promptIndex: 1,
      },
    ];
    const prompts: PromptTraceSummary[] = [
      {
        promptIndex: 0,
        prompt: "p0",
        expectedToolCalls: [],
        actualToolCalls: [],
        passed: true,
        missing: [],
        unexpected: [],
        argumentMismatches: [],
      },
      {
        promptIndex: 1,
        prompt: "p1",
        expectedToolCalls: [],
        actualToolCalls: [],
        passed: true,
        missing: [],
        unexpected: [],
        argumentMismatches: [],
      },
    ];

    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages: [
        { role: "user", content: "q0" } as ModelMessage,
        { role: "assistant", content: "a0" } as ModelMessage,
        { role: "user", content: "q1" } as ModelMessage,
        { role: "assistant", content: "a1" } as ModelMessage,
      ],
      spans,
      prompts,
      systemPrompt: "sys",
    });

    const update = calls.find(
      (c) => c.ref === "testSuites:updateTestIteration",
    );
    expect(update).toBeDefined();
    // No W1 spread because turnsWritten > 0.
    expect("messages" in update!.args).toBe(false);
    expect("systemPrompt" in update!.args).toBe(false);
    expect("spans" in update!.args).toBe(false);
    expect("prompts" in update!.args).toBe(false);
    // Lock skipped because fanout.persisted === false.
    const lock = calls.find((c) => c.ref === "testSuites:lockEvalSession");
    expect(lock).toBeUndefined();
  });

  test("onRunDeleted invoked when updateTestIteration throws 'not found'", async () => {
    const { client } = makeClient({
      updateThrows: new Error("iteration not found"),
    });
    const onRunDeleted = vi.fn();
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
      onRunDeleted,
    });
    expect(onRunDeleted).toHaveBeenCalledTimes(1);
  });

  test("onRunDeleted invoked when updateTestIteration throws 'unauthorized'", async () => {
    const { client } = makeClient({
      updateThrows: new Error("unauthorized"),
    });
    const onRunDeleted = vi.fn();
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
      onRunDeleted,
    });
    expect(onRunDeleted).toHaveBeenCalledTimes(1);
  });

  test("onRunDeleted invoked when updateTestIteration throws 'cancelled'", async () => {
    const { client } = makeClient({
      updateThrows: new Error("iteration cancelled"),
    });
    const onRunDeleted = vi.fn();
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
      onRunDeleted,
    });
    expect(onRunDeleted).toHaveBeenCalledTimes(1);
  });

  test("onRunDeleted NOT invoked on transient update failures", async () => {
    const { client } = makeClient({
      updateThrows: new Error("connection reset"),
    });
    const onRunDeleted = vi.fn();
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
      onRunDeleted,
    });
    expect(onRunDeleted).not.toHaveBeenCalled();
  });

  test("lock fires when fanout persisted + update succeeds", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
    });
    const lock = calls.find((c) => c.ref === "testSuites:lockEvalSession");
    expect(lock).toBeDefined();
    expect(lock!.args).toMatchObject({
      iterationId: "iter1",
      reason: "eval_completed",
    });
  });

  test("lock SKIPS when iteration is gone (onRunDeleted branch)", async () => {
    const { client, calls } = makeClient({
      updateThrows: new Error("iteration not found"),
    });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
    });
    const lock = calls.find((c) => c.ref === "testSuites:lockEvalSession");
    expect(lock).toBeUndefined();
  });

  test("lock STILL fires on transient update failure when fanout persisted", async () => {
    // PR-2 review #5: transient (non-cancellation) update failures must
    // still trigger the lock so retries don't accumulate partial writes
    // against a row whose chatSessions transcript is already complete.
    const { client, calls } = makeClient({
      updateThrows: new Error("connection reset"),
    });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
    });
    const lock = calls.find((c) => c.ref === "testSuites:lockEvalSession");
    expect(lock).toBeDefined();
  });

  describe("browser artifacts (PR 6b)", () => {
    const obs: RunnerWidgetRenderObservation = {
      toolCallId: "tc-0",
      toolName: "create_view",
      serverId: "excalidraw",
      status: "rendered",
      screenshotBase64: "c2hvdA==",
      elapsedMs: 5,
      ts: 1,
      promptIndex: 0,
    };
    const step: RunnerBrowserInteractionStep = {
      toolCallId: "tc-0",
      stepIndex: 0,
      promptIndex: 0,
      action: "left_click",
      screenshotBase64: "c2hvdA==",
      elapsedMs: 3,
      ts: 1,
    };

    test("W1 fallback carries artifacts — uploaded once, base64 dropped, promptIndex stripped", async () => {
      uploadScreenshotBlob.mockResolvedValue("blob-1");
      const { client, calls } = makeClient({
        appendThrows: new Error("fanout pre-turn failure"),
      });

      await finalizeEvalIteration({
        convexClient: client,
        convexAuthToken: "user-bearer",
        iterationId: "iter1",
        passed: true,
        toolsCalled: [],
        usage: usageZero,
        messages,
        widgetRenderObservations: [obs],
        browserInteractionSteps: [step],
      });

      const update = calls.find(
        (c) => c.ref === "testSuites:updateTestIteration",
      );
      expect(update).toBeDefined();
      const obsOut = update!.args.widgetRenderObservations as any[];
      const stepsOut = update!.args.browserInteractionSteps as any[];
      expect(obsOut).toHaveLength(1);
      expect(obsOut[0].screenshotBlobId).toBe("blob-1");
      expect(obsOut[0]).not.toHaveProperty("screenshotBase64");
      // Backend stamps promptIndex from the W1 turn (promptIndex:0).
      expect(obsOut[0]).not.toHaveProperty("promptIndex");
      expect(stepsOut).toHaveLength(1);
      expect(stepsOut[0].screenshotBlobId).toBe("blob-1");
      expect(stepsOut[0]).not.toHaveProperty("promptIndex");

      // Serialize-once: one upload per artifact total, even though the same
      // serialized records feed BOTH the (failed) W2 fanout and the W1 fallback.
      expect(uploadScreenshotBlob).toHaveBeenCalledTimes(2);
      // Uploaded as the run's own identity, scoped to the iteration's chat.
      expect(uploadScreenshotBlob).toHaveBeenCalledWith(
        { convexAuthToken: "user-bearer", chatSessionId: "eval_iter1" },
        "c2hvdA==",
      );
    });

    test("W1 fallback omits browser arrays when none were collected", async () => {
      const { client, calls } = makeClient({
        appendThrows: new Error("fanout pre-turn failure"),
      });

      await finalizeEvalIteration({
        convexClient: client,
        iterationId: "iter1",
        passed: true,
        toolsCalled: [],
        usage: usageZero,
        messages,
      });

      const update = calls.find(
        (c) => c.ref === "testSuites:updateTestIteration",
      );
      expect("widgetRenderObservations" in update!.args).toBe(false);
      expect("browserInteractionSteps" in update!.args).toBe(false);
      expect(uploadScreenshotBlob).not.toHaveBeenCalled();
    });

    test("happy path (fanout persists) does NOT W1-spread artifacts to updateTestIteration", async () => {
      uploadScreenshotBlob.mockResolvedValue("blob-1");
      const { client, calls } = makeClient({});

      await finalizeEvalIteration({
        convexClient: client,
        convexAuthToken: "user-bearer",
        iterationId: "iter1",
        passed: true,
        toolsCalled: [],
        usage: usageZero,
        messages,
        widgetRenderObservations: [obs],
        browserInteractionSteps: [step],
      });

      // Artifacts rode the per-turn appendEvalTurnTrace call (W2); the
      // updateTestIteration call must NOT also carry them.
      const update = calls.find(
        (c) => c.ref === "testSuites:updateTestIteration",
      );
      expect("widgetRenderObservations" in update!.args).toBe(false);
      expect("browserInteractionSteps" in update!.args).toBe(false);
      // Still serialized exactly once.
      expect(uploadScreenshotBlob).toHaveBeenCalledTimes(2);
    });

    test("keeps the rows but uploads no screenshot without a bearer", async () => {
      const { client, calls } = makeClient({
        appendThrows: new Error("fanout pre-turn failure"),
      });

      await finalizeEvalIteration({
        convexClient: client,
        iterationId: "iter1",
        passed: true,
        toolsCalled: [],
        usage: usageZero,
        messages,
        widgetRenderObservations: [obs],
        browserInteractionSteps: [step],
      });

      expect(uploadScreenshotBlob).not.toHaveBeenCalled();
      const update = calls.find(
        (c) => c.ref === "testSuites:updateTestIteration",
      );
      const obsOut = update!.args.widgetRenderObservations as any[];
      expect(obsOut).toHaveLength(1);
      expect(obsOut[0]).not.toHaveProperty("screenshotBlobId");
      expect(obsOut[0]).not.toHaveProperty("screenshotBase64");
    });
  });

  describe("replay video", () => {
    test("forwards videoBlobId to the persisted turn when upload succeeds", async () => {
      uploadVideoBlob.mockResolvedValueOnce("vid-store-1");
      const { client, calls } = makeClient({});
      await finalizeEvalIteration({
        convexClient: client,
        convexAuthToken: "user-bearer",
        iterationId: "iter1",
        passed: true,
        toolsCalled: [],
        usage: usageZero,
        messages,
        videoBytes: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
      });
      const lastAppend = calls
        .filter((c) => c.ref === "testSuites:appendEvalTurnTrace")
        .at(-1);
      expect(lastAppend?.args.videoBlobId).toBe("vid-store-1");
      expect(uploadVideoBlob).toHaveBeenCalledWith(
        { convexAuthToken: "user-bearer", chatSessionId: "eval_iter1" },
        expect.any(Buffer),
        {},
      );
    });

    test("upload failure does NOT fail the iteration (best-effort)", async () => {
      // Load-bearing: video is nice-to-have; iteration persistence is core.
      uploadVideoBlob.mockRejectedValueOnce(new Error("storage down"));
      const { client, calls } = makeClient({});

      await expect(
        finalizeEvalIteration({
          convexClient: client,
          convexAuthToken: "user-bearer",
          iterationId: "iter1",
          passed: true,
          toolsCalled: [],
          usage: usageZero,
          messages,
          videoBytes: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
        }),
      ).resolves.toBeUndefined();
      expect(uploadVideoBlob).toHaveBeenCalledTimes(1);

      // The iteration still finalized with the right status...
      const update = calls.find(
        (c) => c.ref === "testSuites:updateTestIteration",
      );
      expect(update).toBeDefined();
      expect(update!.args.status).toBe("completed");
      // ...and no videoBlobId leaked into the persisted turn after the failure.
      const append = calls.find(
        (c) => c.ref === "testSuites:appendEvalTurnTrace",
      );
      expect(append?.args.videoBlobId).toBeUndefined();
    });

    test("no upload attempted when videoBytes is empty/absent", async () => {
      const { client } = makeClient({});
      await finalizeEvalIteration({
        convexClient: client,
        iterationId: "iter1",
        passed: true,
        toolsCalled: [],
        usage: usageZero,
        messages,
      });
      expect(uploadVideoBlob).not.toHaveBeenCalled();
    });
  });
});

describe("finalizeEvalIteration — infra errors", () => {
  const infraError = {
    class: "provider_unavailable" as const,
    layer: "model" as const,
    retryable: true,
    code: "provider_error",
    httpStatus: 503,
  };

  test("sends infraError with a failed write, and the row reads failed", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: false,
      toolsCalled: [],
      usage: usageZero,
      messages,
      status: "failed",
      error: "The AI provider is temporarily unavailable.",
      infraError,
    });
    const update = calls.find(
      (call) => call.ref === "testSuites:updateTestIteration",
    );
    expect(update?.args).toMatchObject({
      status: "failed",
      result: "failed",
      infraError,
    });
  });

  test("never sends infraError beside any other status", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: false,
      toolsCalled: [],
      usage: usageZero,
      messages,
      status: "completed",
      infraError,
    });
    const update = calls.find(
      (call) => call.ref === "testSuites:updateTestIteration",
    );
    expect(update?.args.status).toBe("completed");
    expect(update?.args).not.toHaveProperty("infraError");
  });

  test("retries once without infraError when the backend predates the field", async () => {
    // Deploy skew: an older backend rejects the unknown argument by name.
    const calls: Array<Record<string, unknown>> = [];
    const client = {
      query: vi.fn(async () => ({ status: "running" })),
      action: vi.fn(async (ref: string, args: Record<string, unknown>) => {
        if (ref !== "testSuites:updateTestIteration") return undefined;
        calls.push(args);
        if ("infraError" in args) {
          throw new Error(
            "ArgumentValidationError: Object contains extra field `infraError` that is not in the validator.",
          );
        }
        return undefined;
      }),
    } as unknown as ConvexHttpClient;
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: false,
      toolsCalled: [],
      usage: usageZero,
      messages,
      status: "failed",
      infraError,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ status: "failed", result: "failed" });
    expect(calls[1]).not.toHaveProperty("infraError");
  });

  test("sends effort and left_recording, and writes them as before to a backend that predates them", async () => {
    const effort = { questions: 1, approvals: 2, clicks: 3, decisionMs: 450 };
    const sent: Array<Record<string, unknown>> = [];
    const client = {
      query: vi.fn(async () => ({ status: "running" })),
      action: vi.fn(async (ref: string, args: Record<string, unknown>) => {
        if (ref !== "testSuites:updateTestIteration") return undefined;
        sent.push(args);
        if ("effort" in args || args.status === "left_recording") {
          throw new Error(
            'ArgumentValidationError: Object contains extra field `effort`; Value does not match validator. Path: .status Value: "left_recording"',
          );
        }
        return undefined;
      }),
    } as unknown as ConvexHttpClient;
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: false,
      toolsCalled: [],
      usage: usageZero,
      messages,
      status: "left_recording",
      effort,
    });
    expect(sent[0]).toMatchObject({ status: "left_recording", result: "failed", effort });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ status: "completed", result: "failed", onlyIfActive: true });
    expect(sent[1]).not.toHaveProperty("effort");
  });

  test("any other write failure is not retried", async () => {
    const { client, calls } = makeClient({
      updateThrows: new Error("Server Error"),
    });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: false,
      toolsCalled: [],
      usage: usageZero,
      messages,
      status: "failed",
      infraError,
    });
    expect(
      calls.filter((call) => call.ref === "testSuites:updateTestIteration"),
    ).toHaveLength(1);
  });

  test("an ordinary failed write is byte-identical to before (no infraError key)", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: false,
      toolsCalled: [],
      usage: usageZero,
      messages,
      status: "failed",
      error: "tool blew up",
    });
    const update = calls.find(
      (call) => call.ref === "testSuites:updateTestIteration",
    );
    expect(update?.args).not.toHaveProperty("infraError");
  });
});

describe("finalizeEvalIteration — routing records", () => {
  const ROUTE: HarnessMcpAtTurn = {
    version: 1,
    upstream: "mcpjam",
    delivery: "mcp-endpoint",
    profile: "client",
    gaps: [],
    reasons: ["eval iteration"],
    pinnedRuntimeVersion: "1.0.35",
    plannerVersion: "harness-mcp-plan-v1",
  };

  test("sends each turn's record with its per-turn trace write", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
      harnessMcpByPromptIndex: new Map([[0, ROUTE]]),
    });

    const appends = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    expect(appends).toHaveLength(1);
    expect(appends[0]!.args.turn).toMatchObject({
      promptIndex: 0,
      harnessMcpAtTurn: ROUTE,
    });
    const update = calls.find(
      (c) => c.ref === "testSuites:updateTestIteration",
    );
    expect(JSON.stringify(update!.args)).not.toContain("harnessMcp");
  });

  test("the W1 fallback leaves them out: updateTestIteration has no field for them", async () => {
    const { client, calls } = makeClient({
      appendThrows: new Error("fanout pre-turn failure"),
    });
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
      harnessMcpByPromptIndex: new Map([[0, ROUTE]]),
    });

    const update = calls.find(
      (c) => c.ref === "testSuites:updateTestIteration",
    );
    // The W1 path ran: the transcript went with the iteration write.
    expect(update!.args.messages).toBeDefined();
    expect(JSON.stringify(update!.args)).not.toContain("harnessMcp");
  });
});

describe("finalizeEvalIteration — the grading archive (EFTW-90)", () => {
  test("names a confirmed grading archive on the terminal write", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
      gradingFilesStorageId: "storage-1",
    });
    const update = calls.find(
      (call) => call.ref === "testSuites:updateTestIteration",
    );
    expect(update?.args).toMatchObject({ gradingFilesStorageId: "storage-1" });
  });

  test("sends no field at all when nothing was stored", async () => {
    const { client, calls } = makeClient({});
    await finalizeEvalIteration({
      convexClient: client,
      iterationId: "iter1",
      passed: true,
      toolsCalled: [],
      usage: usageZero,
      messages,
    });
    const update = calls.find(
      (call) => call.ref === "testSuites:updateTestIteration",
    );
    expect(update?.args).not.toHaveProperty("gradingFilesStorageId");
  });
});
