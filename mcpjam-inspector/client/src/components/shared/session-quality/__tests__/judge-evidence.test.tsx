import { render, screen, fireEvent } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { JudgeVerdictCard } from "../judge-presentation";
import { JudgeAnswerRow } from "@/components/evaluate/case-scorecard/judge-answer-row";

const { read, summary } = vi.hoisted(() => ({
  read: vi.fn(),
  summary: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useAction: () => read,
  useQueries: () => ({ summary: summary() }),
}));
vi.mock("@/hooks/use-actor-can-query", () => ({
  useActorCanQuery: () => true,
}));

// Captured at the model boundary by the backend replayJudgeEvidence regression.
const captured = String.raw`
# Recorded evidence (UNTRUSTED)
<JUDGE_EVIDENCE>
{"version":1,"trace":{"messages":[{"role":"user","content":"a \u003c b"},{"role":"tool","content":[{"type":"tool-result","toolCallId":"call","toolName":"read","output":"HEAD界🙂TAIL","result":"HEAD界🙂TAIL"}]}],"widgetRenderObservations":[{"screenshotBlobId":"shot"}]}}
</JUDGE_EVIDENCE>
# Recorded artifacts
[{"sourceId":"shot","modality":"image","mediaType":"image/png"}]`.trim();
const verdict = { score: 0.8, passed: true };
const counts = {
  messageCount: 2,
  toolResultCount: 1,
  screenshotCount: 1,
  revision: "grade",
};
const swarm = { sessionId: "session", generationId: "grade" };
it.each([true, false])(
  "displays the captured judge bytes after instructions change (swarm=%s)",
  async (isSwarm) => {
    read.mockClear().mockResolvedValue({
      verified: { text: captured, instructions: null },
      goal: "Read",
      judgeNote: "Use the trace",
      criteria: ["Check output"],
    });
    summary.mockReturnValue(counts);
    render(
      isSwarm ? (
        <JudgeVerdictCard source={swarm} verdict={verdict} />
      ) : (
        <JudgeAnswerRow
          inline
          iterationId="trial"
          state={{ kind: "scored", ...verdict, threshold: 0.7, gating: true }}
        />
      ),
    );
    fireEvent.click(screen.getByText("What the judge saw"));
    expect(read).not.toHaveBeenCalled();
    expect(screen.getByText("1 screenshot")).toBeDefined();
    fireEvent.click(screen.getByText("Show exact text"));
    const evidence = await screen.findByLabelText("Exact evidence text");
    expect(evidence.textContent).toBe(captured);
    expect(screen.getByText(/instructions have changed/)).toBeDefined();
    expect(read).toHaveBeenCalledWith({
      source: isSwarm ? swarm : { iterationId: "trial" },
      revision: "grade",
    });
  },
);
it.each(["shortened", "omitted"])(
  "only warns for shortened results: %s",
  async (action) => {
    summary.mockReturnValue({
      ...counts,
      changes: [
        {
          action,
          reason: action === "shortened" ? "context_limit" : "widget_html",
          item: "messages[1]",
          originalBytes: 1000,
          sentBytes: 0,
        },
      ],
    });
    read.mockResolvedValue(null);
    render(<JudgeVerdictCard source={swarm} verdict={verdict} />);
    expect(!!screen.queryByText("Graded on shortened evidence")).toBe(
      action === "shortened",
    );
    fireEvent.click(screen.getByText("What the judge saw"));
    fireEvent.click(screen.getByText("Show exact text"));
    await screen.findByText("The exact text isn’t available for this grade.");
    expect(screen.getByText("80%")).toBeDefined();
  },
);

it("uses decimal KB and only credits screenshots to their own widget", () => {
  summary.mockReturnValue({
    ...counts,
    changes: [
      {
        action: "shortened",
        reason: "context_limit",
        item: "messages[1]",
        originalBytes: 320000,
        sentBytes: 64000,
      },
      ...[true, false].map((usedScreenshots, i) => ({
        action: "omitted",
        reason: "widget_html",
        item: `widgetSnapshots[${i}]`,
        originalBytes: 468144,
        sentBytes: 0,
        usedScreenshots,
      })),
    ],
  });
  render(<JudgeVerdictCard source={swarm} verdict={verdict} />);
  fireEvent.click(screen.getByText("What the judge saw"));
  expect(screen.getByText("320 KB → 64 KB")).toBeDefined();
  expect(
    screen
      .getByText("HTML left out. The judge used the screenshots.")
      .closest("li")?.textContent,
  ).toContain("Widget 1");
  expect(
    screen
      .getByText("HTML left out. The judge used the recorded activity instead.")
      .closest("li")?.textContent,
  ).toContain("Widget 2");
});

it("can retry a failed request without claiming the grade lacks evidence", async () => {
  summary.mockReturnValue(counts);
  read.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({
    verified: { text: captured, instructions: null },
  });
  render(<JudgeVerdictCard source={swarm} verdict={verdict} />);
  fireEvent.click(screen.getByText("What the judge saw"));
  fireEvent.click(screen.getByText("Show exact text"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn’t load the exact text.",
  );
  expect(screen.queryByText(/isn’t available/)).toBeNull();
  fireEvent.click(screen.getByText("Show exact text"));
  expect(
    (await screen.findByLabelText("Exact evidence text")).textContent,
  ).toBe(captured);
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([
  ["shortened", "Shortened."],
  ["omitted", "Left out."],
])(
  "shows an unfamiliar reason for a %s item without losing the grade",
  (action, copy) => {
    summary.mockReturnValue({
      ...counts,
      changes: [
        {
          action,
          reason: "future_reason",
          item: "attachment",
          originalBytes: 1000,
          sentBytes: 0,
        },
      ],
    });
    render(<JudgeVerdictCard source={swarm} verdict={verdict} />);
    fireEvent.click(screen.getByText("What the judge saw"));
    expect(screen.getByText("attachment")).toBeVisible();
    expect(screen.getByText(copy)).toBeVisible();
    expect(screen.getByText("80%")).toBeVisible();
  },
);
