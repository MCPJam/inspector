import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PreviewRunFindings } from "../preview-run-findings";

const query = vi.hoisted(() => vi.fn());
vi.mock("@/components/shared/actionable-insights/use-insights-envelope", () => ({
  useInsightsEnvelope: query,
}));

const finding = {
  id: "legacy",
  title: "Legacy observation",
  actionTarget: "mcp_server",
  actionability: "ready",
  severity: "high",
  confidence: "high",
  affected: { count: 1, total: 2, unit: "sessions" },
  evidence: [],
  acceptanceCriteria: [],
};
const legacy = {
  findings: [finding],
  coverage: { truncated: false, lowConfidence: false },
  truncation: { truncated: false },
};

it.each(["completed", "pending", "failed", "not_requested"])(
  "shows saved observations independently of %s generation",
  (status) => {
    query.mockReturnValue({
      ...legacy,
      status,
      currentFindings: [{ ...finding, id: "new", title: "Saved observation" }],
    });
    render(<PreviewRunFindings runId="run" />);
    fireEvent.click(screen.getByRole("button", { name: "Findings (1)" }));
    expect(screen.getByText("Saved observation")).toBeVisible();
    expect(screen.queryByText(finding.title)).toBeNull();
  },
);

it.each([
  ["partial", "Evidence is incomplete."],
  ["unavailable", "There isn’t enough recorded evidence to explain this run."],
])("avoids a clean verdict when evidence is %s", (observationState, reason) => {
  query.mockReturnValue({
    ...legacy,
    status: "completed",
    currentFindings: [],
    observationState,
  });
  render(<PreviewRunFindings runId="run" />);
  fireEvent.click(screen.getByRole("button", { name: "Findings (0)" }));
  expect(screen.queryByText(/Nothing here needs a change/)).toBeNull();
  expect(screen.getByText(reason, { exact: false })).toBeVisible();
  expect(screen.queryByText(finding.title)).toBeNull();
});

it("shows legacy findings only after completion and removes them on clear", () => {
  query.mockReturnValue({ ...legacy, status: "pending" });
  const { rerender } = render(<PreviewRunFindings runId="run" />);
  expect(screen.queryByRole("button")).toBeNull();
  const completed = { ...legacy, status: "completed" };
  query.mockReturnValue(completed);
  rerender(<PreviewRunFindings runId="run" />);
  fireEvent.click(screen.getByRole("button", { name: "Findings (1)" }));
  expect(screen.getByText(finding.title)).toBeVisible();
  query.mockReturnValue({ ...completed, currentFindings: [] });
  rerender(<PreviewRunFindings runId="run" />);
  expect(screen.getByRole("button", { name: "Findings (0)" })).toBeVisible();
  expect(screen.getByTestId("actionable-findings-empty")).toBeVisible();
  expect(screen.queryByText(finding.title)).toBeNull();
});
