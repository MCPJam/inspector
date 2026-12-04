import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPConformanceConfig,
} from "../../src/mcp-conformance/index.js";

const ADVICE = "readiness-no-session-id";
const base = {
  serverUrl: "http://localhost/mcp",
  checkIds: ["modern-no-session-id"],
  readinessIds: [ADVICE],
  __suppressTelemetry: true,
} satisfies Partial<MCPConformanceConfig>;

describe("session ID advice", () => {
  it.each(["2025-03-26", "2025-06-18", "2025-11-25"] as const)(
    "skips %s without sending a request",
    async (protocolVersion) => {
      let calls = 0;
      const result = await new MCPConformanceTest({
        ...base,
        protocolVersion,
        fetchFn: async () => {
          calls++;
          throw new Error("unexpected request");
        },
      }).run();
      expect(calls).toBe(0);
      expect(result.readiness).toEqual([]);
      expect(result.passedAdvice).toBeUndefined();
    }
  );

  it.each([false, true])(
    "grades only positive header evidence on a 401 (header present: %s)",
    async (present) => {
      const result = await new MCPConformanceTest({
        ...base,
        protocolVersion: "2026-07-28",
        fetchFn: async () =>
          new Response(null, {
            status: 401,
            headers: present ? { "mcp-session-id": "private" } : {},
          }),
      }).run();
      expect(result.readiness.map((item) => item.id)).toEqual(
        present ? [ADVICE] : []
      );
      expect(result.passedAdvice).toBeUndefined();
    }
  );
});
