import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/climbs/ClimbFromRunButton", () => ({
  ClimbFromRunAction: () => null,
}));

import { ResultStep } from "../review-result";
import type { SortCard } from "../review-cards";

const accepted: SortCard = {
  id: "f1",
  title: "Unindexed repository reported as nonexistent",
  source: "agent",
  lines: [],
  sessionCount: 3,
  status: "accepted",
  fixIn: "server",
};

const result = (noteCount: number) =>
  render(
    <ResultStep cards={[accepted]} noteCount={noteCount} onBackToSort={() => {}} runId="r1" />,
  );

describe("ResultStep", () => {
  it("offers experiments only for accepted server findings with a decision", () => {
    const action = vi.fn((id: string) => <button>{id}</button>);
    render(<ResultStep
      cards={[
        accepted,
        { ...accepted, id: "two", decidedId: "server" },
        { ...accepted, id: "three", decidedId: "other", fixIn: "client" },
        { ...accepted, id: "four", decidedId: "ignored", status: "dismissed" },
      ]}
      projectId="project" suiteId="suite" runId="run" noteCount={0}
      onBackToSort={() => {}} findingAction={action}
    />);
    expect(action).toHaveBeenCalledExactlyOnceWith("server");
  });

  it("says how many notes stay on their sessions", () => {
    result(2);
    expect(screen.getByText("2 notes stay on their sessions.")).toBeTruthy();
  });

  it("says nothing about notes when the member wrote none", () => {
    result(0);
    expect(screen.getByTestId("result-title").textContent).toBe("1 finding accepted");
    expect(screen.queryByText(/stay on/)).toBeNull();
  });
});
