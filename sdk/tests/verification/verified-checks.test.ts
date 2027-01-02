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
import { EVENTS_RULE_CHECK_IDS } from "../../src/events-conformance/rule-checks.js";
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
      ...EVENTS_RULE_CHECK_IDS,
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

  it("names every Events rule check: none ships without its Lean model", () => {
    const verified = VERIFIED_CONFORMANCE_CHECKS.map((entry) => entry.checkId);
    expect(verified).toEqual(
      expect.arrayContaining([...EVENTS_RULE_CHECK_IDS])
    );
  });

  it("is separate from what the profiles score", () => {
    // Listing a check here changes neither profile. Every verified protocol or
    // Tasks check is scored, except those a profile ships pending, which are
    // named here so a new one is a deliberate entry: Lean verifies what a check
    // reports, not whether the profile counts it. The Events rule checks are
    // behind a flag and in no profile.
    const pending = new Set(["tasks-undeclared-unknown-task-rejected"]);
    const eventsRules = new Set<string>(EVENTS_RULE_CHECK_IDS);
    const scored = new Set<string>([
      ...conformanceProfile("mcp-protocol").scored,
      ...conformanceProfile("mcp-tasks").scored,
    ]);
    for (const entry of VERIFIED_CONFORMANCE_CHECKS) {
      if (entry.advice || eventsRules.has(entry.checkId)) continue;
      if (pending.has(entry.checkId))
        expect(scored).not.toContain(entry.checkId);
      else expect(scored).toContain(entry.checkId);
    }
    expect(VERIFIED_CONFORMANCE_CHECKS.map((entry) => entry.checkId)).toEqual(
      expect.arrayContaining([...pending])
    );
  });

  it("looks a check up by id", () => {
    expect(
      verifiedConformanceCheck("modern-missing-protocol-version-rejected")
    ).toMatchObject({ model: "sdk/verification/Conformance/S237.lean" });
    expect(verifiedConformanceCheck("ping")).toBeUndefined();
  });
});
