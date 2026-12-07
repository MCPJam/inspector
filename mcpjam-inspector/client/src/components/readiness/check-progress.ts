import type { PlacedFinding } from "@mcpjam/sdk/browser";

type Verdict = Pick<PlacedFinding["finding"], "id" | "class" | "status">;

export function blocker(finding: Verdict): boolean {
  return (
    finding.status === "violated" &&
    (finding.class === "required" || finding.class === "runtime-blocker")
  );
}

export function checkProgress(
  original: readonly Verdict[],
  findings: readonly PlacedFinding[],
) {
  const blockers = new Set(original.filter(blocker).map(({ id }) => id));
  const current = new Map(
    findings
      .filter((entry) => entry.evidenceStatus === "established")
      .map(({ finding }) => [finding.id, finding]),
  );
  return {
    original: blockers.size,
    cleared: [...blockers].filter(
      (id) => current.get(id)?.status === "satisfied",
    ).length,
    added: [...current.values()].filter(
      (finding) => !blockers.has(finding.id) && blocker(finding),
    ).length,
  };
}
