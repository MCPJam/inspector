import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CombinedRunContent,
  combinedReportView,
} from "../combined-run-content";
import { EvaluateRunPage } from "../evaluate-run-page";
import { buildRunVerdictHero } from "../run-verdict-hero-model";
import type { EvalSuiteRun, EvalIteration } from "../../evals/types";
import type { ProjectRunHistoryDetail } from "../../evals/use-project-run-history";
import type { UnifiedFindingsSectionProps } from "../unified-findings-section";
import { UnifiedFindingsPanel } from "../../shared/actionable-insights/unified-findings-panel";

const mocks = vi.hoisted(() => ({
  history: {
    details: new Map<string, ProjectRunHistoryDetail>(),
    loading: false,
    errorCount: 0,
    retry: vi.fn(),
  },
  toast: vi.fn(),
  chainStatus: "ready",
  decision: vi.fn(),
  showFindings: false,
  generation: vi.fn(),
  requestInsight: vi.fn(),
}));
vi.mock(
  import("@/components/shared/actionable-insights/run-report-findings-visibility"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      get SHOW_RUN_REPORT_FINDINGS() {
        return mocks.showFindings || actual.SHOW_RUN_REPORT_FINDINGS;
      },
    };
  },
);
vi.mock("../run-error-breakdown", () => ({
  useRunErrorBreakdownToast: (...args: unknown[]) => mocks.toast(...args),
}));
vi.mock("../../evals/use-server-quality", () => ({
  useServerQuality: (run: EvalSuiteRun) => {
    mocks.generation(run._id);
    return {
      pending: false,
      failedGeneration: false,
      error: null,
      unavailable: false,
      canRequest: true,
      requestFindings: (...args: unknown[]) =>
        mocks.requestInsight(run._id, ...args),
    };
  },
}));
vi.mock("../unified-findings-section", () => ({
  UnifiedFindingsSection: ({
    suiteRunId,
    iterations = [],
    generation,
    onOpenIteration,
    scopeControl,
    fallback,
  }: UnifiedFindingsSectionProps) => (
    <section
      data-testid="findings-section"
      data-run-id={suiteRunId}
      data-iteration-ids={iterations.map((row) => row._id).join(",")}
    >
      {scopeControl}
      <UnifiedFindingsPanel
        snapshot={{
          builtAt: 1,
          sourceRevision: "r1",
          minerVersion: 1,
          omittedGroups: 0,
          deterministicFindings: [],
          provenance: [],
          enrichment: null,
        }}
        findings={[]}
        provenance={[]}
        observationState="partial"
        observationCoverage={null}
        mode="deterministic"
        analyze={{
          available: false,
          pending: false,
          error: null,
          onRun: vi.fn(),
        }}
        fallback={fallback}
      />
      <button onClick={() => onOpenIteration?.("a")}>Open evidence A</button>
      <button onClick={() => onOpenIteration?.("c")}>Open evidence C</button>
      <button
        onClick={() => generation.requestInsight(true, { mode: "findings" })}
      >
        Add AI explanation
      </button>
    </section>
  ),
}));
vi.mock("../run-server-groups", () => ({ RunServerGroups: () => null }));
vi.mock("../../evals/use-project-run-history", () => ({
  useProjectRunHistory: () => mocks.history,
}));
vi.mock("@/hooks/use-eval-run-decision-summary", () => ({
  // Fresh empty arrays reproduce the loading/absent response from the real hook.
  useEvalRunDecisionDetail: (args: unknown) => {
    return (
      mocks.decision(args) ?? {
        status: "ready",
        summary: null,
        diagnostics: [],
      }
    );
  },
}));
vi.mock("@/hooks/use-eval-run-iteration-chains", () => ({
  useEvalRunIterationChains: () => ({
    chains: new Map(),
    status: mocks.chainStatus,
  }),
}));

