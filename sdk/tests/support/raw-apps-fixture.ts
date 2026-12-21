/**
 * A raw 2025-11-25 MCP Apps server that answers JSON-RPC by hand, so a test
 * can put on the wire a `tools/list` the official client refuses (a tool with
 * no `inputSchema`, a `null` one, an array). `McpServer` always renders a
 * valid schema, so it cannot stand in here.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";

export const RAW_APPS_UI_URI = "ui://chart";
export const RAW_APPS_HTML_MIME = "text/html;profile=mcp-app";

/** A UI tool linked to {@link RAW_APPS_UI_URI}, with a valid input schema. */
export function rawUiTool(name = "show_chart"): Record<string, unknown> {
  return {
    name,
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { resourceUri: RAW_APPS_UI_URI } },
  };
}

export interface ServedRawAppsFixture {
  url: string;
  close(): Promise<void>;
}

export type RawToolList =
  Record<string, unknown> | ((cursor?: string) => Record<string, unknown>);
/** JSON-RPC errors to answer instead of the normal result, by method. */
export type RawMethodErrors = Record<string, { code: number; message: string }>;
export interface RawAppsFixtureOptions {
  /** The raw `tools/call` result for a tool name; none answers -32601. */
  callTool?: (name: string) => Record<string, unknown> | undefined;
  /** Answer `tools/call` with this HTTP status and no JSON-RPC body. */
  callToolStatus?: number;
  /** Every `tools/call` request body received, in order. */
  calls?: Array<{ name?: string; arguments?: unknown }>;
}
export async function serveRawAppsFixture(
  toolsListResult: RawToolList,
  methodErrors: RawMethodErrors = {},
  options: RawAppsFixtureOptions = {}
): Promise<ServedRawAppsFixture> {
  const resultFor = (
    method: string,
    cursor?: string,
    toolName?: string
  ): Record<string, unknown> | undefined => {
    switch (method) {
      case "tools/call":
        return options.callTool?.(String(toolName));
      case "initialize":
        return {
          protocolVersion: "2025-11-25",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "raw-apps-fixture", version: "1.0.0" },
        };
      case "tools/list":
        return typeof toolsListResult === "function"
          ? toolsListResult(cursor)
          : toolsListResult;
      case "resources/list":
        return {
          resources: [
            {
              uri: RAW_APPS_UI_URI,
              name: "chart",
              mimeType: RAW_APPS_HTML_MIME,
            },
          ],
        };
      case "resources/read":
        return {
          contents: [
            {
              uri: RAW_APPS_UI_URI,
              mimeType: RAW_APPS_HTML_MIME,
              text: "<!doctype html><html><body>chart</body></html>",
            },
          ],
        };
      default:
        return undefined;
    }
  };

  const server = http.createServer((req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const message = JSON.parse(body) as {
        id?: string | number;
        method?: string;
        params?: { cursor?: string; name?: string; arguments?: unknown };
      };
      if (message.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const method = String(message.method);
      if (method === "tools/call") {
        options.calls?.push({
          name: message.params?.name,
          arguments: message.params?.arguments,
        });
        if (options.callToolStatus !== undefined) {
          res.writeHead(options.callToolStatus).end();
          return;
        }
      }
      const result = resultFor(
        method,
        message.params?.cursor,
        message.params?.name
      );
      const error =
        methodErrors[method] ??
        (result === undefined
          ? { code: -32601, message: "Method not found" }
          : undefined);
      res.writeHead(200, {
        "content-type": "application/json",
        "mcp-protocol-version": "2025-11-25",
      });
      res.end(
        JSON.stringify(
          error !== undefined
            ? { jsonrpc: "2.0", id: message.id, error }
            : { jsonrpc: "2.0", id: message.id, result }
        )
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
