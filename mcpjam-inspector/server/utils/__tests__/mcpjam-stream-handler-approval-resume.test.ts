/**
 * A tool call that needs approval AND asks the user a question partway
 * (hosted MRTR). The person approves it, the call pauses on the question, the
 * person answers, and the browser re-drives the turn with `mrtrResume`. That
 * resume carries the approval in its history again; it must finish the call
 * rather than be refused as a second use of the approval, while the approval
 * stays single-use for everything else.
 */
import type { UIMessageChunk } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleMCPJamFreeChatModel } from "../mcpjam-stream-handler";
import type {
  MrtrChatResumeResolution,
  MrtrEngineResume,
} from "../mrtr-hosted-chat.js";
import {
  UNVERIFIED_APPROVAL_RESULT,
  USED_APPROVAL_RESULT,
} from "../tool-approval-token";

let lastExecution: Promise<void> | null = null;
let writtenChunks: any[] = [];
let approvalEmittedAt: number | undefined;
let onWriteChunk: ((chunk: UIMessageChunk) => void) | undefined;

const createSseResponse = (events: any[]) => {
  const payload = `${events
    .map((e) => `data: ${JSON.stringify(e)}\n\n`)
    .join("")}data: [DONE]\n\n`;
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(payload));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
};

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    createUIMessageStream: vi.fn(({ execute, onFinish }) => {
      const writer = {
        write: vi.fn((chunk: UIMessageChunk) => {
          onWriteChunk?.(chunk);
          if (chunk.type === "tool-approval-request") {
            approvalEmittedAt = Date.now();
          }
          writtenChunks.push(chunk);
        }),
      };
      lastExecution = Promise.resolve(execute({ writer })).then(async () => {
        await onFinish?.();
      });
      return { getReader: vi.fn() };
    }),
    createUIMessageStreamResponse: vi
      .fn()
      .mockReturnValue(
        new Response("{}", { headers: { "Content-Type": "text/event-stream" } }),
      ),
  };
});

vi.mock("../logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    systemEvent: vi.fn(),
  },
}));

const managerStub = () =>
  ({
    getAllToolsMetadata: vi.fn().mockReturnValue({}),
    hasServer: vi.fn().mockReturnValue(true),
    listServers: vi.fn().mockReturnValue(["srv"]),
    readResource: vi.fn(),
  }) as any;

const textStep = [
  { type: "text-start", id: "t1" },
  { type: "text-delta", id: "t1", delta: "all done" },
  { type: "text-end", id: "t1" },
  { type: "finish", finishReason: "stop" },
];
const callStep = [
  {
    type: "tool-input-available",
    toolCallId: "write-1",
    toolName: "write_thing",
    input: { id: 7 },
  },
  { type: "finish", finishReason: "tool-calls" },
];
const suspendSignal = () =>
  Object.assign(new Error("operation suspended"), { code: "MRTR_SUSPENDED" });

const resultFor = (toolCallId: string) => ({
  role: "tool",
  content: [
    {
      type: "tool-result",
      toolCallId,
      toolName: "write_thing",
      output: { type: "json", value: { written: true } },
    },
  ],
});

const outputsFor = (toolCallId: string) =>
  writtenChunks.filter(
    (chunk) =>
      (chunk?.type === "tool-output-available" ||
        chunk?.type === "tool-output-error") &&
      chunk.toolCallId === toolCallId,
  );

const repliedAllDone = (history: any[]) =>
  history
    .filter((message) => message?.role === "assistant")
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .some(
      (part: any) => part?.type === "text" && String(part.text).includes("all done"),
    );