function run(
  id: string,
  client: string,
  model: string,
  overrides: Partial<EvalSuiteRun> = {},
): EvalSuiteRun {
  return {
    _id: id,
    suiteId: "suite",
    runGroupId: "same",
    namedHostId: client,
    effectiveModelId: model,
    runNumber: Number(id),
    createdAt: Number(id) * 1000,
    status: "completed",
    result: "passed",
    configSnapshot: { tests: [], environment: { servers: [] } },
    ...overrides,
  } as EvalSuiteRun;
}
function iteration(id: string, runId: string, result: string): EvalIteration {
  return {
    _id: id,
    suiteRunId: runId,
    testCaseId: "case",
    status: "completed",
    result,
    resultSource: "reported",
    startedAt: 1000,
    updatedAt: 3000,
    tokensUsed: 1000,
    actualToolCalls: [],
    testCaseSnapshot: {
      title: "Read a record",
      model: "model",
      query: "Read",
      expectedToolCalls: [],
    },
  } as EvalIteration;
}
const runs = [
  run("1", "cursor", "anthropic/sonnet"),
  run("2", "cursor", "gpt-5.1"),
  run("3", "chatgpt", "gpt-5.1"),
];
const iterations = [
  iteration("a", "1", "passed"),
  iteration("b", "2", "failed"),
  iteration("c", "3", "timed_out"),
];
const names = new Map([
  ["cursor", "Cursor"],
  ["chatgpt", "ChatGPT"],
]);
const props = {
  projectId: "project",
  run: runs[2],
  runs,
  iterations: [iterations[2]],
  hostNamesById: names,
  decisionSummaryEnabled: true,
};

beforeEach(() => {
  mocks.history.details = new Map(
    runs.map((run) => [
      run._id,
      {
        run,
        iterations: iterations.filter(
          (iteration) => iteration.suiteRunId === run._id,
        ),
      },
    ]),
  );
  mocks.history.loading = false;
  mocks.history.errorCount = 0;
  mocks.toast.mockClear();
  mocks.chainStatus = "ready";
  mocks.showFindings = false;
  mocks.decision.mockReset();
  mocks.generation.mockClear();
  mocks.requestInsight.mockClear();
});

