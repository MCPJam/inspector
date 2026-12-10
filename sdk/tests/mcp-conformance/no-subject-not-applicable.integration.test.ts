/**
 * Two checks with nothing to grade (catalog 7.S1, 8.S2; new bug 34).
 *
 * An empty tool list is allowed (2026-07-28 `server/tools.mdx:62-63`) and
 * `x-mcp-header` is optional (`server/tools.mdx:297-298`). With no tool, Tool
 * Input Schemas Valid has no schema to check; with no `x-mcp-header`, the
 * declarations check has no declaration. A pass there certifies nothing, so
 * both are not applicable, the same verdict the output-schema check gives
 * when no tool declares an `outputSchema`.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

function byId(checks: MCPCheckResult[], id: MCPCheckId): MCPCheckResult {
  const found = checks.find((check) => check.id === id);
  if (!found) throw new Error(`check ${id} not found`);
  return found;
}

/** Runs `id` against the dual-era fixture with its `tools/list` rewritten. */
async function run(
  id: MCPCheckId,
  protocolVersion: string,
  tools: (listed: Array<Record<string, unknown>>) => unknown[]
): Promise<MCPCheckResult> {
  const handler = createFixtureHandler();
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion,
    checkIds: [id],
    readinessIds: [],
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      const body =
        request.method === "POST" ? await request.clone().json() : {};
      const response = await handler.fetch(request);
      if (body.method !== "tools/list") return response;
      // The 2025 path answers on an event stream; read the one message either way.
      const text = await response.text();
      const data = text.split("\n").find((line) => line.startsWith("data:"));
      const answer = JSON.parse(data ? data.slice("data:".length) : text);
      answer.result.tools = tools(answer.result.tools);
      const headers = new Headers(response.headers);
      headers.set("content-type", "application/json");
      headers.delete("content-length");
      return Response.json(answer, { headers });
    },
  }).run();
  return byId(result.checks, id);
}

const NONE = () => [];

describe("Tool Input Schemas Valid with no tool (7.S1)", () => {
  it.each(["2025-11-25", "2026-07-28"])(
    "is not applicable when %s lists no tools",
    async (protocolVersion) => {
      const check = await run(
        "tools-input-schemas-valid",
        protocolVersion,
        NONE
      );
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
      expect(check.error?.message).toMatch(/lists no tools/);
    }
  );

  it("still passes a server that lists tools", async () => {
    const check = await run(
      "tools-input-schemas-valid",
      "2026-07-28",
      (listed) => listed
    );
    expect(check.status).toBe("passed");
  });
});

describe("x-mcp-header Declarations Valid with no declaration (8.S2)", () => {
  const ID: MCPCheckId = "tools-x-mcp-header-declarations-valid";

  it("is not applicable when no tool declares x-mcp-header", async () => {
    // The fixture's tools declare none.
    const check = await run(ID, "2026-07-28", (listed) => listed);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      details: { declaringTools: 0 },
    });
    expect(check.error?.message).toMatch(/No tool declares x-mcp-header/);
  });

  it("is not applicable when the server lists no tools", async () => {
    const check = await run(ID, "2026-07-28", NONE);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("still passes a valid declaration", async () => {
    const check = await run(ID, "2026-07-28", () => [
      {
        name: "region",
        inputSchema: {
          type: "object",
          properties: { region: { type: "string", "x-mcp-header": "Region" } },
        },
      },
    ]);
    expect(check).toMatchObject({
      status: "passed",
      details: { declaringTools: 1 },
    });
  });
});
