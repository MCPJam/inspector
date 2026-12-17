import { describe, expect, it } from "vitest";
import { diffRoundSkills } from "../src/server-diff.js";
import { roundSkills } from "./fixtures/round-skills.js";

describe("round skill differences", () => {
  it("distinguishes an empty catalog from a delivered or excluded skill", () => {
    const result = diffRoundSkills(roundSkills());
    expect(result.attribution).toBe("unverified");
    expect(result.parent).toEqual({
      status: "changed",
      changedCases: ["search"],
    });
    expect(result.turns[0]?.candidate?.skills).toEqual([]);
    expect(result.turns[0]?.parent?.skills[0]?.delivery).toBe("delivered");
    expect(result.turns[0]?.original?.skills[0]?.delivery).toBe("filtered");
  });

  it.each(["partial", "error"] as const)(
    "does not turn %s discovery into removal",
    (discovery) => {
      const rows = roundSkills();
      for (const turn of rows.candidate.observations)
        turn.discovery = discovery;
      expect(diffRoundSkills(rows).parent).toEqual({
        status: "unknown",
        changedCases: [],
      });
    }
  );

  it("does not pair other models, iterations or turns", () => {
    for (const change of [
      { model: "other" },
      { iterationNumber: 2 },
      { turnIndex: 1 },
      { caseKey: "other" },
    ]) {
      const rows = roundSkills();
      Object.assign(rows.candidate.observations[0]!, change);
      expect(diffRoundSkills(rows).parent).toEqual({
        status: "unknown",
        changedCases: [],
      });
    }
  });

  it("keeps the parent comparison when the original lacks a turn", () => {
    const rows = roundSkills();
    rows.original = { complete: false, observations: [] };
    const result = diffRoundSkills(rows);
    expect(result.parent?.status).toBe("changed");
    expect(result.original?.status).toBe("unknown");
  });

  it("ignores ordering and new private fields, but detects a companion digest change", () => {
    const rows = roundSkills();
    rows.candidate = structuredClone(rows.parent!);
    const turn = rows.candidate.observations[0]!;
    Object.assign(turn, { executionAttemptId: "private" });
    Object.assign(turn.reads[0]!, { contentBase64: "private" });
    const files = turn.skills[0]!.files.reverse();
    Object.assign(files[0]!, { account: "private" });
    const before = diffRoundSkills(rows);
    expect(before.parent?.status).toBe("unchanged");
    expect(JSON.stringify(before)).not.toContain("private");
    files[0]!.digest = "reference-2";
    turn.reads[0]!.digest = "reference-2";
    expect(diffRoundSkills(rows).parent?.status).toBe("changed");
  });

  it("flags a changed file during the run and does not infer a successful read", () => {
    const rows = roundSkills();
    rows.candidate = structuredClone(rows.parent!);
    rows.candidate.observations[0]!.reads[0]!.status = "changed";
    expect(diffRoundSkills(rows).parent?.status).toBe("unknown");
  });

  it("detects version drift, shared file URIs and missing evidence", () => {
    const rows = roundSkills();
    rows.candidate = structuredClone(rows.parent!);
    const later = structuredClone(rows.candidate.observations[0]!);
    later.turnIndex = 1;
    later.skills[0]!.manifestDigest = "version-2";
    rows.candidate.observations.push(later);
    expect(diffRoundSkills(rows).complete).toBe(false);
    rows.candidate.observations = [later];
    later.skills.push({ ...later.skills[0]!, uri: "skill://another/SKILL.md" });
    expect(diffRoundSkills(rows).complete).toBe(false);
    rows.candidate.observations = [];
    expect(diffRoundSkills(rows).complete).toBe(false);
  });

  it("distinguishes an omitted skill from one delivered without a read", () => {
    const rows = roundSkills();
    rows.candidate = structuredClone(rows.original!);
    const turn = rows.candidate.observations[0]!;
    turn.skills[0]!.delivery = "omitted";
    expect(diffRoundSkills(rows).original?.status).toBe("changed");
    turn.skills[0]!.delivery = "delivered";
    expect(diffRoundSkills(rows).parent?.status).toBe("changed");
    expect(diffRoundSkills(rows).turns[0]?.candidate?.reads).toEqual([]);
  });
});
