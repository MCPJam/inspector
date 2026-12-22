/**
 * A hand-rolled 2025-era Streamable HTTP server whose tools fail in each way a
 * trace span has to name: a JSON-RPC error with a negative code and with code
 * 404, an `isError` result, a result that breaks its output schema, a slow
 * tool, an HTTP 400 whose body is the JSON-RPC error, and a response stream
 * that ends with no result. It assigns a session id, so identity can be read.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { readJsonRpcBody, requestId } from "./json-rpc-fixture.js";

export const MCP_CALL_FIXTURE_SESSION = "fixture-session-7";
export const MCP_CALL_FIXTURE_INFO = {
  name: "mcp-call-fixture",
  version: "2.1.0",
};

const LEGACY = ["2025-03-26", "2025-06-18", "2025-11-25"];

const TOOLS = [
  { name: "echo", inputSchema: { type: "object" } },
  { name: "is_error", inputSchema: { type: "object" } },
  { name: "bad_params", inputSchema: { type: "object" } },
  { name: "code_404", inputSchema: { type: "object" } },
  {
    name: "bad_output",
    inputSchema: { type: "object" },
    outputSchema: {
      type: "object",
      properties: { total: { type: "number" } },
      required: ["total"],
    },
  },
  { name: "slow", inputSchema: { type: "object" } },
  { name: "http_400", inputSchema: { type: "object" } },
  { name: "stream_end", inputSchema: { type: "object" } },
];

export interface McpCallFixture {
  url: string;
  close: () => Promise<void>;
}

function json(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  session = true
) {
  res
    .writeHead(status, {
      "Content-Type": "application/json",
      ...(session ? { "Mcp-Session-Id": MCP_CALL_FIXTURE_SESSION } : {}),
    })
    .end(JSON.stringify(body));
}

export async function serveMcpCallFixture(): Promise<McpCallFixture> {
  const sockets = new Set<import("node:net").Socket>();
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(req.method === "DELETE" ? 200 : 405).end();
      return;
    }
    const body = await readJsonRpcBody(req, res);
    if (!body) return;
    const id = requestId(body);
    const answer = (result: unknown) =>
      json(res, 200, { jsonrpc: "2.0", id, result });
    const fail = (code: number, status = 200) =>
      json(res, status, {
        jsonrpc: "2.0",
        id,
        error: { code, message: "refused" },
      });
    if (body.method === "initialize") {
      const asked = body.params?.protocolVersion;
      answer({
        protocolVersion: LEGACY.includes(asked as string)
          ? asked
          : "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: MCP_CALL_FIXTURE_INFO,
      });
      return;
    }
    if (body.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    if (body.method === "tools/list") return answer({ tools: TOOLS });
    if (body.method !== "tools/call") return fail(-32601);
    switch (body.params?.name) {
      case "echo":
        return answer({ content: [{ type: "text", text: "ok" }] });
      case "is_error":
        return answer({
          isError: true,
          content: [{ type: "text", text: "no" }],
        });
      case "bad_params":
        return fail(-32602);
      case "code_404":
        return fail(404);
      case "bad_output":
        return answer({ content: [{ type: "text", text: "no structure" }] });
      case "slow":
        setTimeout(() => {
          if (!res.writableEnded) answer({ content: [] });
        }, 3_000);
        return;
      case "http_400":
        return fail(-32602, 400);
      case "stream_end":
        res
          .writeHead(200, {
            "Content-Type": "text/event-stream",
            "Mcp-Session-Id": MCP_CALL_FIXTURE_SESSION,
          })
          .end();
        return;
      default:
        return fail(-32602);
    }
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/**
 * A stdio server, as a `node -e` script: answers the lifecycle and lists one
 * tool, `die`, whose call exits the process before answering.
 */
export const STDIO_MCP_CALL_FIXTURE = `
const readline = require("node:readline");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === "initialize") return send({ jsonrpc: "2.0", id: m.id, result: {
    protocolVersion: m.params.protocolVersion, capabilities: { tools: {} },
    serverInfo: { name: "stdio-fixture", version: "0.1.0" } } });
  if (m.method === "tools/list") return send({ jsonrpc: "2.0", id: m.id, result: {
    tools: [{ name: "die", inputSchema: { type: "object" } }] } });
  if (m.method === "tools/call") process.exit(0);
  send({ jsonrpc: "2.0", id: m.id, result: {} });
});
`;
