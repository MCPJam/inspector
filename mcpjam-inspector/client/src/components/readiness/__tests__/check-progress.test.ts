import { describe, expect, it } from "vitest";
import type { PlacedFinding } from "@mcpjam/sdk/browser";
import { checkProgress } from "../check-progress";
import { finding } from "./readiness-fixtures";

function verdict(
  id: string,
  status: PlacedFinding["finding"]["status"],
  evidenceStatus: PlacedFinding["evidenceStatus"] = "established",
): PlacedFinding {
  return { step: "listing", evidenceStatus, finding: finding(id, { status }) };
}

describe("check progress", () => {
  it("shows a clear and a new blocker when the blocker total stays the same", () => {
    expect(
      checkProgress(
        [finding("fixed"), finding("still-blocking")],
        [
          verdict("still-blocking", "violated"),
          verdict("new-blocker", "violated"),
          verdict("fixed", "satisfied"),
        ],
      ),
    ).toEqual({ original: 2, cleared: 1, added: 1 });
  });

  it("does not treat a missing, skipped, stale, or inapplicable check as cleared", () => {
    expect(
      checkProgress(
        [
          finding("missing"),
          finding("skipped"),
          finding("stale"),
          finding("irrelevant"),
        ],
        [
          verdict("skipped", "not-evaluated", "blocked"),
          verdict("stale", "satisfied", "stale"),
          verdict("irrelevant", "not-applicable"),
          verdict("unverified-new", "violated", "stale"),
        ],
      ),
    ).toEqual({ original: 4, cleared: 0, added: 0 });
  });

  it("ignores advisory failures", () => {
    const advisory = finding("advisory", { class: "heuristic" });
    expect(
      checkProgress(
        [advisory],
        [{ ...verdict(advisory.id, "violated"), finding: advisory }],
      ),
    ).toEqual({ original: 0, cleared: 0, added: 0 });
  });
});
