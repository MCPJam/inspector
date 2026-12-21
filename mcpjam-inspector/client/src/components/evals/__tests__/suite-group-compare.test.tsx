import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { EvalRunDiff, EvalRunNumericDiff, EvalSuiteRunListItem } from "../types";
import { SuiteGroupCompare } from "../suite-group-compare";

const mocks = vi.hoisted(() => ({
  getRunDiff: vi.fn(),
  /** What run detail's read answers per run id. */
  records: new Map<string, unknown>(),
  requested: [] as string[],
}));

vi.mock("convex/react", () => ({
  useAction: () => mocks.getRunDiff,
  useQueries: (
    requests: Record<
      string,
      { query: FunctionReference<"query">; args: { runId: string } }
    >,
  ) =>
    Object.fromEntries(
      Object.entries(requests).map(([key, { query, args }]) => {
        mocks.requested.push(`${getFunctionName(query)} ${args.runId}`);
        return [key, mocks.records.get(args.runId)];
      }),
    ),
}));

const none: EvalRunNumericDiff = {
  base: null,
  compare: null,
  delta: null,
  percentDelta: null,
};

function diff(baseId: string, compareId: string): EvalRunDiff {
  const side = (id: string, runNumber: number) => ({
    id,
    runNumber,
    source: "ui" as const,
    framework: null,
    createdAt: runNumber * 1_000,
    completedAt: null,
    summary: null,
  });
  return {
    suite: { id: "suite-1", name: "Checkout Suite", source: "ui" },
    baseRun: side(baseId, 1),
    compareRun: side(compareId, 2),
    metrics: {
      startOffsetMs: none,
      wallDurationMs: none,
      totalTokens: none,
      inputTokens: none,
      outputTokens: none,
      cachedInputTokens: none,
      reasoningTokens: none,
      estimatedCostUsd: none,
    },
    scores: { passRatePercent: none, total: none, passed: none, failed: none },
    cases: [],
  };
}

function run(id: string, runGroupId: string): EvalSuiteRunListItem {
  return {
    _id: id,
    suiteId: "suite-1",
    createdBy: "u1",
    runNumber: 1,
    configRevision: "1",
    configSnapshot: { tests: [], environment: { servers: [] } },
    status: "completed",
    createdAt: 1_000,
    namedHostId: "h-claude",
    runGroupId,
  } as EvalSuiteRunListItem;
}

function renderCompare() {
  render(
    <SuiteGroupCompare
      groups={[
        { key: "g-new", label: "Newer", runs: [run("run-new", "g-new")] },
        { key: "g-old", label: "Older", runs: [run("run-old", "g-old")] },
      ]}
      hostNamesById={new Map([["h-claude", "Claude"]])}
      onBack={vi.fn()}
      onOpenRun={vi.fn()}
    />,
  );
}

describe("SuiteGroupCompare — client pages", () => {
  beforeEach(() => {
    mocks.getRunDiff.mockReset();
    mocks.getRunDiff.mockResolvedValue(diff("run-old", "run-new"));
    mocks.records = new Map();
    mocks.requested = [];
  });

  it("reads both runs and names both versions across a switch (V26)", async () => {
    mocks.records = new Map([
      ["run-old", { runnerCapabilities: ["harness-execution"] }],
      ["run-new", { runnerCapabilities: ["client-page:1"] }],
    ]);
    renderCompare();
    expect(await screen.findByRole("note")).toHaveTextContent(
      "The base run used the original page and the compared run used client page v1. Some of these changes can come from the page.",
    );
    expect(mocks.requested).toContain("testSuites:getTestSuiteRun run-old");
    expect(mocks.requested).toContain("testSuites:getTestSuiteRun run-new");
  });

  it("says nothing new for two runs on the same page", async () => {
    mocks.records = new Map([
      ["run-old", { runnerCapabilities: ["client-page:1"] }],
      ["run-new", { runnerCapabilities: ["client-page:1"] }],
    ]);
    renderCompare();
    expect(await screen.findByText("No cases were found in either run.")).toBeVisible();
    expect(screen.queryByRole("note")).toBeNull();
  });
});
