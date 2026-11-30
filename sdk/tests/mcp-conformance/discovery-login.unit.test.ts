import { describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/runner.js";
import type { MCPCheckId } from "../../src/mcp-conformance/types.js";

const checkIds: MCPCheckId[] = [
  "tools-x-mcp-header-declarations-valid",
  "modern-cache-scope-stable-across-pages",
  "modern-resource-not-found-invalid-params",
  "modern-subscription-ack-precedes-notifications",
  "modern-subscription-filter-and-tagging",
];

describe("checks that need authenticated discovery", () => {
  it.each([
    ["missing token", undefined, "could-not-run"],
    ["rejected token", "expired", "could-not-run"],
    ["accepted token with no capabilities", "valid", "not-applicable"],
  ] as const)("%s", async (_label, accessToken, expectedReason) => {
    const methods: string[] = [];
    const result = await new MCPConformanceTest({
      serverUrl: "https://protected.example.test/mcp",
      protocolVersion: "2026-07-28",
      checkIds,
      readinessIds: [],
      accessToken,
      __suppressTelemetry: true,
      fetchFn: async (input, init) => {
        const request = new Request(input, init);
        const { method, id } = await request.json();
        methods.push(method);
        if (request.headers.get("authorization") !== "Bearer valid") {
          return new Response(null, {
            status: 401,
            headers: { "WWW-Authenticate": "Bearer" },
          });
        }
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: {
            resultType: "complete",
            supportedVersions: ["2026-07-28"],
            serverInfo: { name: "protected", version: "1" },
            capabilities: {},
          },
        });
      },
    }).run();

    expect(methods).toEqual(["server/discover"]);
    expect(result.checks.map((check) => check.id).sort()).toEqual(
      [...checkIds].sort()
    );
    for (const check of result.checks) {
      expect(check.skipReason, check.id).toBe(expectedReason);
      if (expectedReason === "could-not-run") {
        expect(check.details).toMatchObject({
          authorizationRequired: true,
          httpStatus: 401,
        });
      }
    }
  });
});
