import { afterEach, expect, it, vi } from "vitest";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import { watchPollDelivery } from "../src/events-conformance/delivery-watchers.js";

afterEach(() => {
  vi.useRealTimers();
});

it.each(["baseline", "timeout", "cancelled", "stalled"])(
  "rejects a %s poll result",
  async (scenario) => {
    vi.useFakeTimers();
    const manager = new MCPClientManager();
    const controller = new AbortController();
    const event = {
      name: "change",
      eventId: "old",
      timestamp: new Date().toISOString(),
      data: {},
      cursor: null,
    };
    const deadlineMs = Date.now() + 10;
    vi.spyOn(manager, "pollServerEvents").mockImplementation(async () => {
      if (scenario === "stalled") return new Promise<never>(() => {});
      if (scenario === "cancelled") controller.abort();
      if (scenario === "timeout") vi.setSystemTime(deadlineMs + 1);
      return {
        cursor: null,
        events: [
          { ...event, eventId: scenario === "baseline" ? "old" : "new" },
        ],
      };
    });
    const result = watchPollDelivery({
      manager,
      serverId: "test",
      deadlineMs,
      signal: controller.signal,
      listener: {
        descriptor: { name: "change", delivery: ["poll"] },
        arguments: {},
        cursor: null,
        nullCursorEvents: [event],
        startedAt: Date.now(),
      },
    });
    await vi.advanceTimersByTimeAsync(20);
    expect((await result).status).toBe(
      scenario === "cancelled" ? "cancelled" : "timeout"
    );
  }
);
