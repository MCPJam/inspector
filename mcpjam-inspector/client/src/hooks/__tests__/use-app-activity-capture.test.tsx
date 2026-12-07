import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { UIMessage } from "@ai-sdk/react";

const mocks = vi.hoisted(() => ({ mutation: vi.fn() }));

vi.mock("convex/react", () => ({
  useConvex: () => ({ mutation: mocks.mutation }),
}));
vi.mock("@/lib/apis/web/context", () => ({
  tryResolveProjectServer: (key: string) =>
    key === "excalidraw" ? { projectId: "prj_1", serverId: "srv_1" } : null,
}));

import {
  useAppActivityCapture,
  useAppActivityObservations,
} from "../use-app-activity-capture";
import { APP_ACTIVITY_FLUSH_INTERVAL_MS } from "@/lib/app-activity/recorder";

const MESSAGES = [
  {
    id: "m1",
    role: "assistant",
    parts: [
      {
        type: "dynamic-tool",
        toolName: "create_view",
        toolCallId: "call-1",
        state: "output-available",
        input: {},
        output: {},
      },
    ],
  },
] as unknown as UIMessage[];

const frame = (id: number, over: Record<string, unknown> = {}) => ({
  widgetId: "call-1",
  serverId: "excalidraw",
  direction: "ui-to-host" as const,
  protocol: "mcp-apps" as const,
  method: "tools/call",
  message: {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "save" },
  },
  ...over,
});
const reply = (id: number) =>
  frame(id, {
    direction: "host-to-ui",
    method: "result",
    message: { jsonrpc: "2.0", id, result: {} },
  });

beforeEach(() => {
  vi.useFakeTimers();
  mocks.mutation.mockReset().mockResolvedValue({
    serverNow: Date.now(),
    stored: 1,
    duplicates: 0,
    dropped: 0,
    capped: [],
    stopSession: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useAppActivityObservations", () => {
  it("logs every frame, and a frame that cannot be read leaves the log alone", () => {
    const addLog = vi.fn();
    const { result } = renderHook(() => useAppActivityObservations(addLog));
    const unreadable = {
      ...frame(1),
      get message(): unknown {
        throw new Error("detached");
      },
    };
    expect(() => result.current(frame(1))).not.toThrow();
    expect(() => result.current(unreadable)).not.toThrow();
    expect(addLog).toHaveBeenCalledTimes(2);
  });
});

describe("useAppActivityCapture", () => {
  it("writes an App's tool call under its chat, through the record mutation", async () => {
    const sink = renderHook(() => useAppActivityObservations(vi.fn()));
    const chat = renderHook(() =>
      useAppActivityCapture({
        enabled: true,
        ready: true,
        chatSessionId: "chat-hook",
        messages: MESSAGES,
      }),
    );
    sink.result.current(frame(10));
    sink.result.current(reply(10));
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(mocks.mutation).toHaveBeenCalledTimes(1);
    const [reference, args] = mocks.mutation.mock.calls[0]!;
    expect(reference).toBeTruthy();
    expect(args).toMatchObject({
      chatSessionId: "chat-hook",
      apps: [
        {
          toolCallId: "call-1",
          serverId: "srv_1",
          events: [{ kind: "tool_call", toolName: "save", ok: true }],
        },
      ],
    });
    chat.unmount();
  });

  it("writes what a chat captured after its view unmounts", async () => {
    const sink = renderHook(() => useAppActivityObservations(vi.fn()));
    const chat = renderHook(() =>
      useAppActivityCapture({
        enabled: true,
        ready: true,
        chatSessionId: "chat-closed",
        messages: MESSAGES,
      }),
    );
    sink.result.current(frame(30));
    sink.result.current(reply(30));
    chat.unmount();
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(mocks.mutation).toHaveBeenCalledTimes(1);
    expect(mocks.mutation.mock.calls[0]![1]).toMatchObject({
      chatSessionId: "chat-closed",
      apps: [{ toolCallId: "call-1" }],
    });
  });

  it("writes a chat's activity under it after the view moves to another chat", async () => {
    const sink = renderHook(() => useAppActivityObservations(vi.fn()));
    const chat = renderHook(
      ({ chatSessionId, messages }) =>
        useAppActivityCapture({
          enabled: true,
          ready: true,
          chatSessionId,
          messages,
        }),
      {
        initialProps: { chatSessionId: "chat-before", messages: MESSAGES },
      },
    );
    sink.result.current(frame(40));
    sink.result.current(reply(40));
    chat.rerender({ chatSessionId: "chat-after", messages: [] });
    // A late frame from the first chat's App is not captured.
    sink.result.current(frame(41));
    sink.result.current(reply(41));
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(mocks.mutation).toHaveBeenCalledTimes(1);
    expect(mocks.mutation.mock.calls[0]![1]).toMatchObject({
      chatSessionId: "chat-before",
      apps: [{ toolCallId: "call-1" }],
    });
    expect(mocks.mutation.mock.calls[0]![1].apps[0].events).toHaveLength(1);
    chat.unmount();
  });

  it("saves nothing when the chat is not one that saves activity", async () => {
    const sink = renderHook(() => useAppActivityObservations(vi.fn()));
    const chat = renderHook(() =>
      useAppActivityCapture({
        enabled: false,
        ready: true,
        chatSessionId: "scenario-chat",
        messages: MESSAGES,
      }),
    );
    sink.result.current(frame(20));
    sink.result.current(reply(20));
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(mocks.mutation).not.toHaveBeenCalled();
    chat.unmount();
  });
});
