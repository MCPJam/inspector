/**
 * The per-goal user value chain: the probe, and the tab that paints it.
 *
 * Run against a FIXTURE funnel rather than a deployment. The backend argument
 * this consumes (mcpjam-backend#1294) is not deployed yet, so these tests are
 * how the wiring is held to its contract in the meantime — and they stay the
 * cheaper check afterwards.
 *
 * The behaviours worth pinning are the ones that are invisible when they go
 * wrong:
 *
 *  - A failed query leaves the chain UNMEASURED and still reports. Falling
 *    back is not the same as swallowing: a backend that lost `clusterId` is a
 *    rollback, and a tab that quietly rendered "no finding" through it would
 *    look exactly like a healthy study with nothing to say.
 *  - An answer for a goal the reader has closed never paints the goal they
 *    opened next.
 *  - `undefined` is loading, not an answer.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { withPageServices } from "@/test/page-services";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { USER_VALUE_STAGES, type UserValueStage } from "@mcpjam/sdk/contract";
import type { ChatSessionStageFunnel } from "@/components/shared/user-value-chain/user-value-chain-types";
import { ScenarioGoalChain } from "@/components/scenarios/findings/scenario-goal-chain";
import { ScenarioFindingsTab } from "@/components/scenarios/findings/scenario-findings-tab";

const {
  mockUseQuery,
  mockUseGoalOutcomeDrilldown,
  mockUseUsageInsights,
  mockReportBoundaryError,
  mockUseIsMemberActor,
} = vi.hoisted(() => ({
  mockUseQuery: vi.fn(),
  mockUseGoalOutcomeDrilldown: vi.fn(),
  mockUseUsageInsights: vi.fn(),
  mockReportBoundaryError: vi.fn(),
  mockUseIsMemberActor: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
}));

// The tab reads the breakdown too, for the one signal the drill-down cannot
// give it: whether an analysis has ever run (BB-196).
vi.mock("@/hooks/useUsageInsights", () => ({
  useGoalOutcomeDrilldown: (...args: unknown[]) =>
    mockUseGoalOutcomeDrilldown(...args),
  useUsageInsights: (...args: unknown[]) => mockUseUsageInsights(...args),
}));


// Analyze now is offered to members only; the check is a Convex query.
vi.mock("@/hooks/use-is-member-actor", () => ({
  useIsMemberActor: () => mockUseIsMemberActor(),
}));

// ── fixtures ────────────────────────────────────────────────────────────────

type TallySpec = {
  passed?: number;
  failed?: number;
  notMeasured?: number;
  notReached?: number;
};

function funnelOf(
  rows: Partial<Record<UserValueStage, TallySpec>>,
  over: Partial<
    Pick<ChatSessionStageFunnel, "total" | "counted" | "firstFailedStage">
  > = {},
): ChatSessionStageFunnel {
  const stages = USER_VALUE_STAGES.map((stage) => {
    const spec = rows[stage] ?? {};
    const passed = spec.passed ?? 0;
    const failed = spec.failed ?? 0;
    const eligible = passed + failed;
    const notMeasured = spec.notMeasured ?? 0;
    const notReached = spec.notReached ?? 0;
    return {
      stage,
      passed,
      failed,
      eligible,
      notMeasured,
      notApplicable: 0,
      notReached,
      observations: eligible + notMeasured + notReached,
      passRate: eligible === 0 ? null : passed / eligible,
    };
  });
  const counted =
    over.counted ?? Math.max(0, ...stages.map((row) => row.observations));
  return {
    source: "user_testing",
    total: over.total ?? counted,
    counted,
    exclusions: { absent: 0, deriving: 0, stale: 0, failed: 0 },
    stages,
    firstFailedStage: over.firstFailedStage ?? {},
    notMeasured: stages.every((row) => row.observations === 0),
    truncated: false,
  };
}

/** Two sessions on one goal cluster, both frustrated, both unresolved. */
function drilldownFixture() {
  return {
    sessions: [
      {
        _id: "sess-1",
        sentiment: "frustrated" as const,
        themeClusterId: "cluster-export",
        themeClusterLabel: "Export the board",
        outcome: "unresolved" as const,
      },
      {
        _id: "sess-2",
        sentiment: "frustrated" as const,
        themeClusterId: "cluster-export",
        themeClusterLabel: "Export the board",
        outcome: "unresolved" as const,
      },
    ],
    nextBefore: null,
    total: 2,
    totalTruncated: false,
  };
}

