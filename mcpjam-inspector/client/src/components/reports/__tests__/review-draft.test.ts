import { describe, expect, it } from "vitest";
import { acmeNotesDraft } from "@/shared/__fixtures__/evaluation-report";
import {
  NO_ANSWERS,
  reviewBlockers,
  reviewBody,
  summarizeReview,
  type ReviewAnswers,
} from "../review-draft";

const agree = { agrees: true, note: "" };
const disagree = (note = "") => ({ agrees: false, note });

function review(answers: Partial<ReviewAnswers> = {}) {
  const document = acmeNotesDraft();
  const summary = summarizeReview(document, { ...NO_ANSWERS, ...answers });
  return { summary, blockers: reviewBlockers(document, summary) };
}

describe("summarizeReview", () => {
  it("names each sampled and flagged session by goal, client and persona", () => {
    const { summary } = review();
    expect(
      summary.sample.map(({ runId, goal, client, persona, session }) => ({
        runId,
        goal,
        client,
        persona,
        session: session?.id,
      })),
    ).toEqual([
      {
        runId: "run-1",
        goal: "Create a meeting note",
        client: "Test Client A",
        persona: "Team writer",
        session: "session_run-1",
      },
      {
        runId: "run-2",
        goal: "Create a meeting note",
        client: "Test Client B",
        persona: "Team writer",
        session: "session_run-2",
      },
    ]);
    expect(summary.flagged).toMatchObject([
      { runId: "run-2", reason: "Renamed a note it didn't create." },
    ]);
    expect(summary.unrated.map(({ id }) => id)).toEqual(["finding-2"]);
    expect(summary.pending).toBe(4);
  });

  it("counts disagreements and blocks at two", () => {
    expect(review({ verdicts: { "run-1": disagree() } }).summary).toMatchObject(
      { disagreements: 1, blocked: false },
    );
    expect(
      review({ verdicts: { "run-1": disagree(), "run-2": disagree() } })
        .summary,
    ).toMatchObject({ disagreements: 2, blocked: true });
  });
});

describe("reviewBlockers", () => {
  it("lists what is left, a flagged session included", () => {
    expect(review().blockers).toEqual([
      "Answer 2 sampled verdicts.",
      "Keep or exclude 1 flagged session.",
      "Set a severity for 1 finding.",
    ]);
  });

  it("puts too many disagreements first", () => {
    const { blockers } = review({
      verdicts: { "run-1": disagree(), "run-2": disagree() },
    });
    expect(blockers[0]).toBe(
      "With 2 or more disagreements, this draft can't be published. Re-draft it instead.",
    );
  });

  it("requires a fresh sample when an excluded verdict can be replaced", () => {
    const document = acmeNotesDraft();
    if (!document.review) throw new Error("Missing fixture review");
    for (let i = 0; i < 9; i++) {
      const id = `extra-${i}`;
      document.runs.push({ ...document.runs[0], id });
      if (i < 8)
        document.review.verdictSample.push({
          runId: id,
          agrees: null,
          note: null,
        });
    }
    const summary = summarizeReview(document, {
      ...NO_ANSWERS,
      flags: { "run-2": "exclude" },
    });
    expect(reviewBlockers(document, summary)).toContain(
      "Re-draft to review a replacement for the excluded verdict.",
    );
  });

  it("has nothing to say once every item is answered", () => {
    expect(
      review({
        verdicts: { "run-1": agree, "run-2": disagree() },
        flags: { "run-2": "keep" },
        severities: { "finding-2": "Critical" },
      }).blockers,
    ).toEqual([]);
  });
});

describe("reviewBody", () => {
  const answers: Partial<ReviewAnswers> = {
    verdicts: { "run-1": agree, "run-2": disagree("  Wrong folder.  ") },
    flags: { "run-2": "exclude" },
    severities: { "finding-2": "Critical" },
  };

  it("sends every answer on approval, with notes trimmed and empty ones left out", () => {
    expect(reviewBody(review(answers).summary, "approve")).toEqual({
      verdicts: [
        { runId: "run-1", agrees: true },
        { runId: "run-2", agrees: false, note: "Wrong folder." },
      ],
      exclusions: [
        {
          runId: "run-2",
          category: "test_setup",
          reason: "Renamed a note it didn't create.",
        },
      ],
      severities: [{ findingId: "finding-2", severity: "Critical" }],
    });
  });

  it("keeps exclusions and severities on a re-draft, not the old sample", () => {
    expect(reviewBody(review(answers).summary, "redraft")).toEqual({
      exclusions: [
        {
          runId: "run-2",
          category: "test_setup",
          reason: "Renamed a note it didn't create.",
        },
      ],
      severities: [{ findingId: "finding-2", severity: "Critical" }],
    });
  });

  it("sends nothing when nothing was answered or kept", () => {
    expect(
      reviewBody(review({ flags: { "run-2": "keep" } }).summary, "approve"),
    ).toBeUndefined();
  });
});
