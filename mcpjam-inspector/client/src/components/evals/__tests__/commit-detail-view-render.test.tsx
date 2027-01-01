import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { CommitGroup, EvalSuiteRun } from "../types";

const runRead = vi.hoisted(() => ({ error: null as Error | null }));

vi.mock("convex/react", () => ({
  useQuery: vi.fn(() => ({
    testCases: [],
    iterations: [],
  })),
  // The full run is read on selection (useSelectedRun), not taken from the
  // commit group's summary row.
  useQueries: (queries: { selectedRun?: { args: { runId: string } } }) =>
    queries.selectedRun
      ? {
          selectedRun:
            runRead.error ?? makeRun({ _id: queries.selectedRun.args.runId }),
        }
      : {},
}));

vi.mock("../use-suite-data", () => ({
  useRunDetailData: vi.fn(() => ({
    caseGroupsForSelectedRun: [],
  })),
}));

vi.mock("../run-detail-view", () => ({
  RunDetailView: () => <div data-testid="run-detail-view">Run detail</div>,
}));

const routerMocks = vi.hoisted(() => ({
  navigateApp: vi.fn(),
}));

vi.mock("@/lib/app-navigation", async () => {
  const actual = await vi.importActual<typeof import("@/lib/app-navigation")>(
    "@/lib/app-navigation",
  );
  return {
    ...actual,
    navigateApp: routerMocks.navigateApp,
  };
});

import { CommitDetailView } from "../commit-detail-view";

function makeRun(overrides: Partial<EvalSuiteRun> = {}): EvalSuiteRun {
  return {
    _id: "run-1",
    suiteId: "suite-1",
    createdBy: "user-1",
    runNumber: 1,
    configRevision: "rev-1",
    configSnapshot: {
      tests: [],
      environment: { servers: [] },
    },
    status: "completed",
    result: "failed",
    summary: { total: 1, passed: 0, failed: 1, passRate: 0 },
    createdAt: 1,
    completedAt: 2,
    ...overrides,
  };
}

function makeCommitGroup(): CommitGroup {
  const run = makeRun();
  return {
    commitSha: "abc1234567",
    shortSha: "abc1234",
    branch: "main",
    timestamp: 2,
    status: "failed",
    runs: [run],
    suiteMap: new Map([[run.suiteId, "Greeting Suite"]]),
    summary: { total: 1, passed: 0, failed: 1, running: 0, inconclusive: 0 },
  };
}

describe("CommitDetailView", () => {
  it.each([
    [
      "the upgrade card for a run outside the history window",
      new ConvexError({ code: "HISTORY_ACCESS_LIMITED" }),
      true,
    ],
    ["run unavailable for any other failure", new Error("Server Error"), false],
  ])("shows %s", (_label, error, limited) => {
    runRead.error = error;
    try {
      render(
        <CommitDetailView
          commitGroup={makeCommitGroup()}
          route={{
            type: "commit-detail",
            commitSha: "abc1234567",
            suite: "suite-1",
            iteration: null,
          }}
        />,
      );
      expect(Boolean(screen.queryByTestId("history-access-blocked"))).toBe(
        limited,
      );
      expect(Boolean(screen.queryByText("Run unavailable"))).toBe(!limited);
    } finally {
      runRead.error = null;
    }
  });

  it("does not auto-navigate when no suite is selected; prompts for sidebar selection", () => {
    render(
      <CommitDetailView
        commitGroup={makeCommitGroup()}
        route={{
          type: "commit-detail",
          commitSha: "abc1234567",
        }}
      />,
    );

    expect(screen.getByText(/Select a suite from the sidebar/i)).toBeVisible();
    expect(screen.queryByTestId("run-detail-view")).not.toBeInTheDocument();
    expect(routerMocks.navigateApp).not.toHaveBeenCalled();
  });

  it("renders run detail without commit triage summary affordances", () => {
    render(
      <CommitDetailView
        commitGroup={makeCommitGroup()}
        route={{
          type: "commit-detail",
          commitSha: "abc1234567",
          suite: "suite-1",
          iteration: null,
        }}
      />,
    );

    // The run header is consolidated into RunDetailView's accuracy hero (mocked
    // here), so CommitDetailView no longer renders a standalone "Run …" heading.
    expect(screen.getByTestId("run-detail-view")).toBeVisible();
    expect(screen.queryByText(/Suites ·/)).not.toBeInTheDocument();
    expect(screen.queryByText("Commit insights")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Run AI triage when you want a summary/i),
    ).not.toBeInTheDocument();
    expect(routerMocks.navigateApp).not.toHaveBeenCalled();
  });
});
