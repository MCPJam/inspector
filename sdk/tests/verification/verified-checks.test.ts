/**
 * The verified-checks list the SDK ships is current, names only checks the
 * SDK runs, and makes no claim the fixture tables don't back.
 */

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { conformanceProfile } from "../../src/conformance-profile.js";
import {
  VERIFIED_CONFORMANCE_CHECKS,
  verifiedConformanceCheck,
} from "../../src/conformance-verified-checks.js";
import { READINESS_CATALOG } from "../../src/conformance-catalog.js";
import { MCP_CHECK_IDS } from "../../src/mcp-conformance/types.js";
import { MCP_TASKS_CHECK_IDS } from "../../src/tasks-conformance/types.js";

const VERIFICATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../verification"
);

describe("the verified-checks list", () => {
  it("matches the fixture tables and the inventory", () => {
    expect(() =>
      execFileSync("node", ["scripts/verified-checks.mjs", "--check"], {
        cwd: VERIFICATION,
        stdio: "pipe",
      })
    ).not.toThrow();
  });

  it("names only checks and advice the SDK runs", () => {
    const known = new Set<string>([
      ...MCP_CHECK_IDS,
      ...MCP_TASKS_CHECK_IDS,
      ...Object.keys(READINESS_CATALOG),
    ]);
    for (const entry of VERIFIED_CONFORMANCE_CHECKS) {
      expect(known).toContain(entry.checkId);
      expect(entry.advice).toBe(entry.checkId.startsWith("readiness-"));
    }
  });

  it("quotes at least one inventoried rule and has fixtures for every check", () => {
    for (const entry of VERIFIED_CONFORMANCE_CHECKS) {
      expect(entry.fixtures).toBeGreaterThan(0);
      expect(entry.rules.length).toBeGreaterThan(0);
    }
  });

  it("is separate from what the profiles score", () => {
    // Every verified protocol or Tasks check is already scored, and listing it
    // here changes neither profile.
    const scored = new Set<string>([
      ...conformanceProfile("mcp-protocol").scored,
      ...conformanceProfile("mcp-tasks").scored,
    ]);
    for (const entry of VERIFIED_CONFORMANCE_CHECKS) {
      if (!entry.advice) expect(scored).toContain(entry.checkId);
    }
  });

  it("looks a check up by id", () => {
    expect(
      verifiedConformanceCheck("modern-missing-protocol-version-rejected")
    ).toMatchObject({ model: "sdk/verification/Conformance/S237.lean" });
    expect(verifiedConformanceCheck("ping")).toBeUndefined();
  });
});
