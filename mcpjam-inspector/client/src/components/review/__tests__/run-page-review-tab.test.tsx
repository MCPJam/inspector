import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EvaluateRunPage } from "../../evaluate/evaluate-run-page";
import type { EvalSuiteRun } from "../../evals/types";

const flag = vi.hoisted(() => ({ on: true }));
vi.mock("posthog-js/react", () => ({ useFeatureFlagEnabled: () => flag.on }));
vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => false,
}));
vi.mock("../../evaluate/run-server-groups", () => ({ RunServerGroups: () => null }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("../review-view", () => ({
  ReviewView: ({ runId }: { runId: string }) => <div>review of {runId}</div>,
}));
// Every flag is on here, climbs too, and the climb button reads Convex.
vi.mock("../../climbs/ClimbFromRunButton", () => ({ ClimbFromRunAction: () => null }));

const run = {
  _id: "run-1",
  suiteId: "suite-1",
  createdBy: "u1",
  runNumber: 1,
  configRevision: "1",
  configSnapshot: { tests: [], environment: { servers: [] } },
  status: "completed",
  result: "passed",
  createdAt: 1,
  completedAt: 2,
  source: "ui",
  namedHostId: "host-1",
  summary: { total: 1, passed: 1, failed: 0, passRate: 100 },
} as unknown as EvalSuiteRun;

const page = (view?: "review", onViewChange = vi.fn()) => (
  <EvaluateRunPage
    run={run}
    hostNamesById={new Map([["host-1", "Claude"]])}
    otherRuns={[]}
    defaultCompareRunId={null}
    onCompareWithRun={vi.fn()}
    view={view}
    onViewChange={onViewChange}
  >
    <div>results body</div>
  </EvaluateRunPage>
);

beforeEach(() => {
  flag.on = true;
});

describe("Review tab on the run page", () => {
  it("shows Results first and switches to Review", async () => {
    const onViewChange = vi.fn();
    render(page(undefined, onViewChange));
    expect(screen.getByText("results body")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(onViewChange).toHaveBeenCalledWith("review");
  });

  it("renders the review when the route says so", () => {
    render(page("review"));
    expect(screen.getByText("review of run-1")).toBeTruthy();
    expect(screen.queryByText("results body")).toBeNull();
  });

  it("has no tab row with the flag off", () => {
    flag.on = false;
    render(page("review"));
    expect(screen.queryByTestId("run-page-tabs")).toBeNull();
    expect(screen.getByText("results body")).toBeTruthy();
  });
});
