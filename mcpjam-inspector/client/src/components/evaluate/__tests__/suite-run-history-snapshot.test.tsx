import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import {
  SuiteRunHistorySnapshot,
  buildSuiteHistoryLaunches,
} from "../suite-run-history-snapshot";
import { metricsByRunFromIterations } from "../../evals/run-metrics";
import type { EvalIteration, EvalSuiteRun } from "../../evals/types";

function run(partial: Partial<EvalSuiteRun>): EvalSuiteRun {
  return {
    _id: "run-1",
    createdAt: 1_000,
    ...partial,
  } as unknown as EvalSuiteRun;
}

function iteration(partial: Partial<EvalIteration>): EvalIteration {
  return {
    _id: "it",
    suiteRunId: "run-1",
    result: "passed",
    status: "completed",
    tokensUsed: 0,
    actualToolCalls: [],
    startedAt: 0,
    updatedAt: 0,
    ...partial,
  } as unknown as EvalIteration;
}

describe("SuiteRunHistorySnapshot", () => {
  it("excludes a setup failure from a mixed launch and shows no point when none ran", () => {
    const setup = iteration({ status: "setup_failed", result: "pending", resultSource: "reported" });
    const launches = (items: EvalIteration[]) => buildSuiteHistoryLaunches(
      [run({status: "completed"})], metricsByRunFromIterations(items),
    );
    expect(launches([iteration({_id: "ok"}), setup])[0]?.point).toMatchObject({total: 1, passed: 1, passRate: 100});
    expect(launches([setup])[0]?.point).toBeNull();
  });

  it.each([undefined, 0, 1.5])("shows Cost only when measured: %s", (cost) => {
    render(
      <SuiteRunHistorySnapshot
        runs={[run({})]}
        metricsByRun={metricsByRunFromIterations([
          iteration({
            usage: cost === undefined ? undefined : { estimatedCostUsd: cost },
          }),
        ])}
      />,
    );
    if (cost === undefined)
      expect(screen.queryByText("Cost")).not.toBeInTheDocument();
    else expect(screen.getByText("Cost")).toBeInTheDocument();
  });

  it("renders nothing when there is no measured run", () => {
    const { container } = render(
      <SuiteRunHistorySnapshot
        runs={[]}
        metricsByRun={metricsByRunFromIterations([])}
      />,
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId("suite-metric-strip")).toBeNull();
  });

  it("shows the latest run the same way the legacy strip does", () => {
    render(
      <SuiteRunHistorySnapshot
        runs={[
          run({
            _id: "run-2",
            createdAt: 2_000,
            summary: { total: 2, passed: 1, failed: 1, passRate: 50 },
          }),
        ]}
        metricsByRun={metricsByRunFromIterations([
          iteration({
            _id: "a",
            suiteRunId: "run-2",
            result: "passed",
            tokensUsed: 1000,
            actualToolCalls: [{ toolName: "x", arguments: {} }],
            startedAt: 1_000_000,
            updatedAt: 1_002_000,
          }),
          iteration({
            _id: "b",
            suiteRunId: "run-2",
            result: "failed",
            tokensUsed: 1500,
            actualToolCalls: [
              { toolName: "x", arguments: {} },
              { toolName: "y", arguments: {} },
            ],
            startedAt: 1_000_000,
            updatedAt: 1_004_000,
          }),
        ])}
      />,
    );

    const root = screen.getByTestId("suite-run-history-snapshot");
    expect(screen.queryByTestId("suite-metric-strip")).toBeNull();
    expect(within(root).queryByText(/failed iteration/)).toBeNull();
    expect(within(root).getByText("50%")).toBeTruthy();
    expect(within(root).getByText("1/2 passed")).toBeTruthy();
    expect(within(root).queryByText("Latest run")).toBeNull();

    const latency = within(root).getByTestId("metric-strip-latency");
    expect(within(latency).getByText("P50")).toBeTruthy();
    expect(within(latency).getByText("P95")).toBeTruthy();
    expect(within(latency).getByText("3.00s")).toBeTruthy();
    expect(within(latency).getByText("3.90s")).toBeTruthy();
    expect(within(root).getByText("1.3k")).toBeTruthy();
    expect(within(root).getByText("3")).toBeTruthy();
    expect(within(root).getByText("latency / iteration")).toBeVisible();
    expect(within(root).getByText("avg tokens / iteration")).toBeVisible();
    expect(within(root).getByText("tool calls / run")).toBeVisible();
  });

  it("names the latest run against the series length", () => {
    render(
      <SuiteRunHistorySnapshot
        runs={[
          run({
            _id: "old",
            createdAt: 1,
            summary: { total: 1, passed: 1, failed: 0, passRate: 100 },
          }),
          run({
            _id: "new",
            createdAt: 2,
            summary: { total: 1, passed: 0, failed: 1, passRate: 0 },
          }),
        ]}
        metricsByRun={metricsByRunFromIterations([
          iteration({
            _id: "i-old",
            suiteRunId: "old",
            result: "passed",
          }),
          iteration({
            _id: "i-new",
            suiteRunId: "new",
            result: "failed",
          }),
        ])}
      />,
    );

    expect(screen.queryByText(/Latest run/)).toBeNull();
    expect(screen.queryByText(/trends across/)).toBeNull();
    expect(screen.getByText("0%")).toBeTruthy();
  });
  it("shows measured history trends with real run labels and leaves unpriced cost blank", () => {
    const bounds = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockReturnValue({
        left: 0,
        width: 120,
        top: 0,
        right: 120,
        bottom: 24,
        height: 24,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);
    try {
      render(
        <SuiteRunHistorySnapshot
          runs={[
            run({ _id: "new", runNumber: 9, createdAt: 3000 }),
            run({ _id: "missing", runNumber: 8, createdAt: 2000 }),
            run({ _id: "old", runNumber: 7, createdAt: 1000 }),
          ]}
          metricsByRun={metricsByRunFromIterations([
            iteration({
              _id: "new-it",
              suiteRunId: "new",
              result: "failed",
              tokensUsed: 2000,
              startedAt: 1000,
              updatedAt: 5000,
            }),
            iteration({
              _id: "missing-it",
              suiteRunId: "missing",
              startedAt: undefined,
              updatedAt: undefined,
            }),
            iteration({
              _id: "old-it",
              suiteRunId: "old",
              tokensUsed: 1000,
              startedAt: 1000,
              updatedAt: 3000,
            }),
          ])}
        />,
      );
      for (const metric of ["pass-rate", "latency", "tokens", "tool-calls"]) {
        expect(
          screen.getByTestId(`metric-sparkline-${metric}`),
        ).toBeInTheDocument();
      }
      expect(screen.queryByTestId("metric-sparkline-cost")).toBeNull();
      expect(screen.queryByText("not priced")).not.toBeInTheDocument();
      expect(screen.queryByText(/ pp$/)).toBeNull();
      const latency = screen.getByTestId("metric-sparkline-latency");
      fireEvent.mouseMove(latency, { clientX: 0 });
      expect(within(latency).getByText(/#7/)).toBeVisible();
      expect(
        within(latency).getByTestId("metric-sparkline-tooltip-value"),
      ).toHaveTextContent("P50 2.00s · P95 2.00s");
      fireEvent.mouseMove(latency, { clientX: 60 });
      expect(within(latency).getByText(/#9/)).toBeVisible();
      expect(
        within(latency).getByTestId("metric-sparkline-tooltip-value"),
      ).toHaveTextContent("P50 4.00s · P95 4.00s");
    } finally {
      bounds.mockRestore();
    }
  });

  it("does not call unfinished iterations passed", () => {
    render(
      <SuiteRunHistorySnapshot
        runs={[
          run({ summary: { total: 2, passed: 0, failed: 0, passRate: 0 } }),
        ]}
        metricsByRun={metricsByRunFromIterations([
          iteration({ result: "pending", status: "running" }),
        ])}
      />,
    );
    expect(screen.queryByText(/failed iteration/)).toBeNull();
    expect(screen.queryByText("All iterations passed")).toBeNull();
    expect(screen.getByText("0%")).toBeVisible();
    expect(screen.getByText("0/1 passed")).toBeVisible();
  });
});

describe("buildSuiteHistoryLaunches health", () => {
  const scored = (suiteRunId: string, passed: number, failed: number) => [
    ...Array.from({ length: passed }, (_, i) =>
      iteration({ _id: `${suiteRunId}-p${i}`, suiteRunId, result: "passed" }),
    ),
    ...Array.from({ length: failed }, (_, i) =>
      iteration({ _id: `${suiteRunId}-f${i}`, suiteRunId, result: "failed" }),
    ),
  ];
  const finished = (partial: Partial<EvalSuiteRun>) =>
    run({ suiteId: "suite-1", status: "completed", ...partial });

  it("gives a running launch its table verdict and no health", () => {
    const [launch] = buildSuiteHistoryLaunches(
      [finished({ _id: "r1", runNumber: 7, status: "running", result: "pending" })],
      metricsByRunFromIterations(scored("r1", 2, 0)),
    );
    expect(launch.verdict).toBe("Running");
    expect(launch.health).toBeNull();
  });

  it("leaves a rerun of failed cases out of health", () => {
    const [launch] = buildSuiteHistoryLaunches(
      [finished({ _id: "r1", runNumber: 8, result: "passed", rerunScope: "failed_cases" })],
      metricsByRunFromIterations(scored("r1", 2, 0)),
    );
    expect(launch.verdict).toBe("Passed");
    expect(launch.health).toBeNull();
  });

  it("counts only scored trials, and only the runs the filters keep", () => {
    const runs = [
      finished({ _id: "a", runNumber: 9, result: "failed", runGroupId: "g" }),
      finished({ _id: "b", runNumber: 10, result: "passed", runGroupId: "g" }),
    ];
    const metrics = metricsByRunFromIterations([
      ...scored("a", 1, 3),
      iteration({ _id: "a-skipped", suiteRunId: "a", status: "skipped", result: "pending" }),
      ...scored("b", 4, 0),
    ]);
    const [all] = buildSuiteHistoryLaunches(runs, metrics);
    expect(all.health).toEqual({ passed: 5, total: 8 });
    const [onlyB] = buildSuiteHistoryLaunches(runs, metrics, (id) => id === "b");
    expect(onlyB.health).toEqual({ passed: 4, total: 4 });
  });

  it("applies the filters before checking for a running client", () => {
    const runs = [
      finished({ _id: "a", runNumber: 12, status: "running", result: "pending", runGroupId: "g2" }),
      finished({ _id: "b", runNumber: 13, result: "passed", runGroupId: "g2" }),
    ];
    const metrics = metricsByRunFromIterations(scored("b", 4, 0));
    expect(buildSuiteHistoryLaunches(runs, metrics)[0].health).toBeNull();
    expect(
      buildSuiteHistoryLaunches(runs, metrics, (id) => id === "b")[0].health,
    ).toEqual({ passed: 4, total: 4 });
  });

  it("dates a launch by its latest run", () => {
    const [launch] = buildSuiteHistoryLaunches(
      [
        finished({ _id: "a", runNumber: 14, createdAt: 1_000, runGroupId: "g3" }),
        finished({ _id: "b", runNumber: 15, createdAt: 3_000, runGroupId: "g3" }),
      ],
      metricsByRunFromIterations(scored("a", 1, 0)),
    );
    expect(launch.date).toBe(3_000);
  });

  it("skips an inconclusive run", () => {
    const [launch] = buildSuiteHistoryLaunches(
      [finished({ _id: "r1", runNumber: 11, result: "inconclusive" as EvalSuiteRun["result"] })],
      metricsByRunFromIterations(scored("r1", 1, 1)),
    );
    expect(launch.verdict).toBe("Inconclusive");
    expect(launch.health).toBeNull();
  });

  it("shows the health row before any launch has metrics", () => {
    render(
      <SuiteRunHistorySnapshot
        runs={[finished({ _id: "r1", runNumber: 1, status: "running", result: "pending" })]}
        metricsByRun={metricsByRunFromIterations([])}
        nav={{ threshold: null, onOpenRun: vi.fn() }}
      />,
    );
    const health = screen.getByTestId("nav-suite-health");
    expect(health).toHaveTextContent("No scored runs");
    expect(health).toHaveTextContent("Last run #1 · Running");
    expect(screen.queryByTestId("suite-run-history-snapshot")).toBeNull();
  });
});
