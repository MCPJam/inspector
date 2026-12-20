/**
 * `modern-cache-hint-values-valid` against the fixture table Lean checked
 * (`sdk/verification/Conformance/CacheHintValues.lean`). A fetch stub serves
 * a 2026-07-28 server that advertises tools only, so the check inspects
 * `server/discover` (valid hints) and `tools/list` (the fixture's hints).
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import { verdict } from "../mcp-conformance/missing-meta-fake-server.js";
import { loadFixtureTable, tableHeader, Verdict } from "./lean-table.js";

const ID = "modern-cache-hint-values-valid";

const TtlValue = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("number"), value: z.number() }),
    z.object({ kind: z.literal("string"), value: z.string() }),
  ])
  .nullable();

const Fixture = z.object({
  id: z.string(),
  protocolVersion: z.enum([
    "2025-03-26",
    "2025-06-18",
    "2025-11-25",
    "2026-07-28",
  ]),
  ttlMs: TtlValue,
  cacheScope: z.string().nullable(),
  expected: Verdict,
});
type Fixture = z.infer<typeof Fixture>;

const table = loadFixtureTable(
  "cache-hint-values.json",
  z.object({ ...tableHeader, fixtures: z.array(Fixture).min(1) })
);

const json = (payload: unknown) =>
  new Response(new TextEncoder().encode(JSON.stringify(payload)), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

/** The hints the fixture puts on `tools/list`, with null meaning "left out". */
function hintsOf(fixture: Fixture): Record<string, unknown> {
  return {
    ...(fixture.ttlMs ? { ttlMs: fixture.ttlMs.value } : {}),
    ...(fixture.cacheScope !== null ? { cacheScope: fixture.cacheScope } : {}),
  };
}

function stubFor(fixture: Fixture): typeof fetch {
  return async (_input, init) => {
    if ((init?.method ?? "GET") !== "POST")
      return new Response(null, { status: 405 });
    const body: unknown = JSON.parse(
      typeof init?.body === "string" ? init.body : "{}"
    );
    const request = typeof body === "object" && body !== null ? body : {};
    const id = "id" in request ? request.id : undefined;
    const method =
      "method" in request && typeof request.method === "string"
        ? request.method
        : "";
    if (id === undefined) return new Response(null, { status: 202 });
    const version = fixture.protocolVersion;
    if (method === "initialize") {
      return json({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: version,
          capabilities: { tools: {} },
          serverInfo: { name: "stub", version: "1.0.0" },
        },
      });
    }
    if (method === "server/discover") {
      return json({
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "complete",
          supportedVersions: [version],
          capabilities: { tools: {} },
          serverInfo: { name: "stub", version: "1.0.0" },
          ttlMs: 60000,
          cacheScope: "public",
        },
      });
    }
    if (method === "tools/list") {
      return json({
        jsonrpc: "2.0",
        id,
        result: { resultType: "complete", tools: [], ...hintsOf(fixture) },
      });
    }
    return json({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "Method not found" },
    });
  };
}

describe("modern-cache-hint-values-valid replays the Lean-checked fixture table", () => {
  it("is the table for this check, pinned to both caching sentences", () => {
    expect(table.check).toBe(ID);
    expect(table.rules.map((rule) => rule.lines)).toEqual(["43-44", "60-60"]);
  });

  it.each(table.fixtures)(
    "$id: the SDK reaches the verdict Lean checked",
    async (fixture) => {
      const result = await new MCPConformanceTest({
        serverUrl: "http://localhost/mcp",
        protocolVersion: fixture.protocolVersion,
        checkIds: [ID],
        readinessIds: [],
        checkTimeout: 5_000,
        fetchFn: stubFor(fixture),
      }).run();
      expect(verdict(result.checks.find((entry) => entry.id === ID))).toBe(
        fixture.expected
      );
    }
  );
});