describe("combined run report", () => {
  it("renders judge recovery against the affected sibling and its iterations", () => {
    const refused = {
      ...runs[0],
      goalCompletionStatus: "failed" as const,
      goalCompletionErrorCode: "org_keys_required",
    };
    mocks.history.details.set(refused._id, {
      run: refused,
      iterations: [iterations[0]],
    });
    render(
      <CombinedRunContent
        {...props}
        renderJudgeRecovery={(run, rows, label) =>
          run.goalCompletionErrorCode === "org_keys_required" ? (
            <p key={run._id}>{`Recover ${label}: ${rows[0]?._id}`}</p>
          ) : null
        }
      />,
    );
    expect(screen.getByText("Recover Cursor · sonnet: a")).toBeVisible();
  });

  it("shows each case's live state, not the rows the history read fetched", () => {
    // The history read is a one-time fetch: it still holds run 3's case as
    // queued, while the page's live rows say it has started.
    const live = [
      { ...iterations[2], status: "running", result: "pending" },
    ] as EvalIteration[];
    mocks.history.details.set("3", {
      run: runs[2],
      iterations: [
        {
          ...iterations[2],
          status: "pending",
          result: "pending",
          startedAt: undefined,
        } as EvalIteration,
      ],
    });
    const { rerender } = render(
      <CombinedRunContent {...props} allIterations={live} />,
    );
    const matrix = screen.getByTestId("run-results-matrix");
    expect(within(matrix).getByText("Running")).toBeVisible();
    expect(within(matrix).queryByText("Queued")).toBeNull();

    // A cancel settles the case; the grid follows without a reload.
    rerender(
      <CombinedRunContent
        {...props}
        allIterations={[
          { ...live[0], status: "cancelled", result: "cancelled" },
        ]}
      />,
    );
    expect(within(matrix).queryByText("Running")).toBeNull();
  });

  it("narrows client and model choices by the selected case status", async () => {
    const user = userEvent.setup();
    render(<CombinedRunContent {...props} />);
    await user.click(
      await screen.findByRole("combobox", { name: "Filter by status" }),
    );
    await user.click(
      screen.getByRole("option", { name: "Passed", exact: true }),
    );
    await user.click(
      screen.getByRole("combobox", { name: "Filter by client" }),
    );
    expect(
      screen.getByRole("option", { name: "Cursor", exact: true }),
    ).toBeVisible();
    expect(
      screen.queryByRole("option", { name: "ChatGPT", exact: true }),
    ).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("combobox", { name: "Filter by model" }));
    expect(
      screen.queryByRole("option", { name: "gpt-5.1", exact: true }),
    ).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await user.click(
      screen.getByRole("combobox", { name: "Filter by client" }),
    );
    expect(
      screen.getByRole("option", { name: "ChatGPT", exact: true }),
    ).toBeVisible();
  });

  it("hides findings without mounting the analysis controller", () => {
    render(<CombinedRunContent {...props} />);
    expect(screen.queryByTestId("combined-run-findings")).toBeNull();
    expect(screen.queryByTestId("run-verdict-insights")).toBeNull();
    expect(screen.getByTestId("run-verdict-pairings")).toBeVisible();
    expect(screen.getByRole("table")).toBeVisible();
    expect(mocks.generation).not.toHaveBeenCalled();
    expect(mocks.requestInsight).not.toHaveBeenCalled();
  });

  it("automatically restores the recorded problem and fix, scoped to the selected run", async () => {
    mocks.showFindings = true;
    mocks.decision.mockImplementation(({ runId }: { runId: string }) => ({
      status: "ready",
      summary:
        runId === "2"
          ? {
              schemaVersion: 1,
              runId,
              runStatus: "completed",
              verdict: "failed",
              verdictSource: "legacy",
              counts: {
                measurementUnit: "trial",
                total: 1,
                passed: 0,
                failed: 1,
              },
              diagnostics: { items: [], complete: true, scannedIterations: 1 },
            }
          : null,
      diagnostics:
        runId === "2"
          ? [
              {
                iterationId: "b",
                iterationNumber: 1,
                testCaseId: "case",
                title: "Read a record",
                status: "completed",
                result: "failed",
                chain: {
                  status: "verified",
                  analyzerVersion: 8,
                  firstFailedStage: "selection",
                  failureCategory: "selection",
                  stages: [
                    { stage: "connection", state: "passed" },
                    { stage: "discovery", state: "passed" },
                    {
                      stage: "selection",
                      state: "failed",
                      reason: "missingToolCall",
                    },
                    { stage: "call", state: "notReached" },
                    { stage: "response", state: "notReached" },
                    { stage: "userValue", state: "notMeasured" },
                  ],
                },
                expected: { toolNames: ["read_record"] },
                observed: { toolNames: [] },
                evidence: {
                  runId: "2",
                  iterationId: "b",
                  stage: "selection",
                  tracePath: "/trace",
                },
                nextAction: "review tool selection and the tool catalog",
              },
            ]
          : [],
    }));
    const user = userEvent.setup();
    render(<CombinedRunContent {...props} run={runs[1]} />);
    expect(screen.getByRole("heading", { name: "What broke" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "How to fix" })).toBeVisible();
    expect(screen.getByTestId("run-verdict-sentence")).toHaveTextContent(
      "an expected tool call was never made",
    );
    expect(screen.getAllByTestId("run-verdict-insights")).toHaveLength(1);
    expect(mocks.requestInsight).not.toHaveBeenCalled();

    await user.click(screen.getByRole("combobox", { name: "Findings for" }));
    await user.click(screen.getByRole("option", { name: "ChatGPT · gpt-5.1" }));
    expect(screen.queryByRole("heading", { name: "What broke" })).toBeNull();
    expect(
      screen.getByText(
        "No supported finding yet. Evidence is incomplete; this does not mean the run passed.",
      ),
    ).toBeVisible();
    expect(mocks.requestInsight).not.toHaveBeenCalled();
  });

  it("scopes findings, evidence navigation and explicit AI requests to the selected run", async () => {
    mocks.showFindings = true;
    const user = userEvent.setup();
    const onOpenIteration = vi.fn();
    render(<CombinedRunContent {...props} onOpenIteration={onOpenIteration} />);

    expect(screen.getAllByTestId("findings-section")).toHaveLength(1);
    expect(screen.getByTestId("findings-section")).toHaveAttribute(
      "data-run-id",
      "3",
    );
    expect(screen.queryByTestId("run-verdict-insights")).toBeNull();
    expect(screen.getAllByTestId("run-verdict-pairing")).toHaveLength(3);
    expect(mocks.requestInsight).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Open evidence A" }));
    expect(onOpenIteration).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Open evidence C" }));
    expect(onOpenIteration).toHaveBeenLastCalledWith({
      testCaseId: "case",
      iterationId: "c",
    });

    await user.click(screen.getByRole("combobox", { name: "Findings for" }));
    await user.click(
      screen.getByRole("option", { name: "Cursor · sonnet", exact: true }),
    );
    expect(screen.getAllByTestId("findings-section")).toHaveLength(1);
    expect(screen.getByTestId("findings-section")).toHaveAttribute(
      "data-run-id",
      "1",
    );
    expect(screen.getByTestId("findings-section")).toHaveAttribute(
      "data-iteration-ids",
      "a",
    );
    expect(mocks.requestInsight).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Open evidence C" }));
    expect(onOpenIteration).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Open evidence A" }));
    expect(onOpenIteration).toHaveBeenLastCalledWith({
      testCaseId: "case",
      iterationId: "a",
    });
    await user.click(
      screen.getByRole("button", { name: "Add AI explanation" }),
    );
    expect(mocks.requestInsight).toHaveBeenCalledExactlyOnceWith("1", true, {
      mode: "findings",
    });
  });

  it("selects a visible run when pairing filters exclude the current findings run", async () => {
    mocks.showFindings = true;
    const user = userEvent.setup();
    render(<CombinedRunContent {...props} />);
    await user.click(
      screen.getByRole("combobox", { name: "Filter by client" }),
    );
    await user.click(
      screen.getByRole("option", { name: "Cursor", exact: true }),
    );
    expect(screen.getByTestId("findings-section")).toHaveAttribute(
      "data-run-id",
      "1",
    );
    await user.click(screen.getByRole("combobox", { name: "Filter by model" }));
    await user.click(
      screen.getByRole("option", { name: "gpt-5.1", exact: true }),
    );
    expect(screen.getByTestId("findings-section")).toHaveAttribute(
      "data-run-id",
      "2",
    );
    expect(
      screen.getByRole("combobox", { name: "Findings for" }),
    ).toHaveTextContent("Cursor · gpt-5.1");
    expect(mocks.requestInsight).not.toHaveBeenCalled();
  });

  it("opens all pairings from any member and filters metrics and columns without changing reports", async () => {
    const user = userEvent.setup();
    render(
      <EvaluateRunPage
        run={runs[0]}
        otherRuns={runs}
        hostNamesById={names}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
      >
        <CombinedRunContent {...props} />
      </EvaluateRunPage>,
    );
    expect(
      await screen.findByRole("textbox", { name: "Find a test case" }),
    ).toBeVisible();
    expect(screen.queryByText(/All \d+ client\/model pairings/)).toBeNull();
    expect(screen.queryByText(/\d+ of \d+ client\/model pairings/)).toBeNull();
    const matrix = screen.getByTestId("run-results-matrix");
    const toolbar = within(matrix).getByTestId("run-results-toolbar");
    const toolbarControls = [
      within(toolbar).getByRole("textbox", { name: "Find a test case" }),
      within(toolbar).getByRole("combobox", { name: "Filter by status" }),
      within(toolbar).getByRole("combobox", { name: "Filter by client" }),
      within(toolbar).getByRole("combobox", { name: "Filter by model" }),
    ];
    expect(
      toolbarControls.map((control) =>
        toolbarControls[0].compareDocumentPosition(control),
      ),
    ).toEqual([
      0,
      Node.DOCUMENT_POSITION_FOLLOWING,
      Node.DOCUMENT_POSITION_FOLLOWING,
      Node.DOCUMENT_POSITION_FOLLOWING,
    ]);
    expect(toolbarControls[1].compareDocumentPosition(toolbarControls[2])).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(
      within(matrix).queryByRole("button", { name: "Clear filters" }),
    ).toBeNull();
    const hero = screen.getByTestId("run-verdict-hero");
    expect(within(hero).queryByTestId("run-verdict-stat-delta")).toBeNull();
    expect(screen.queryByTestId("run-verdict-word")).toBeNull();
    expect(screen.queryByTestId("run-header-verdict")).toBeNull();
    expect(screen.queryByTestId("run-header-pairing-decision")).toBeNull();
    expect(screen.queryByTestId("run-header-decision-pill")).toBeNull();
    const pairingRows = within(hero).getAllByTestId("run-verdict-pairing");
    expect(pairingRows).toHaveLength(3);
    const rateOf = (row: HTMLElement) =>
      within(row).getByTestId("run-verdict-pairing-rate").textContent;
    expect(pairingRows[0]).toHaveTextContent("Cursor");
    expect(rateOf(pairingRows[0])).toBe("100%");
    expect(rateOf(pairingRows[1])).toBe("0%");
    expect(pairingRows[2]).toHaveTextContent("ChatGPT");
    expect(rateOf(pairingRows[2])).toBe("0%");
    expect(pairingRows[0]).toHaveTextContent("1/1 passed");
    expect(pairingRows[1]).toHaveTextContent("0/1 passed");
    expect(pairingRows[2]).toHaveTextContent("0/1 passed");
    expect(within(hero).queryByText("1 of 3")).toBeNull();
    expect(within(hero).queryByText(/ of /)).toBeNull();
    // Each row carries its own measurements; there is no rolled-up strip that
    // would report one latency for three different clients.
    expect(within(hero).queryByTestId("run-verdict-stats")).toBeNull();
    expect(
      within(pairingRows[0])
        .getAllByTestId("run-verdict-pairing-stat")
        .map((stat) => stat.textContent),
    ).toEqual(expect.arrayContaining([expect.stringContaining("P50")]));
    expect(screen.getAllByRole("columnheader")).toHaveLength(4);
    expect(
      screen.getByRole("heading", { name: /^\d+ Test cases?$/ }),
    ).toBeVisible();
    expect(screen.queryByText("Run results")).toBeNull();
    expect(
      screen.queryByText(
        /Cases down the rows. Clients and models across the columns/,
      ),
    ).toBeNull();
    expect(within(matrix).queryByLabelText(/loaded iterations/)).toBeNull();
    expect(within(matrix).queryByTestId("result-count-bar")).toBeNull();
    for (const run of runs)
      expect(mocks.decision).toHaveBeenCalledWith(
        expect.objectContaining({ runId: run._id, enabled: true }),
      );
    await user.click(
      screen.getByRole("combobox", { name: "Filter by client" }),
    );
    await user.click(
      screen.getByRole("option", { name: "Cursor", exact: true }),
    );
    expect(
      within(matrix).getByRole("button", { name: "Clear filters" }),
    ).toBeVisible();
    expect(screen.queryByText(/client\/model pairing/)).toBeNull();
    expect(within(hero).getAllByTestId("run-verdict-pairing")).toHaveLength(2);
    expect(within(hero).queryByText("1 of 2")).toBeNull();
    expect(screen.getAllByRole("columnheader")).toHaveLength(3);
    await user.click(screen.getByRole("combobox", { name: "Filter by model" }));
    await user.click(
      screen.getByRole("option", { name: "gpt-5.1", exact: true }),
    );
    const filteredPairing = within(hero).getByTestId("run-verdict-pairing");
    expect(
      within(filteredPairing).getByTestId("run-verdict-pairing-rate"),
    ).toHaveTextContent("0%");
    expect(screen.queryByTestId("run-header-pairing-decision")).toBeNull();
    expect(screen.queryByTestId("run-header-decision-pill")).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Filtered results" }),
    ).toBeNull();
    expect(screen.getAllByRole("columnheader")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Client report/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(
      within(matrix).queryByRole("button", { name: "Clear filters" }),
    ).toBeNull();
    expect(within(hero).getAllByTestId("run-verdict-pairing")).toHaveLength(3);
    expect(within(hero).queryByText("1 of 3")).toBeNull();
    expect(screen.getAllByRole("columnheader")).toHaveLength(4);
  });

  it("keeps the loaded report visible during a background refresh", () => {
    mocks.history.loading = true;
    render(<CombinedRunContent {...props} />);
    expect(screen.getByTestId("run-results-matrix")).toBeVisible();
    expect(
      screen.queryByText("Loading results for every client and model…"),
    ).toBeNull();
  });

  it("withholds partial totals when any pairing is unavailable and supports retry", async () => {
    mocks.history.errorCount = 1;
    mocks.history.details.delete("2");
    render(<CombinedRunContent {...props} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Results unavailable for 1",
    );
    expect(screen.queryByTestId("run-verdict-hero")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Retry results" }),
    );
    expect(mocks.history.retry).toHaveBeenCalled();
  });

  it("shows metric deltas against the previous combined launch", () => {
    const previousLaunch = [
      run("p1", "cursor", "anthropic/sonnet", {
        runGroupId: "prev",
        runNumber: 1,
        createdAt: 1000,
      }),
      run("p2", "cursor", "gpt-5.1", {
        runGroupId: "prev",
        runNumber: 1,
        createdAt: 1100,
      }),
      run("p3", "chatgpt", "gpt-5.1", {
        runGroupId: "prev",
        runNumber: 1,
        createdAt: 1200,
      }),
    ];
    const previousIterations = previousLaunch.map((member, index) => ({
      ...iteration(`prev-${index}`, member._id, "passed"),
      tokensUsed: 100,
      startedAt: 1000,
      updatedAt: 1500,
    }));
    render(
      <EvaluateRunPage
        run={runs[0]}
        otherRuns={runs}
        hostNamesById={names}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
      >
        <CombinedRunContent
          {...props}
          siblingRuns={[...previousLaunch, ...runs]}
          allIterations={[...previousIterations, ...iterations]}
          previousRunId="p1"
        />
      </EvaluateRunPage>,
    );
    const hero = screen.getByTestId("run-verdict-hero");
    const pairingRows = within(hero).getAllByTestId("run-verdict-pairing");
    const rateDeltaOf = (row: HTMLElement) =>
      within(within(row).getByTestId("run-verdict-pairing-rate")).queryByTestId(
        "run-verdict-stat-delta",
      );
    // A pairing that held its rate stays silent rather than printing an equals.
    expect(rateDeltaOf(pairingRows[0])).toBeNull();
    expect(within(pairingRows[0]).queryByText("=")).toBeNull();
    // Each regressed pairing reports its own rate drop in percentage points.
    for (const row of [pairingRows[1], pairingRows[2]]) {
      const rate = rateDeltaOf(row);
      expect(rate).toHaveTextContent("−100 pp");
      expect(
        within(row)
          .getAllByTestId("run-verdict-stat-delta")
          .map((delta) => delta.textContent),
      ).not.toContain("−1");
    }
    // The pairing whose pass rate held still reports how much slower it got.
    expect(
      within(pairingRows[0])
        .getAllByTestId("run-verdict-stat-delta")
        .map((delta) => delta.textContent),
    ).toEqual(["+1.5s", "+1.5s"]);
    // Never one rolled-up figure standing in for three different pairings.
    expect(within(hero).queryByLabelText("−2 vs previous run")).toBeNull();
  });

  it("does not turn mixed or unreadable member decisions into a passing run", () => {
    const base = buildRunVerdictHero({
      run: runs[0],
      iterations,
      decision: { status: "disabled", summary: null, diagnostics: [] },
    });
    const passing = {
      ...base,
      verdict: { word: "Passed", tone: "passed" as const, undecidedLine: null },
    };
    const unknown = {
      ...base,
      verdict: {
        word: "No verdict",
        tone: "neutral" as const,
        undecidedLine: null,
      },
    };
    const report = combinedReportView(
      runs.slice(0, 2),
      iterations,
      [passing, unknown],
      false,
    );
    expect(report.verdict.word).toBe("Mixed results");
    expect(report.stats.iterations).toEqual({ passed: 1, total: 3 });
    expect(combinedReportView(runs, iterations, [passing], false).pending).toBe(
      true,
    );
  });
});

