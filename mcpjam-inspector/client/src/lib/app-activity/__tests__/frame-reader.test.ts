import { describe, expect, it } from "vitest";
import { createAppFrameReader, type AppTrafficFrame } from "../frame-reader";

function setup() {
  let clock = 1_000;
  let ids = 0;
  const reader = createAppFrameReader({
    now: () => clock,
    newEventId: () => `e${++ids}`,
  });
  return {
    read: (frame: Partial<AppTrafficFrame>) =>
      reader.read({
        widgetId: "call-1",
        serverId: "excalidraw",
        direction: "ui-to-host",
        method: "unknown",
        message: {},
        ...frame,
      }),
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const step = (method: string, message: unknown = {}) => ({
  direction: "host-to-ui" as const,
  method,
  message,
});
const viewRequest = (id: number, method: string, params: unknown) => ({
  direction: "ui-to-host" as const,
  method,
  message: { jsonrpc: "2.0", id, method, params },
});
const hostAnswer = (id: number, answer: Record<string, unknown>) => ({
  direction: "host-to-ui" as const,
  method: "result" in answer ? "result" : "error",
  message: { jsonrpc: "2.0", id, ...answer },
});

describe("createAppFrameReader", () => {
  it("reads a load from content requested, ready and app initialized", () => {
    const { read, advance } = setup();
    expect(
      read(
        step("debug/widget-content-requested", {
          resourceUri: "ui://excalidraw/app.html",
        }),
      ),
    ).toBeUndefined();
    advance(40);
    expect(
      read(step("debug/widget-content-ready", { cached: false })),
    ).toBeUndefined();
    advance(260);
    expect(
      read({ direction: "ui-to-host", method: "debug/app-initialized" }),
    ).toEqual({
      toolCallId: "call-1",
      serverKey: "excalidraw",
      event: {
        kind: "render",
        eventId: "e1",
        ts: 1_000,
        status: "rendered",
        resourceUri: "ui://excalidraw/app.html",
        resourceReadMs: 40,
        elapsedMs: 300,
        bridgeInitialized: true,
      },
    });
    // A second initialize of the same load is not a second load.
    expect(
      read({ direction: "ui-to-host", method: "debug/app-initialized" }),
    ).toBeUndefined();
  });

  it("ignores a load that replays saved HTML", () => {
    const { read } = setup();
    read(step("debug/widget-content-requested"));
    read(step("debug/widget-content-ready", { cached: true }));
    expect(
      read({ direction: "ui-to-host", method: "debug/app-initialized" }),
    ).toBeUndefined();
  });

  it("reads a failed read and a failed mount", () => {
    const { read } = setup();
    read(step("debug/widget-content-requested"));
    expect(
      read(step("debug/widget-content-invalid-mimetype", { error: "bad" }))
        ?.event,
    ).toMatchObject({ kind: "render", status: "resource_read_failed" });
    read(step("debug/widget-content-requested"));
    expect(read(step("debug/widget-content-error"))?.event).toMatchObject({
      status: "resource_read_failed",
    });
    read(step("debug/widget-content-requested"));
    read(step("debug/widget-content-ready", { cached: false }));
    expect(read(step("debug/bridge-connect-error"))?.event).toMatchObject({
      status: "mount_failed",
      resourceReadMs: 0,
    });
  });

  it("pairs a view's tools/call with the host's answer", () => {
    const { read, advance } = setup();
    expect(
      read(
        viewRequest(7, "tools/call", {
          name: "save_checkpoint",
          arguments: { id: "a" },
        }),
      ),
    ).toBeUndefined();
    advance(25);
    expect(
      read(
        hostAnswer(7, { result: { content: [{ type: "text", text: "ok" }] } }),
      ),
    ).toEqual({
      toolCallId: "call-1",
      serverKey: "excalidraw",
      event: {
        kind: "tool_call",
        eventId: "e1",
        ts: 1_000,
        toolName: "save_checkpoint",
        ok: true,
        elapsedMs: 25,
        argumentsJson: '{"id":"a"}',
        resultJson: '{"content":[{"type":"text","text":"ok"}]}',
      },
    });
  });

  it("marks an isError result and an error answer as failed", () => {
    const { read } = setup();
    read(viewRequest(1, "tools/call", { name: "a" }));
    expect(
      read(hostAnswer(1, { result: { isError: true } }))?.event,
    ).toMatchObject({ ok: false, toolError: true, argumentsJson: "{}" });
    read(viewRequest(2, "tools/call", { name: "b" }));
    expect(
      read(hostAnswer(2, { error: { code: -32000, message: "boom" } }))?.event,
    ).toMatchObject({ ok: false, errorText: "boom" });
    expect(
      read(hostAnswer(2, { error: { code: -32000, message: "boom" } })),
    ).toBeUndefined();
  });

  it("ignores the host calling the view's own tools, and the view's answer", () => {
    const { read } = setup();
    expect(
      read({
        direction: "host-to-ui",
        method: "tools/call",
        message: { id: 3, method: "tools/call", params: { name: "app_tool" } },
      }),
    ).toBeUndefined();
    expect(
      read({
        direction: "ui-to-host",
        method: "tools/call",
        message: { id: 3, result: {} },
      }),
    ).toBeUndefined();
  });

  it("keeps answers apart by App", () => {
    const { read } = setup();
    read({
      ...viewRequest(1, "tools/call", { name: "a" }),
      widgetId: "call-2",
    });
    expect(read(hostAnswer(1, { result: {} }))).toBeUndefined();
    expect(
      read({ ...hostAnswer(1, { result: {} }), widgetId: "call-2" })
        ?.toolCallId,
    ).toBe("call-2");
  });

  it("reads a ui/message, joining its text blocks", () => {
    const { read } = setup();
    expect(
      read(
        viewRequest(4, "ui/message", {
          role: "user",
          content: [
            { type: "text", text: "Explain" },
            { type: "image", data: "…" },
            { type: "text", text: "this" },
          ],
        }),
      )?.event,
    ).toEqual({
      kind: "message",
      eventId: "e1",
      ts: 1_000,
      text: "Explain\nthis",
    });
  });

  it("clips text at 4,095 units and marks it", () => {
    const { read } = setup();
    read(
      viewRequest(1, "tools/call", {
        name: "a",
        arguments: { q: "x".repeat(5_000) },
      }),
    );
    const event = read(hostAnswer(1, { result: {} }))?.event;
    expect(event).toMatchObject({ truncated: true });
    expect(
      event && "argumentsJson" in event && event.argumentsJson,
    ).toHaveLength(4_095);
    const message = read(
      viewRequest(2, "ui/message", {
        content: [{ type: "text", text: "y".repeat(5_000) }],
      }),
    )?.event;
    expect(message).toMatchObject({ truncated: true });
  });

  it("reads nothing from other methods or from OpenAI Apps frames", () => {
    const { read } = setup();
    expect(
      read(viewRequest(1, "ui/open-link", { url: "https://a" })),
    ).toBeUndefined();
    expect(
      read({
        ...viewRequest(2, "ui/message", { content: [] }),
        protocol: "openai-apps",
      }),
    ).toBeUndefined();
    expect(
      read({ ...viewRequest(3, "tools/call", { name: "a" }), widgetId: "" }),
    ).toBeUndefined();
  });
});
