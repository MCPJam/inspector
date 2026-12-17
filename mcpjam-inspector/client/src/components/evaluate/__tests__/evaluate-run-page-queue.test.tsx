import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ResolvedExecutionBudgets } from "@mcpjam/sdk/contract";
import { EvaluateRunPage } from "../evaluate-run-page";
import { buildRunResultsMatrix } from "../run-results-matrix-model";
import { RunVerdictHero } from "../run-verdict-hero";
import { buildHeroPairings } from "../run-verdict-hero-deltas";
import { buildRunVerdictHero } from "../run-verdict-hero-model";
import type { EvalIteration, EvalSuiteRun } from "../../evals/types";

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => false,
}));

// It reads Convex; its own test covers it.
vi.mock("../run-server-groups", () => ({
  RunServerGroups: () => null,
  useRunServerDetailsState: () => "loading",
}));

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

function budgets(maxConcurrentCases?: number): ResolvedExecutionBudgets {
  return {
    turnTimeoutMs: 360_000,
    unitTimeoutMs: 600_000,
    runTimeoutMs: 1_800_000,
    turnRetries: 2,
    ...(maxConcurrentCases === undefined ? {} : { maxConcurrentCases }),
    sources: {
      turnTimeoutMs: "default",
      unitTimeoutMs: "default",
      runTimeoutMs: "default",
      turnRetries: "default",
      ...(maxConcurrentCases === undefined
        ? {}
        : { maxConcurrentCases: "authored" as const }),
    },
  };
}

function makeRun(
  overrides: Partial<EvalSuiteRun> & { _id: string },
): EvalSuiteRun {
  return {
    suiteId: "suite-1",
    createdBy: "u1",
    runNumber: 7,
    configRevision: "1",
    configSnapshot: { tests: [], environment: { servers: [] } },
    status: "running",
    result: "pending",
    createdAt: 1_700_000_000_000,
    source: "ui",
    runGroupId: "launch",
    namedHostId: "claude",
    effectiveModelId: "sonnet",
    ...overrides,
  };
}

function iteration(
  id: string,
  runId: string,
  caseId: string,
  overrides: Partial<EvalIteration> = {},
): EvalIteration {
  return {
    _id: id,
    suiteRunId: runId,
    testCaseId: caseId,
    status: "pending",
    result: "pending",
    actualToolCalls: [],
    updatedAt: 1,
    testCaseSnapshot: {
      title: caseId,
      model: "sonnet",
      provider: "anthropic",
      query: caseId,
      expectedToolCalls: [],
    },
    ...overrides,
  } as EvalIteration;
}

const hostNamesById = new Map<string, string | null>([
  ["claude", "Claude Desktop"],
  ["chatgpt", "ChatGPT"],
]);

function renderPage(
  run: EvalSuiteRun,
  relatedRuns: EvalSuiteRun[],
  iterations: EvalIteration[],
) {
  return render(
    <EvaluateRunPage
      run={run}
      relatedRuns={relatedRuns}
      hostNamesById={hostNamesById}
      otherRuns={[]}
      defaultCompareRunId={null}
      onCompareWithRun={vi.fn()}
      iterations={iterations}
    >
      body
    </EvaluateRunPage>,
  );
}

function renderPairingCards(
  run: EvalSuiteRun,
  runs: EvalSuiteRun[],
  iterations: EvalIteration[],
) {
  const { targets } = buildRunResultsMatrix({
    run,
    runs,
    iterations,
    hostNamesById,
  });
  return render(
    <RunVerdictHero
      view={{
        ...buildRunVerdictHero({
          run,
          iterations,
          decision: { status: "disabled", summary: null, diagnostics: [] },
        }),
        pairings: buildHeroPairings({
          targets,
          previousLaunch: null,
          previousIterations: null,
        }),
      }}
    />,
  );
}

