import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  runBridge,
  type BridgeEvent,
  type BridgeTurn,
  type RunBridgeOptions,
} from "@ai-sdk/harness/bridge";
import type { SessionConfig, SessionEvent } from "@github/copilot-sdk";
import { beforeAll, expect, it, vi } from "vitest";

const { openSession } = vi.hoisted(() => ({
  openSession: vi.fn<(config: SessionConfig) => Promise<unknown>>(),
}));

vi.mock("@ai-sdk/harness/bridge", () => ({ runBridge: vi.fn() }));
vi.mock("@github/copilot-sdk", () => ({
  CopilotClient: vi.fn(
    class {
      start = vi.fn();
      createSession = openSession;
      resumeSession = (_id: string, config: SessionConfig) =>
        openSession(config);
    },
  ),
  RuntimeConnection: { forStdio: vi.fn() },
}));

const model = "gpt-5-nano";
let start: RunBridgeOptions<{ type: "start" }>["onStart"];
const eventFields = {
  id: "event",
  parentId: null,
  timestamp: "2026-12-08T00:00:00Z",
};

beforeAll(async () => {
  const workdir = await mkdtemp(join(tmpdir(), "copilot-bridge-usage-"));
  const loader = createRequire(import.meta.url).resolve(
    "@github/copilot/npm-loader.js",
  );
  const vendor = resolve(dirname(loader), "../../..");
  const argv = process.argv;
  try {
    process.argv = [
      ...argv.slice(0, 2),
      "--workdir",
      workdir,
      "--session-data-dir",
      workdir,
      "--bridge-state-dir",
      workdir,
      "--vendor-dir",
      vendor,
    ];
    vi.stubEnv("OPENAI_BASE_URL", "http://localhost");
    vi.stubEnv("COPILOT_MODEL_PROXY_PLACEHOLDER", "test");
    await import("../copilot-cli/bridge/index.js");
    start = vi.mocked(runBridge).mock.calls[0][0].onStart;
  } finally {
    process.argv = argv;
    vi.unstubAllEnvs();
    await rm(workdir, { recursive: true, force: true });
  }
});

async function replay(
  events: SessionEvent[],
  approve?: () => Promise<{ approved: boolean }>,
) {
  const parts: BridgeEvent[] = [];
  let listener: ((event: SessionEvent) => void) | undefined;
  const session = {
    sessionId: "copilot-test",
    on: (onEvent: (event: SessionEvent) => void) => {
      listener = onEvent;
      return vi.fn();
    },
    send: async () => {
      for (const event of events) {
        listener?.(event);
        if (approve && event.type === "tool.execution_start") {
          await openSession.mock.lastCall?.[0].onPermissionRequest?.(
            {
              kind: "mcp",
              serverName: "fixture",
              toolName: "echo",
              toolCallId: event.data.toolCallId,
              toolTitle: "echo",
              args: {},
              readOnly: false,
            },
            { sessionId: session.sessionId },
          );
        }
      }
    },
    disconnect: vi.fn(),
  };
  openSession.mockResolvedValueOnce(session);
  const request = {
    type: "start" as const,
    model,
    prompt: "Call echo, then answer.",
    permissionMode: approve ? "default" : "allow-all",
    nativeMcpServers: {
      fixture: { type: "http", url: "https://fixture.example/mcp" },
    },
  };
  const turn: BridgeTurn = {
    emit: (part) => parts.push(part),
    abortSignal: new AbortController().signal,
    firstTurn: true,
    experimental_userMessages: {
      pendingCount: 0,
      close: vi.fn(),
      async *[Symbol.asyncIterator]() {
        return;
      },
    },
    requestToolResult: vi.fn(),
    requestToolApproval: approve ?? vi.fn(),
    bridgeLog: vi.fn(),
    emitWarning: vi.fn(),
    emitError: vi.fn(),
  };
  await start(request, turn);
  return parts;
}

const usage = (input: number | undefined, output: number | undefined) => ({
  inputTokens: { total: input },
  outputTokens: { total: output },
});

