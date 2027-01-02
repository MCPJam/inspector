import { once } from "node:events";
import { createServer } from "node:http";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { MCPClientManager } from "@mcpjam/sdk";
import { checkProperty } from "@mcpjam/testing/property";
import { desktopBatch } from "../../shared/desktop-operation.js";
import { countToolDispatches } from "../../shared/desktop-tool-dispatch.js";
import { createDesktopOperations } from "../desktop-operations.js";

// A real MCP server on loopback. The tool name picks how the call ends.
const server = createServer(async (request, response) => {
  if (request.method !== "POST") return response.writeHead(405).end();
  let body = "";
  for await (const chunk of request) body += chunk;
  const { id, method, params } = JSON.parse(body);
  if (id === undefined) return response.writeHead(202).end();
  const reply = (value: object) =>
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, ...value }));
  const content = [{ type: "text", text: "private-result" }];
  if (method === "initialize")
    return reply({
      result: {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1.0.0" },
      },
    });
  if (method === "tools/list")
    return reply({
      result: {
        tools: ["success", "tool_error", "protocol_error", "stall"].map(
          (name) => ({ name, inputSchema: { type: "object" } }),
        ),
      },
    });
  if (method !== "tools/call") return reply({ result: {} });
  if (params.name === "success") return reply({ result: { content } });
  if (params.name === "tool_error")
    return reply({ result: { content, isError: true } });
  if (params.name === "protocol_error")
    return reply({ error: { code: -32603, message: "private-error" } });
  // "stall" never answers.
});

const manager = new MCPClientManager();
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  countToolDispatches(manager);
  await manager.connectToServer("private-server", {
    url: `http://127.0.0.1:${address.port}/mcp`,
  });
});
afterAll(async () => {
  await manager.disconnectAllServers();
  server.closeAllConnections();
  server.close();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const cases = {
  success: { tool: "success", outcome: "ok", caller: "result" },
  failure: { tool: "tool_error", outcome: "failed", caller: "isError" },
  protocol: { tool: "protocol_error", outcome: "failed", caller: "ProtocolError" },
  timeout: { tool: "stall", outcome: "timeout", caller: "SdkError" },
  cancel: { tool: "stall", outcome: "cancelled", caller: "AbortError" },
} as const;

async function dispatch(kind: keyof typeof cases) {
  const controller = new AbortController();
  const call = manager.executeTool(
    "private-server",
    cases[kind].tool,
    { text: "private-argument" },
    {
      signal: controller.signal,
      ...(kind === "timeout" ? { timeout: 50 } : {}),
    },
  );
  if (kind === "cancel") setTimeout(() => controller.abort(), 50);
  // Counting must not change what the caller gets back.
  const got = await call.then(
    (result) => ("isError" in result && result.isError ? "isError" : "result"),
    (error: Error) => error.name,
  );
  expect(got).toBe(cases[kind].caller);
}

async function record(
  os: string,
  kinds: (keyof typeof cases)[],
  optOut = false,
) {
  const real = globalThis.fetch;
  const sent: string[] = [];
  vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) => {
    if (!String(url).startsWith("https://app.mcpjam.com/tlm/"))
      return real(url, init);
    sent.push(String(init?.body));
    return Promise.resolve(new Response(null, { status: 202 }));
  });
  vi.stubEnv("DO_NOT_TRACK", optOut ? "1" : "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  const ops = createDesktopOperations(true, "3.39.0", os);
  const stop = ops.observe();
  await Promise.all(kinds.map(dispatch));
  stop();
  await ops.flush();
  vi.unstubAllGlobals();
  expect(sent.join()).not.toContain("private");
  return sent.flatMap((body) => desktopBatch.parse(JSON.parse(body)));
}

it("counts each Windows dispatch once with its observed outcome", async () => {
  const kind = Object.keys(cases) as (keyof typeof cases)[];
  const { saw } = await checkProperty(
    async (draw) => {
      const os = draw.pick(["win32", "darwin"]);
      const optOut = draw.pick([false, true]);
      const kinds = [draw.pick(kind), draw.pick(kind)];
      const rows = await record(os, kinds, optOut);
      if (os !== "win32" || optOut) {
        expect(rows).toEqual([]);
        draw.saw("silent");
        return;
      }
      const begins = rows.filter((r) => r.operation === "embedded.tool.begin");
      const ends = rows.filter((r) => r.operation === "embedded.tool.dispatch");
      expect(begins).toHaveLength(kinds.length);
      expect(ends.map((r) => r.outcome).sort()).toEqual(
        kinds.map((k) => cases[k].outcome).sort(),
      );
      expect(ends.map((r) => r.span_id).sort()).toEqual(
        begins.map((r) => r.span_id).sort(),
      );
      for (const k of kinds) draw.saw(k);
    },
    { everyCase: true, maxCases: 100 },
  );
  expect(saw).toMatchObject({ silent: 75 });
  for (const k of kind) expect(saw[k]).toBeGreaterThan(0);
}, 60000);

it("leaves a task handoff unknown", async () => {
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  const send = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(null, { status: 202 }),
  );
  vi.stubGlobal("fetch", send);
  const ops = createDesktopOperations(true, "3.39.0", "win32");
  const stop = ops.observe();
  const handoffs = [{ task: { taskId: "1" } }, { resultType: "task" }];
  const stub = { executeTool: vi.fn(async () => handoffs.shift() ?? {}) };
  countToolDispatches(stub);
  await stub.executeTool();
  await stub.executeTool();
  stop();
  await ops.flush();
  const rows = desktopBatch.parse(JSON.parse(String(send.mock.calls[0][1].body)));
  expect(rows.map((r) => r.operation)).toEqual([
    "embedded.tool.begin",
    "embedded.tool.begin",
  ]);
});
