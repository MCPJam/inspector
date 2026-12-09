import { expect, it } from "vitest";
import { runModernChecks } from "../../src/mcp-conformance/checks/modern.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";

it.each([
  ["2025-11-25", 404, "skipped"],
  ["2025-03-26", 404, "skipped"],
  ["2025-11-25", 200, "failed"],
  ["2026-07-28", 404, "failed"],
  ["unknown", 404, "failed"],
] as const)(
  "initialize returning %s with ping HTTP %i is %s",
  async (version, pingStatus, status) => {
    const serverUrl = "http://localhost/mcp";
    const fetchFn: typeof fetch = async (_url, init) => {
      const { id, method } = JSON.parse(String(init?.body));
      if (method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: version,
            capabilities: {},
            serverInfo: { name: "test", version: "1" },
          },
        });
      }
      return Response.json(
        {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Method not found" },
        },
        { status: method === "ping" ? pingStatus : 404 }
      );
    };
    const config = normalizeMCPConformanceConfig({
      serverUrl,
      protocolVersion: "2026-07-28",
      fetchFn,
    });
    const [check] = await runModernChecks(
      { serverUrl, fetchFn, config },
      new Set(["modern-removed-methods-not-found"])
    );
    expect(check?.status).toBe(status);
    if (status === "skipped") expect(check?.skipReason).toBe("not-applicable");
  }
);