function toolThenAnswer(): SessionEvent[] {
  return [
    { ...eventFields, type: "assistant.turn_start", data: { turnId: "0" } },
    {
      ...eventFields,
      type: "assistant.usage",
      data: {
        model,
        inputTokens: 120,
        outputTokens: 9,
        finishReason: "tool_calls",
      },
    },
    {
      ...eventFields,
      type: "assistant.message",
      data: { messageId: "tool", content: "", turnId: "0" },
    },
    {
      ...eventFields,
      type: "tool.execution_start",
      data: {
        toolCallId: "call",
        toolName: "fixture-echo",
        mcpServerName: "fixture",
        mcpToolName: "echo",
      },
    },
    {
      ...eventFields,
      type: "tool.execution_complete",
      data: {
        toolCallId: "call",
        success: true,
        result: { content: "echoed" },
      },
    },
    { ...eventFields, type: "assistant.turn_end", data: { turnId: "0" } },
    { ...eventFields, type: "assistant.turn_start", data: { turnId: "1" } },
    {
      ...eventFields,
      type: "assistant.message_delta",
      ephemeral: true,
      data: { messageId: "answer", deltaContent: "Echo verified." },
    },
    {
      ...eventFields,
      type: "assistant.usage",
      data: { model, inputTokens: 145, outputTokens: 5, finishReason: "stop" },
    },
    {
      ...eventFields,
      type: "assistant.message",
      data: { messageId: "answer", content: "Echo verified.", turnId: "1" },
    },
    { ...eventFields, type: "assistant.turn_end", data: { turnId: "1" } },
    { ...eventFields, type: "session.idle", ephemeral: true, data: {} },
  ];
}

it("emits the tool and answer steps with their own tokens, and sums the run", async () => {
  const parts = await replay(toolThenAnswer());
  expect(parts.map(({ type }) => type)).toEqual([
    "bridge-thread",
    "stream-start",
    "tool-call",
    "tool-result",
    "finish-step",
    "text-start",
    "text-delta",
    "text-end",
    "finish-step",
    "finish",
  ]);
  expect(parts.filter(({ type }) => type === "finish-step")).toEqual([
    expect.objectContaining({
      usage: usage(120, 9),
      finishReason: expect.objectContaining({ unified: "tool-calls" }),
    }),
    expect.objectContaining({
      usage: usage(145, 5),
      finishReason: expect.objectContaining({ unified: "stop" }),
    }),
  ]);
  expect(parts.at(-1)).toMatchObject({
    type: "finish",
    totalUsage: usage(265, 14),
  });
});

it("attributes usage before pausing for approval without counting it again after the tool", async () => {
  const approve = vi.fn(async () => ({ approved: true }));
  const parts = await replay(toolThenAnswer(), approve);
  expect(approve).toHaveBeenCalledOnce();
  expect(parts.filter(({ type }) => type === "finish-step")).toEqual([
    {
      type: "finish-step",
      finishReason: { unified: "tool-calls", raw: "awaiting-approval" },
      usage: usage(120, 9),
    },
    expect.objectContaining({ usage: usage(undefined, undefined) }),
    expect.objectContaining({ usage: usage(145, 5) }),
  ]);
  expect(parts.at(-1)).toMatchObject({
    type: "finish",
    totalUsage: usage(265, 14),
  });
});

it("closes a non-streamed answer at idle if no assistant turn end arrived", async () => {
  const parts = await replay([
    {
      ...eventFields,
      type: "assistant.usage",
      data: { model, inputTokens: 0 },
    },
    {
      ...eventFields,
      type: "assistant.message",
      data: { messageId: "answer", content: "Done." },
    },
    { ...eventFields, type: "session.idle", ephemeral: true, data: {} },
  ]);
  expect(parts.slice(2)).toEqual([
    { type: "text-start", id: "answer" },
    { type: "text-delta", id: "answer", delta: "Done." },
    { type: "text-end", id: "answer" },
    {
      type: "finish-step",
      finishReason: { unified: "stop", raw: "idle" },
      usage: usage(0, undefined),
    },
    {
      type: "finish",
      finishReason: { unified: "stop", raw: "idle" },
      totalUsage: usage(0, undefined),
    },
  ]);
});
