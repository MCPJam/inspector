import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  EvaluateRunPage,
  useEvaluateRunPageHeaderActions,
} from "../evaluate-run-page";
import type { EvalIteration, EvalSuiteRun, EvalSuite } from "../../evals/types";

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => false,
}));

// It reads Convex; its own test covers it.
vi.mock("../run-server-groups", () => ({ RunServerGroups: () => null }));

// The evidence query returns null for Journeys without a reviewed skill scope.
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: () => ({ data: null }),
}));

const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics", () => ({ track }));

const flags = vi.hoisted(() => ({ on: new Set<string>() }));
vi.mock("@/lib/feature-flags", async (orig) => ({
  ...(await orig<typeof import("@/lib/feature-flags")>()),
  useFeatureFlagEnabled: (key: string) => (flags.on.has(key) ? true : undefined),
}));
// It reads Convex; its own test covers the dialog.
vi.mock("../../climbs/ClimbFromRunButton", () => ({
  ClimbFromRunAction: (props: { runId: string; serverNames?: string[] }) => (
    <button type="button">
      Climb from {props.runId} on {props.serverNames?.join(", ")}
    </button>
  ),
}));
vi.mock("../../climbs/JourneyClimbFromRunAction", () => ({
  JourneyClimbFromRunAction: ({ runId, referenceServerId }: {
    runId: string;
    referenceServerId?: string;
  }) => <span>{runId} Journey eligibility for {referenceServerId ?? "unavailable reference"}</span>,
}));

function makeRun(
  overrides: Partial<EvalSuiteRun> & { _id: string },
): EvalSuiteRun {
  return {
    suiteId: "suite-1",
    createdBy: "u1",
    runNumber: 1,
    configRevision: "1",
    configSnapshot: { tests: [], environment: { servers: [] } },
    status: "completed",
    result: "failed",
    createdAt: 1_700_000_000_000,
    completedAt: 1_700_000_010_000,
    source: "ui",
    namedHostId: "host-1",
    summary: { total: 3, passed: 2, failed: 1, passRate: 67 },
    ...overrides,
  };
}

const hostNamesById = new Map<string, string | null>([["host-1", "Claude"]]);