describe("whole launch error toast", () => {
  const last = () => mocks.toast.mock.calls.at(-1)?.[1];
  const errorHistory = () => {
    mocks.history.details.set("2", {
      run: runs[1],
      iterations: [
        {
          ...iterations[1],
          status: "failed",
          error: "Missing required input filterId",
        },
      ],
    });
  };
  it("waits for slow reads even when filters hide that member", async () => {
    errorHistory();
    mocks.decision.mockImplementation(({ runId }: { runId: string }) => ({
      status: runId === "2" ? "loading" : "ready",
      summary: null,
      diagnostics: [],
    }));
    const user = userEvent.setup();
    const view = render(<CombinedRunContent {...props} />);
    expect(last()).toBeNull();
    await user.click(
      screen.getByRole("combobox", { name: "Filter by client" }),
    );
    await user.click(
      screen.getByRole("option", { name: "ChatGPT", exact: true }),
    );
    expect(last()).toBeNull();
    mocks.decision.mockReset();
    view.rerender(<CombinedRunContent {...props} />);
    expect(last()).toMatchObject({ errored: 1, finished: 3 });
    expect(mocks.toast.mock.calls.at(-1)?.[0]).toBe("same");
    expect(last().groups[0].errors).toEqual([
      { message: "Missing required input filterId", count: 1 },
    ]);
  });
  it("allows a retry after a failed results read and waits for chains", () => {
    errorHistory();
    mocks.history.errorCount = 1;
    const view = render(<CombinedRunContent {...props} />);
    expect(last()).toBeNull();
    mocks.history.errorCount = 0;
    mocks.chainStatus = "loading";
    view.rerender(<CombinedRunContent {...props} />);
    expect(last()).toBeNull();
    mocks.chainStatus = "ready";
    view.rerender(<CombinedRunContent {...props} />);
    expect(last()).toMatchObject({ errored: 1, finished: 3 });
  });
  it("does not summarize missing member results", () => {
    errorHistory();
    mocks.history.details.delete("1");
    const view = render(<CombinedRunContent {...props} />);
    expect(last()).toBeNull();
    mocks.history.details.set("1", {
      run: runs[0],
      iterations: [iterations[0]],
    });
    view.rerender(<CombinedRunContent {...props} />);
    expect(last()).toMatchObject({ errored: 1, finished: 3 });
  });
});

