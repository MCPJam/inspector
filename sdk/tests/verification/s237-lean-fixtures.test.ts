/**
 * S237 against the fixture table Lean checked (MACR-65, plan step I1).
 *
 * `sdk/verification/Conformance/S237.lean` proves that every fixture's
 * expected verdict follows from the 2026-07-28 rule, and
 * `lake exe export-fixtures` writes the table this test reads. Here each
 * fixture runs through the real check against the controlled fake server, and
 * the run must show the verdict, requests and answer the table records. The
 * hand-written S237 tests in `missing-protocol-version.integration.test.ts`
 * stay: they pin messages and details the Lean model does not cover.
 */

import { describe, expect, it } from "vitest";
import type { MCPCheckId } from "../../src/mcp-conformance/index.js";
import { MISSING_PROTOCOL_VERSION_PROBE_IDS } from "../../src/mcp-conformance/checks/missing-protocol-version.js";
import {
  probesOf,
  runAgainstFakeServer,
} from "../mcp-conformance/missing-meta-fake-server.js";
import {
  evidenceOf,
  loadFixtureTable,
  probeShape,
  runEvidence,
  toFakeServerOptions,
} from "./lean-fixtures.js";

const ID: MCPCheckId = "modern-missing-protocol-version-rejected";
const table = loadFixtureTable("s237.json");

describe("S237 replays the Lean-checked fixture table", () => {
  it("is the table for this check, pinned to the rule's source", () => {
    expect(table.check).toBe(ID);
    expect(table.rule).toMatchObject({
      path: "docs/specification/2026-07-28/basic/index.mdx",
      lines: "381-383",
    });
  });

  it.each(table.fixtures)(
    "$id: the SDK reaches the verdict Lean checked",
    async (fixture) => {
      const { check, sent } = await runAgainstFakeServer(
        ID,
        toFakeServerOptions(fixture)
      );
      const probes = probesOf(sent, MISSING_PROTOCOL_VERSION_PROBE_IDS);
      expect(runEvidence(check, probes)).toEqual(evidenceOf(fixture));
    }
  );

  it.each(table.fixtures.filter((fixture) => fixture.probes > 0))(
    "$id: every probe is the request the Lean model assumes",
    async (fixture) => {
      const { sent } = await runAgainstFakeServer(
        ID,
        toFakeServerOptions(fixture)
      );
      const probes = probesOf(sent, MISSING_PROTOCOL_VERSION_PROBE_IDS);
      const shapes = probes.map(probeShape);
      expect(shapes.length).toBeGreaterThan(0);
      for (const shape of shapes) {
        expect(shape).toEqual({ ...table.probe, method: shape.method });
      }
      expect(shapes[0]?.method).toBe(table.probe.method);
    }
  );
});