describe("EvaluateRunPage", () => {
  it("cancels only the pinned run and routes its Climb action through Journey eligibility", async () => {
    const onCancelRun = vi.fn();
    const run = makeRun({
      _id: "journey-run",
      status: "running",
      configSnapshot: {
        tests: [{
          title: "Pinned Journey",
          query: "",
          runs: 1,
          expectedToolCalls: [],
          evalScenarioRevisionId: "r1",
        }],
        environment: { servers: ["standalone-mock"] },
      },
    });
    const props = {
      hostNamesById,
      otherRuns: [],
      defaultCompareRunId: null,
      onCompareWithRun: vi.fn(),
      onCancelRun,
    };
    const { rerender } = render(
      <EvaluateRunPage run={run} {...props}>Result</EvaluateRunPage>,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Cancel run" }));
    expect(onCancelRun).toHaveBeenCalledExactlyOnceWith(["journey-run"]);

    flags.on.add("climbs-enabled");
    try {
      rerender(
        <EvaluateRunPage run={{ ...run, status: "completed" }} {...props}>
          Result
        </EvaluateRunPage>,
      );
      expect(screen.getByText("journey-run Journey eligibility for unavailable reference")).toBeVisible();
      expect(screen.queryByRole("heading", { name: "Live server skills" })).toBeNull();
      expect(screen.queryByRole("button", { name: /^Climb from/ })).toBeNull();
      rerender(
        <EvaluateRunPage run={{
          ...run,
          status: "completed",
          configSnapshot: {
            ...run.configSnapshot,
            journeyReference: { serverId: "saved-reference", version: "echo-add-v1" },
          },
        }} {...props}>
          Result
        </EvaluateRunPage>,
      );
      expect(screen.getByText("journey-run Journey eligibility for saved-reference")).toBeVisible();
    } finally {
      flags.on.delete("climbs-enabled");
    }
  });

  it("records a run view on mount and again for another run", () => {
    track.mockClear();
    const props = {
      hostNamesById,
      otherRuns: [],
      defaultCompareRunId: null,
      onCompareWithRun: vi.fn(),
    };
    const { rerender } = render(
      <EvaluateRunPage run={makeRun({ _id: "run-a" })} {...props}>
        <div />
      </EvaluateRunPage>,
    );
    rerender(
      <EvaluateRunPage run={makeRun({ _id: "run-a" })} {...props}>
        <div />
      </EvaluateRunPage>,
    );
    rerender(
      <EvaluateRunPage run={makeRun({ _id: "run-b" })} {...props}>
        <div />
      </EvaluateRunPage>,
    );

    expect(
      track.mock.calls
        .filter(([event]) => event === "eval_run_viewed")
        .map(([, props]) => props.run_id),
    ).toEqual(["run-a", "run-b"]);
  });

  it("uses a simple Paper header with Compare as a visible action", () => {
    render(
      <EvaluateRunPage
        run={makeRun({ _id: "n57cvtk9tsmnbj5tpcvnmdgkwn8dnjeq" })}
        hostNamesById={hostNamesById}
        otherRuns={[makeRun({ _id: "other-run" })]}
        defaultCompareRunId="other-run"
        onCompareWithRun={vi.fn()}
      >
        <div>run body</div>
      </EvaluateRunPage>,
    );

    expect(screen.getByTestId("evaluate-run-page")).toHaveTextContent("Run #1");
    expect(screen.getByText("run body")).toBeTruthy();
    expect(screen.queryByText("All runs")).toBeNull();
    expect(screen.queryByText("latest + trends per client")).toBeNull();
    const header = screen.getByTestId("evaluate-run-header");
    expect(within(header).getByRole("heading", { name: "Run #1" })).toHaveClass(
      "text-2xl",
      "font-bold",
      "tracking-tight",
    );
    expect(
      within(header).getByRole("heading", { name: "Run #1" }),
    ).not.toHaveClass("font-mono");
    expect(within(header).queryByText("Report for")).toBeNull();
    expect(
      within(header).queryByTestId("evaluate-run-launch-context"),
    ).toBeNull();
    const compare = screen.getByRole("button", { name: "Compare runs" });
    expect(compare).toBeVisible();
    expect(compare).not.toBeDisabled();
    expect(screen.getByTestId("evaluate-run-compare-open")).toBe(compare);
    expect(screen.queryByRole("button", { name: "Export report" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run actions" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Run details" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "New run" })).toBeNull();
    expect(within(header).queryByText("Failed")).toBeNull();
    expect(within(header).queryByText("Passed")).toBeNull();
    expect(screen.queryByTestId("run-header-decision-pill")).toBeNull();
    expect(
      within(header).queryByRole("list", { name: "Clients and models" }),
    ).toBeNull();
  });

  it("opens report sharing from Run actions when the run has a report action", async () => {
    const onShareReport = vi.fn();
    const user = userEvent.setup();
    render(
      <EvaluateRunPage
        run={makeRun({ _id: "run" })}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        onShareReport={onShareReport}
      >
        <div />
      </EvaluateRunPage>,
    );

    const trigger = screen.getByRole("button", { name: "Run actions" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Share report" }));
    await waitFor(() =>
      expect(onShareReport).toHaveBeenCalledExactlyOnceWith(trigger),
    );
  });

  it.each([
    ["completed", "failed", "HOLD"],
    ["completed", "passed", "SHIP"],
    ["timed_out", "pending", "HOLD"],
    ["failed", "pending", "HOLD"],
    ["grading", "pending", "Grading"],
    ["running", "pending", "Running"],
    ["completed", "inconclusive", "Inconclusive"],
  ] as const)(
    "shows the run state for %s/%s (%s)",
    (status, result, label) => {
      render(
        <EvaluateRunPage
          run={makeRun({ _id: "run", status, result })}
          hostNamesById={hostNamesById}
          otherRuns={[]}
          defaultCompareRunId={null}
          onCompareWithRun={vi.fn()}
        >
          body
        </EvaluateRunPage>,
      );
      const header = screen.getByTestId("evaluate-run-header");
      if (label === "HOLD" || label === "SHIP") {
        expect(
          within(header).queryByTestId("run-header-decision-pill"),
        ).toBeNull();
        return;
      }
      const pill = within(header).getByTestId("run-header-decision-pill");
      expect(
        within(pill).getByTestId("run-header-pairing-decision"),
      ).toHaveTextContent(label);
      expect(within(header).queryByText("Failed")).toBeNull();
      expect(within(header).queryByText("Passed")).toBeNull();
      expect(within(header).queryByTestId("run-header-verdict")).toBeNull();
    },
  );

  it.each([
    ["passed", "cancelled"],
    ["failed", "inconclusive"],
  ] as const)("omits a launch-wide status for %s and %s", (result, siblingResult) => {
    render(
      <EvaluateRunPage
        run={makeRun({ _id: "current", runGroupId: "launch", result })}
        hostNamesById={hostNamesById}
        otherRuns={[
          makeRun({ _id: "sibling", runGroupId: "launch", result: siblingResult }),
        ]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
      >
        body
      </EvaluateRunPage>,
    );
    expect(
      within(screen.getByTestId("evaluate-run-header")).queryByRole("status"),
    ).not.toBeInTheDocument();
  });

  it("keeps a stable run title without repeating grouped models in the header", () => {
    render(
      <EvaluateRunPage
        run={makeRun({
          _id: "current",
          runGroupId: "launch",
          effectiveModelId: "sonnet",
        })}
        hostNamesById={hostNamesById}
        otherRuns={[
          makeRun({
            _id: "sibling",
            runGroupId: "launch",
            effectiveModelId: "opus",
            result: "passed",
          }),
          makeRun({
            _id: "old",
            runGroupId: "older",
            effectiveModelId: "other",
          }),
        ]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        suiteName="   "
      >
        body
      </EvaluateRunPage>,
    );
    expect(screen.getByRole("heading", { name: "Run #1" })).toBeVisible();
    expect(screen.getByTestId("evaluate-run-header")).not.toHaveAttribute("tabindex");
    expect(screen.queryByText(/client\/model pairing/)).toBeNull();
    expect(screen.queryByText("HOLD")).toBeNull();
    expect(screen.queryByText("SHIP")).toBeNull();
    expect(screen.queryByRole("button", { name: /Client report/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run actions" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Run details" })).toBeNull();
    const header = within(screen.getByTestId("evaluate-run-header"));
    expect(header.queryByText("sonnet")).toBeNull();
    expect(header.queryByText("opus")).toBeNull();
  });

  it("omits Hold badges for all failed pairings", () => {
    render(
      <EvaluateRunPage
        run={makeRun({
          _id: "current",
          runGroupId: "launch",
          namedHostId: "host-1",
          effectiveModelId: "sonnet",
        })}
        hostNamesById={
          new Map([
            ["host-1", "Claude"],
            ["host-2", "Cursor"],
          ])
        }
        otherRuns={[
          makeRun({
            _id: "sibling",
            runGroupId: "launch",
            namedHostId: "host-2",
            effectiveModelId: "opus",
            result: "failed",
          }),
        ]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
      >
        body
      </EvaluateRunPage>,
    );
    expect(screen.queryByText("HOLD")).toBeNull();
  });

  it("keeps launch metadata out of the header", () => {
    render(
      <EvaluateRunPage
        run={makeRun({
          _id: "n57cvtk9tsmnbj5tpcvnmdgkwn8dnjeq",
          configSnapshot: {
            tests: [],
            environment: { servers: ["Excalidraw (App)"] },
          },
        })}
        hostNamesById={hostNamesById}
        otherRuns={[makeRun({ _id: "other-run" })]}
        defaultCompareRunId="other-run"
        onCompareWithRun={vi.fn()}
      >
        <div>run body</div>
      </EvaluateRunPage>,
    );

    expect(screen.queryByTestId("evaluate-run-launch-context")).toBeNull();
    expect(screen.queryByTestId("evaluate-run-servers")).toBeNull();
    expect(screen.queryByText("Excalidraw (App)")).toBeNull();
  });

  it("disables Compare when there is no other run", async () => {
    render(
      <EvaluateRunPage
        run={makeRun({ _id: "only-run" })}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
      >
        <div>run body</div>
      </EvaluateRunPage>,
    );

    const compare = screen.getByRole("button", { name: "Compare runs" });
    expect(compare).toBeDisabled();
    expect(compare).toHaveAttribute("title", "Need at least two runs");
  });

  it("closes launch review when navigation selects the accepted run", async () => {
    const props = {
      hostNamesById,
      otherRuns: [],
      defaultCompareRunId: null,
      onCompareWithRun: vi.fn(),
      launchReview: {
        suite: {
          _id: "suite-1",
          name: "Suite",
          environment: { servers: [] },
        } as EvalSuite,
        cases: [],
        hostNamesById,
        onStart: vi.fn(),
      },
      children: <div>Live results</div>,
    };
    const { rerender } = render(
      <EvaluateRunPage {...props} run={makeRun({ _id: "old" })} />,
    );
    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "Run again" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Run again" }));
    expect(screen.getByRole("dialog")).toBeVisible();
    rerender(
      <EvaluateRunPage
        {...props}
        run={makeRun({ _id: "accepted", status: "running" })}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Live results")).toBeVisible();
  });

  it("opens the compare picker and confirms the default other run", async () => {
    const user = userEvent.setup();
    const onCompareWithRun = vi.fn();

    render(
      <EvaluateRunPage
        run={makeRun({ _id: "this-run" })}
        hostNamesById={hostNamesById}
        otherRuns={[
          makeRun({
            _id: "prev-run",
            summary: { total: 3, passed: 2, failed: 1, passRate: 67 },
          }),
        ]}
        defaultCompareRunId="prev-run"
        onCompareWithRun={onCompareWithRun}
        onExport={vi.fn()}
      >
        <div>run body</div>
      </EvaluateRunPage>,
    );

    expect(screen.queryByRole("button", { name: "Export report" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Compare runs" }));
    expect(screen.getByTestId("evaluate-run-compare")).toBeTruthy();
    expect(screen.queryByText("run body")).toBeNull();

    await user.click(screen.getByTestId("evaluate-run-compare-confirm"));
    expect(onCompareWithRun).toHaveBeenCalledWith("prev-run");
  });

  it("keeps overflow only when header actions remain", async () => {
    function HeaderActionChild({ onImprove }: { onImprove?: () => void }) {
      useEvaluateRunPageHeaderActions(onImprove ? { onImprove } : null);
      return <div>run body</div>;
    }

    const pageProps = {
      run: makeRun({ _id: "this-run" }),
      hostNamesById,
      otherRuns: [makeRun({ _id: "other-run" })],
      defaultCompareRunId: "other-run",
      onCompareWithRun: vi.fn(),
    };
    const { rerender } = render(
      <EvaluateRunPage {...pageProps}>
        <HeaderActionChild />
      </EvaluateRunPage>,
    );

    expect(screen.getByRole("button", { name: "Compare runs" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Run actions" })).toBeNull();

    rerender(
      <EvaluateRunPage {...pageProps}>
        <HeaderActionChild onImprove={vi.fn()} />
      </EvaluateRunPage>,
    );

    const overflow = await screen.findByRole("button", { name: "Run actions" });
    expect(overflow).toBeVisible();
    await userEvent.setup().click(overflow);
    expect(
      screen.getByRole("menuitem", { name: "Prompt to improve" }),
    ).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Compare runs" })).toBeNull();
  });
});

it("navigates directly to the comparison page when Compare runs is clicked", async () => {
  const onOpenComparison = vi.fn();
  render(
    <EvaluateRunPage
      run={makeRun({ _id: "current" })}
      otherRuns={[makeRun({ _id: "other" })]}
      hostNamesById={new Map()}
      defaultCompareRunId="other"
      onCompareWithRun={vi.fn()}
      onOpenComparison={onOpenComparison}
    >
      <p>Run details</p>
    </EvaluateRunPage>,
  );
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Compare runs" }));
  expect(onOpenComparison).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("evaluate-run-compare")).toBeNull();
});

describe("run heading and scope", () => {
  const iteration = (
    _id: string,
    suiteRunId: string,
    testCaseId: string,
  ): EvalIteration =>
    ({
      _id,
      suiteRunId,
      testCaseId,
      result: "passed",
      status: "completed",
    }) as unknown as EvalIteration;

  it.each([
    [1, "Run #1"],
    [undefined, "Run j1234567"],
  ] as const)(
    "places the run number below the suite heading for run number %s",
    (runNumber, label) => {
      render(
        <EvaluateRunPage
          run={makeRun({ _id: "j1234567890abcdef", runNumber })}
          suiteName="Excalidraw"
          hostNamesById={hostNamesById}
          otherRuns={[]}
          defaultCompareRunId={null}
          onCompareWithRun={vi.fn()}
        >
          <p>body</p>
        </EvaluateRunPage>,
      );

      const header = within(screen.getByTestId("evaluate-run-header"));
      const title = header.getByRole("heading", { name: "Excalidraw" });
      const runLabel = header.getByText(label);
      expect(title).toBeVisible();
      expect(runLabel).not.toHaveAttribute("data-slot", "badge");
      expect(title.compareDocumentPosition(runLabel)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    },
  );

  it("counts cases, iterations, and pairings from this page's runs only", () => {
    render(
      <EvaluateRunPage
        run={makeRun({ _id: "current" })}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        iterations={[
          iteration("i1", "current", "case-a"),
          iteration("i2", "current", "case-a"),
          iteration("i3", "current", "case-b"),
          // Another run of the same suite. Its rows describe a different
          // population and must not inflate this page's counts.
          iteration("i4", "someone-else", "case-c"),
        ]}
      >
        <p>body</p>
      </EvaluateRunPage>,
    );

    const scope = within(screen.getByTestId("evaluate-run-scope"));
    expect(scope.getByText("2 test cases")).toBeVisible();
    expect(scope.getByText("3 iterations")).toBeVisible();
  });

  it.each<[(number | undefined)[], string | null]>([
    [[1], "1 iteration had calls blocked by policy"],
    [[1, 2], "3 iterations had calls blocked by policy"],
    [[undefined, undefined], null],
  ])("adds up blocked iterations %j across the launch", (counts, line) => {
    const [run, ...relatedRuns] = counts.map((policyBlockedIterations, index) =>
      makeRun({
        _id: `run-${index}`,
        runGroupId: "launch",
        summary: { total: 3, passed: 2, failed: 1, passRate: 67, policyBlockedIterations },
      }),
    );
    const anotherLaunch = makeRun({
      _id: "earlier",
      runGroupId: "earlier-launch",
      summary: { total: 3, passed: 2, failed: 1, passRate: 67, policyBlockedIterations: 9 },
    });
    render(
      <EvaluateRunPage
        run={run}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        relatedRuns={[...relatedRuns, anotherLaunch]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
      >
        <p>body</p>
      </EvaluateRunPage>,
    );

    if (line) expect(screen.getByText(line)).toBeVisible();
    else expect(screen.queryByText(/blocked by policy/)).toBeNull();
  });

  it("says nothing about scope before any iteration has arrived", () => {
    render(
      <EvaluateRunPage
        run={makeRun({ _id: "current" })}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        iterations={[]}
      >
        <p>body</p>
      </EvaluateRunPage>,
    );

    expect(screen.queryByTestId("evaluate-run-scope")).toBeNull();
  });
});

describe("EvaluateRunPage cancel", () => {
  const running = (id: string, overrides: Partial<EvalSuiteRun> = {}) =>
    makeRun({
      _id: id,
      status: "running",
      result: "pending",
      completedAt: undefined,
      runGroupId: "launch-1",
      ...overrides,
    });

  it("cancels every still-running pairing of the launch, not just this run", async () => {
    const user = userEvent.setup();
    const onCancelRun = vi.fn();
    render(
      <EvaluateRunPage
        run={running("run-a")}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        relatedRuns={[
          running("run-a"),
          running("run-b"),
          // Same launch, already finished: cancelling it would throw.
          makeRun({
            _id: "run-c",
            runGroupId: "launch-1",
            status: "completed",
          }),
        ]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        onCancelRun={onCancelRun}
      >
        <div>run body</div>
      </EvaluateRunPage>,
    );

    // Cancel takes the primary slot, so "Run again" is not offered beside a
    // run that is still going.
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancel run" }));
    expect(onCancelRun).toHaveBeenCalledWith(["run-a", "run-b"]);
  });

  it("gives the primary slot back to Run again once the run settles", () => {
    render(
      <EvaluateRunPage
        run={makeRun({ _id: "run-a" })}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        onCancelRun={vi.fn()}
        launchReview={{ onStart: vi.fn() } as never}
      >
        <div>run body</div>
      </EvaluateRunPage>,
    );

    expect(screen.getByRole("button", { name: "Run again" })).toBeTruthy();
    expect(screen.queryByTestId("evaluate-run-page-cancel")).toBeNull();
  });

  it("offers a climb from a completed run with climbs on", () => {
    const page = (run: EvalSuiteRun) =>
      render(
        <EvaluateRunPage
          run={run}
          hostNamesById={hostNamesById}
          otherRuns={[]}
          defaultCompareRunId={null}
          onCompareWithRun={vi.fn()}
        >
          <div>run body</div>
        </EvaluateRunPage>,
      );
    const completed = makeRun({
      _id: "run-a",
      configSnapshot: { tests: [], environment: { servers: ["orders"] } },
    });
    flags.on = new Set(["climbs-enabled"]);
    try {
      const { unmount } = page(completed);
      expect(screen.getByRole("button", { name: "Climb from run-a on orders" })).toBeTruthy();
      unmount();
      // A run still going can't be climbed from yet.
      const going = page(running("run-b"));
      expect(screen.queryByRole("button", { name: /^Climb from/ })).toBeNull();
      going.unmount();
    } finally {
      flags.on = new Set();
    }
    page(completed);
    expect(screen.queryByRole("button", { name: /^Climb from/ })).toBeNull();
  });

  it("offers no cancel once the run has finished", () => {
    render(
      <EvaluateRunPage
        run={makeRun({ _id: "run-a" })}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        onCancelRun={vi.fn()}
      >
        <div>run body</div>
      </EvaluateRunPage>,
    );

    expect(screen.queryByTestId("evaluate-run-page-cancel")).toBeNull();
  });

  it("cancels a grading run — the judge is still billing", () => {
    render(
      <EvaluateRunPage
        run={running("run-a", { status: "grading" })}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        onCancelRun={vi.fn()}
      >
        <div>run body</div>
      </EvaluateRunPage>,
    );

    expect(screen.getByTestId("evaluate-run-page-cancel")).toBeTruthy();
  });

  it("disables the button while the cancel is in flight", () => {
    render(
      <EvaluateRunPage
        run={running("run-a")}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        onCancelRun={vi.fn()}
        cancellingRunId="run-a"
      >
        <div>run body</div>
      </EvaluateRunPage>,
    );

    expect(screen.getByRole("button", { name: "Cancel run" })).toBeDisabled();
  });

  it("stays out of the way when the page has no cancel handler", () => {
    render(
      <EvaluateRunPage
        run={running("run-a")}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
      >
        <div>run body</div>
      </EvaluateRunPage>,
    );

    expect(screen.queryByTestId("evaluate-run-page-cancel")).toBeNull();
  });
});

describe("a run cancelled during a write", () => {
  it("names the uncertain write and carries it into Run again", async () => {
    const user = userEvent.setup();
    const cancelled = makeRun({ _id: "run", status: "cancelled", result: "cancelled" });
    const iteration = (suiteRunId: string, toolName: string) =>
      ({ _id: `it-${suiteRunId}`, suiteRunId, status: "cancelled", result: "cancelled",
        actualToolCalls: [{ toolName, arguments: {} }],
        metadata: { stopReason: "user_cancelled", uncertainWrites: [{ toolName }] },
      }) as unknown as EvalIteration;
    render(
      <EvaluateRunPage
        run={cancelled}
        iterations={[iteration("run", "create_item"), iteration("other", "delete_item")]}
        hostNamesById={hostNamesById}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        launchReview={{
          suite: { _id: "suite-1", name: "Suite", environment: { servers: [] } } as EvalSuite,
          cases: [],
          hostNamesById,
          onStart: vi.fn(),
        }}
      >
        <div />
      </EvaluateRunPage>,
    );
    expect(screen.getByTestId("evaluate-run-uncertain-writes")).toHaveTextContent(
      "Cancelled while create_item was running. Its result is unknown",
    );
    expect(screen.queryByText(/delete_item/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Run again" }));
    expect(
      within(screen.getByRole("dialog")).getByText("Running again can repeat create_item."),
    ).toBeVisible();
  });

  it("shows commit SHA and branch as plain text in run detail for a laptop run with no repository URL", () => {
    render(
      <EvaluateRunPage
        run={makeRun({
          _id: "laptop-detail",
          source: "cli",
          ciMetadata: {
            commitSha: "feef84af500322d5c79e9591c1fd6ee106dbbe2a",
            branch: "qa/laptop",
          },
        })}
        hostNamesById={new Map([["host-1", "Claude"]])}
        otherRuns={[]}
        defaultCompareRunId={null}
        onCompareWithRun={vi.fn()}
        suiteName="Echo"
      >
        <div />
      </EvaluateRunPage>,
    );
    const gitBadge = within(screen.getByTestId("evaluate-run-git"));
    expect(gitBadge.getByText("feef84a")).toBeVisible();
    expect(gitBadge.getByText("feef84a")).toHaveAttribute(
      "title",
      "feef84af500322d5c79e9591c1fd6ee106dbbe2a",
    );
    expect(gitBadge.getByText("qa/laptop")).toBeVisible();
    expect(gitBadge.getByText("qa/laptop")).toHaveAttribute(
      "title",
      "qa/laptop",
    );
    expect(gitBadge.queryByRole("link")).toBeNull();
  });
});
