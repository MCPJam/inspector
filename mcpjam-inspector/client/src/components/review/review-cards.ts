import type { FixIn, Finding, Suggestion } from "./review-api";

/** One thing to decide in the sort step: a pipeline suggestion or a proposed finding. */
export type SortCard = {
  id: string;
  title: string;
  source: "pipeline" | "agent" | "member";
  lines: { label: string; text: string }[];
  sessionCount: number;
  status: "open" | "accepted" | "dismissed";
  fixIn?: FixIn;
  /** The finding row to decide, or the suggestion that has no row yet. */
  findingId?: string;
  suggestionId?: string;
  /** The row to undo. Absent while nothing is decided. */
  decidedId?: string;
};

export function buildCards(
  suggestions: Suggestion[],
  findings: Finding[],
): SortCard[] {
  const mine = findings
    .filter((f) => f.source !== "pipeline" && f.status !== "merged")
    .map<SortCard>((f) => ({
      id: f._id,
      title: f.title,
      source: f.source,
      lines: f.definition ? [{ label: "What", text: f.definition }] : [],
      sessionCount: f.sessionIds.length,
      status:
        f.status === "accepted"
          ? "accepted"
          : f.status === "dismissed"
            ? "dismissed"
            : "open",
      fixIn: f.fixIn,
      findingId: f._id,
      decidedId: f.status === "proposed" ? undefined : f._id,
    }));
  const guesses = suggestions.map<SortCard>((s) => {
    const d = s.decision;
    return {
      id: `suggestion:${s.id}`,
      title: s.title,
      source: "pipeline",
      lines: [
        ...(s.rootCause ? [{ label: "Likely cause", text: s.rootCause }] : []),
        { label: "Suggested fix", text: s.recommendation },
      ],
      sessionCount: s.affected.length,
      status:
        d?.status === "accepted"
          ? "accepted"
          : d?.status === "dismissed"
            ? "dismissed"
            : "open",
      fixIn: d?.fixIn,
      suggestionId: s.id,
      decidedId: d?._id,
    };
  });
  return [...mine, ...guesses];
}

export const sourceLabel = (source: SortCard["source"]) =>
  source === "pipeline"
    ? "Suggested by MCPJam"
    : source === "agent"
      ? "Proposed by an agent"
      : "Added from your notes";