/** Two goals under one persona, so a chain can be shown the wrong one. */
function twoGoalDrilldown() {
  const base = drilldownFixture();
  return {
    ...base,
    sessions: [
      ...base.sessions,
      {
        _id: "sess-3",
        sentiment: "frustrated" as const,
        themeClusterId: "cluster-browse",
        themeClusterLabel: "Browse the catalog",
        outcome: "unresolved" as const,
      },
    ],
    total: 3,
  };
}

beforeEach(() => {
  mockUseQuery.mockReset();
  mockUseGoalOutcomeDrilldown.mockReset();
  mockUseUsageInsights.mockReset();
  mockReportBoundaryError.mockReset();
  mockUseIsMemberActor.mockReset();
  mockUseIsMemberActor.mockReturnValue(true);
  // A study already analyzed: these tests are about the chain, not about the
  // first-analysis start, so `latestRun` keeps that path out of them.
  mockUseUsageInsights.mockReturnValue({
    threads: undefined,
    breakdown: {
      totalSessions: 4,
      latestRun: { status: "done" },
    },
    rebuild: vi.fn().mockResolvedValue({
      runId: "run-1",
      status: "queued",
      alreadyRunning: false,
    }),
  });
  mockUseGoalOutcomeDrilldown.mockReturnValue({
    drilldown: drilldownFixture(),
    isLoading: false,
  });
});

// ── the probe ───────────────────────────────────────────────────────────────

