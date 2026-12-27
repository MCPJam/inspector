import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, vi } from "vitest";
import { rebuildStrictPostHogEvent } from "@/shared/strict-posthog";
import { track } from "../analytics";
import { startChatRequest, startToolRequest } from "../request-outcomes";

vi.mock("../analytics", () => ({ track: vi.fn() }));

it("counts a stream failure even after HTTP 200, exactly once", () => {
  vi.mocked(track).mockClear();
  const finish = startChatRequest();
  const flags = { isAbort: false, isDisconnect: false, isError: true };
  finish(flags, 200);
  finish({ ...flags, isError: false }, 200);
  expect(vi.mocked(track).mock.calls).toEqual([
    ["chat_request_started", { location: "chat_tab" }],
    [
      "chat_request_outcome",
      {
        location: "chat_tab",
        outcome: "failed",
        reason: "stream",
        http_status: 200,
        duration_ms: expect.any(Number),
      },
    ],
  ]);
});

it("keeps the final SDK verdict through strict capture without message content", async () => {
  const { saw } = await checkProperty(
    (draw) => {
      vi.mocked(track).mockClear();
      const isAbort = draw.pick([false, true]);
      const isDisconnect = draw.pick([false, true]);
      const isError = draw.pick([false, true]);
      const status = draw.pick([undefined, 200, 403, 503]);
      const finishReason = draw.pick(["stop", "error", "length", "private"]);
      const finish = startChatRequest();
      finish({ isAbort, isError, isDisconnect, finishReason }, status);
      const outcome = isAbort
        ? "stopped"
        : isDisconnect ||
            isError ||
            finishReason === "error" ||
            (status ?? 0) >= 400
          ? "failed"
          : "finished";
      draw.saw(outcome);
      const [event, props] = vi.mocked(track).mock.calls[1];
      expect(JSON.stringify(props)).not.toContain("private");
      const row = rebuildStrictPostHogEvent({
        event,
        properties: { ...props, platform: "mac", message: "private" },
      });
      expect(row?.properties).toMatchObject({
        ...props,
        outcome,
        platform: "mac",
      });
      expect(JSON.stringify(row)).not.toContain("private");
    },
    { everyCase: true, maxCases: 128 },
  );
  expect(saw.stopped).toBe(64);
  expect(saw.finished).toBe(6);
  expect(saw.failed).toBe(58);
});

it("keeps concurrent tool attempts independent and separates handoffs from failures", () => {
  vi.mocked(track).mockClear();
  const first = startToolRequest();
  const second = startToolRequest();
  second({ status: "completed", result: { content: [], isError: true } });
  first({ status: "elicitation_required" });
  first();
  startToolRequest()({ status: "task_created" });
  startToolRequest()({ error: "private", authChallenge: {} });
  startToolRequest()({ status: "completed", result: { content: [] } });
  startToolRequest()();
  const rows = vi
    .mocked(track)
    .mock.calls.filter(([e]) => e === "tool_request_outcome")
    .map(
      ([event, properties]) =>
        rebuildStrictPostHogEvent({
          event,
          properties: {
            ...properties,
            platform: "docker",
            parameters: "private",
          },
        })?.properties,
    );
  expect(rows.map((row) => [row?.outcome, row?.reason])).toEqual([
    ["failed", "tool_error"],
    ["pending", "elicitation"],
    ["pending", "task"],
    ["failed", "sign_in"],
    ["finished", "none"],
    ["failed", "exception"],
  ]);
  expect(JSON.stringify(rows)).not.toContain("private");
});

it("keeps outcomes with their streams when a stopped request finishes after its replacement", async () => {
  const { withWebMcpTraffic } = await import("../webmcp-traffic");
  vi.mocked(track).mockClear();
  const first = new AbortController();
  const second = new AbortController();
  const transport = withWebMcpTraffic(
    {
      async sendMessages() {
        return new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "finish", finishReason: "stop" });
            controller.close();
          },
        });
      },
      async reconnectToStream() {
        return null;
      },
    },
    startChatRequest,
  );
  const send = (abortSignal: AbortSignal) =>
    transport.sendMessages({
      chatId: "private",
      messages: [],
      messageId: undefined,
      trigger: "submit-message",
      abortSignal,
    });
  const old = await send(first.signal);
  first.abort();
  const current = await send(second.signal);
  for (const stream of [current, old]) {
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual({
      type: "finish",
      finishReason: "stop",
    });
    expect((await reader.read()).done).toBe(true);
  }
  await vi.waitFor(() =>
    expect(
      vi
        .mocked(track)
        .mock.calls.filter(([event]) => event === "chat_request_outcome")
        .map(([, props]) => props?.outcome),
    ).toEqual(["finished", "stopped"]),
  );
});
