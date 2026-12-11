import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * Guards the swarm judge presentation helpers: the wide-shape guard, the
 * per-session badge states (completed / running / failed / absent), and the
 * run summary. Heavy SwarmsTab deps are stubbed — these helpers are
 * pure of Convex state.
 */
vi.mock("convex/react", () => ({
  useQuery: () => undefined,
  useMutation: () => vi.fn(),
  usePaginatedQuery: () => ({
    results: [],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
}));
vi.mock(
  "@/components/connection/share-usage/ShareUsageThreadDetail",
  () => ({ ShareUsageThreadDetail: () => null }),
);

import {
  SessionGoalScoreBadge,
  toSessionGoalScore,
} from "../SwarmsTab";
import { runSummaryLine } from "../journey-run-format";

describe("toSessionGoalScore (wide-shape guard)", () => {
  it("rejects absent, unknown-status, and malformed completed records", () => {
    expect(toSessionGoalScore(undefined)).toBeUndefined();
    expect(toSessionGoalScore({ status: "bogus" })).toBeUndefined();
    expect(toSessionGoalScore({ status: "completed" })).toBeUndefined();
    expect(
      toSessionGoalScore({ status: "completed", score: Number.NaN }),
    ).toBeUndefined();
    // A completed record with a non-boolean `passed` must NOT degrade to
    // "below threshold" — it's rejected outright.
    expect(
      toSessionGoalScore({ status: "completed", score: 0.9 }),
    ).toBeUndefined();
    expect(
      toSessionGoalScore({
        status: "completed",
        score: 0.9,
        passed: "yes" as unknown as boolean,
      }),
    ).toBeUndefined();
  });

  it("accepts the three valid statuses", () => {
    expect(toSessionGoalScore({ status: "running" })?.status).toBe("running");
    expect(toSessionGoalScore({ status: "failed", error: "x" })?.status).toBe(
      "failed",
    );
    expect(
      toSessionGoalScore({ status: "completed", score: 0.8, passed: true })
        ?.score,
    ).toBe(0.8);
  });
});

describe("SessionGoalScoreBadge", () => {
  it("renders score + verdict for a completed record", () => {
    render(
      <SessionGoalScoreBadge
        goalScore={{ status: "completed", score: 0.82, passed: true }}
      />,
    );
    expect(screen.getByText(/82%/)).toBeInTheDocument();
    expect(screen.getByText(/meets goal/)).toBeInTheDocument();
  });

  it("renders 'below threshold' for a completed failing record", () => {
    render(
      <SessionGoalScoreBadge
        goalScore={{ status: "completed", score: 0.4, passed: false }}
      />,
    );
    expect(screen.getByText(/below threshold/)).toBeInTheDocument();
  });

  it("renders judging… while running and 'judge unavailable' on failure (never hidden)", () => {
    const { rerender } = render(
      <SessionGoalScoreBadge goalScore={{ status: "running" }} />,
    );
    expect(screen.getByText(/judging…/)).toBeInTheDocument();
    rerender(
      <SessionGoalScoreBadge
        goalScore={{ status: "failed", error: "spend_cap_exceeded" }}
      />,
    );
    expect(screen.getByText(/judge unavailable/)).toBeInTheDocument();
  });

  it("renders nothing for absent or malformed records", () => {
    const { container } = render(<SessionGoalScoreBadge goalScore={undefined} />);
    expect(container).toBeEmptyDOMElement();
    const { container: c2 } = render(
      <SessionGoalScoreBadge goalScore={{ status: "??" }} />,
    );
    expect(c2).toBeEmptyDOMElement();
  });
});

describe("runSummaryLine", () => {
  it("separates completed execution, judge passes, and the partial score", () => {
    expect(
      runSummaryLine({
        summary: { total: 1, succeeded: 1, failed: 0, rateLimited: 0 },
        goalScoreSummary: { gradedCount: 1, passedCount: 0, avgScore: 0.72 },
      }),
    ).toBe("1/1 sessions completed · goal judge: 0/1 passed (72% avg score)");
  });

  it("does not report a judge result for an ungraded run", () => {
    expect(
      runSummaryLine({
        summary: { total: 2, succeeded: 1, failed: 1, rateLimited: 0 },
        goalScoreSummary: { gradedCount: 0, passedCount: 0, avgScore: null },
      }),
    ).toBe("1/2 sessions completed · 1 failed to complete");
  });
});