describe("mcpjam-stream-handler — an approved call that asks the user a question", () => {
  const originalFetch = global.fetch;
  // The tool's own `execute`: approved, it starts and pauses on a question.
  const execute = vi.fn(async () => {
    throw suspendSignal();
  });
  const tools = {
    write_thing: { _serverId: "srv", needsApproval: true, execute },
  } as any;

  const turn = async (
    messages: any[],
    extra: { mrtrResume?: MrtrEngineResume; modelSteps?: any[] } = {},
  ) => {
    writtenChunks = [];
    approvalEmittedAt = undefined;
    lastExecution = null;
    global.fetch = vi
      .fn()
      .mockResolvedValue(createSseResponse(extra.modelSteps ?? textStep));
    const onConversationComplete = vi.fn();
    await handleMCPJamFreeChatModel({
      messages,
      modelId: "openai/gpt-5-mini",
      systemPrompt: "sys",
      tools,
      mcpClientManager: managerStub(),
      clientSuppliedHistory: true,
      onConversationComplete,
      ...(extra.mrtrResume ? { mrtrResume: extra.mrtrResume } : {}),
    } as any);
    await lastExecution;
    return {
      chunks: writtenChunks,
      history: onConversationComplete.mock.calls[0]?.[0] as any[] | undefined,
      spans: (onConversationComplete.mock.calls[0]?.[1]?.spans ?? []) as any[],
      startedAt: onConversationComplete.mock.calls[0]?.[1]?.startedAt,
      endedAt: onConversationComplete.mock.calls[0]?.[1]?.endedAt,
    };
  };

  /** Request 1: the model makes the call and the turn pauses for approval. */
  const askForApproval = async () => {
    const { chunks } = await turn([{ role: "user", content: "write it" }], {
      modelSteps: callStep,
    });
    const approvalId = chunks.find(
      (chunk) => chunk?.type === "tool-approval-request",
    )?.approvalId;
    expect(approvalId).toBeTruthy();
    return approvalId as string;
  };

  /** What the browser sends after the approval: the call, the pill, the answer. */
  const historyWithApproval = (approvalId: string, input: unknown = { id: 7 }) => [
    { role: "user", content: "write it" },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "write-1",
          toolName: "write_thing",
          input,
        },
        { type: "tool-approval-request", approvalId, toolCallId: "write-1" },
      ],
    },
    {
      role: "tool",
      content: [{ type: "tool-approval-response", approvalId, approved: true }],
    },
  ];

  const resumeWith = (resolution: MrtrChatResumeResolution) => {
    const resolve = vi.fn(async () => resolution);
    return {
      resolve,
      mrtrResume: { toolCallId: "write-1", resolve } as MrtrEngineResume,
    };
  };
  const complete = (): MrtrChatResumeResolution => ({
    kind: "complete",
    toolResultMessage: resultFor("write-1") as any,
  });

  beforeEach(() => {
    execute.mockClear();
  });
  afterEach(() => {
    onWriteChunk = undefined;
    global.fetch = originalFetch;
    vi.useRealTimers();
  });

  it("persists a paused MCP tool span at the approval request, without running it", async () => {
    const turnStartMs = 1_000;
    const approvalMs = 1_250;
    const turnEndMs = 1_600;
    vi.useFakeTimers({ toFake: ["Date"], now: turnStartMs });
    onWriteChunk = (chunk) => {
      if (chunk.type === "tool-input-available") vi.setSystemTime(approvalMs);
      if (chunk.type === "finish") vi.setSystemTime(turnEndMs);
    };
    const { chunks, spans, startedAt, endedAt } = await turn(
      [{ role: "user", content: "write it" }],
      { modelSteps: callStep },
    );
    expect(chunks).toContainEqual(
      expect.objectContaining({
        type: "tool-approval-request",
        toolCallId: "write-1",
      }),
    );
    expect(execute).not.toHaveBeenCalled();
    expect(spans.filter((span) => span.category === "tool")).toEqual([
      expect.objectContaining({
        toolCallId: "write-1",
        toolName: "write_thing",
        toolOrigin: "mcp",
        serverId: "srv",
        status: "ok",
        pause: { reason: "approval", paused: true },
      }),
    ]);
    const pending = spans.find((span) => span.toolCallId === "write-1");
    expect(startedAt).toBe(turnStartMs);
    expect(approvalEmittedAt).toBe(approvalMs);
    expect(endedAt).toBe(turnEndMs);
    expect(pending.startMs).toBe(pending.endMs);
    expect(pending.endMs + startedAt).toBe(approvalEmittedAt);
    expect(pending.errorType).toBeUndefined();
    expect(pending.traceparent).toBeUndefined();
  });

  it("runs to completion: approve, question, answer, resume", async () => {
    const approvalId = await askForApproval();
    expect(execute).not.toHaveBeenCalled();

    // Request 2: approved. The call starts and pauses on its question. That is
    // a pause, not a failure: no error, the turn finishes, and the call is
    // left unanswered for its resume.
    const approved = await turn(historyWithApproval(approvalId));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(approved.chunks.some((chunk) => chunk?.type === "error")).toBe(false);
    expect(approved.chunks.some((chunk) => chunk?.type === "finish")).toBe(true);
    expect(outputsFor("write-1")).toHaveLength(0);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(approved.history).toBeDefined();
    expect(JSON.stringify(approved.history)).not.toContain('"tool-result"');

    // Request 3: the user answered; the resume asks a second question.
    const second = resumeWith({ kind: "suspended", round: 2 });
    const again = await turn(historyWithApproval(approvalId), second);
    expect(second.resolve).toHaveBeenCalledTimes(1);
    expect(outputsFor("write-1")).toHaveLength(0);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(again.chunks)).not.toContain("Not run");

    // Request 4: answered again; the call finishes and the model replies. The
    // approval ran the call once; every resume only delivered an answer.
    const last = resumeWith(complete());
    const done = await turn(historyWithApproval(approvalId), last);
    expect(last.resolve).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(outputsFor("write-1")).toEqual([
      expect.objectContaining({ type: "tool-output-available" }),
    ]);
    expect(JSON.stringify(done.chunks)).not.toContain("Not run");
    expect(global.fetch).toHaveBeenCalled();
    expect(repliedAllDone(done.history ?? [])).toBe(true);
  });

  it("the approved call's span says it waited for approval; a call that then asks keeps that pause (KES-1101)", async () => {
    const approvalId = await askForApproval();
    const span = (spans: any[]) =>
      spans.find((s) => s.category === "tool" && s.toolCallId === "write-1");

    const paused = await turn(historyWithApproval(approvalId));
    expect(span(paused.spans)?.pause).toEqual({ reason: "question", paused: true });

    // A fresh approval (each one runs its call once), for a call that finishes.
    const second = await askForApproval();
    execute.mockImplementationOnce(async () => ({ content: [] }) as never);
    const ran = await turn(historyWithApproval(second));
    expect(span(ran.spans)?.pause).toEqual({
      reason: "approval",
      resumed: true,
      waitMs: expect.any(Number),
    });
  });

  it("finishes the call when the answer comes after the approval's lifetime", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const approvalId = await askForApproval();
    await turn(historyWithApproval(approvalId));
    expect(execute).toHaveBeenCalledTimes(1);

    // The approval is valid for 15 minutes; the user answers after 16.
    vi.setSystemTime(new Date("2026-01-01T00:16:00Z"));
    const { resolve, mrtrResume } = resumeWith(complete());
    const done = await turn(historyWithApproval(approvalId), { mrtrResume });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(done.chunks)).not.toContain("Not run");
    expect(repliedAllDone(done.history ?? [])).toBe(true);
  });

  it("still refuses the used approval on a request that is not a resume", async () => {
    const approvalId = await askForApproval();
    await turn(historyWithApproval(approvalId));
    expect(execute).toHaveBeenCalledTimes(1);

    // The same approval answer sent again, without a resume: a second run.
    await turn(historyWithApproval(approvalId));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(outputsFor("write-1")).toEqual([
      expect.objectContaining({
        type: "tool-output-error",
        errorText: USED_APPROVAL_RESULT,
      }),
    ]);
  });

  it("refuses a resume whose history changed the approved arguments", async () => {
    const approvalId = await askForApproval();
    await turn(historyWithApproval(approvalId));

    const { resolve, mrtrResume } = resumeWith(complete());
    const tampered = await turn(historyWithApproval(approvalId, { id: 8 }), {
      mrtrResume,
    });
    expect(resolve).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(tampered.history)).toContain(
      UNVERIFIED_APPROVAL_RESULT,
    );
    expect(repliedAllDone(tampered.history ?? [])).toBe(false);
  });

  it.each([
    ["inside the approvals' lifetime", "2026-01-01T00:05:00Z"],
    ["after the approvals' lifetime", "2026-01-01T00:16:00Z"],
  ])(
    "keeps a second paused approved call waiting for its own resume (%s)",
    async (_label, answeredAt) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      // One step, two calls that both need approval.
      const { chunks } = await turn([{ role: "user", content: "write both" }], {
        modelSteps: [
          ...callStep.slice(0, 1),
          { ...callStep[0], toolCallId: "write-2", input: { id: 8 } },
          callStep[1],
        ],
      });
      const approvalIds = Object.fromEntries(
        chunks
          .filter((chunk) => chunk?.type === "tool-approval-request")
          .map((chunk) => [chunk.toolCallId, chunk.approvalId]),
      );
      expect(Object.keys(approvalIds).sort()).toEqual(["write-1", "write-2"]);
      const history = [
        { role: "user", content: "write both" },
        {
          role: "assistant",
          content: ["write-1", "write-2"].flatMap((toolCallId, index) => [
            {
              type: "tool-call",
              toolCallId,
              toolName: "write_thing",
              input: { id: 7 + index },
            },
            {
              type: "tool-approval-request",
              approvalId: approvalIds[toolCallId],
              toolCallId,
            },
          ]),
        },
        {
          role: "tool",
          content: ["write-1", "write-2"].map((toolCallId) => ({
            type: "tool-approval-response",
            approvalId: approvalIds[toolCallId],
            approved: true,
          })),
        },
      ];

      // Request 2: both approved; both start and both pause on a question.
      const approved = await turn(history);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(approved.chunks.some((chunk) => chunk?.type === "error")).toBe(
        false,
      );
      expect(JSON.stringify(approved.history)).not.toContain('"tool-result"');

      // Request 3: the first question is answered. Its call finishes; the
      // other is still waiting for its answer, so it is neither run nor
      // refused, and the model waits for it.
      vi.setSystemTime(new Date(answeredAt));
      const first = resumeWith(complete());
      const partial = await turn(history, first);
      expect(first.resolve).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(outputsFor("write-1")).toHaveLength(1);
      expect(outputsFor("write-2")).toHaveLength(0);
      expect(JSON.stringify(partial.chunks)).not.toContain("Not run");
      expect(global.fetch).not.toHaveBeenCalled();

      // Request 4: the second question is answered; the turn completes.
      const answered = [...history, resultFor("write-1")];
      const resolve = vi.fn(async () => ({
        kind: "complete" as const,
        toolResultMessage: resultFor("write-2") as any,
      }));
      const done = await turn(answered, {
        mrtrResume: { toolCallId: "write-2", resolve } as MrtrEngineResume,
      });
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(outputsFor("write-2")).toEqual([
        expect.objectContaining({ type: "tool-output-available" }),
      ]);
      expect(JSON.stringify(done.chunks)).not.toContain("Not run");
      expect(repliedAllDone(done.history ?? [])).toBe(true);
    },
  );
});