const claude = makeRun({
  _id: "run-a",
  configSnapshot: {
    tests: [],
    environment: { servers: [] },
    executionBudgets: budgets(1),
  },
});
const chatgpt = makeRun({
  _id: "run-b",
  runNumber: 8,
  namedHostId: "chatgpt",
  effectiveModelId: "gpt-5",
});
// Limit 1, two clients with three cases each: one running, five queued.
const started = [
  iteration("a1", "run-a", "refund", { status: "running", startedAt: 1 }),
  iteration("a2", "run-a", "refund"),
  iteration("a3", "run-a", "ship"),
  iteration("a4", "run-a", "cancel"),
  iteration("b1", "run-b", "refund", { testCaseSnapshot: undefined }),
  iteration("b2", "run-b", "ship", { testCaseSnapshot: undefined }),
  iteration("b3", "run-b", "cancel", { testCaseSnapshot: undefined }),
];

describe("EvaluateRunPage queue", () => {
  it("counts running and queued cases across every run of the Run all", () => {
    renderPage(claude, [claude, chatgpt], started);
    const pill = screen.getByTestId("run-header-decision-pill");
    // A polite live region, so a screen reader hears the counts change.
    expect(within(pill).getByRole("status")).toHaveTextContent(
      "1 running, 5 queued",
    );
  });

  it("shows the case counts in the corresponding client and model cards", () => {
    renderPairingCards(claude, [claude, chatgpt], started);
    const [claudeGroup, chatgptGroup] = within(
      screen.getByTestId("run-verdict-pairings"),
    ).getAllByRole("listitem");
    expect(claudeGroup).toHaveTextContent("Claude Desktop");
    expect(within(claudeGroup).getByTitle("sonnet")).toBeVisible();
    expect(within(claudeGroup).getByText("1 running, 2 queued")).toBeVisible();
    expect(chatgptGroup).toHaveTextContent("ChatGPT");
    expect(within(chatgptGroup).getByTitle("gpt-5")).toBeVisible();
    expect(within(chatgptGroup).getByText("0 running, 3 queued")).toBeVisible();
  });

  it("drops the queued half once nothing waits", () => {
    renderPage(claude, [claude, chatgpt], [
      iteration("a1", "run-a", "refund", { status: "running", startedAt: 1 }),
      iteration("b1", "run-b", "refund", { status: "running", startedAt: 1 }),
    ]);
    expect(screen.getByTestId("run-header-pairing-decision")).toHaveTextContent(
      "2 running",
    );
  });

  it("keeps the run's word when no case is running or queued", () => {
    renderPage(claude, [claude], []);
    expect(screen.getByTestId("run-header-pairing-decision")).toHaveTextContent(
      "Running",
    );
  });

  it("does not count a stopped run's untouched cases as queued", () => {
    const cancelled = { ...claude, status: "cancelled" as const };
    renderPage(cancelled, [cancelled], [iteration("a1", "run-a", "refund")]);
    expect(
      screen.getByTestId("run-header-pairing-decision"),
    ).toHaveTextContent("Cancelled");
  });

  it("names the limit and who shares it in Run details", () => {
    renderPage(claude, [claude, chatgpt], started);
    expect(screen.queryByTestId("evaluate-run-concurrency")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Run details" }));
    expect(screen.getByTestId("evaluate-run-concurrency")).toHaveTextContent(
      "Max concurrent cases is 1, shared by every client and model in this Run all.",
    );
  });

  it("names the limit for a Run all with one client and model", () => {
    const solo = makeRun({
      _id: "run-a",
      configSnapshot: {
        tests: [],
        environment: { servers: [] },
        executionBudgets: budgets(2),
      },
    });
    renderPage(solo, [solo], started.slice(0, 4));
    fireEvent.click(screen.getByRole("button", { name: "Run details" }));
    expect(screen.getByTestId("evaluate-run-concurrency")).toHaveTextContent(
      "Max concurrent cases is 2 for this Run all.",
    );
  });

  it("says nothing about a limit when the suite set none", () => {
    const unlimited = makeRun({
      _id: "run-a",
      configSnapshot: {
        tests: [],
        environment: { servers: [] },
        executionBudgets: budgets(),
      },
    });
    renderPage(unlimited, [unlimited, chatgpt], started);
    expect(screen.queryByTestId("evaluate-run-concurrency")).toBeNull();
    // Without a limit, a case that has not started still reads as queued.
    expect(screen.getByTestId("run-header-pairing-decision")).toHaveTextContent(
      "1 running, 5 queued",
    );
  });
});
