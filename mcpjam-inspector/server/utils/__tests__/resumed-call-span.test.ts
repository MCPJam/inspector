import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelMessage, ToolSet } from "ai";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { AUTH_CHALLENGE_REASON } from "@/shared/auth-challenge";
import {
  annotateApprovedCalls,
  hostedResumedCallSink,
  traceResumedCall,
} from "../resumed-call-span";
import {
  signInPause,
  type MrtrChatResumeResolution,
  type MrtrEngineResume,
  type MrtrResumeRun,
  type ResumedPause,
} from "../mrtr-hosted-chat";
import { approvalIssuedAt, mintToolApprovalId } from "../tool-approval-token";
import { MrtrSuspendedSignal } from "../mrtr-hosted-collector";

// KES-1101: the run in the request after a pause gets a span that says which
// pause it ended and how long the user took.

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const TRACEPARENT = "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01";

const history: ModelMessage[] = [
  {
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "call_1",
        toolName: "get_my_orders",
        input: { limit: 3 },
      },
    ],
  },
];

function fakeTool(execute = vi.fn(async () => ({ content: [] }))) {
  return { execute, _serverId: "srv_1" } as unknown as ToolSet[string];
}

function sinkFor(spans: EvalTraceSpan[], tools: ToolSet = {}) {
  return hostedResumedCallSink({
    turn: { turnSpans: spans, turnStartedAt: NOW - 1_000, promptIndex: 0 },
    stepIndex: 2,
    tools: { get_my_orders: fakeTool(), ...tools },
    history,
    toolCallId: "call_1",
  });
}

/** A resume whose builder reports `pause`, optionally repeating the call. */
function resumeThat(
  pause: ResumedPause | undefined,
  resolution: MrtrChatResumeResolution,
  repeat?: (run: MrtrResumeRun | undefined) => Promise<void>,
): MrtrEngineResume {
  return {
    toolCallId: "call_1",
    resolve: async (_emit, run) => {
      if (pause) run?.paused?.(pause);
      await repeat?.(run);
      return resolution;
    },
  };
}

const complete: MrtrChatResumeResolution = {
  kind: "complete",
  toolResultMessage: { role: "tool", content: [] },
} as unknown as MrtrChatResumeResolution;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("a question round", () => {
  const question = (pausedAt?: number): ResumedPause => ({
    reason: "question",
    traceparent: TRACEPARENT,
    ...(pausedAt !== undefined ? { pausedAt } : {}),
  });

  it("gets a span with the first run's traceparent and the wait", async () => {
    const spans: EvalTraceSpan[] = [];
    const resume = resumeThat(question(NOW - 18_250), complete);

    const res = await traceResumedCall(resume, sinkFor(spans)).resolve(vi.fn());

    expect(res).toBe(complete);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      id: "backend-tool-call_1",
      parentId: "eval-backend-prompt-0-step-2",
      category: "tool",
      toolCallId: "call_1",
      toolName: "get_my_orders",
      serverId: "srv_1",
      toolOrigin: "mcp",
      status: "ok",
      traceparent: TRACEPARENT,
      userWaitMs: 18_250,
      pause: { reason: "question", resumed: true, waitMs: 18_250 },
    });
    expect(spans[0]!.pause).not.toHaveProperty("paused");
  });

  it("is an error when the round fails, and paused when it asks again", async () => {
    const failed: EvalTraceSpan[] = [];
    await traceResumedCall(
      resumeThat(question(NOW - 5), {
        kind: "recover",
        reason: "server refused",
      } as MrtrChatResumeResolution),
      sinkFor(failed),
    ).resolve(vi.fn());
    expect(failed[0]).toMatchObject({ status: "error" });

    const again: EvalTraceSpan[] = [];
    await traceResumedCall(
      resumeThat(question(NOW - 5), {
        kind: "suspended",
      } as unknown as MrtrChatResumeResolution),
      sinkFor(again),
    ).resolve(vi.fn());
    expect(again[0]!.pause).toEqual({
      reason: "question",
      resumed: true,
      paused: true,
      waitMs: 5,
    });
  });

  it("is an error when the tool's own result is", async () => {
    const spans: EvalTraceSpan[] = [];
    await traceResumedCall(
      resumeThat(question(NOW - 5), {
        ...complete,
        result: { content: [], isError: true },
      } as MrtrChatResumeResolution),
      sinkFor(spans),
    ).resolve(vi.fn());
    expect(spans[0]).toMatchObject({
      status: "error",
      errorType: "tool_error",
      pause: { reason: "question", resumed: true },
    });
  });

  it("has no wait without a pause time, or after more than an hour", async () => {
    for (const pausedAt of [undefined, NOW - 3_600_001]) {
      const spans: EvalTraceSpan[] = [];
      await traceResumedCall(
        resumeThat(question(pausedAt), complete),
        sinkFor(spans),
      ).resolve(vi.fn());
      expect(spans[0]!.pause).toEqual({ reason: "question", resumed: true });
      expect(spans[0]).not.toHaveProperty("userWaitMs");
    }
  });

  it("records nothing when the question was cancelled or expired", async () => {
    const spans: EvalTraceSpan[] = [];
    await traceResumedCall(
      resumeThat(question(NOW - 5), {
        kind: "halted",
      } as unknown as MrtrChatResumeResolution),
      sinkFor(spans),
    ).resolve(vi.fn());
    expect(spans).toEqual([]);
  });

  it("records nothing when the history does not name the call", async () => {
    const spans: EvalTraceSpan[] = [];
    const sink = hostedResumedCallSink({
      turn: { turnSpans: spans, turnStartedAt: NOW, promptIndex: 0 },
      stepIndex: 0,
      tools: {},
      history: [],
      toolCallId: "call_1",
    });
    await traceResumedCall(resumeThat(question(NOW), complete), sink).resolve(
      vi.fn(),
    );
    expect(spans).toEqual([]);
  });
});

