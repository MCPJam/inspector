import http from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCPClientManager } from "../../src/mcp-client-manager/index.js";
import { FIXTURE_EMIT_TOOL, FIXTURE_EVENT_NAME } from "./dual-era-events.js";
import {
  createEventsQaServer,
  receiverFetch,
} from "./dual-era-events-server.js";

describe("Events QA server", () => {
  const token = "fixture-only";
  const headers = { authorization: `Bearer ${token}` };
  const target = { name: FIXTURE_EVENT_NAME, arguments: {} };
  let manager: MCPClientManager;
  let root: string;
  let close: () => Promise<void>;

  beforeEach(async () => {
    const app = createEventsQaServer(receiverFetch(undefined), { token });
    const server = http.createServer(toNodeHandler(app));
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    manager = new MCPClientManager();
    close = async () => {
      app.close();
      await manager.disconnectAllServers();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    };
  });

  afterEach(async () => close());

  const admin = (path: string) =>
    fetch(root + path, { method: "POST", headers });
  const state = async (query: string) =>
    (await fetch(root + "/state" + query, { headers })).json();
  const connect = (query: string) =>
    manager.connectToServer("fixture", {
      url: root + "/mcp" + query,
      mcpProtocolVersion: "2026-07-28",
      accessToken: token,
    });
  const publish = () =>
    manager.executeTool("fixture", FIXTURE_EMIT_TOOL, { note: "test" });
  const poll = (cursor: string | null) =>
    manager.pollServerEvents("fixture", { ...target, cursor });

  it("replies before publishing and repeats the original occurrence to a later reader", async () => {
    const query = "?eventsDelayMs=150&eventsDuplicateMs=300";
    await connect(query);
    const start = await poll(null);
    await publish();
    await vi.waitFor(async () =>
      expect(await state(query)).toMatchObject({ published: 1 })
    );
    const first = await poll(start.cursor ?? null);
    expect(first.events).toHaveLength(1);
    const next = await poll(null);
    await vi.waitFor(async () =>
      expect(await state(query)).toMatchObject({ pendingTimers: 0 })
    );
    const repeat = await poll(next.cursor ?? null);
    expect(repeat.events).toEqual(first.events);
    expect((await poll(start.cursor ?? null)).events).toEqual(first.events);
    const snapshot = await state(query);
    expect(snapshot.published).toBe(1);
    const times = new Map<string, number>(
      snapshot.observations.map(
        ({ kind, at }: { kind: string; at: number }) => [kind, at]
      )
    );
    const at = (kind: string) => {
      const time = times.get(kind);
      if (time === undefined) throw new Error(`No record for ${kind}`);
      return time;
    };
    expect(at("published") - at("reply")).toBeGreaterThanOrEqual(140);
    expect(at("duplicate") - at("published")).toBeGreaterThanOrEqual(290);
  });

  it("acknowledges a missing event without falling back to background publishing", async () => {
    const query = "?eventsTool=missing";
    await connect(query);
    const start = await poll(null);
    await publish();
    await delay(1100);
    expect((await poll(start.cursor ?? null)).events).toEqual([]);
    expect(await state(query)).toMatchObject({
      published: 0,
      pendingTimers: 0,
    });
  });

  it("holds a stalled call until reset and cancels outstanding timers for that case only", async () => {
    const query = "?eventsTool=stall";
    const other = "?eventsDuplicateMs=5000";
    await connect(query);
    const pending = publish();
    await admin("/emit" + other);
    await vi.waitFor(async () =>
      expect(await state(query)).toMatchObject({ pendingTools: 1 })
    );
    await admin("/reset" + query);
    await expect(pending).resolves.toMatchObject({ isError: true });
    expect(await state(query)).toMatchObject({ published: 0, pendingTools: 0 });
    expect(await state(other)).toMatchObject({
      published: 1,
      pendingTimers: 1,
    });
    await admin("/reset" + other);
    expect(await state(other)).toMatchObject({
      published: 0,
      pendingTimers: 0,
    });
  });

  it("restricts the temporary login check to this case and revokes it on reset", async () => {
    for (const route of ["/mcp", "/state", "/reset", "/probe", "/emit"]) {
      expect((await fetch(root + route)).status).toBe(401);
    }
    const query = "?eventsTool=manual";
    const { path } = await (await admin("/probe" + query)).json();
    await manager.connectToServer("probe", {
      url: root + path + query,
      mcpProtocolVersion: "2026-07-28",
    });
    expect((await manager.listServerEvents("probe")).events).toHaveLength(1);
    const rpc = (suffix: string, method: string) =>
      fetch(root + path + suffix, {
        method: "POST",
        body: JSON.stringify({ method }),
      });
    expect((await rpc("", "events/list")).status).toBe(401);
    expect((await rpc(query, "tools/call")).status).toBe(401);
    await admin("/reset" + query);
    expect((await rpc(query, "events/list")).status).toBe(401);
  });

  it("rejects bad controls instead of running a different case", async () => {
    for (const query of [
      "eventsDelayMs=0",
      "eventsDelayMs=bad",
      "eventsDuplicateMs=600001",
      "eventsDelayMs=1&eventsDelayMs=2",
      "eventsTool=missing&eventsDuplicateMs=1",
      "eventsForbiddenDelayMs=500",
    ]) {
      expect((await admin("/mcp?" + query)).status).toBe(400);
    }
  });
});

it("keeps callback and redirect traffic inside the selected HTTPS receiver", async () => {
  const base = new URL("https://receiver.test/i/");
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.redirect("https://other.test/", 307));
  const post = receiverFetch(base, send);
  await expect(receiverFetch(undefined, send)(base)).rejects.toThrow(
    /QA receiver/
  );
  await expect(post("https://other.test/i/")).rejects.toThrow(/QA receiver/);
  await expect(post("https://receiver.test/admin")).rejects.toThrow(
    /QA receiver/
  );
  await expect(post("http://receiver.test/i/")).rejects.toThrow(/QA receiver/);
  expect(send).not.toHaveBeenCalled();
  await expect(post(base, { redirect: "follow" })).rejects.toThrow(/redirect/);
  expect(send).toHaveBeenCalledTimes(1);
  send
    .mockResolvedValueOnce(
      Response.redirect("https://receiver.test/i/trap", 302)
    )
    .mockResolvedValueOnce(new Response("ok"));
  expect((await post(base, { redirect: "follow" })).status).toBe(200);
  expect(send).toHaveBeenLastCalledWith(
    new URL("https://receiver.test/i/trap"),
    expect.objectContaining({ method: "GET", redirect: "manual" })
  );
});
