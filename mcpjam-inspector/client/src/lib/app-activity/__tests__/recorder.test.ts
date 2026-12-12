import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import type {
  RecordAppActivityArgs,
  RecordAppActivityResult,
} from "@/shared/app-activity";
import type { AppTrafficFrame } from "../frame-reader";
import {
  APP_ACTIVITY_FLUSH_INTERVAL_MS,
  MAX_APP_ACTIVITY_RETRIES,
  createAppActivityRecorder,
  type AppActivityChat,
} from "../recorder";

const answer = (
  over: Partial<RecordAppActivityResult> = {},
): RecordAppActivityResult => ({
  serverNow: 5_000,
  stored: 1,
  duplicates: 0,
  dropped: 0,
  capped: [],
  stopSession: false,
  ...over,
});

function setup(retryDelayMs = 100) {
  let clock = 1_000;
  let ids = 0;
  const recorder = createAppActivityRecorder({
    resolveServer: (key) => (key === "excalidraw" ? "srv_1" : undefined),
    now: () => clock,
    newEventId: () => `e${++ids}`,
    retryDelayMs: () => retryDelayMs,
  });
  const writes: RecordAppActivityArgs[] = [];
  const write = vi.fn(async (args: RecordAppActivityArgs) => {
    writes.push(args);
    return answer();
  });
  const chat = (over: Partial<AppActivityChat> = {}): AppActivityChat => ({
    chatSessionId: "chat-1",
    write,
    toolNames: new Map([["call-1", "create_view"]]),
    restoredToolCallIds: new Set(),
    ready: true,
    ...over,
  });
  const frame = (over: Partial<AppTrafficFrame>): AppTrafficFrame => ({
    widgetId: "call-1",
    serverId: "excalidraw",
    direction: "ui-to-host",
    method: "unknown",
    message: {},
    ...over,
  });
  let rpcId = 0;
  const toolCall = (widgetId = "call-1") => {
    rpcId += 1;
    recorder.observe(
      frame({
        widgetId,
        method: "tools/call",
        message: { id: rpcId, method: "tools/call", params: { name: "save" } },
      }),
    );
    recorder.observe(
      frame({
        widgetId,
        direction: "host-to-ui",
        method: "result",
        message: { id: rpcId, result: {} },
      }),
    );
  };
  const load = (widgetId = "call-1") => {
    for (const [direction, method, message] of [
      ["host-to-ui", "debug/widget-content-requested", {}],
      ["host-to-ui", "debug/widget-content-ready", { cached: false }],
      ["ui-to-host", "debug/app-initialized", {}],
    ] as const) {
      recorder.observe(frame({ widgetId, direction, method, message }));
    }
  };
  return {
    recorder,
    write,
    writes,
    chat,
    toolCall,
    load,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createAppActivityRecorder", () => {
  it("writes an App's load and tool calls under its chat after the interval", async () => {
    const { recorder, writes, chat, load, toolCall } = setup();
    recorder.register(() => chat());
    load();
    toolCall();
    expect(writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      chatSessionId: "chat-1",
      sentAt: 1_000,
      apps: [
        {
          toolCallId: "call-1",
          serverId: "srv_1",
          events: [
            { kind: "render", toolName: "create_view", status: "rendered" },
            { kind: "tool_call", toolName: "save", ok: true },
          ],
        },
      ],
    });
  });

  it("records nothing for a page with no chat that saves activity", async () => {
    const { writes, load } = setup();
    load();
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(writes).toEqual([]);
  });

  it("records no load for a restored tool call, but records its later tool calls", async () => {
    const { recorder, writes, chat, load, toolCall } = setup();
    recorder.register(() => chat({ restoredToolCallIds: new Set(["call-1"]) }));
    load();
    toolCall();
    await recorder.flush();
    expect(writes[0]?.apps[0]?.events.map((e) => e.kind)).toEqual([
      "tool_call",
    ]);
  });

  it("sends one load per App per page", async () => {
    const { recorder, writes, chat, load } = setup();
    recorder.register(() => chat());
    load();
    load();
    await recorder.flush();
    expect(writes[0]?.apps[0]?.events).toHaveLength(1);
  });

  it("splits a large batch into writes of 50 events", async () => {
    const { recorder, writes, chat, toolCall } = setup();
    recorder.register(() => chat());
    for (let i = 0; i < 75; i += 1) toolCall();
    await recorder.flush();
    expect(
      writes.map((w) => w.apps.reduce((n, app) => n + app.events.length, 0)),
    ).toEqual([50, 25]);
  });

  it("sends the send time first, then the offset from the previous answer", async () => {
    const { recorder, writes, chat, toolCall, advance } = setup();
    recorder.register(() => chat());
    toolCall();
    await recorder.flush();
    advance(1_000);
    toolCall();
    await recorder.flush();
    expect(writes[0]).toHaveProperty("sentAt", 1_000);
    expect(writes[0]).not.toHaveProperty("clockOffsetMs");
    // The first answer said 5,000 when the browser read 1,000.
    expect(writes[1]).toHaveProperty("clockOffsetMs", 4_000);
    expect(writes[1]).not.toHaveProperty("sentAt");
  });

  it("waits while the chat's turn streams, then writes on the next interval", async () => {
    const { recorder, writes, chat, toolCall } = setup();
    let ready = false;
    recorder.register(() => chat({ ready }));
    toolCall();
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS * 2);
    expect(writes).toEqual([]);
    ready = true;
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(writes).toHaveLength(1);
  });

  it("a chat that leaves the page still writes what it left buffered, once", async () => {
    const { recorder, writes, chat, toolCall } = setup();
    const remove = recorder.register(() => chat({ ready: false }));
    toolCall();
    remove();
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      chatSessionId: "chat-1",
      apps: [{ toolCallId: "call-1", events: [{ kind: "tool_call" }] }],
    });
    // Gone from the page: nothing new is captured for it.
    toolCall();
    await recorder.flush();
    expect(writes).toHaveLength(1);
  });

  it("a view that moves to another chat writes the first chat's activity under that chat", async () => {
    const { recorder, write, writes, chat, toolCall } = setup();
    const nextWrite = vi.fn(async () => answer());
    let showing: AppActivityChat = chat();
    recorder.register(() => showing);
    toolCall("call-1");
    showing = chat({
      chatSessionId: "chat-2",
      write: nextWrite,
      toolNames: new Map([["call-2", "create_view"]]),
    });
    toolCall("call-2");
    await recorder.flush();
    expect(write).toHaveBeenCalledTimes(1);
    expect(writes[0]).toMatchObject({
      chatSessionId: "chat-1",
      apps: [{ toolCallId: "call-1" }],
    });
    expect(nextWrite).toHaveBeenCalledTimes(1);
    expect(nextWrite.mock.calls[0]?.[0]).toMatchObject({
      chatSessionId: "chat-2",
      apps: [{ toolCallId: "call-2" }],
    });
  });

  it("a frame that arrives after its chat left adds nothing to what it writes", async () => {
    const { recorder, writes, chat, toolCall } = setup();
    let showing: AppActivityChat = chat();
    recorder.register(() => showing);
    toolCall("call-1");
    showing = chat({
      chatSessionId: "chat-2",
      write: vi.fn(async () => answer()),
      toolNames: new Map([["call-2", "create_view"]]),
    });
    // A late frame from the first chat's App, before anything is flushed.
    toolCall("call-1");
    await recorder.flush();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ chatSessionId: "chat-1" });
    expect(writes[0]?.apps[0]?.events).toHaveLength(1);
  });

  it("checks the chat before each write, and holds the rest while a new turn streams", async () => {
    const { recorder, write, writes, chat, toolCall } = setup();
    let ready = true;
    let release = () => {};
    write.mockImplementationOnce(
      (args) =>
        new Promise((resolve) => {
          writes.push(args);
          release = () => resolve(answer());
        }),
    );
    recorder.register(() => chat({ ready }));
    for (let i = 0; i < 75; i += 1) toolCall();
    const pass = recorder.flush();
    ready = false;
    release();
    await pass;
    expect(writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS * 2);
    expect(writes).toHaveLength(1);
    ready = true;
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(
      writes.map((w) => w.apps.reduce((n, app) => n + app.events.length, 0)),
    ).toEqual([50, 25]);
  });

  it("an event that comes in during a slow write is written on a later pass", async () => {
    const { recorder, write, chat, toolCall } = setup();
    let release = () => {};
    const slow = vi.fn(
      () =>
        new Promise<RecordAppActivityResult>((resolve) => {
          release = () => resolve(answer());
        }),
    );
    recorder.register(() => chat());
    recorder.register(() =>
      chat({
        chatSessionId: "chat-2",
        write: slow,
        toolNames: new Map([["call-2", "create_view"]]),
      }),
    );
    toolCall("call-1");
    toolCall("call-2");
    const pass = recorder.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledTimes(1);
    // chat-1 is done for this pass; its next event's timer fires while
    // chat-2's write is still pending.
    toolCall("call-1");
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    release();
    await pass;
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("a pass that ends leaves a retry's longer delay as it is", async () => {
    const { recorder, write, chat, toolCall } = setup(
      APP_ACTIVITY_FLUSH_INTERVAL_MS * 3,
    );
    write.mockResolvedValueOnce(null);
    recorder.register(() => chat());
    toolCall();
    await recorder.flush();
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS * 2);
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("a polling App still flushes on the interval", async () => {
    const { recorder, writes, chat, toolCall } = setup();
    recorder.register(() => chat());
    for (let tick = 0; tick < 30; tick += 1) {
      toolCall();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(writes.length).toBeGreaterThanOrEqual(2);
  });

  it("stops sending for an App the backend says is full, and for a full chat", async () => {
    const { recorder, write, writes, chat, toolCall } = setup();
    recorder.register(() =>
      chat({
        toolNames: new Map([
          ["call-1", "create_view"],
          ["call-2", "create_view"],
        ]),
      }),
    );
    write.mockImplementationOnce(async (args) => {
      writes.push(args);
      return answer({ capped: ["call-1"] });
    });
    toolCall("call-1");
    await recorder.flush();
    toolCall("call-1");
    toolCall("call-2");
    await recorder.flush();
    expect(writes[1]?.apps.map((app) => app.toolCallId)).toEqual(["call-2"]);

    write.mockImplementationOnce(async (args) => {
      writes.push(args);
      return answer({ stopSession: true });
    });
    toolCall("call-2");
    await recorder.flush();
    toolCall("call-2");
    await recorder.flush();
    expect(writes).toHaveLength(3);
  });

  it("retries a chat whose session row is not saved yet, then gives up", async () => {
    const { recorder, write, chat, toolCall } = setup();
    write.mockResolvedValue(null);
    recorder.register(() => chat());
    toolCall();
    await recorder.flush();
    for (
      let attempt = 0;
      attempt < MAX_APP_ACTIVITY_RETRIES + 2;
      attempt += 1
    ) {
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(write).toHaveBeenCalledTimes(MAX_APP_ACTIVITY_RETRIES + 1);
    // The next event starts over.
    write.mockResolvedValue(answer());
    toolCall();
    await recorder.flush();
    expect(write.mock.lastCall?.[0].apps[0]?.events).toHaveLength(1);
  });

  it("retries a write that fails without a refusal, and keeps the chat", async () => {
    const { recorder, write, writes, chat, toolCall } = setup();
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    write.mockRejectedValueOnce(new Error("Server Error"));
    recorder.register(() => chat());
    toolCall();
    await recorder.flush();
    expect(debug).toHaveBeenCalledWith(
      "[app-activity] write failed",
      expect.any(Error),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(write).toHaveBeenCalledTimes(2);
    expect(writes[0]?.apps[0]?.events).toHaveLength(1);
    toolCall();
    await recorder.flush();
    expect(write).toHaveBeenCalledTimes(3);
  });

  it("stops a chat whose writes still fail after the last retry", async () => {
    const { recorder, write, chat, toolCall } = setup();
    vi.spyOn(console, "debug").mockImplementation(() => {});
    write.mockRejectedValue(new Error("Could not find public function"));
    recorder.register(() => chat());
    toolCall();
    await recorder.flush();
    for (
      let attempt = 0;
      attempt < MAX_APP_ACTIVITY_RETRIES + 2;
      attempt += 1
    ) {
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(write).toHaveBeenCalledTimes(MAX_APP_ACTIVITY_RETRIES + 1);
    toolCall();
    await recorder.flush();
    await vi.advanceTimersByTimeAsync(APP_ACTIVITY_FLUSH_INTERVAL_MS);
    expect(write).toHaveBeenCalledTimes(MAX_APP_ACTIVITY_RETRIES + 1);
  });

  it("a refused write stops that chat only", async () => {
    const { recorder, chat, toolCall } = setup();
    const refused = vi.fn(async () => {
      throw new ConvexError({
        code: "FORBIDDEN",
        message: "Only the owner of this chat can save its App activity.",
      });
    });
    const other = vi.fn(async () => answer());
    recorder.register(() => chat({ write: refused }));
    recorder.register(() =>
      chat({
        chatSessionId: "chat-2",
        write: other,
        toolNames: new Map([["call-2", "create_view"]]),
      }),
    );
    toolCall("call-1");
    toolCall("call-2");
    await recorder.flush();
    toolCall("call-1");
    toolCall("call-2");
    await recorder.flush();
    expect(refused).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(2);
  });
});