describe("combined run report — the client page each run used", () => {
  const previousLaunch = ["p1", "p2", "p3"].map((id, index) =>
    run(id, index < 2 ? "cursor" : "chatgpt", "gpt-5.1", {
      runGroupId: "prev",
      runNumber: 4,
      createdAt: 500 + index,
    }),
  );
  // The previous launch's rows, so the hero compares against it.
  const previousRows = previousLaunch.map((member, index) =>
    iteration(`prev-${index}`, member._id, "passed"),
  );
  const renderWithPages = (
    pages: Array<[string, string | null]>,
    allIterations = [...previousRows, ...iterations],
  ) =>
    render(
      <CombinedRunContent
        {...props}
        siblingRuns={[...previousLaunch, ...runs]}
        allIterations={allIterations}
        previousRunId="p1"
        clientPages={new Map(pages)}
      />,
    );
  const original = previousLaunch.map(
    (member): [string, string | null] => [member._id, null],
  );

  it("says so beside the deltas when the previous launch used another page", () => {
    renderWithPages([...original, ["1", "1"], ["2", "1"], ["3", "1"]]);
    expect(screen.getByRole("note")).toHaveTextContent(
      "Run #4 used the original page and this run used client page v1. Some of these changes can come from the page.",
    );
  });

  it("says this launch used more than one page when its runs differ", () => {
    renderWithPages([...original, ["1", "1"], ["2", null], ["3", null]]);
    expect(screen.getByRole("note")).toHaveTextContent(
      "Run #4 used the original page and this run used more than one page.",
    );
  });

  it("says nothing new when both launches used the same page", () => {
    renderWithPages([...original, ["1", null], ["2", null], ["3", null]]);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("says nothing while the hero shows no deltas against the previous launch", () => {
    renderWithPages([...original, ["1", "1"], ["2", "1"], ["3", "1"]], iterations);
    expect(screen.queryByRole("note")).toBeNull();
  });
});
