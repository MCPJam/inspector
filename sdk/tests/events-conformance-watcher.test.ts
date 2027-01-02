import { afterEach, expect, it, vi } from "vitest";
import { MCPClientManager } from "../src/mcp-client-manager/MCPClientManager.js";
import {
  executeConformanceTrigger,
  planTriggerGroups,
} from "../src/events-conformance/triggers.js";
import type { EventsConformanceTriggerJournalEntry } from "../src/events-conformance/types.js";
import {
  preparePushListener,
  watchWebhookDelivery,
} from "../src/events-conformance/delivery-watchers.js";
import { EVENTS_SUBSCRIPTION_ID_META_KEY } from "../src/mcp-client-manager/events-ext-schemas.js";
import { createEventsConformanceInbox } from "../src/events-conformance/receiver.js";

afterEach(() => {
  vi.useRealTimers();
});

it("releases both activation and delivery timers as soon as a push arrives", async () => {
  vi.useFakeTimers();
  const manager = new MCPClientManager();
  const add = vi.spyOn(manager, "addNotificationHandler");
  vi.spyOn(manager, "openEventsStream").mockImplementation(
    async (_, __, options) => {
      options.onRequestId(1);
      await new Promise<void>((resolve) =>
        options.signal.addEventListener("abort", () => resolve())
      );
    }
  );
  const notify = (method: string, params: Record<string, unknown>) => {
    const handler = add.mock.calls.find(([, name]) => name === method)?.[2];
    if (!handler) throw new Error(`Missing handler for ${method}`);
    handler({
      method,
      params: { ...params, _meta: { [EVENTS_SUBSCRIPTION_ID_META_KEY]: 1 } },
    });
  };
  const opening = preparePushListener({
    manager,
    serverId: "test",
    descriptor: { name: "change", delivery: ["push"] },
    arguments: {},
    maxLifetimeMs: 300_000,
  });
  notify("notifications/events/active", { cursor: null });
  const listener = await opening;
  const delivery = listener.waitForDelivery(Date.now() + 300_000);
  notify("notifications/events/event", {
    name: "change",
    eventId: "1",
    timestamp: new Date().toISOString(),
    data: {},
    cursor: null,
  });
  expect((await delivery).status).toBe("delivered");
  await listener.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("trims only trailing slashes from a mounted webhook origin", () => {
  const base = "https://example.test/hooks//events";
  const receiver = createEventsConformanceInbox(base + "/".repeat(100_000));
  expect(receiver.origin).toBe(base);
});

it.each([
  { interval: undefined, reads: 22 },
  { interval: 500, reads: 4 },
])(
  "polls at the receiver interval ($interval) and reads at the deadline",
  async ({ interval, reads }) => {
    vi.useFakeTimers();
    const getObservations = vi.fn(() => []);
    const result = watchWebhookDelivery({
      receiver: {
        ...createEventsConformanceInbox("https://example.test"),
        ...(interval ? { observationPollIntervalMs: interval } : {}),
        getObservations,
      },
      slotId: "slot",
      baselineObservationCount: 0,
      baselineRejectionCount: 0,
      deadlineMs: Date.now() + 1050,
    });
    await vi.advanceTimersByTimeAsync(1050);
    expect(await result).toMatchObject({ status: "timeout" });
    expect(getObservations).toHaveBeenCalledTimes(reads);
  }
);

it("ignores other events on the same webhook slot", async () => {
  const receiver = createEventsConformanceInbox("https://example.test");
  const event = {
    path: "/slot",
    method: "POST",
    at: Date.now(),
    status: 200,
    bodyBytes: 10,
    bodyKind: "event",
    slotId: "slot",
  };
  receiver.observations.push(
    { ...event, eventName: "wrong" },
    { ...event, eventName: "expected" }
  );
  const result = await watchWebhookDelivery({
    receiver,
    slotId: "slot",
    eventName: "expected",
    baselineObservationCount: 0,
    baselineRejectionCount: 0,
    deadlineMs: Date.now() + 100,
  });
  expect(result.observation?.eventName).toBe("expected");
});

it("reconciles by sequence after reconnect and accepts delivery after 85 seconds", async () => {
  vi.useFakeTimers();
  const start = Date.now();
  const event = {
    path: "/slot",
    method: "POST",
    at: start,
    status: 200,
    bodyBytes: 10,
    bodyKind: "event",
  };
  const read = vi.fn(() =>
    Date.now() - start >= 120_000
      ? [{ ...event, seq: 9 }]
      : [{ ...event, seq: 7 }]
  );
  const wait = vi.fn(
    () => new Promise<void>((resolve) => setTimeout(resolve, 60_000))
  );
  const result = watchWebhookDelivery({
    receiver: {
      ...createEventsConformanceInbox("https://example.test"),
      getObservations: read,
      waitForObservation: wait,
    },
    slotId: "slot",
    baselineSequence: 7,
    baselineObservationCount: 1,
    baselineRejectionCount: 0,
    deadlineMs: start + 180_000,
  });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(await result).toMatchObject({
    status: "delivered",
    observation: { seq: 9 },
  });
  expect(wait).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(3);
});

it.each(["tool", "url"] as const)(
  "rechecks Stop after the full delay before a %s trigger",
  async (kind) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const manager = new MCPClientManager();
    const tool = vi.spyOn(manager, "executeTool");
    const send = vi.fn();
    const beforeTrigger = vi.fn(async () => controller.abort());
    const [group] = planTriggerGroups([
      {
        mode: "poll",
        eventName: "order",
        arguments: {},
        trigger:
          kind === "tool"
            ? { kind, toolName: "place", delayMs: 300_000 }
            : { kind, url: "https://example.test/place", delayMs: 300_000 },
      },
    ]);
    const entry: EventsConformanceTriggerJournalEntry = {
      groupId: group!.groupId,
      modes: ["poll"],
      eventName: "order",
      triggerKind: kind,
      label: "place",
      status: "pending",
    };
    const task = executeConformanceTrigger({
      group: group!,
      entry,
      manager,
      serverId: "orders",
      signal: controller.signal,
      beforeTrigger,
      triggerFetch: send,
    });
    await vi.advanceTimersByTimeAsync(299_999);
    expect(beforeTrigger).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await task;
    expect(beforeTrigger).toHaveBeenCalledOnce();
    expect(entry.status).toBe("cancelled");
    expect(send).not.toHaveBeenCalled();
    expect(tool).not.toHaveBeenCalled();
  }
);
