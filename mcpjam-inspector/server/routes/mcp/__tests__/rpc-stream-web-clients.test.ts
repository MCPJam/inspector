/**
 * A local Inspector's Logs show its own web client turns: the frames the
 * forwarding endpoint files under `web-client:<turnId>`. Frames under any
 * other scope stay out, and a hosted server never includes web client frames.
 */
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

type Bus = typeof import("../../../services/rpc-log-bus").rpcLogBus;

async function streamApp(serverIds: string[]) {
  const { default: servers } = await import("../servers");
  const app = new Hono();
  app.use("*", async (c, next) => {
    (c as unknown as { mcpClientManager: unknown }).mcpClientManager = { listServers: () => serverIds };
    await next();
  });
  app.route("/", servers);
  return app;
}

/** Parses SSE `data:` frames until `count` arrive or `ms` pass, then hangs up. */
async function readFrames(response: Response, count: number, ms = 1_000) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const frames: Array<Record<string, any>> = [];
  let buffered = "";
  const deadline = Date.now() + ms;
  try {
    while (frames.length < count && Date.now() < deadline) {
      const next = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value?: undefined }>((resolve) =>
          setTimeout(() => resolve({ done: true }), Math.max(0, deadline - Date.now())),
        ),
      ]);
      if (next.done) break;
      buffered += decoder.decode(next.value, { stream: true });
      for (let at = buffered.indexOf("\n\n"); at !== -1; at = buffered.indexOf("\n\n")) {
        const chunk = buffered.slice(0, at);
        buffered = buffered.slice(at + 2);
        if (chunk.startsWith("data: ")) frames.push(JSON.parse(chunk.slice(6)));
      }
    }
  } finally {
    await reader.cancel();
  }
  return frames;
}

const frame = (serverId: string, id: number, scopeId?: string) => ({
  serverId,
  ...(scopeId ? { scopeId } : {}),
  direction: "send" as const,
  timestamp: new Date().toISOString(),
  message: { jsonrpc: "2.0", id, method: "tools/call" },
});

afterEach(() => {
  vi.doUnmock("../../../config.js");
  vi.resetModules();
});

describe("GET /rpc/stream and web client turns", () => {
  it("shows a local web client turn's frames live and on replay, and no other scope's", async () => {
    const { rpcLogBus }: { rpcLogBus: Bus } = await import("../../../services/rpc-log-bus");
    const serverId = `web-logs-${crypto.randomUUID()}`;
    // The turn's frames name the project's server, which the Playground may
    // have connected under another key.
    const projectServerId = `project-${crypto.randomUUID()}`;
    rpcLogBus.publish(frame(projectServerId, 1, "web-client:turn-1"));
    const replayed = await readFrames(await (await streamApp([serverId])).request("/rpc/stream?replay=5"), 1);
    expect(replayed.map((f) => f.message.id)).toEqual([1]);

    const response = await (await streamApp([serverId])).request("/rpc/stream?replay=0");
    rpcLogBus.publish(frame(serverId, 2, "another-users-turn"));
    rpcLogBus.publish(frame(projectServerId, 3, "web-client:turn-2"));
    rpcLogBus.publish(frame(serverId, 4));
    const live = await readFrames(response, 2);
    expect(live.map((f) => [f.message.id, f.scopeId])).toEqual([
      [3, "web-client:turn-2"],
      [4, undefined],
    ]);
  });

  it("never shows web client frames on a hosted server", async () => {
    vi.resetModules();
    vi.doMock("../../../config.js", async (original) => ({
      ...(await original<typeof import("../../../config.js")>()),
      HOSTED_MODE: true,
    }));
    const { rpcLogBus }: { rpcLogBus: Bus } = await import("../../../services/rpc-log-bus");
    const serverId = `hosted-web-logs-${crypto.randomUUID()}`;
    const response = await (await streamApp([serverId])).request("/rpc/stream?replay=0");
    rpcLogBus.publish(frame(serverId, 1, "web-client:turn-1"));
    rpcLogBus.publish(frame(serverId, 2));
    const frames = await readFrames(response, 2, 500);
    expect(frames.map((f) => f.message.id)).toEqual([2]);
  });
});
