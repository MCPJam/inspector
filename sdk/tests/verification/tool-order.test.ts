/**
 * `readiness-tool-order-deterministic` against the fixture table Lean checked
 * (`sdk/verification/Conformance/ToolOrder.lean`). A SHOULD is advice: the
 * run reports it met (`passedAdvice`), warns (`readiness`) or says nothing.
 * Each fixture's two listings are served by `tests/support/tool-order-fixture.ts`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  MCPConformanceTest,
  type MCPConformanceResult,
} from "../../src/mcp-conformance/index.js";
import { serveToolListings } from "../support/tool-order-fixture.js";
import { loadFixtureTable, tableHeader } from "./lean-table.js";

const ID = "readiness-tool-order-deterministic";

const Fixture = z.object({
  id: z.string(),
  protocolVersion: z.enum([
    "2025-03-26",
    "2025-06-18",
    "2025-11-25",
    "2026-07-28",
  ]),
  first: z.array(z.string()),
  second: z.array(z.string()),
  expected: z.enum(["met", "warning", "not-checked"]),
});

const table = loadFixtureTable(
  "tool-order.json",
  z.object({ ...tableHeader, fixtures: z.array(Fixture).min(1) })
);

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** How the run reported the advice, in the table's words. */
function adviceOf(result: MCPConformanceResult): string {
  if (result.passedAdvice?.some((advice) => advice.id === ID)) return "met";
  if (result.readiness.some((warning) => warning.id === ID)) return "warning";
  return "not-checked";
}

describe("readiness-tool-order-deterministic replays the Lean-checked table", () => {
  it("is the table for this advice, pinned to the SHOULD", () => {
    expect(table.check).toBe(ID);
    expect(table.rules[0]).toMatchObject({
      path: "docs/specification/2026-07-28/server/tools.mdx",
      lines: "71-72",
    });
  });

  it.each(table.fixtures)(
    "$id: the run reports the advice Lean checked",
    async (fixture) => {
      const served = await serveToolListings(fixture);
      closers.push(served.close);
      const result = await new MCPConformanceTest({
        serverUrl: served.url,
        protocolVersion: fixture.protocolVersion,
        // The advice is collected on the client session, which a pinned run
        // only opens when a client check is selected.
        checkIds: ["server-initialize"],
        readinessIds: [ID],
        checkTimeout: 10_000,
      }).run();
      expect(adviceOf(result)).toBe(fixture.expected);
    }
  );
});
