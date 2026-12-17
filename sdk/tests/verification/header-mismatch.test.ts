/**
 * `modern-protocol-version-header-mismatch` against the fixture table Lean
 * checked (`sdk/verification/Conformance/HeaderMismatch.lean`). The rule is
 * awaiting a ruling (PVH-A1): the table's `expected` is the verdict under the
 * reading the SDK uses today, and `contested` marks the fixtures a ruling
 * would change. A fetch stub answers the probe that carries the mismatched
 * `MCP-Protocol-Version` header with the fixture's answer and serves
 * everything else.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { conformanceRuling } from "../../src/conformance-rulings.js";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import { verdict } from "../mcp-conformance/missing-meta-fake-server.js";
import { loadFixtureTable, tableHeader, Verdict } from "./lean-table.js";

const ID = "modern-protocol-version-header-mismatch";
const MISMATCHED_HEADER = "2025-11-25";

const Answer = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("serverError"),
    status: z.number().int(),
    code: z.number().int(),
  }),
  z.object({ kind: z.literal("served"), status: z.number().int() }),
  z.object({ kind: z.literal("bare400"), status: z.literal(400) }),
  z.object({ kind: z.literal("inFront"), status: z.number().int() }),
]);
type Answer = z.infer<typeof Answer>;

const Fixture = z.object({
  id: z.string(),
  protocolVersion: z.enum([
    "2025-03-26",
    "2025-06-18",
    "2025-11-25",
    "2026-07-28",
  ]),
  answer: Answer,
  expected: Verdict,
  contested: z.boolean(),
  ifEitherCode: Verdict,
});
type Fixture = z.infer<typeof Fixture>;

const table = loadFixtureTable(
  "header-mismatch.json",
  z.object({
    ...tableHeader,
    awaitingRuling: z.object({
      id: z.string(),
      currentReading: z.string(),
      alternative: z.string(),
    }),
    fixtures: z.array(Fixture).min(1),
  })
);

const bytes = (text: string) => new TextEncoder().encode(text);
const json = (status: number, payload: unknown) =>
  new Response(bytes(JSON.stringify(payload)), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const resultFor = (method: string, version: string): Record<string, unknown> =>
  method === "initialize"
    ? {
        protocolVersion: version,
        capabilities: {},
        serverInfo: { name: "stub", version: "1.0.0" },
      }
    : {
        resultType: "complete",
        supportedVersions: [version],
        capabilities: {},
        ttlMs: 0,
        cacheScope: "public",
      };

function answerWith(answer: Answer, id: unknown, version: string): Response {
  switch (answer.kind) {
    case "serverError":
      return json(answer.status, {
        jsonrpc: "2.0",
        id,
        error: { code: answer.code, message: "Refused" },
      });
    case "served":
      return json(answer.status, {
        jsonrpc: "2.0",
        id,
        result: resultFor("server/discover", version),
      });
    case "bare400":
      return new Response(null, { status: 400 });
    case "inFront":
      return new Response(bytes("<html><body>gateway</body></html>"), {
        status: answer.status,
        headers: { "Content-Type": "text/html" },
      });
  }
}

function stubFor(fixture: Fixture): typeof fetch {
  return async (_input, init) => {
    if ((init?.method ?? "GET") !== "POST")
      return new Response(null, { status: 405 });
    const headers = new Headers(init?.headers);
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
    if (
      method === "server/discover" &&
      headers.get("mcp-protocol-version") === MISMATCHED_HEADER
    ) {
      return answerWith(fixture.answer, id, fixture.protocolVersion);
    }
    return json(200, {
      jsonrpc: "2.0",
      id,
      result: resultFor(method, fixture.protocolVersion),
    });
  };
}

describe("modern-protocol-version-header-mismatch replays the Lean-checked table", () => {
  it("is the table for this check, awaiting ruling PVH-A1", () => {
    expect(table.check).toBe(ID);
    // The SDK's open ruling names the same readings the Lean model does.
    const ruling = conformanceRuling("PVH-A1");
    expect(ruling.checkId).toBe(ID);
    expect(table.awaitingRuling).toEqual({
      id: ruling.id,
      currentReading: ruling.currentReading,
      alternative: ruling.alternative,
    });
    expect(
      table.fixtures
        .filter((fixture) => fixture.contested)
        .map((fixture) => fixture.id)
    ).toEqual(["rejects-400-unsupported-version"]);
  });

  it.each(table.fixtures)(
    "$id: the SDK reaches the verdict Lean checked, unscored only if contested",
    async (fixture) => {
      const result = await new MCPConformanceTest({
        serverUrl: "http://localhost/mcp",
        protocolVersion: fixture.protocolVersion,
        checkIds: [ID],
        readinessIds: [],
        checkTimeout: 5_000,
        fetchFn: stubFor(fixture),
      }).run();
      const check = result.checks.find((entry) => entry.id === ID);
      expect(verdict(check)).toBe(fixture.expected);
      // Exactly the answers a ruling would change are marked and unscored.
      expect(check?.awaitingRuling).toBe(
        fixture.contested ? "PVH-A1" : undefined
      );
      expect(result.profile?.pendingCheckIds.includes(ID)).toBe(
        fixture.contested
      );
    }
  );
});
