/**
 * What is left connected after a person switches a local server on and off.
 * Drives the real routes and the real connection manager. The settings lookup
 * and the MCP server are stand-ins, and each case decides when a lookup
 * answers and when an old connection finishes closing. A command that ignores
 * its stop signal takes seconds to close.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { MCPClientManager } from "@mcpjam/sdk";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import "../../types/hono.js";
import servers from "../../routes/mcp/servers.js";

const NAME = "Files";
const SERVER_URL = "https://files.test/mcp";

/** Things under way that wait for the case to let them finish. */
class Held {
  private waiting: (() => void)[] = [];
  wait = () => new Promise<void>((done) => this.waiting.push(done));
  get count() {
    return this.waiting.length;
  }
  release() {
    this.waiting.shift()?.();
  }
}
let lookups = new Held();
let closings = new Held();

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });

async function answer(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  if (request.url.endsWith("/web/authorize-batch-local")) {
    await lookups.wait();
    return json({
      results: {
        s1: {
          ok: true,
          role: "owner",
          accessLevel: "project_member",
          permissions: { chatOnly: false },
          serverConfig: { transportType: "http", url: SERVER_URL },
        },
      },
    });
  }
  if (request.url !== SERVER_URL || request.method !== "POST")
    return new Response(null, { status: 405 });
  const message = await request.json();
  if (message.id === undefined) return new Response(null, { status: 202 });
  if (message.method !== "initialize")
    return json({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: "Method not found" },
    });
  return json({
    jsonrpc: "2.0",
    id: message.id,
    result: {
      protocolVersion: message.params.protocolVersion,
      capabilities: {},
      serverInfo: { name: NAME, version: "1" },
    },
  });
}

beforeAll(() => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.test");
  vi.stubGlobal("fetch", answer);
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function openInspector() {
  lookups = new Held();
  closings = new Held();
  const manager = new MCPClientManager();
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.mcpClientManager = manager;
    await next();
  });
  app.route("/servers", servers);

  const seen = new WeakSet<object>();
  /** Requests under way, and whether each switches the server on. */
  const open = new Map<Promise<Response>, boolean>();

  /** No request here waits on a timer, so after idle turns all is held. */
  const settle = async () => {
    for (let turn = 0; turn < 30; turn++)
      await new Promise((next) => setImmediate(next));
    const client = manager.getManagedClient(NAME);
    if (!client || seen.has(client)) return;
    seen.add(client);
    const close = client.close.bind(client);
    client.close = async () => {
      await closings.wait();
      await close();
    };
  };
  const request = (on: boolean) =>
    on
      ? app.request("/servers/reconnect", {
          method: "POST",
          headers: { authorization: "Bearer person" },
          body: JSON.stringify({
            projectId: "p1",
            serverId: "s1",
            serverName: NAME,
          }),
        })
      : app.request(`/servers/${NAME}`, { method: "DELETE" });

  return {
    settle,
    underWay: (on: boolean) =>
      [...open.values()].filter((o) => o === on).length,
    switchTo: async (on: boolean) => {
      const reply = Promise.resolve(request(on));
      open.set(reply, on);
      void reply.finally(() => open.delete(reply));
      await settle();
      return { reply };
    },
    finishAll: async () => {
      for (let turn = 0; open.size > 0; turn++) {
        if (turn > 50) throw new Error("a request never finished");
        lookups.release();
        closings.release();
        await settle();
      }
    },
    connected: () => manager.getConnectionStatus(NAME) === "connected",
  };
}

type Overlap = "none" | "off during a connect" | "on during a disconnect";

/** Switches the server on and off, then lets everything finish. */
async function switchServer(
  draw: Draw,
  overlap: Overlap,
  inspector: ReturnType<typeof openInspector>,
) {
  let last: { on: boolean; reply: Promise<Response> } | undefined;
  let overlapped = false;
  const steps = draw.many(5, () =>
    draw.pick(["on", "off", "lookup", "closing"] as const),
  );
  for (const step of steps) {
    if (step === "lookup" || step === "closing") {
      const held = step === "lookup" ? lookups : closings;
      if (held.count === 0) return draw.skip();
      draw.note(
        step === "lookup"
          ? "a settings lookup answers"
          : "an old connection finishes closing",
      );
      held.release();
      await inspector.settle();
      continue;
    }
    const on = step === "on";
    if (inspector.underWay(!on) > 0) {
      if (overlap !== (on ? "on during a disconnect" : "off during a connect"))
        return draw.skip();
      overlapped = true;
    }
    if (inspector.underWay(on) > 0) draw.saw(`switched ${step} twice at once`);
    draw.note(`the person switches the server ${step}`);
    last = { on, ...(await inspector.switchTo(on)) };
  }
  if (!last || (overlap !== "none" && !overlapped)) return draw.skip();
  await inspector.finishAll();
  draw.saw(`last switched ${last.on ? "on" : "off"}`);
  if (!last.on)
    return inspector.connected()
      ? "a server last switched off ends up disconnected"
      : undefined;
  if (!(await last.reply).ok || !inspector.connected())
    return "a server last switched on ends up connected";
}

const checkSwitching = (overlap: Overlap) =>
  checkProperty(
    async (draw) => {
      const inspector = openInspector();
      try {
        return await switchServer(draw, overlap, inspector);
      } finally {
        // The connect queue outlives a case, so leave nothing in it.
        await inspector.finishAll();
      }
    },
    { everyCase: true, maxCases: 1_400 },
  );

it("leaves the server as last switched when on and off do not overlap", async () => {
  const { saw } = await checkSwitching("none");
  expect(saw["last switched on"]).toBeGreaterThan(40);
  expect(saw["last switched off"]).toBeGreaterThan(10);
  expect(saw["switched on twice at once"]).toBeGreaterThan(20);
}, 60_000);

// Expected failures until the fixes land (PP-447). Remove `.fails` with them.
it.fails(
  "stays off when switched off during a connect",
  async () => {
    await checkSwitching("off during a connect");
  },
  60_000,
);

it.fails(
  "stays on when switched on before a disconnect finishes",
  async () => {
    await checkSwitching("on during a disconnect");
  },
  60_000,
);