describe("a repeat after a sign-in", () => {
  /** The builder runs the call again through the tools the engine lends. */
  const repeatCall = async (run: MrtrResumeRun | undefined) => {
    const tools = run?.traceTools?.({ get_my_orders: fakeTool() }) ?? {};
    await tools.get_my_orders!.execute!(
      { limit: 3 },
      { toolCallId: "call_1", messages: [] },
    );
  };

  it.each([
    [AUTH_CHALLENGE_REASON, "sign_in"],
    ["insufficient_scope", "scope_step_up"],
  ])("a %s pause marks the repeat's own span", async (reason, expected) => {
    const spans: EvalTraceSpan[] = [
      {
        id: "earlier",
        name: "earlier",
        category: "step",
        startMs: 0,
        endMs: 1,
      },
    ];
    const pause = signInPause(reason, NOW - 48_211);
    await traceResumedCall(
      resumeThat(pause, complete, repeatCall),
      sinkFor(spans),
    ).resolve(vi.fn());

    const repeat = spans.find((s) => s.id === "backend-tool-call_1");
    expect(repeat).toMatchObject({ category: "tool", toolCallId: "call_1" });
    expect(repeat!.pause).toEqual({
      reason: expected,
      resumed: true,
      waitMs: 48_211,
    });
    expect(spans[0]).not.toHaveProperty("pause");
  });

  it("keeps the pause of a repeat that paused again", async () => {
    const spans: EvalTraceSpan[] = [];
    const askAgain = async (run: MrtrResumeRun | undefined) => {
      const asks = fakeTool(
        vi.fn(async () => {
          throw new MrtrSuspendedSignal("cont_2", 1);
        }),
      );
      const tools = run?.traceTools?.({ get_my_orders: asks }) ?? {};
      await tools.get_my_orders!.execute!(
        { limit: 3 },
        { toolCallId: "call_1", messages: [] },
      ).catch(() => undefined);
    };
    await traceResumedCall(
      resumeThat(
        signInPause(AUTH_CHALLENGE_REASON, NOW - 5),
        {
          kind: "halted",
          outcome: "indeterminate",
          reason: "replay paused",
        },
        askAgain,
      ),
      sinkFor(spans),
    ).resolve(vi.fn());
    expect(spans[0]).toMatchObject({ status: "ok" });
    expect(spans[0]!.pause).toEqual({ reason: "question", paused: true });
  });

  it("leaves the spans alone when the builder reported no pause", async () => {
    const spans: EvalTraceSpan[] = [];
    await traceResumedCall(
      resumeThat(undefined, complete, repeatCall),
      sinkFor(spans),
    ).resolve(vi.fn());
    expect(spans).toHaveLength(1);
    expect(spans[0]).not.toHaveProperty("pause");
  });

  it("passes the builder's failure through", async () => {
    const resume: MrtrEngineResume = {
      toolCallId: "call_1",
      resolve: async () => {
        throw new Error("replay failed");
      },
    };
    await expect(
      traceResumedCall(resume, sinkFor([])).resolve(vi.fn()),
    ).rejects.toThrow("replay failed");
  });
});

describe("annotateApprovedCalls", () => {
  const approvalId =
    mintToolApprovalId({
      call: { toolCallId: "call_1", toolName: "get_my_orders", input: {} },
      binding: { subject: "sub:i:u", projectId: "p", chatSessionId: "cs" },
      key: Buffer.alloc(32, 1),
      nowMs: NOW - 12_400,
    }) ?? "";
  const approved = (id: string): ModelMessage[] => [
    {
      role: "assistant",
      content: [
        {
          type: "tool-approval-request",
          approvalId: id,
          toolCallId: "call_1",
        },
      ],
    } as ModelMessage,
  ];
  const toolSpan = (fields: Partial<EvalTraceSpan> = {}): EvalTraceSpan => ({
    id: "backend-tool-call_1",
    name: "get_my_orders",
    category: "tool",
    toolCallId: "call_1",
    startMs: 0,
    endMs: 10,
    ...fields,
  });

  it("gives the approved call its wait, to the second", () => {
    expect(approvalIssuedAt(approvalId)).toBe(NOW - 13_000);
    const spans = [toolSpan()];
    annotateApprovedCalls(spans, 0, approved(approvalId), NOW);
    expect(spans[0]!.pause).toEqual({
      reason: "approval",
      resumed: true,
      waitMs: 13_000,
    });
  });

  it("has no wait for an id it cannot read", () => {
    const spans = [toolSpan()];
    annotateApprovedCalls(spans, 0, approved("plain-approval-id"), NOW);
    expect(spans[0]!.pause).toEqual({ reason: "approval", resumed: true });
  });

  it("keeps a later pause, and spans from before the approval", () => {
    const own = { reason: "sign_in", paused: true } as const;
    const spans = [toolSpan(), toolSpan({ pause: own })];
    annotateApprovedCalls(spans, 1, approved(approvalId), NOW);
    expect(spans[0]).not.toHaveProperty("pause");
    expect(spans[1]!.pause).toEqual(own);
  });
});

describe("approvalIssuedAt", () => {
  it.each([
    "",
    "mjap1",
    "mjap1..nonce.mac",
    "mjap1.ZZ.nonce.mac",
    "other.abc.nonce.mac",
    "mjap1.abc.nonce.mac.extra",
  ])("reads no time from %j", (id) => {
    expect(approvalIssuedAt(id)).toBeUndefined();
  });
});
