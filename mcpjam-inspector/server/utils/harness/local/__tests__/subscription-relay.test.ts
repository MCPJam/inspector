import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { MCPClientManager } from "@mcpjam/sdk";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { startLocalHarnessMcpPlane } from "../mcp-plane";

const version = "2026-07-28";
const subscriptionId = "io.modelcontextprotocol/subscriptionId";
const red = "fixture://sensor/red";
const blue = "fixture://sensor/blue";

it("routes real listeners independently through the shared loopback connection and releases only their scope", async () => {
  const upstream = createMcpHandler(() => {
    const server = new McpServer(
      { name: "shared-observer", version: "1" },
      { capabilities: { tools: { listChanged: true }, resources: { subscribe: true, listChanged: true } } },
    );
    server.registerTool("echo", {}, async () => ({ content: [{ type: "text", text: "alive" }] }));
    return server;
  });
  const http = createServer(toNodeHandler(upstream));
  await new Promise<void>(resolve => http.listen(0, "127.0.0.1", resolve));
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  const manager = new MCPClientManager();
  const binding = { manager, serverIds: ["observer"], turnId: "one" };
  const plane = await startLocalHarnessMcpPlane(binding);
  const url = plane.strategy.baseUrl + "/observer";
  const headers = { "Content-Type": "application/json", "x-mcpjam-proxy-token": plane.strategy.token };
  const request = (method: string, id: string | number, params: Record<string, unknown>, signal?: AbortSignal) =>
    fetch(url, { method: "POST", headers, signal, body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version } } }) });
  const listen = async (id: string | number, uri: string) => {
    const lifetime = new AbortController();
    const timeout = setTimeout(() => lifetime.abort(), 5_000);
    try {
      const notifications = { toolsListChanged: true, resourceSubscriptions: [uri] };
      const response = await request("subscriptions/listen", id, { notifications }, lifetime.signal);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      if (!response.body) throw new Error("Missing subscription stream");
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      async function next() {
        while (!buffer.includes("\n\n")) {
          const chunk = await reader.read();
          if (chunk.done) return;
          buffer += chunk.value;
        }
        const end = buffer.indexOf("\n\n");
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        return JSON.parse(block.split("\n").find(line => line.startsWith("data: "))!.slice(6));
      }
      expect(await next()).toMatchObject({ method: "notifications/subscriptions/acknowledged", params: { _meta: { [subscriptionId]: id }, notifications } });
      return { next, disconnect: () => lifetime.abort() };
    } finally {
      clearTimeout(timeout);
    }
  };
  try {
    await manager.connectToServer("observer", { url: `http://127.0.0.1:${address.port}/mcp`, timeout: 5_000 });
    const [a, b] = await Promise.all([listen(3, red), listen("3", blue)]);
    await vi.waitFor(() => expect(upstream.bus.listenerCount).toBe(2));
    upstream.notify.resourceUpdated(blue);
    upstream.notify.toolsChanged();
    upstream.notify.resourceUpdated(red);
    expect(await a.next()).toMatchObject({ method: "notifications/tools/list_changed", params: { _meta: { [subscriptionId]: 3 } } });
    expect(await a.next()).toMatchObject({ method: "notifications/resources/updated", params: { uri: red } });
    expect(await b.next()).toMatchObject({ method: "notifications/resources/updated", params: { uri: blue } });
    expect(await b.next()).toMatchObject({ method: "notifications/tools/list_changed", params: { _meta: { [subscriptionId]: "3" } } });
    a.disconnect();
    await vi.waitFor(() => expect(upstream.bus.listenerCount).toBe(1));
    plane.rebind({ ...binding, turnId: "two" });
    expect(await b.next()).toBeUndefined();
    await vi.waitFor(() => expect(upstream.bus.listenerCount).toBe(0));
    const held = await listen(3, red);
    plane.hold();
    expect(await held.next()).toBeUndefined();
    expect((await request("tools/list", 4, {})).status).toBe(403);
    plane.rebind({ ...binding, turnId: "three" });
    const stopped = await listen(3, blue);
    await plane.close();
    await vi.waitFor(() => expect(upstream.bus.listenerCount).toBe(0));
    await stopped.next().catch(() => undefined); // The local server may terminate the socket on Stop.
    expect(await manager.listTools("observer")).toHaveProperty("tools");
  } finally {
    await plane.close();
    await manager.disconnectAllServers();
    await upstream.close();
    http.closeAllConnections();
    await new Promise<void>(resolve => http.close(() => resolve()));
  }
}, 15_000);
