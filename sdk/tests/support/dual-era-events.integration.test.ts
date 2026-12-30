import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { MCPClientManager } from "../../src/mcp-client-manager/index.js";
import {
  FIXTURE_EMIT_TOOL,
  FIXTURE_EVENT_NAME,
  FixtureEventsHub,
  type FixtureEventsOptions,
} from "./dual-era-events.js";
import { createFixtureHandler } from "./dual-era-fixture.js";

/**
 * The real `MCPClientManager` against the dual-era fixture's Events surface,
 * over a loopback port: the path the Events conformance checks take.
 */
describe("dual-era fixture Events surface", () => {
  const subscription = { name: FIXTURE_EVENT_NAME, arguments: {} };
  // A loaded machine can need more than waitFor's default second.
  const patience = { timeout: 5_000 };
  let close: (() => Promise<void>) | undefined;

  async function connect(
    mcpProtocolVersion: "2026-07-28" | "2025-11-25",
    options: FixtureEventsOptions & { query?: string } = {}
  ) {
    const { query = "", ...events } = options;
    // These tests count events, so the server publishes none by itself.
    const hub = new FixtureEventsHub({
      heartbeatMs: 50,
      autoEmitMs: 0,
      ...events,
    });
    const httpServer = http.createServer(
      toNodeHandler(createFixtureHandler({ events: hub }))
    );
    await new Promise<void>((resolve) =>
      httpServer.listen(0, "127.0.0.1", resolve)
    );
    const manager = new MCPClientManager();
    close = async () => {
      await manager.disconnectAllServers().catch(() => {});
      hub.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    };
    const { port } = httpServer.address() as AddressInfo;
    await manager.connectToServer("fixture", {
      url: `http://127.0.0.1:${port}/mcp${query}`,
      mcpProtocolVersion,
      timeout: 10_000,
    });
    return manager;
  }

  afterEach(async () => {
    vi.useRealTimers();
    await close?.();
    close = undefined;
  });

  it("lists one event type and delivers triggered events by poll", async () => {
    const manager = await connect("2026-07-28");
    expect((await manager.ensureEventsSupport("fixture")).declared).toBe(true);
    const { events: types } = await manager.listServerEvents("fixture");
    expect(types.map(({ name, delivery }) => ({ name, delivery }))).toEqual([
      { name: FIXTURE_EVENT_NAME, delivery: ["poll", "push", "webhook"] },
    ]);

    const start = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: null,
    });
    expect(start.events).toEqual([]);
    expect(start.truncated).toBe(false);

    await manager.executeTool("fixture", FIXTURE_EMIT_TOOL, { note: "first" });
    await manager.executeTool("fixture", FIXTURE_EMIT_TOOL, { note: "second" });

    const page = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: start.cursor ?? null,
      maxEvents: 1,
    });
    expect(page.events.map((event) => event.data)).toEqual([{ note: "first" }]);
    expect(page.hasMore).toBe(true);

    const rest = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: page.cursor ?? null,
    });
    expect(rest.events.map((event) => event.data)).toEqual([
      { note: "second" },
    ]);
    expect(rest.hasMore).toBe(false);

    // A poll from now replays neither.
    const fromNow = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: null,
    });
    expect(fromNow.events).toEqual([]);
    expect(fromNow.cursor).toBe(rest.cursor);
  });

  it("refuses an unknown event name and a cursor it never issued", async () => {
    const manager = await connect("2026-07-28");
    await expect(
      manager.pollServerEvents("fixture", {
        name: "fixture.unknown",
        arguments: {},
        cursor: null,
      })
    ).rejects.toMatchObject({ code: -32023 });
    await expect(
      manager.pollServerEvents("fixture", { ...subscription, cursor: "fx:99" })
    ).rejects.toMatchObject({ code: -32602 });
  });

  it("streams a triggered event, then heartbeats while the stream is quiet", async () => {
    const manager = await connect("2026-07-28");
    const seen: Array<{ kind: string; params: Record<string, unknown> }> = [];
    for (const kind of ["active", "event", "heartbeat"]) {
      manager.addNotificationHandler(
        "fixture",
        `notifications/events/${kind}`,
        (notification) => {
          seen.push({ kind, params: { ...notification.params } });
        }
      );
    }
    const of = (kind: string) =>
      seen.filter((entry) => entry.kind === kind).map((entry) => entry.params);

    const controller = new AbortController();
    let requestId: string | number | undefined;
    const stream = manager
      .openEventsStream(
        "fixture",
        { ...subscription, cursor: null },
        {
          signal: controller.signal,
          timeout: 10_000,
          onRequestId: (id) => {
            requestId = id;
          },
          onRequestStreamEnd: () => {},
        }
      )
      .catch((error: unknown) => error);

    await vi.waitFor(() => expect(of("active")).toHaveLength(1), patience);
    const meta = { "io.modelcontextprotocol/subscriptionId": requestId };
    expect(of("active")[0]).toMatchObject({
      truncated: false,
      heartbeatMs: 50,
      _meta: meta,
    });

    await manager.executeTool("fixture", FIXTURE_EMIT_TOOL, { note: "pushed" });
    await vi.waitFor(() => expect(of("event")).toHaveLength(1), patience);
    const [event] = of("event");
    expect(event).toMatchObject({
      name: FIXTURE_EVENT_NAME,
      data: { note: "pushed" },
      _meta: meta,
    });

    // Nothing else is sent now, so heartbeats follow, at the event's cursor.
    const before = of("heartbeat").length;
    await vi.waitFor(
      () => expect(of("heartbeat").length).toBeGreaterThanOrEqual(before + 2),
      patience
    );
    expect(of("heartbeat").at(-1)).toEqual({
      cursor: event?.cursor,
      _meta: meta,
    });

    controller.abort();
    await stream;
  }, 20_000);

  it("opens no stream for an unknown event name", async () => {
    const manager = await connect("2026-07-28");
    await expect(
      manager.openEventsStream(
        "fixture",
        { name: "fixture.unknown", arguments: {}, cursor: null },
        {
          signal: new AbortController().signal,
          timeout: 10_000,
          onRequestId: () => {},
          onRequestStreamEnd: () => {},
        }
      )
    ).rejects.toMatchObject({ code: -32023 });
  });

  it("publishes test events by itself while a client is around", async () => {
    const manager = await connect("2026-07-28", { autoEmitMs: 20 });
    const start = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: null,
    });
    await vi.waitFor(async () => {
      const page = await manager.pollServerEvents("fixture", {
        ...subscription,
        cursor: start.cursor ?? null,
      });
      expect(page.events.length).toBeGreaterThanOrEqual(2);
      expect(page.events[0]?.data).toMatchObject({ note: "auto" });
    }, patience);
  });

  it("resets a cursor it can no longer serve and says so with truncated", async () => {
    const manager = await connect("2026-07-28", { retainedEvents: 2 });
    const start = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: null,
    });
    for (const note of ["a", "b", "c"]) {
      await manager.executeTool("fixture", FIXTURE_EMIT_TOOL, { note });
    }
    const page = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: start.cursor ?? null,
    });
    expect(page.truncated).toBe(true);
    expect(page.events.map((event) => event.data)).toEqual([
      { note: "b" },
      { note: "c" },
    ]);
    // The fresh cursor is servable: nothing was skipped after it.
    const next = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: page.cursor ?? null,
    });
    expect(next).toMatchObject({ events: [], truncated: false });
  });

  it("starts no earlier than maxAgeMs allows, and ignores it without a cursor", async () => {
    // Only the test moves the clock, so a slow machine makes no event too old.
    vi.useFakeTimers({ toFake: ["Date"] });
    const manager = await connect("2026-07-28");
    const start = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: null,
    });
    await manager.executeTool("fixture", FIXTURE_EMIT_TOOL, { note: "old" });
    vi.setSystemTime(Date.now() + 300);
    await manager.executeTool("fixture", FIXTURE_EMIT_TOOL, { note: "new" });
    const bounded = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: start.cursor ?? null,
      maxAgeMs: 150,
    });
    expect(bounded.truncated).toBe(true);
    expect(bounded.events.map((event) => event.data)).toEqual([
      { note: "new" },
    ]);
    const unbounded = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: start.cursor ?? null,
      maxAgeMs: 60_000,
    });
    expect(unbounded.truncated).toBe(false);
    expect(unbounded.events).toHaveLength(2);
    const fromNow = await manager.pollServerEvents("fixture", {
      ...subscription,
      cursor: null,
      maxAgeMs: 1,
    });
    expect(fromNow).toMatchObject({ events: [], truncated: false });
  });

  it("offers no events on a 2025-era connection", async () => {
    const manager = await connect("2025-11-25");
    expect((await manager.ensureEventsSupport("fixture")).declared).toBe(false);
    const { tools } = await manager.listTools("fixture");
    expect(tools.map((tool) => tool.name)).not.toContain(FIXTURE_EMIT_TOOL);
  });
});
