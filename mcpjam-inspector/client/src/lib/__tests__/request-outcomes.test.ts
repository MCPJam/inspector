import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, onTestFinished, vi } from "vitest";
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

it("strictly relays only the originating chat surfaces on both events", async () => {
  const { saw } = await checkProperty(
    (draw) => {
      vi.mocked(track).mockClear();
      const location = draw.pick(["chat_tab", "ui_playground"] as const);
      const invalid = draw.pick(["tools_tab", "private", undefined, 1]);
      startChatRequest(location)({
        isAbort: false,
        isDisconnect: false,
        isError: false,
      });
      const calls = vi.mocked(track).mock.calls;
      expect(calls.map(([event]) => event)).toEqual([
        "chat_request_started",
        "chat_request_outcome",
      ]);
      for (const [event, props] of calls) {
        const properties = { ...props, platform: "mac" };
        const row = rebuildStrictPostHogEvent({ event, properties });
        expect(row?.properties.location).toBe(location);
        expect(
          rebuildStrictPostHogEvent({
            event,
            properties: { ...properties, location: invalid },
          }),
        ).toBeNull();
      }
      draw.saw(location);
    },
    { everyCase: true, maxCases: 8 },
  );
  expect(saw).toMatchObject({ chat_tab: 4, ui_playground: 4 });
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

it.each([true, false])("keeps overlapping cancellations independent with AbortSignal.any support = %s", async (native) => {
  if (!native) {
    const original = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    Object.defineProperty(AbortSignal, "any", { configurable: true, value: undefined });
    onTestFinished(() => {
      if (original) Object.defineProperty(AbortSignal, "any", original);
      else Reflect.deleteProperty(AbortSignal, "any");
    });
  }
  const { withWebMcpTraffic, markChatDispatch } =
    await import("../webmcp-traffic");
  vi.mocked(track).mockClear();
  const first = new AbortController();
  const second = new AbortController();
  let location: "chat_tab" | "ui_playground" = "ui_playground";
  const signals: (AbortSignal | undefined)[] = [];
  const transport = withWebMcpTraffic(
    {
      async sendMessages({ abortSignal }) {
        signals.push(abortSignal);
        await Promise.resolve();
        markChatDispatch(abortSignal);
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
    () => location,
  );
  const send = (abortSignal: AbortSignal) =>
    transport.sendMessages({
      chatId: "private",
      messages: [],
      messageId: undefined,
      trigger: "submit-message",
      abortSignal,
    });
  const pending = send(first.signal);
  location = "chat_tab";
  const old = await pending;
  first.abort();
  const current = await send(second.signal);
  expect(signals.map((signal) => signal?.aborted)).toEqual([true, false]);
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
        .map(([, props]) => [props?.location, props?.outcome]),
    ).toEqual([
      ["chat_tab", "finished"],
      ["ui_playground", "stopped"],
    ]),
  );
});

it("doesn't report a locally refused automatic follow-up as a network failure", async () => {
  const { withWebMcpTraffic } = await import("../webmcp-traffic");
  const { orgPolicyChatTransport } =
    await import("../../hooks/org-policy-chat");
  const getTransport = vi.fn(() => {
    throw new Error("unexpected send");
  });
  const transport = withWebMcpTraffic(
    orgPolicyChatTransport(getTransport, () => ({
      blocked: true,
      pending: false,
      model: { id: "gpt-5", name: "GPT-5", provider: "openai" },
    })),
    startChatRequest,
  );
  vi.mocked(track).mockClear();
  await expect(
    transport.sendMessages({
      chatId: "chat",
      messages: [{ id: "m", role: "assistant", parts: [] }],
      abortSignal: undefined,
      trigger: "submit-message",
      messageId: undefined,
    }),
  ).rejects.toThrow("organization");
  expect(getTransport).not.toHaveBeenCalled();
  expect(track).not.toHaveBeenCalled();
});

it("counts only dispatched sends across body guards, retries and concurrent requests", async () => {
  const { DefaultChatTransport } = await import("ai");
  const { withWebMcpTraffic, markChatDispatch } =
    await import("../webmcp-traffic");
  const { saw } = await checkProperty(
    async (draw) => {
      vi.mocked(track).mockClear();
      const signal = new AbortController().signal;
      const paths = [
        draw.pick(["guard", "network", "retry"]),
        draw.pick(["guard", "network", "retry"]),
      ];
      let index = 0;
      const transport = withWebMcpTraffic(
        new DefaultChatTransport({
          body: () => {
            const path = paths[index++];
            if (path === "guard") throw new Error("guard");
            return { path };
          },
          fetch: async (_, init) => {
            markChatDispatch(init?.signal);
            if (String(init?.body).includes("retry")) {
              markChatDispatch(init?.signal);
              return new Response("busy", { status: 503 });
            }
            throw new TypeError("offline");
          },
        }),
        startChatRequest,
      );
      const results = await Promise.allSettled(
        paths.map(() =>
          transport.sendMessages({
            chatId: "chat",
            messages: [],
            trigger: "submit-message",
            messageId: undefined,
            abortSignal: signal,
          }),
        ),
      );
      expect(results.every((result) => result.status === "rejected")).toBe(
        true,
      );
      const calls = vi.mocked(track).mock.calls;
      const dispatched = paths.filter((path) => path !== "guard");
      expect(
        calls.filter(([event]) => event === "chat_request_started"),
      ).toHaveLength(dispatched.length);
      expect(
        calls
          .filter(([event]) => event === "chat_request_outcome")
          .map(([, props]) => props?.reason)
          .sort(),
      ).toEqual(
        dispatched
          .map((path) => (path === "retry" ? "http" : "network"))
          .sort(),
      );
      for (const path of new Set(paths)) draw.saw(path);
    },
    { everyCase: true, maxCases: 9 },
  );
  expect(saw).toMatchObject({ guard: 5, network: 5, retry: 5 });
});

it("counts Stop only after the first dispatch, even when a retry follows", async () => {
  const { DefaultChatTransport } = await import("ai");
  const { withWebMcpTraffic, markChatDispatch } =
    await import("../webmcp-traffic");
  const { saw } = await checkProperty(
    async (draw) => {
      vi.mocked(track).mockClear();
      const stop = draw.pick(["body", "authorization", "sent"]);
      const controller = new AbortController();
      const transport = withWebMcpTraffic(
        new DefaultChatTransport({
          body: () => {
            if (stop === "body") controller.abort();
            return {};
          },
          fetch: async (_, init) => {
            if (stop === "authorization") controller.abort();
            markChatDispatch(init?.signal);
            init?.signal?.throwIfAborted();
            controller.abort();
            markChatDispatch(init?.signal);
            init?.signal?.throwIfAborted();
            throw new Error("unexpected send");
          },
        }),
        startChatRequest,
      );
      await expect(
        transport.sendMessages({
          chatId: "private",
          messages: [],
          messageId: undefined,
          trigger: "submit-message",
          abortSignal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
      draw.saw(stop);
      expect(vi.mocked(track).mock.calls).toEqual(
        stop === "sent"
          ? [
              ["chat_request_started", { location: "chat_tab" }],
              [
                "chat_request_outcome",
                expect.objectContaining({ outcome: "stopped" }),
              ],
            ]
          : [],
      );
    },
    { everyCase: true, maxCases: 3 },
  );
  expect(saw).toMatchObject({ body: 1, authorization: 1, sent: 1 });
});
