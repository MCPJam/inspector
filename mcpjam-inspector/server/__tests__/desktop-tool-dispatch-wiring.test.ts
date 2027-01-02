import { once } from "node:events";
import { createServer } from "node:http";
import { afterAll, expect, it, vi } from "vitest";
import type { MCPClientManager } from "@mcpjam/sdk";
import { observeDesktopToolDispatches } from "../../shared/desktop-tool-dispatch.js";

// Connecting through HTTP needs a signed-in project. Keep a handle on the
// app's own manager so the fixture can be attached to it directly.
const app = vi.hoisted(() => ({ manager: undefined as unknown }));
vi.mock("../../shared/desktop-tool-dispatch.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/desktop-tool-dispatch.js")
    >();
  return {
    ...actual,
    countToolDispatches: (manager: MCPClientManager) => {
      app.manager = manager;
      actual.countToolDispatches(manager);
    },
  };
});

// One case per path: the desktop's own app must count a Tools-tab dispatch,
// including the failure the HTTP row reports as a success.
const server = createServer(async (request, response) => {
  if (request.method !== "POST") return response.writeHead(405).end();
  let body = "";
  for await (const chunk of request) body += chunk;
  const { id, method } = JSON.parse(body);
  if (id === undefined) return response.writeHead(202).end();
  const result =
    method === "initialize"
      ? {
          protocolVersion: "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1.0.0" },
        }
      : method === "tools/call"
        ? { content: [], isError: true }
        : { tools: [{ name: "fail", inputSchema: { type: "object" } }] };
  response
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
});

afterAll(() => {
  vi.unstubAllEnvs();
  server.closeAllConnections();
  server.close();
});

it("counts a dispatch made through the local tools route", async () => {
  vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "false");
  vi.stubEnv("CONVEX_HTTP_URL", "https://test.convex.site");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const settled: string[] = [];
  const stop = observeDesktopToolDispatches(
    () => (outcome) => void settled.push(outcome),
  );
  const { createHonoApp } = await import("../app.js");
  const { app: hono } = await createHonoApp();
  const { getSessionToken } = await import("../services/session-token.js");
  const manager = app.manager as MCPClientManager;
  await manager.connectToServer("fixture", {
    url: `http://127.0.0.1:${address.port}/mcp`,
  });
  const response = await hono.request("/api/mcp/tools/execute", {
    method: "POST",
    headers: {
      Host: "localhost:6274",
      "Content-Type": "application/json",
      "X-MCP-Session-Auth": `Bearer ${getSessionToken()}`,
    },
    body: JSON.stringify({ serverId: "fixture", toolName: "fail" }),
  });
  stop();
  await manager.disconnectAllServers();
  expect(response.status).toBe(200);
  expect(settled).toEqual(["failed"]);
}, 120_000);