describe("ScenarioGoalChain", () => {
  it("asks for the one goal, by cluster, and reports the mapped chain", () => {
    mockUseQuery.mockReturnValue(
      funnelOf(
        { connection: { passed: 4 }, discovery: { failed: 4 } },
        { counted: 4, total: 4, firstFailedStage: { discovery: 4 } },
      ),
    );
    const onResolved = vi.fn();

    render(
      <ScenarioGoalChain
        scenarioId="scn-1"
        goalId="cluster-export"
        onResolved={onResolved}
      />,
    );

    expect(mockUseQuery).toHaveBeenCalledWith(
      "chatSessionStageDerivation:getScenarioStageFunnel",
      { scenarioId: "scn-1", clusterId: "cluster-export" },
    );
    expect(onResolved).toHaveBeenCalledTimes(1);
    const [goalId, stages] = onResolved.mock.calls[0]!;
    // Named with the goal it is about, so a stale answer is recognisable.
    expect(goalId).toBe("cluster-export");
    expect(stages?.stages.discovery.state).toBe("fail");
    expect(stages?.defaultStage).toBe("discovery");
  });

  it("says nothing while the query is still loading", () => {
    mockUseQuery.mockReturnValue(undefined);
    const onResolved = vi.fn();

    render(
      <ScenarioGoalChain
        scenarioId="scn-1"
        goalId="cluster-export"
        onResolved={onResolved}
      />,
    );

    // Reporting `undefined` would blank a chain the reader is already reading.
    expect(onResolved).not.toHaveBeenCalled();
  });

  it("passes on a backend that cannot answer for this goal", () => {
    // `null` is the backend's answer for a deleted cluster or a non-goal axis.
    // It is an answer, not an absence, and must reach the tab.
    mockUseQuery.mockReturnValue(null);
    const onResolved = vi.fn();

    render(
      <ScenarioGoalChain
        scenarioId="scn-1"
        goalId="cluster-export"
        onResolved={onResolved}
      />,
    );

    expect(onResolved).toHaveBeenCalledWith("cluster-export", null);
  });

  it("falls back to unmeasured on a throw, and still reports the throw", () => {
    // The rollback case: a deployment without the `clusterId` argument rejects
    // the call. The tab must survive it, and someone must hear about it.
    mockUseQuery.mockImplementation(() => {
      throw new Error("ArgumentValidationError: extra field `clusterId`");
    });
    const onResolved = vi.fn();
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    render(
      <ScenarioGoalChain
        scenarioId="scn-1"
        goalId="cluster-export"
        onResolved={onResolved}
      />,
      // Its boundary reports through the surface's telemetry sink.
      {
        wrapper: withPageServices({
          telemetry: {
            reportError: (...args) => mockReportBoundaryError(...args),
          },
        }),
      },
    );

    expect(onResolved).toHaveBeenCalledWith("cluster-export", null);
    // Not swallowed. This is the assertion that separates a real fallback from
    // a silenced alarm.
    expect(mockReportBoundaryError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});

// ── the tab ─────────────────────────────────────────────────────────────────

describe("the Findings tab observes server-owned analysis", () => {
  /** Sessions exist but none is analyzed — the state a tester lands on. */
  function unanalyzed() {
    mockUseGoalOutcomeDrilldown.mockReturnValue({
      drilldown: {
        sessions: [
          { _id: "s-1", threadId: "t-1", lastActivityAt: 1 },
          { _id: "s-2", threadId: "t-2", lastActivityAt: 2 },
        ],
        nextBefore: null,
        total: 2,
        totalTruncated: false,
      },
      isLoading: false,
    });
  }

  it("does not queue analysis when a study opens", async () => {
    unanalyzed();
    const rebuild = vi.fn().mockResolvedValue({
      runId: "run-1",
      status: "queued",
      alreadyRunning: false,
    });
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: { totalSessions: 2, latestRun: null },
      rebuild,
    });

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    expect(rebuild).not.toHaveBeenCalled();
    expect(screen.getByTestId("scenario-findings-empty")).toHaveTextContent(
      "No session has been analyzed yet.",
    );
  });

  it("keeps unanalyzed sessions explicit without attempting a rebuild", async () => {
    // A signed-out guest: the rebuild mutation authenticates, so nothing is
    // ever coming and a spinner would be a lie.
    unanalyzed();
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: { totalSessions: 2, latestRun: null },
      rebuild: vi.fn().mockRejectedValue(new Error("Not authenticated")),
    });

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    await waitFor(() =>
      expect(screen.getByTestId("scenario-findings-empty")).toHaveTextContent(
        "No session has been analyzed yet.",
      ),
    );
  });

  it("does not start one for a study with no sessions", () => {
    mockUseGoalOutcomeDrilldown.mockReturnValue({
      drilldown: {
        sessions: [],
        nextBefore: null,
        total: 0,
        totalTruncated: false,
      },
      isLoading: false,
    });
    const rebuild = vi.fn();
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: { totalSessions: 0, latestRun: null },
      rebuild,
    });

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    expect(rebuild).not.toHaveBeenCalled();
    expect(screen.getByTestId("scenario-findings-empty")).toHaveTextContent(
      "No sessions in this study yet.",
    );
  });

  it("shows the empty panel it is handed for a study with no sessions", () => {
    // The detail page hands Insights' own empty panel in, so an unrun study
    // reads the same on both tabs instead of Findings being a blank frame.
    mockUseGoalOutcomeDrilldown.mockReturnValue({
      drilldown: {
        sessions: [],
        nextBefore: null,
        total: 0,
        totalTruncated: false,
      },
      isLoading: false,
    });
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: { totalSessions: 0, latestRun: null },
      rebuild: vi.fn(),
    });

    render(
      <ScenarioFindingsTab
        scenarioId="scn-1"
        emptyState={<div data-testid="handed-empty-panel" />}
      />,
    );

    expect(screen.getByTestId("handed-empty-panel")).toBeInTheDocument();
    expect(
      screen.queryByText("No sessions in this study yet."),
    ).not.toBeInTheDocument();
  });

  it("keeps the analysis notice, not the empty panel, for waiting sessions", () => {
    // Sessions that exist but are not analyzed are a different problem; the
    // share panel would tell the creator to go get sessions they already have.
    unanalyzed();
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: { totalSessions: 2, latestRun: null },
      rebuild: vi.fn(),
    });

    render(
      <ScenarioFindingsTab
        scenarioId="scn-1"
        emptyState={<div data-testid="handed-empty-panel" />}
      />,
    );

    expect(screen.queryByTestId("handed-empty-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("scenario-findings-empty")).toHaveTextContent(
      "No session has been analyzed yet.",
    );
  });

  /** The summary the breakdown carries (B5), for one waiting session. */
  function summary(overrides: Record<string, unknown> = {}) {
    return {
      total: 2,
      analyzed: 0,
      owed: 0,
      pending: 0,
      running: 0,
      failed: 0,
      skipped: 0,
      deferred: 0,
      awaitingTaxonomy: 0,
      unassigned: 0,
      staleAssignments: 0,
      projectionPending: 0,
      projectionFailed: 0,
      deferredUntil: null,
      lastAnalyzedAt: null,
      failures: {},
      skips: {},
      sampled: false,
      taxonomies: [],
      ...overrides,
    };
  }

  it("says a session is waiting to go quiet, not 'a few minutes', and offers Analyze now", async () => {
    // The 2026-09-22 report: one tester, "a few minutes", nothing for half an
    // hour. The reason is the session's own settle window.
    const user = userEvent.setup();
    unanalyzed();
    const rebuild = vi.fn().mockResolvedValue({
      status: "queued",
      alreadyRunning: false,
    });
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: {
        totalSessions: 2,
        analysis: summary({
          owed: 2,
          pending: 2,
          nextAnalysisAt: Date.now() + 2 * 60_000,
        }),
      },
      rebuild,
    });

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    const status = screen.getByTestId("scenario-findings-status");
    expect(status).toHaveAttribute("data-status", "waiting");
    expect(status).toHaveTextContent("Waiting for the session to go quiet");
    expect(status).not.toHaveTextContent("a few minutes");
    expect(rebuild).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Analyze now/ }));
    expect(rebuild).toHaveBeenCalledWith({ settled: true });
  });

  it("counts the sessions actually being analyzed, and offers nothing", () => {
    unanalyzed();
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: {
        totalSessions: 2,
        analysis: summary({ pending: 2, owed: 0, running: 0 }),
      },
      rebuild: vi.fn(),
    });

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    expect(screen.getByTestId("scenario-findings-status")).toHaveTextContent(
      "Analyzing 2 sessions…",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("leaves an already-analyzed study alone", () => {
    unanalyzed();
    const rebuild = vi.fn();
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: { totalSessions: 2, latestRun: { status: "done" } },
      rebuild,
    });

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    expect(rebuild).not.toHaveBeenCalled();
  });

  it("shows the provisional banner above the summary card with Analyze now for members when outcomes are still pending", async () => {
    const user = userEvent.setup();
    mockUseGoalOutcomeDrilldown.mockReturnValue({
      drilldown: {
        sessions: [
          {
            _id: "sess-1",
            sentiment: "neutral" as const,
            themeClusterId: "cluster-export",
            themeClusterLabel: "Export the board",
            outcome: "unclear" as const,
          },
        ],
        nextBefore: null,
        total: 1,
        totalTruncated: false,
      },
      isLoading: false,
    });
    const rebuild = vi.fn().mockResolvedValue({
      status: "queued",
      alreadyRunning: false,
    });
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: {
        totalSessions: 1,
        analysis: summary({
          total: 1,
          analyzed: 1,
          provisional: 1,
          nextAnalysisAt: Date.now() + 20 * 60_000,
          themes: { reason: "draft", sessionsUntilStable: 7 },
          taxonomies: [
            {
              dimension: "goal",
              version: 1,
              status: "idle",
              draft: true,
              assigned: 1,
              unassigned: 0,
            },
          ],
        }),
      },
      rebuild,
    });

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    const banner = screen.getByTestId("scenario-findings-status");
    const summaryCard = screen.getByTestId("findings-summary-card");
    expect(banner).toHaveAttribute("data-status", "provisional");
    expect(banner).toHaveTextContent("Outcomes are still coming");
    expect(banner).toHaveTextContent("30 minutes after the last message.");
    expect(
      banner.compareDocumentPosition(summaryCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Analyze now/ }));
    expect(rebuild).toHaveBeenCalledWith({ settled: true });
  });

  it("hides Analyze now on the provisional banner for guests", () => {
    mockUseIsMemberActor.mockReturnValue(false);
    mockUseGoalOutcomeDrilldown.mockReturnValue({
      drilldown: {
        sessions: [
          {
            _id: "sess-1",
            sentiment: "neutral" as const,
            themeClusterId: "cluster-export",
            themeClusterLabel: "Export the board",
            outcome: "unclear" as const,
          },
        ],
        nextBefore: null,
        total: 1,
        totalTruncated: false,
      },
      isLoading: false,
    });
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: {
        totalSessions: 1,
        analysis: summary({
          total: 1,
          analyzed: 1,
          provisional: 1,
          nextAnalysisAt: Date.now() + 20 * 60_000,
          themes: { reason: "draft", sessionsUntilStable: 7 },
          taxonomies: [
            {
              dimension: "goal",
              version: 1,
              status: "idle",
              draft: true,
              assigned: 1,
              unassigned: 0,
            },
          ],
        }),
      },
      rebuild: vi.fn(),
    });

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    const banner = screen.getByTestId("scenario-findings-status");
    expect(banner).toHaveAttribute("data-status", "provisional");
    expect(
      screen.queryByRole("button", { name: /Analyze now/ }),
    ).not.toBeInTheDocument();
  });

  it("shows a live banner above the summary card in a mixed state when another session is owed", () => {
    mockUseGoalOutcomeDrilldown.mockReturnValue({
      drilldown: {
        sessions: [
          {
            _id: "sess-1",
            sentiment: "frustrated" as const,
            themeClusterId: "cluster-export",
            themeClusterLabel: "Export the board",
            outcome: "unresolved" as const,
          },
          { _id: "sess-2" },
        ],
        nextBefore: null,
        total: 2,
        totalTruncated: false,
      },
      isLoading: false,
    });
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: {
        totalSessions: 2,
        analysis: summary({
          total: 2,
          analyzed: 1,
          owed: 1,
          pending: 1,
          nextAnalysisAt: Date.now() + 2 * 60_000,
        }),
      },
      rebuild: vi.fn(),
    });

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    const banner = screen.getByTestId("scenario-findings-status");
    const summaryCard = screen.getByTestId("findings-summary-card");
    expect(banner).toHaveAttribute("data-status", "waiting");
    expect(banner).toHaveTextContent("Waiting for the session to go quiet");
    expect(
      banner.compareDocumentPosition(summaryCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps reading state while breakdown is still loading for unanalyzed sessions", () => {
    unanalyzed();
    mockUseUsageInsights.mockReturnValue({
      threads: undefined,
      breakdown: undefined,
      rebuild: vi.fn(),
    });

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    expect(screen.getByTestId("scenario-findings-loading")).toHaveTextContent(
      "Reading sessions…",
    );
    expect(
      screen.queryByText("No session has been analyzed yet."),
    ).not.toBeInTheDocument();
  });
});

