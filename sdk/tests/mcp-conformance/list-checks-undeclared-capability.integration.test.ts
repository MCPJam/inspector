/**
 * The four list checks on a server that does not declare the capability
 * (catalog 6.S1, 7.S1, 9.S1, 10.S1; new bug 33).
 *
 * "Servers that support tools MUST declare the `tools` capability" (and the
 * same for prompts and resources). A client does not list what the server did
 * not declare: the client returns an empty list without sending the request.
 * The check then had nothing to grade and still passed with zero items. A
 * capability the server never advertised makes the check not applicable; a
 * server that serves the feature anyway is Capabilities Consistent's to fail.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import type {
  MCPCheckId,
  MCPCheckResult,
} from "../../src/mcp-conformance/types.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** A raw 2025-11-25 server declaring `capabilities`; records each method. */
async function serveLegacy(
  capabilities: Record<string, unknown>
): Promise<{ url: string; methods: string[] }> {
  const methods: string[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const frame = JSON.parse(body) as { id?: unknown; method?: string };
      methods.push(String(frame.method));
      if (frame.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const results: Record<string, Record<string, unknown>> = {
        initialize: {
          protocolVersion: "2025-11-25",
          capabilities,
          serverInfo: { name: "undeclared-fixture", version: "1.0.0" },
        },
        "tools/list": {
          tools: [{ name: "echo", inputSchema: { type: "object" } }],
        },
        "prompts/list": { prompts: [{ name: "greet" }] },
        "resources/list": { resources: [{ uri: "file:///a", name: "a" }] },
        "resources/templates/list": { resourceTemplates: [] },
      };
      const result = results[String(frame.method)];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          result
            ? { jsonrpc: "2.0", id: frame.id, result }
            : {
                jsonrpc: "2.0",
                id: frame.id,
                error: { code: -32601, message: "Method not found" },
              }
        )
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  );
  return { url: `http://127.0.0.1:${port}/mcp`, methods };
}

function byId(checks: MCPCheckResult[], id: MCPCheckId): MCPCheckResult {
  const found = checks.find((check) => check.id === id);
  if (!found) throw new Error(`check ${id} not found`);
  return found;
}

const CASES = [
  ["tools-list", "tools", "tools/list"],
  ["tools-input-schemas-valid", "tools", "tools/list"],
  ["prompts-list", "prompts", "prompts/list"],
  ["resources-list", "resources", "resources/list"],
] as const;

describe("2025-11-25 list checks on an undeclared capability", () => {
  it.each(CASES)(
    "%s is not applicable when %s is not declared, and sends no list",
    async (id, capability, method) => {
      const declared = { tools: {}, prompts: {}, resources: {} };
      const { [capability]: _dropped, ...rest } = declared;
      const server = await serveLegacy(rest);
      const result = await new MCPConformanceTest({
        serverUrl: server.url,
        protocolVersion: "2025-11-25",
        checkTimeout: 5_000,
        checkIds: [id],
        readinessIds: [],
      }).run();
      const check = byId(result.checks, id);
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
      expect(check.error?.message).toBe(
        `Server does not advertise the ${capability} capability`
      );
      expect(server.methods).not.toContain(method);
    }
  );

  it.each(CASES)("%s still grades a declared capability", async (id) => {
    const server = await serveLegacy({ tools: {}, prompts: {}, resources: {} });
    const result = await new MCPConformanceTest({
      serverUrl: server.url,
      protocolVersion: "2025-11-25",
      checkTimeout: 5_000,
      checkIds: [id],
      readinessIds: [],
    }).run();
    expect(byId(result.checks, id).status).toBe("passed");
  });
});

describe("2026-07-28 list checks on an undeclared capability", () => {
  it.each(CASES)(
    "%s is not applicable when discovery does not advertise %s, and sends no list",
    async (id, capability, method) => {
      const handler = createFixtureHandler();
      const methods: string[] = [];
      const result = await new MCPConformanceTest({
        serverUrl: "http://localhost/mcp",
        protocolVersion: "2026-07-28",
        checkIds: [id],
        readinessIds: [],
        fetchFn: async (input, init) => {
          const request = new Request(input, init);
          methods.push(request.headers.get("Mcp-Method") ?? request.method);
          const response = await handler.fetch(request);
          if (request.headers.get("Mcp-Method") !== "server/discover") {
            return response;
          }
          const body = await response.json();
          delete body.result.capabilities[capability];
          return Response.json(body, { headers: response.headers });
        },
      }).run();
      expect(byId(result.checks, id)).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
      // The run did reach the server (discovery), and never asked for the list.
      expect(methods).toContain("server/discover");
      expect(methods).not.toContain(method);
    }
  );
});
