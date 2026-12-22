/**
 * `post-response-content-type` against the fixture table Lean checked
 * (`sdk/verification/Conformance/PostResponseContentType.lean`). Each fixture
 * runs through the real check with a fetch stub that answers the probe
 * (`initialize` on a 2025 revision, `tools/list` on 2026-07-28) with the
 * fixture's status, content type and body. The stub only frames answers; the
 * verdict comes from the check.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import { verdict } from "../mcp-conformance/missing-meta-fake-server.js";
import { loadFixtureTable, tableHeader, Verdict } from "./lean-table.js";

const ID = "post-response-content-type";

const Fixture = z.object({
  id: z.string(),
  protocolVersion: z.enum([
    "2025-03-26",
    "2025-06-18",
    "2025-11-25",
    "2026-07-28",
  ]),
  status: z.number().int(),
  contentType: z.string(),
  jsonRpcError: z.boolean(),
  unreachable: z.boolean(),
  expected: Verdict,
});
type Fixture = z.infer<typeof Fixture>;

const table = loadFixtureTable(
  "post-response-content-type.json",
  z.object({ ...tableHeader, fixtures: z.array(Fixture).min(1) })
);

const PROBED = new Set(["initialize", "tools/list"]);

const resultFor = (method: string, version: string): Record<string, unknown> =>
  method === "initialize"
    ? {
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: { name: "stub", version: "1.0.0" },
      }
    : method === "server/discover"
      ? {
          resultType: "complete",
          supportedVersions: [version],
          capabilities: { tools: {} },
          ttlMs: 0,
          cacheScope: "public",
        }
      : { resultType: "complete", tools: [], ttlMs: 0, cacheScope: "public" };

/** A body with no automatic Content-Type, so the fixture's header is the only one. */
const bytes = (text: string) => new TextEncoder().encode(text);

function stubFor(fixture: Fixture): typeof fetch {
  return async (_input, init) => {
    if (fixture.unreachable) throw new TypeError("fetch failed");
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
    if (!PROBED.has(method)) {
      return new Response(
        bytes(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: resultFor(method, fixture.protocolVersion),
          })
        ),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    const headers = fixture.contentType
      ? { "Content-Type": fixture.contentType }
      : undefined;
    const ok = fixture.status >= 200 && fixture.status < 300;
    if (!ok && !fixture.jsonRpcError) {
      return new Response(bytes("<html><body>gateway</body></html>"), {
        status: fixture.status,
        headers,
      });
    }
    const payload = fixture.jsonRpcError
      ? { jsonrpc: "2.0", id, error: { code: -32600, message: "Refused" } }
      : {
          jsonrpc: "2.0",
          id,
          result: resultFor(method, fixture.protocolVersion),
        };
    const text =
      fixture.contentType === "text/event-stream"
        ? `event: message\ndata: ${JSON.stringify(payload)}\n\n`
        : JSON.stringify(payload);
    return new Response(bytes(text), { status: fixture.status, headers });
  };
}

describe("post-response-content-type replays the Lean-checked fixture table", () => {
  it("is the table for this check, pinned to the rule's source", () => {
    expect(table.check).toBe(ID);
    expect(table.rules[0]).toMatchObject({
      path: "docs/specification/2025-11-25/basic/transports.mdx",
      lines: "101-103",
    });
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
      const check = result.checks.find((entry) => entry.id === ID);
      expect(verdict(check)).toBe(fixture.expected);
    }
  );
});
