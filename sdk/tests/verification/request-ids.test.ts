/**
 * C022 (requests carry a string or integer id) against the table Lean checked
 * (`sdk/verification/Conformance/RequestIds.lean`). The classifier below is
 * first checked against Lean's samples, then applied to every request a full
 * conformance run sends at 2026-07-28 and at 2025-11-25, recorded with the
 * client-rules harness against the dual-era fixture.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { checkRunsOnVersion } from "../../src/mcp-conformance/check-eras.js";
import { MCP_CHECK_IDS } from "../../src/mcp-conformance/types.js";
import {
  buildFetchCorpus,
  isRpcRequest,
  rpcMethodOf,
  rpcOf,
} from "../client-rules/harness.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";
import { loadFixtureTable, tableHeader } from "./lean-table.js";

const Kind = z.enum([
  "string",
  "integer",
  "fractional",
  "null",
  "boolean",
  "object",
  "array",
]);

const table = loadFixtureTable(
  "request-ids.json",
  z.object({
    ...tableHeader,
    allowedKinds: z.array(Kind).min(1),
    fixtures: z
      .array(z.object({ json: z.string(), kind: Kind, allowed: z.boolean() }))
      .min(1),
  })
);

/** The kind of a parsed JSON id, in the table's words. */
function kindOf(value: unknown): z.infer<typeof Kind> {
  if (typeof value === "string") return "string";
  if (typeof value === "number")
    return Number.isInteger(value) ? "integer" : "fractional";
  if (value === null) return "null";
  if (typeof value === "boolean") return "boolean";
  if (Array.isArray(value)) return "array";
  return "object";
}

describe("C022 replays the Lean-checked table", () => {
  it.each(table.fixtures)("classifies $json as Lean does", (sample) => {
    const kind = kindOf(JSON.parse(sample.json));
    expect(kind).toBe(sample.kind);
    expect(table.allowedKinds.includes(kind)).toBe(sample.allowed);
  });

  it.each(["2026-07-28", "2025-11-25"] as const)(
    "every request a full %s run sends has an allowed id",
    async (protocolVersion) => {
      const checks = MCP_CHECK_IDS.filter((id) =>
        checkRunsOnVersion(id, protocolVersion)
      );
      const corpus = await buildFetchCorpus(
        checks,
        createFixtureHandler({ logging: true, apps: true }),
        { protocolVersion }
      );
      const requests = corpus.requests.filter(isRpcRequest);
      expect(requests.length).toBeGreaterThan(checks.length);
      const refused = requests
        .map((request) => ({
          method: rpcMethodOf(request),
          kind: kindOf(rpcOf(request)?.id),
        }))
        .filter(({ kind }) => !table.allowedKinds.includes(kind));
      expect(refused).toEqual([]);
    },
    180_000
  );
});
