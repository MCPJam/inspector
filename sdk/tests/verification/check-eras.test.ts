/**
 * Which protocol checks apply at which revision, against the table Lean
 * checked (`sdk/verification/Conformance/CheckEras.lean`): every check and
 * revision pair, through the SDK's `checkRunsOnVersion` and the run-time
 * not-applicable gate. A check id the table doesn't list fails here, so a new
 * check can't skip the model.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CHECK_ERAS,
  checkRunsOnVersion,
  PROTOCOL_VERSION_ERAS,
} from "../../src/mcp-conformance/check-eras.js";
import { notApplicableMessage } from "../../src/mcp-conformance/checks/helpers.js";
import {
  MCP_CHECK_IDS,
  type MCPCheckId,
} from "../../src/mcp-conformance/types.js";
import { loadFixtureTable, tableHeader } from "./lean-table.js";

const VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;
const Version = z.enum(VERSIONS);
const CheckId = z.enum(MCP_CHECK_IDS);

const Row = z.object({
  id: CheckId,
  eras: z.array(z.enum(["legacy", "modern"])).min(1),
  appliesAt: z.array(Version),
});

const table = loadFixtureTable(
  "check-eras.json",
  z.object({ ...tableHeader, fixtures: z.array(Row).min(1) })
);

describe("check applicability replays the Lean-checked table", () => {
  it("lists every protocol check exactly once", () => {
    const ids: MCPCheckId[] = table.fixtures.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...MCP_CHECK_IDS].sort());
  });

  it.each(table.fixtures)(
    "$id: the SDK applies it at the revisions Lean checked",
    (row) => {
      expect([...CHECK_ERAS[row.id]]).toEqual(row.eras);
      for (const version of VERSIONS) {
        const applies = row.appliesAt.includes(version);
        expect([version, checkRunsOnVersion(row.id, version)]).toEqual([
          version,
          applies,
        ]);
        const message = notApplicableMessage(
          row.id,
          PROTOCOL_VERSION_ERAS[version],
          version
        );
        expect([version, message === undefined]).toEqual([version, applies]);
      }
    }
  );
});
