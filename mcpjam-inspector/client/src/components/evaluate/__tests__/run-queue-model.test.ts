import { describe, expect, it } from "vitest";
import {
  caseQueueState,
  cellStatus,
  concurrencyLimitLine,
  queueCountsLabel,
  runConcurrencyLimit,
  runQueueCounts,
  sumQueueCounts,
} from "../run-queue-model";
import type {
  EvalIteration,
  EvalSuiteRun,
  EvalSuiteRunListItem,
} from "../../evals/types";

function iteration(
  id: string,
  overrides: Partial<EvalIteration> = {},
): EvalIteration {
  return {
    _id: id,
    suiteRunId: "run-a",
    testCaseId: "refund",
    status: "pending",
    result: "pending",
    resultSource: "reported",
    actualToolCalls: [],
    updatedAt: 1,
    testCaseSnapshot: {
      title: "Refund order",
      model: "sonnet",
      provider: "anthropic",
      query: "Refund the order",
      expectedToolCalls: [],
    },
    ...overrides,
  } as EvalIteration;
}

function run(id: string): EvalSuiteRunListItem {
  return {
    _id: id,
    suiteId: "suite",
    runGroupId: "launch",
    effectiveModelId: "sonnet",
    status: "running",
    configSnapshot: {},
  } as EvalSuiteRunListItem;
}

const passed = { status: "completed", result: "passed" } as const;

describe("caseQueueState", () => {
  it("shows a claimed row waiting for a sandbox as queued until admitted", () => {
    const waiting = iteration("waiting", {
      status: "running",
      startedAt: 1,
      metadata: { waitingForSandbox: true },
    });
    expect(caseQueueState([waiting])).toBe("queued");
    expect(
      caseQueueState([waiting, iteration("active", { status: "running" })]),
    ).toBe("running");
    expect(caseQueueState([{ ...waiting, status: "cancelled" }])).toBeNull();
  });

  it("is Queued while every iteration is pending and none has started", () => {
    expect(caseQueueState([iteration("a"), iteration("b")])).toBe("queued");
  });

  it("is Running once any iteration runs", () => {
    expect(
      caseQueueState([iteration("a"), iteration("b", { status: "running" })]),
    ).toBe("running");
  });

  it("is Running while finished iterations sit beside pending ones", () => {
    expect(caseQueueState([iteration("a", passed), iteration("b")])).toBe(
      "running",
    );
  });

  it("is Running when a pending iteration has already started", () => {
    expect(caseQueueState([iteration("a", { startedAt: 1_000 })])).toBe(
      "running",
    );
  });

  it("has no state once nothing is pending or running", () => {
    expect(caseQueueState([iteration("a", passed)])).toBeNull();
    expect(caseQueueState([])).toBeNull();
  });
});

describe("cellStatus", () => {
  it("splits an unfinished cell into Running and Queued", () => {
    expect(cellStatus([iteration("a")])).toBe("queued");
    expect(cellStatus([iteration("a", { status: "running" })])).toBe(
      "running",
    );
    expect(cellStatus([iteration("a", passed), iteration("b")])).toBe(
      "running",
    );
  });

  it("keeps a finished cell's result", () => {
    expect(cellStatus([iteration("a", passed)])).toBe("passed");
    expect(
      cellStatus([
        iteration("a", passed),
        iteration("b", { status: "completed", result: "failed" }),
      ]),
    ).toBe("failed");
    expect(cellStatus([])).toBeNull();
    expect(
      cellStatus([
        iteration("a", { status: "left_recording", result: "failed" }),
      ]),
    ).toBe("left_recording");
  });
});

describe("runQueueCounts", () => {
  it("counts cases, not iterations, and only this run's", () => {
    const counts = runQueueCounts(run("run-a"), [
      // Running: one of two iterations started.
      iteration("r1", { status: "running" }),
      iteration("r2"),
      // Queued: three untouched iterations of one case.
      iteration("q1", { testCaseId: "ship" }),
      iteration("q2", { testCaseId: "ship" }),
      iteration("q3", { testCaseId: "ship" }),
      // Done: not counted.
      iteration("d1", { testCaseId: "cancel", ...passed }),
      // Another run of the Run all.
      iteration("x1", { suiteRunId: "run-b", testCaseId: "other" }),
    ]);
    expect(counts).toEqual({ running: 1, queued: 1 });
  });

  it("adds the runs of a Run all together", () => {
    expect(
      sumQueueCounts([
        { running: 1, queued: 5 },
        { running: 0, queued: 6 },
      ]),
    ).toEqual({ running: 1, queued: 11 });
    expect(sumQueueCounts([])).toEqual({ running: 0, queued: 0 });
  });
});

describe("queueCountsLabel", () => {
  it.each([
    [{ running: 1, queued: 11 }, "1 running, 11 queued"],
    [{ running: 0, queued: 4 }, "0 running, 4 queued"],
    [{ running: 12, queued: 0 }, "12 running"],
    [{ running: 0, queued: 0 }, null],
  ])("labels %j as %j", (counts, label) => {
    expect(queueCountsLabel(counts)).toBe(label);
  });
});

describe("the limit a run froze", () => {
  const snapshot = (executionBudgets?: { maxConcurrentCases?: number }) =>
    ({
      configSnapshot: {
        tests: [],
        environment: { servers: [] },
        ...(executionBudgets ? { executionBudgets } : {}),
      },
    }) as Pick<EvalSuiteRun, "configSnapshot">;

  it("reads the limit from the run's snapshot", () => {
    expect(runConcurrencyLimit(snapshot({ maxConcurrentCases: 2 }))).toBe(2);
  });

  it("is null when the suite set no limit or the run predates budgets", () => {
    expect(runConcurrencyLimit(snapshot({}))).toBeNull();
    expect(runConcurrencyLimit(snapshot())).toBeNull();
    expect(runConcurrencyLimit({})).toBeNull();
  });

  it("says who shares the limit", () => {
    expect(concurrencyLimitLine(1, 2)).toBe(
      "Max concurrent cases is 1, shared by every client and model in this Run all.",
    );
    expect(concurrencyLimitLine(2, 1)).toBe(
      "Max concurrent cases is 2 for this Run all.",
    );
  });
});