describe("the Findings tab, once a goal is open", () => {
  it("paints the measured chain and opens on the break", async () => {
    mockUseQuery.mockReturnValue(
      funnelOf(
        {
          connection: { passed: 2 },
          discovery: { failed: 2 },
          response: { notReached: 2 },
        },
        { counted: 2, total: 2, firstFailedStage: { discovery: 2 } },
      ),
    );

    render(<ScenarioFindingsTab scenarioId="scn-1" />);
    await userEvent.click(await screen.findByTestId("findings-goal-row"));

    await waitFor(() =>
      expect(screen.getByTestId("findings-stage-discovery")).toHaveAttribute(
        "data-state",
        "fail",
      ),
    );
    expect(screen.getByTestId("findings-stage-connection")).toHaveAttribute(
      "data-state",
      "ok",
    );
    // Nobody reached it, so it is unknown — NOT a pass.
    expect(screen.getByTestId("findings-stage-response")).toHaveAttribute(
      "data-state",
      "none",
    );
    // The panel lands on the break rather than on the last column.
    expect(screen.getByTestId("findings-stage-discovery")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByText("Discovery failed in every graded session."),
    ).toBeInTheDocument();
  });

  it("leaves every stage unknown when the chain cannot be read", async () => {
    mockUseQuery.mockReturnValue(null);

    render(<ScenarioFindingsTab scenarioId="scn-1" />);
    await userEvent.click(await screen.findByTestId("findings-goal-row"));

    for (const stage of ["connection", "discovery", "value"]) {
      expect(screen.getByTestId(`findings-stage-${stage}`)).toHaveAttribute(
        "data-state",
        "none",
      );
    }
    // The verbatim copy, which says in words that this is not a pass.
    expect(screen.getByTestId("findings-empty-stage")).toBeInTheDocument();
  });

  it("never paints one goal with another goal's chain", async () => {
    mockUseGoalOutcomeDrilldown.mockReturnValue({
      drilldown: twoGoalDrilldown(),
      isLoading: false,
    });
    // Built ONCE, outside the implementation. The real `useQuery` hands back a
    // reference-stable result for unchanged data, and the chain effect keys on
    // that identity — a mock minting a fresh funnel per render would report,
    // re-render, and report again forever.
    const exportFunnel = funnelOf(
      { connection: { passed: 2 }, discovery: { failed: 2 } },
      { counted: 2, total: 2, firstFailedStage: { discovery: 2 } },
    );
    // The first goal has an answer. The second is still loading, which is the
    // window a stale chain would show through.
    mockUseQuery.mockImplementation((_name: unknown, args: unknown) =>
      (args as { clusterId: string }).clusterId === "cluster-export"
        ? exportFunnel
        : undefined,
    );

    render(<ScenarioFindingsTab scenarioId="scn-1" />);
    const rows = await screen.findAllByTestId("findings-goal-row");
    expect(rows).toHaveLength(2);

    await userEvent.click(rows[0]!);
    await waitFor(() =>
      expect(screen.getByTestId("findings-stage-discovery")).toHaveAttribute(
        "data-state",
        "fail",
      ),
    );

    // Close the answered goal, open the unanswered one.
    await userEvent.click(rows[0]!);
    await userEvent.click(rows[1]!);

    // "Browse the catalog" has no chain yet. Showing the export goal's failure
    // here would be a fabricated diagnosis on a goal nobody measured.
    expect(screen.getByTestId("findings-stage-discovery")).toHaveAttribute(
      "data-state",
      "none",
    );
    expect(screen.getByTestId("findings-empty-stage")).toBeInTheDocument();
  });

  it("keeps the stage the reader picked when the chain has an opinion", async () => {
    mockUseQuery.mockReturnValue(
      funnelOf(
        { connection: { passed: 2 }, discovery: { failed: 2 } },
        { counted: 2, total: 2, firstFailedStage: { discovery: 2 } },
      ),
    );

    render(<ScenarioFindingsTab scenarioId="scn-1" />);
    await userEvent.click(await screen.findByTestId("findings-goal-row"));
    await waitFor(() =>
      expect(screen.getByTestId("findings-stage-discovery")).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );

    await userEvent.click(screen.getByTestId("findings-stage-connection"));

    // The chain's own default is `discovery`, and it must not pull the reader
    // back off a stage they chose. This precedence is what makes a chain
    // arriving mid-read safe.
    expect(screen.getByTestId("findings-stage-connection")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("findings-stage-discovery")).toHaveAttribute(
      "aria-selected",
      "false",
    );
  });

  it("scopes the goal's session list to the persona whose row was counted", async () => {
    // The bug this pins shipped and was caught on a real study: "Creative
    // requests" appeared under BOTH Neutral and Satisfied with 2 sessions each,
    // and expanding either one listed all 4 in the cluster. The row said 2 and
    // the list said 4.
    mockUseGoalOutcomeDrilldown.mockReturnValue({
      drilldown: {
        sessions: [
          ...drilldownFixture().sessions,
          {
            _id: "sess-4",
            sentiment: "satisfied" as const,
            themeClusterId: "cluster-export",
            themeClusterLabel: "Export the board",
            outcome: "completed" as const,
          },
          {
            _id: "sess-5",
            sentiment: "satisfied" as const,
            themeClusterId: "cluster-export",
            themeClusterLabel: "Export the board",
            outcome: "completed" as const,
          },
        ],
        nextBefore: null,
        total: 4,
        totalTruncated: false,
      },
      isLoading: false,
    });
    mockUseQuery.mockReturnValue(null);

    render(<ScenarioFindingsTab scenarioId="scn-1" onOpenSession={vi.fn()} />);
    // Worst-first ordering puts frustrated/neutral ahead of satisfied, so the
    // default persona is the two frustrated sessions.
    await userEvent.click(await screen.findByTestId("findings-goal-row"));

    const listCall = mockUseGoalOutcomeDrilldown.mock.calls
      .map(([args]) => args as Record<string, unknown>)
      .findLast((args) => args.clusterId === "cluster-export");
    expect(listCall).toBeDefined();

    const filters = listCall!.filters as {
      chips: Array<Record<string, unknown>>;
    };
    // Scoped to this persona's sentiment, so the list can only return the
    // sessions the row counted.
    expect(filters.chips).toEqual(
      expect.arrayContaining([
        { kind: "dimension", key: "sentiment", value: "frustrated" },
      ]),
    );
    // And still hiding rehearsals, which is the policy it already carried.
    expect(filters.chips.length).toBeGreaterThan(1);
  });

  it("does not ask for a chain before a goal is opened", () => {
    mockUseQuery.mockReturnValue(null);

    render(<ScenarioFindingsTab scenarioId="scn-1" />);

    // One funnel per expand, paid by the reader who asked. Subscribing every
    // goal on open would buy a scan per cluster to paint rows nobody read.
    expect(mockUseQuery).not.toHaveBeenCalled();
  });
});
