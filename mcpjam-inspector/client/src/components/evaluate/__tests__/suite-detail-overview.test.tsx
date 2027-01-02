import { useState } from "react";
import { fireEvent, within } from "@testing-library/react";
import {
  SuiteRunReviewContent,
  type SuiteRunReviewProps,
} from "../suite-run-review";
import {
  useEvalGeneration,
  evalSuiteKey,
  registerEvalSuite,
  followAuthoringJob,
} from "@/lib/mcpjam-agent/eval-workspace";
import { openEvalChat } from "@/lib/mcpjam-agent/eval-scope";
import { authoringRequest } from "@/lib/apis/eval-authoring-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, userEvent } from "@/test";
import { SuiteDetailOverview } from "../suite-detail-overview";
import { useSuiteResultsPageEnabled } from "@/hooks/use-suite-results-page-enabled";
import { SuiteRunsAsLine } from "../suite-runs-as";
import { track } from "@/lib/analytics";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import { metricsByRunFromIterations } from "../../evals/run-metrics";
import type {
  EvalCase,
  EvalIteration,
  EvalSuite,
  EvalSuiteRun,
} from "../../evals/types";

const { readRunPreflight } = vi.hoisted(() => ({
  readRunPreflight: vi.fn<() => SuiteRunReviewProps["preflight"]>(),
}));

vi.mock("../suite-run-matrix", () => ({
  ConfiguredSuiteRunReview: (props: SuiteRunReviewProps) => (
    <SuiteRunReviewContent {...props} preflight={readRunPreflight() ?? props.preflight} />
  ),
}));

vi.mock("@/lib/mcpjam-agent/eval-scope", async (original) => ({
  ...(await original<object>()),
  openEvalChat: vi.fn(() => "eval-generation-test"),
}));

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => false,
}));
vi.mock("@/hooks/use-is-member-actor", () => ({ useIsMemberActor: () => true }));
// The suite pills pick a client logo for the theme.
vi.mock("@/stores/preferences/preferences-provider", async (original) => ({
  ...(await original<object>()),
  usePreferencesStore: (select: (s: { themeMode: string }) => unknown) =>
    select({ themeMode: "light" }),
}));
// Off unless a test turns the new Suite page on.
vi.mock("@/hooks/use-suite-results-page-enabled", () => ({
  useSuiteResultsPageEnabled: vi.fn(() => undefined),
}));
vi.mock("@/lib/analytics", async (original) => ({
  ...(await original<object>()),
  track: vi.fn(),
}));
// The accounts line has its own tests; here it only has to land in the header.
vi.mock("../suite-runs-as", async (original) => ({
  ...(await original<object>()),
  SuiteRunsAsLine: vi.fn(() => null),
}));
// An imported draft opens in the step editor, which renders the model picker.
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: [] }),
}));
// Keep the generation store real while bypassing the authoring poll.
vi.mock("@/lib/mcpjam-agent/eval-workspace", async (original) => ({
  ...(await original<object>()),
  followAuthoringJob: vi.fn(async () => undefined),
}));
// Generation starts an authoring request, not a call into the suite bridge.
vi.mock("@/lib/apis/eval-authoring-api", async (original) => ({
  ...(await original<object>()),
  authoringRequest: vi.fn(async () => ({ jobId: "job-1" })),
  readAuthoringJob: vi.fn(async () => ({
    jobId: "job-1",
    status: "pending",
    phase: "draft",
    error: null,
    warnings: [],
    drafts: [],
  })),
}));

function makeSuite(overrides: Partial<EvalSuite> = {}): EvalSuite {
  return {
    _id: "suite-1",
    createdBy: "u1",
    name: "checkout-flow",
    description: "",
    configRevision: "1",
    environment: { servers: ["payments", "catalog"] },
    createdAt: 1,
    updatedAt: 1,
    source: "ui",
    defaultPassCriteria: { minimumPassRate: 80 },
    ...overrides,
  };
}

function makeCase(overrides: Partial<EvalCase> & { _id: string }): EvalCase {
  return {
    testSuiteId: "suite-1",
    createdBy: "u1",
    title: "Pay invoice",
    query: "Pay the open invoice",
    models: [{ model: "gpt-5-nano", provider: "openai" }],
    runs: 1,
    expectedToolCalls: [{ toolName: "checkout", arguments: {} }],
    ...overrides,
  };
}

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
    result: "passed",
    createdAt: 1_700_000_000_000,
    completedAt: 1_700_000_010_000,
    source: "ui",
    namedHostId: "host-1",
    ...overrides,
  };
}

function makeIteration(
  overrides: Partial<EvalIteration> & { _id: string },
): EvalIteration {
  return {
    createdBy: "u1",
    createdAt: 1_700_000_000_000,
    startedAt: 1_700_000_000_000,
    updatedAt: 1_700_000_008_000,
    iterationNumber: 1,
    status: "completed",
    result: "passed",
    actualToolCalls: [{ toolName: "checkout", arguments: {} }],
    tokensUsed: 120,
    testCaseSnapshot: {
      title: "Pay invoice",
      query: "Pay",
      provider: "openai",
      model: "gpt-5-nano",
      expectedToolCalls: [],
    },
    ...overrides,
  };
}

const hostNamesById = new Map<string, string | null>([["host-1", "Claude"]]);

describe("SuiteDetailOverview", () => {
  it("consolidates pairings into one run and filters complete runs and their trends", async () => {
    const user = userEvent.setup();
    const onRunClick = vi.fn();
    const runs = [
      makeRun({
        _id: "one",
        runNumber: 1,
        runGroupId: "together",
        namedHostId: "host-1",
        createdAt: 1000,
      }),
      makeRun({
        _id: "two",
        runNumber: 2,
        runGroupId: "together",
        namedHostId: "host-2",
        createdAt: 1001,
      }),
      makeRun({
        _id: "solo",
        runNumber: 3,
        namedHostId: "host-1",
        createdAt: 2000,
      }),
    ];
    const iterations = [
      makeIteration({
        _id: "pass",
        suiteRunId: "one",
        resultSource: "reported",
      }),
      ...[1, 2, 3].map((id) =>
        makeIteration({
          _id: `fail-${id}`,
          suiteRunId: "two",
          result: "failed",
          resultSource: "reported",
        }),
      ),
      makeIteration({
        _id: "solo-pass",
        suiteRunId: "solo",
        resultSource: "reported",
      }),
    ];
    renderWithProviders(
      <SuiteDetailOverview
        suite={makeSuite()}
        cases={[]}
        runs={runs}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations(iterations)}
        hostNamesById={
          new Map([
            ["host-1", "Claude"],
            ["host-2", "Cursor"],
          ])
        }
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onRunClick={onRunClick}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );
    const table = within(
      screen.getByRole("table", { name: "Suite run history" }),
    );
    const headers = table
      .getAllByRole("columnheader")
      .map((header) => header.textContent);
    expect(headers).toEqual([
      "Run",
      "Client",
      "Model",
      "Result",
      "Rate",
      "Platform",
      "Commit",
      "Date",
      "Latency",
      "Tokens",
      "Calls",
    ]);
    expect(table.getAllByRole("button", { name: /^Open run #/ })).toHaveLength(
      2,
    );
    expect(screen.queryByTestId("suite-run-row-two")).toBeNull();
    const row = within(screen.getByTestId("suite-run-row-one"));
    const cells = screen
      .getByTestId("suite-run-row-one")
      .querySelectorAll("td");
    expect(cells[0]).toHaveTextContent("#1");
    expect(cells[7].querySelector("time")).toHaveAttribute(
      "dateTime",
      new Date(1000).toISOString(),
    );
    expect(row.getByText("25%")).toBeVisible();
    expect(row.getByText(/Claude/)).toBeVisible();
    expect(
      row.queryByRole("button", { name: /Client model mapping/ }),
    ).toBeNull();
    expect(row.queryByText(/client : model pairings/i)).toBeNull();
    expect(screen.getByTestId("suite-run-history-snapshot")).toBeVisible();
    expect(screen.queryByText(/trends across/)).toBeNull();
    await user.click(
      screen.getByRole("combobox", { name: "Filter by client" }),
    );
    await user.click(
      screen.getByRole("option", { name: "Cursor", exact: true }),
    );
    expect(screen.queryByTestId("suite-run-row-solo")).toBeNull();
    expect(row.getByTitle("1/4 passed")).toHaveTextContent("25%");
    expect(screen.getByTestId("suite-run-history-snapshot")).toHaveTextContent(
      "1/4 passed",
    );
    await user.click(
      table.getByRole("button", { name: "Open run #1", exact: true }),
    );
    expect(onRunClick).toHaveBeenCalledWith("one");
  });

  it("renders identity counts, run history, and clickable cases", async () => {
    const user = userEvent.setup();
    const onRerun = vi.fn();
    const onEditSuite = vi.fn();
    const onEditCases = vi.fn();
    const onRunClick = vi.fn();
    const onTestCaseClick = vi.fn();

    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[
          makeCase({ _id: "case-1" }),
          makeCase({ _id: "case-2", title: "Refund order" }),
        ]}
        runs={[
          makeRun({
            _id: "run-1",
            source: "sdk",
            result: "failed",
            summary: { total: 1, passed: 0, failed: 1, passRate: 0 },
          }),
          makeRun({
            _id: "run-2",
            createdAt: 1_600_000_000_000,
            completedAt: 1_600_000_005_000,
            source: "github_check",
            ciMetadata: { jobId: "4188" },
          }),
        ]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([
          makeIteration({
            _id: "i1",
            suiteRunId: "run-1",
            result: "failed",
            resultSource: "reported",
            error: "card declined",
          }),
          makeIteration({
            _id: "i2",
            suiteRunId: "run-2",
            createdAt: 1_600_000_000_000,
            startedAt: 1_600_000_000_000,
            updatedAt: 1_600_000_004_000,
          }),
        ])}
        hostNamesById={hostNamesById}
        onRerun={onRerun}
        onEditSuite={onEditSuite}
        onEditCases={onEditCases}
        onRunClick={onRunClick}
        onTestCaseClick={onTestCaseClick}
        rerunningSuiteId={null}
      />,
    );

    expect(screen.getByTestId("suite-detail-identity")).toHaveTextContent(
      "checkout-flow",
    );
    expect(screen.getByTestId("suite-detail-identity")).not.toHaveTextContent(
      "2 cases",
    );

    expect(screen.getByRole("heading", { name: "Runs" })).toBeTruthy();
    expect(screen.queryByLabelText("Filter by verdict")).toBeNull();
    expect(screen.getByLabelText("Filter by client")).toBeTruthy();
    expect(screen.getByLabelText("Filter by model")).toBeTruthy();
    expect(screen.getByTestId("suite-run-history-snapshot")).toBeVisible();
    expect(screen.getByTestId("suite-run-history-snapshot")).toHaveTextContent(
      "0/1 passed",
    );
    expect(screen.queryByTestId("suite-metric-strip")).toBeNull();
    expect(screen.queryByText("card declined")).toBeNull();
    expect(screen.queryByText("Top failure signature")).toBeNull();
    expect(screen.getByText("GitHub")).toBeTruthy();
    expect(screen.getAllByText("Passed").length).toBeGreaterThan(0);

    await user.click(screen.getByTestId("suite-run-row-run-1"));
    expect(onRunClick).toHaveBeenCalledWith("run-1");

    expect(screen.getByRole("heading", { name: "Test Cases" })).toBeTruthy();
    expect(screen.getByTestId("suite-test-case-row-case-1")).toHaveTextContent(
      "Pay invoice",
    );
    expect(screen.getByTestId("suite-test-case-row-case-1")).toHaveTextContent(
      "checkout",
    );
    await user.click(screen.getByTestId("suite-test-case-row-case-2"));
    expect(onTestCaseClick).toHaveBeenCalledWith("case-2");

    // "Edit" is the SUITE's (→ settings); the cases card says what it does.
    await user.click(
      screen.getByRole("button", { name: "Suite settings" }),
    );
    expect(onEditSuite).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Add case" }));
    await user.click(screen.getByRole("menuitem", { name: "Add manually" }));
    expect(onEditCases).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(onRerun).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Start run" }));
    expect(onRerun).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "suite-1" }),
      { iterationOverride: 5, throwOnFailure: true },
    );
  });

  it("hides run history and test cases when the suite has no cases", async () => {
    const user = userEvent.setup();
    const onEditCases = vi.fn();
    const onGenerateTestCases = vi.fn();
    const onImportCases = vi.fn();

    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[]}
        runs={[]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={onEditCases}
        onGenerateTestCases={onGenerateTestCases}
        canGenerateTestCases
        onImportCases={onImportCases}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );

    expect(screen.getByTestId("suite-detail-empty-cases")).toHaveTextContent(
      "No cases yet",
    );
    expect(screen.queryByRole("heading", { name: "Runs" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Test Cases" })).toBeNull();
    // A suite with no cases cannot have run, so it gets the hero alone — not
    // an empty run history stacked on top of an empty case list.
    expect(screen.queryByTestId("suite-run-history-empty")).toBeNull();
    expect(screen.queryByText("No test cases yet.")).toBeNull();

    await user.click(screen.getByTestId("suite-empty-action-describe"));
    expect(onEditCases).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId("suite-empty-action-import"));
    expect(onImportCases).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId("suite-empty-action-generate"));
    expect(openEvalChat).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.queryByTestId("suite-case-generation-workspace")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Generate cases" }));
    expect(screen.getByTestId("suite-case-generation-workspace")).toBeVisible();
    expect(onGenerateTestCases).not.toHaveBeenCalled();
  });

  it("starts generation directly without opening a chat", async () => {
    const user = userEvent.setup();
    const onGenerateTestCases = vi.fn().mockResolvedValue(undefined);
    const started = vi.mocked(authoringRequest);
    started.mockClear();
    const unregister = registerEvalSuite(
      {
        projectId: "project-1",
        suiteId: "suite-1",
        suiteName: "Checkout reliability",
      },
      { read: () => ({}), save: vi.fn() },
    );

    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite({ name: "Checkout reliability" })}
        cases={[]}
        runs={[]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={vi.fn()}
        onGenerateTestCases={onGenerateTestCases}
        canGenerateTestCases
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );

    await user.click(screen.getByTestId("suite-empty-action-generate"));
    expect(started).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Generate cases" }));

    expect(
      screen.getByTestId("suite-case-generation-workspace"),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("generating-case-skeleton")).toHaveLength(5);
    expect(started).toHaveBeenCalledTimes(1);
    expect(started.mock.calls[0][0]).toMatchObject({
      operation: "start",
      input: { source: "generation" },
    });
    expect(screen.queryByRole("button", { name: "Open chat" })).toBeNull();
    unregister();
    expect(onGenerateTestCases).not.toHaveBeenCalled();
  });

  it("keeps run history when a suite has runs but no cases", () => {
    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[]}
        runs={[makeRun({ _id: "run-1" })]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([
          makeIteration({ _id: "i1", suiteRunId: "run-1" }),
        ])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={vi.fn()}
        onGenerateTestCases={vi.fn()}
        canGenerateTestCases
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );

    expect(screen.getByRole("heading", { name: "Runs" })).toBeTruthy();
    expect(screen.getByTestId("suite-detail-empty-cases")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Test Cases" })).toBeNull();
  });

  it("omits client and model filters when those fields are absent", () => {
    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[makeCase({ _id: "case-1" })]}
        runs={[makeRun({ _id: "run-1", namedHostId: undefined })]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([
          makeIteration({
            _id: "i1",
            suiteRunId: "run-1",
            testCaseSnapshot: {
              title: "Pay invoice",
              query: "Pay",
              provider: "openai",
              model: "",
              expectedToolCalls: [],
            },
          }),
        ])}
        hostNamesById={new Map()}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );

    expect(screen.queryByLabelText("Filter by verdict")).toBeNull();
    expect(screen.queryByLabelText("Filter by client")).toBeNull();
    expect(screen.queryByLabelText("Filter by model")).toBeNull();
  });

  it("shows a view-all footer when more runs exist than the page size", async () => {
    const user = userEvent.setup();
    const runs = Array.from({ length: 9 }, (_, index) =>
      makeRun({
        _id: `run-${index}`,
        createdAt: 1_700_000_000_000 + index,
        completedAt: 1_700_000_000_100 + index,
      }),
    );

    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[makeCase({ _id: "case-1" })]}
        runs={runs}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations(
          runs.map((run, index) =>
            makeIteration({
              _id: `i-${index}`,
              suiteRunId: run._id,
            }),
          ),
        )}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );

    expect(screen.getByText("view all 9 runs →")).toBeTruthy();
    expect(screen.queryByTestId("suite-run-row-run-0")).toBeNull();
    await user.click(screen.getByText("view all 9 runs →"));
    expect(screen.getByTestId("suite-run-row-run-0")).toBeTruthy();
  });

  it("hides run history until the suite has actual runs", () => {
    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[makeCase({ _id: "case-1" })]}
        runs={[]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={vi.fn()}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );

    expect(screen.queryByRole("heading", { name: "Runs" })).toBeNull();
    expect(screen.queryByTestId("suite-detail-run-history")).toBeNull();
    expect(screen.queryByTestId("suite-run-history-empty")).toBeNull();
    expect(screen.getByRole("heading", { name: "Test Cases" })).toBeTruthy();
  });

  it("keeps Generate reachable once the suite already has cases", async () => {
    const user = userEvent.setup();
    const onGenerateTestCases = vi.fn();
    const onEditCases = vi.fn();

    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[makeCase({ _id: "case-1" })]}
        runs={[]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={onEditCases}
        onGenerateTestCases={onGenerateTestCases}
        canGenerateTestCases
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );

    // The empty hero is gone at this point — Generate has to live on the card.
    expect(screen.queryByTestId("suite-empty-action-generate")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Add case" }));
    await user.click(screen.getByRole("menuitem", { name: "Generate" }));
    expect(openEvalChat).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.queryByTestId("suite-case-generation-workspace")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Generate cases" }));
    expect(screen.getByTestId("suite-case-generation-workspace")).toBeVisible();
    expect(onGenerateTestCases).not.toHaveBeenCalled();

    expect(screen.queryByRole("button", { name: "Back to suite" })).toBeNull();
  });

  it("disables the card's Generate while a generation is already running", async () => {
    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[makeCase({ _id: "case-1" })]}
        runs={[]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={vi.fn()}
        onGenerateTestCases={vi.fn()}
        canGenerateTestCases
        generateTestCasesDisabledReason="Generation is in progress"
        isGeneratingTestCases
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Add case" }));
    expect(
      screen.getByRole("menuitem", { name: "Generating…" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Generation is in progress")).toBeVisible();
  });

  it("hides both case-authoring controls on a read-only suite", () => {
    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[makeCase({ _id: "case-1" })]}
        runs={[]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={vi.fn()}
        onGenerateTestCases={vi.fn()}
        canGenerateTestCases
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
        readOnlyConfig
      />,
    );

    expect(screen.queryByTestId("suite-detail-generate-cases")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add case" })).toBeNull();
  });

  it("disables Generate in the empty state until servers can be discovered", () => {
    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite({ environment: { servers: [] } })}
        cases={[]}
        runs={[]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={vi.fn()}
        onGenerateTestCases={vi.fn()}
        canGenerateTestCases={false}
        generateTestCasesDisabledReason="Configure suite servers before generating cases."
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );

    expect(screen.getByTestId("suite-empty-action-generate")).toBeDisabled();
    expect(
      screen.getByTestId("suite-empty-action-describe"),
    ).not.toBeDisabled();
    expect(screen.getByTestId("suite-empty-action-import")).toBeDisabled();
  });

  it("holds the run-history frame while runs are still loading", () => {
    // `isSuiteRunsLoading` is its own query and resolves AFTER the detail
    // spinner clears, so a suite with runs would otherwise show nothing here
    // and then pop the whole section in.
    //
    // Cased on a suite with NO cases so `runsLoading` is the only term keeping
    // the frame up: with cases the card renders either way, and this assertion
    // would pass without testing anything.
    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[]}
        runs={[]}
        runsLoading
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={vi.fn()}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );

    expect(screen.getByRole("heading", { name: "Runs" })).toBeTruthy();
    expect(screen.getByText("Loading runs\u2026")).toBeTruthy();
    expect(screen.queryByText("No runs match these filters.")).toBeNull();
  });

  it("keeps a selected client clearable when its last run disappears", async () => {
    const user = userEvent.setup();
    const twoClientHosts = new Map<string, string | null>([
      ["host-1", "Claude"],
      ["host-2", "Cursor"],
    ]);
    const bothRuns = [
      makeRun({ _id: "run-1" }),
      makeRun({ _id: "run-2", namedHostId: "host-2" }),
    ];
    const iterations = [
      makeIteration({ _id: "i1", suiteRunId: "run-1" }),
      makeIteration({ _id: "i2", suiteRunId: "run-2" }),
    ];
    const view = (runs: EvalSuiteRun[]) => (
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[makeCase({ _id: "case-1" })]}
        runs={runs}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations(iterations)}
        hostNamesById={twoClientHosts}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={vi.fn()}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />
    );

    const { rerender } = renderWithProviders(view(bothRuns));

    const clientFilter = screen.getByRole("combobox", {
      name: "Filter by client",
    });
    await user.click(clientFilter);
    await user.click(screen.getByRole("option", { name: "Cursor" }));

    // The trigger names the selection, not just the dimension.
    expect(clientFilter).toHaveTextContent("Cursor");
    expect(screen.queryByTestId("suite-run-row-run-1")).toBeNull();
    expect(screen.getByTestId("suite-run-row-run-2")).toBeTruthy();

    // Cursor's only run disappears (live update / rerun on another client).
    // The filter must release rather than strand the table on a value the
    // user can no longer see or clear.
    rerender(view([bothRuns[0]]));

    expect(
      screen.getByRole("combobox", { name: "Filter by client" }),
    ).toHaveTextContent("Cursor");
    await user.click(
      screen.getByRole("combobox", { name: "Filter by client" }),
    );
    expect(screen.getByRole("option", { name: "Cursor" })).toBeVisible();
    await user.click(screen.getByRole("option", { name: "All clients" }));
    expect(screen.getByTestId("suite-run-row-run-1")).toBeTruthy();
  });
});

beforeEach(() => useEvalGeneration.setState({ suites: {} }));
it("keeps draft review out of the suite, but still warns drafts are waiting", async () => {
  useEvalGeneration.setState({
    suites: {
      [evalSuiteKey({ projectId: "project-1", suiteId: "suite-1" })]: {
        status: "ready",
        drafts: [
          {
            id: "draft-1",
            revision: "r1",
            input: {
              suiteId: "suite-1",
              title: "Generated flowchart case",
              steps: [],
            } as any,
          },
        ],
      },
    },
  });
  renderWithProviders(
    <SuiteDetailOverview
      projectId="project-1"
      suite={makeSuite()}
      cases={[]}
      runs={[]}
      runsLoading={false}
      metricsByRun={metricsByRunFromIterations([])}
      hostNamesById={hostNamesById}
      onRerun={vi.fn()}
      onEditSuite={vi.fn()}
      onEditCases={vi.fn()}
      onGenerateTestCases={vi.fn()}
      canGenerateTestCases
      onImportCases={vi.fn()}
      onRunClick={vi.fn()}
      onTestCaseClick={vi.fn()}
      rerunningSuiteId={null}
    />,
  );
  // Draft review belongs to the tab that produced the drafts. The suite page
  // shows only cases that are actually in the suite, so neither the panel nor
  // any draft body may appear here.
  expect(screen.queryByText("Generated flowchart case")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Review Draft Cases" }),
  ).toBeNull();
  // A suite with nothing but drafts is still an empty suite, so it keeps the
  // same empty-state hero rather than a shrunken second version of it.
  expect(screen.getByTestId("suite-detail-empty-cases")).toBeTruthy();
  expect(screen.getByTestId("suite-empty-action-generate")).toBeVisible();
  expect(screen.getByTestId("suite-empty-action-import")).toBeVisible();
  // The run button still says drafts are waiting — that is the pointer back to
  // the generate tab, and the only place the suite page mentions them.
  await userEvent
    .setup()
    .hover(
      screen.getByRole("button", { name: "Run", exact: true })
        .parentElement!,
    );
  expect(await screen.findByRole("tooltip")).toHaveTextContent(
    "1 generated draft is waiting to be added",
  );
});

it("follows a linked authoring job instead of trusting this browser's memory", async () => {
  // An API import hands its unfinished cases back as a link. Whoever opens it
  // usually did not run the import, so their store holds nothing — the drafts
  // have to be read from the job named in the URL.
  useEvalGeneration.setState({ suites: {} });
  renderWithProviders(
    <SuiteDetailOverview
      projectId="project-1"
      importJobId="job_77"
      suite={makeSuite()}
      cases={[makeCase({ _id: "case-1" })]}
      runs={[]}
      runsLoading={false}
      allIterations={[]}
      hostNamesById={hostNamesById}
      onRerun={vi.fn()}
      onEditSuite={vi.fn()}
      onRunClick={vi.fn()}
      onTestCaseClick={vi.fn()}
      rerunningSuiteId={null}
    />,
  );
  // `takeOver`, because the link IS the request to review that job: a failed
  // job keeps its id on the suite, and without this the link stood down to it
  // and showed the reader their own dead import instead.
  expect(followAuthoringJob).toHaveBeenCalledWith(
    { projectId: "project-1", suiteId: "suite-1" },
    "job_77",
    { takeOver: true, source: "import" },
  );
});

it("gives imported drafts their own surface with a way back to the suite", async () => {
  const onGeneratingChange = vi.fn();
  useEvalGeneration.setState({
    suites: {
      [evalSuiteKey({ projectId: "project-1", suiteId: "suite-1" })]: {
        status: "ready",
        // Staged, then dismissed: the reader has already been shown them.
        reviewRequestId: "review-1",
        reviewSeenId: "review-1",
        drafts: [
          {
            id: "draft-1",
            revision: "r1",
            // Document provenance is what makes a draft an IMPORT; the
            // authoring job cites the file it read.
            authoring: {
              draftId: "d1",
              source: { fileName: "cases.md" },
              issues: [],
              additions: [],
            },
            input: {
              suiteId: "suite-1",
              title: "Imported grocery case",
              query: "Browse the Grocery category.",
              expectedOutput: "The grocery list renders.",
              steps: [],
            },
          },
        ],
      } as never,
    },
  });
  renderWithProviders(
    <SuiteDetailOverview
      projectId="project-1"
      suite={makeSuite()}
      cases={[makeCase({ _id: "case-1" })]}
      runs={[]}
      runsLoading={false}
      metricsByRun={metricsByRunFromIterations([])}
      hostNamesById={hostNamesById}
      onRerun={vi.fn()}
      onEditSuite={vi.fn()}
      onRunClick={vi.fn()}
      onTestCaseClick={vi.fn()}
      onGeneratingChange={onGeneratingChange}
      rerunningSuiteId={null}
    />,
  );
  // Drafts left over from an earlier import must not replace the suite: the
  // cases it already HAS are what the reader opened it for. They wait behind
  // a button that says how many there are.
  expect(screen.getByTestId("suite-detail-test-cases")).toBeVisible();
  expect(screen.queryByTestId("suite-import-review")).toBeNull();
  const resume = screen.getByTestId("suite-resume-import-review");
  expect(resume).toHaveTextContent("Review 1 draft case");

  fireEvent.click(resume);
  // Reviewing is still its own surface — drafts are not listed beside real
  // cases, which read as though the import had already landed.
  expect(screen.getByTestId("suite-import-review")).toBeVisible();
  expect(screen.queryByTestId("suite-detail-test-cases")).toBeNull();
  // The breadcrumb is the way back, and it must not say "Generate".
  expect(onGeneratingChange).toHaveBeenCalledWith(
    expect.objectContaining({ label: "Import test cases" }),
  );
});

it("survives a parent that keeps the breadcrumb in state and passes inline callbacks", () => {
  // The real page stores what `onGeneratingChange` reports in its own state
  // and passes `onClearImportJob` as an inline arrow. With that callback in
  // the exit's dependencies, every parent render re-ran the effect, which set
  // the parent's state again: React stopped it with "Maximum update depth
  // exceeded" and the page showed "Could not load Testing" as soon as an
  // import started. A `vi.fn()` parent never re-renders, so it cannot see it.
  useEvalGeneration.setState({
    suites: {
      [evalSuiteKey({ projectId: "project-1", suiteId: "suite-1" })]: {
        status: "running",
        authoringSource: "import",
        drafts: [],
      } as never,
    },
  });
  const seen: Array<{ label: string } | null> = [];
  function Page() {
    const [breadcrumb, setBreadcrumb] = useState<{
      exit: () => void;
      label: string;
    } | null>(null);
    seen.push(breadcrumb);
    return (
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[]}
        runs={[]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        onGeneratingChange={setBreadcrumb}
        onClearImportJob={() => {}}
        rerunningSuiteId={null}
      />
    );
  }
  renderWithProviders(<Page />);
  expect(screen.getByTestId("suite-import-review")).toBeVisible();
  expect(seen.at(-1)).toEqual(
    expect.objectContaining({ label: "Import test cases" }),
  );
  // A handful of renders, not React's 50-update ceiling.
  expect(seen.length).toBeLessThan(10);
});

it("lands on the drafts an import just staged", () => {
  // The page unmounts on navigation and on reload, so "has the reader seen
  // these?" cannot live in component state. Drafts nobody has been shown yet
  // are what an import is FOR, and they open on their own.
  useEvalGeneration.setState({
    suites: {
      [evalSuiteKey({ projectId: "project-1", suiteId: "suite-1" })]: {
        status: "ready",
        reviewRequestId: "review-2",
        drafts: [
          {
            id: "draft-1",
            revision: "r1",
            authoring: {
              draftId: "d1",
              source: { fileName: "cases.md" },
              issues: [],
              additions: [],
            },
            input: {
              suiteId: "suite-1",
              title: "Imported grocery case",
              query: "Browse the Grocery category.",
              expectedOutput: "The grocery list renders.",
              steps: [],
            },
          },
        ],
      } as never,
    },
  });
  renderWithProviders(
    <SuiteDetailOverview
      projectId="project-1"
      suite={makeSuite()}
      cases={[makeCase({ _id: "case-1" })]}
      runs={[]}
      runsLoading={false}
      allIterations={[]}
      hostNamesById={hostNamesById}
      onRerun={vi.fn()}
      onEditSuite={vi.fn()}
      onRunClick={vi.fn()}
      onTestCaseClick={vi.fn()}
      rerunningSuiteId={null}
    />,
  );
  expect(screen.getByTestId("suite-import-review")).toBeVisible();
});

it("offers Suite settings instead of Retry on the import review screen when a saved import failed due to a deleted server", () => {
  const onEditSuite = vi.fn();
  const onClearImportJob = vi.fn();
  useEvalGeneration.setState({
    suites: {
      [evalSuiteKey({ projectId: "project-1", suiteId: "suite-1" })]: {
        status: "failed",
        authoringJobId: "job_deleted_1",
        authoringSource: "import",
        reviewRequestId: "review-3",
        error:
          'Server "billing" in this environment\'s server group was deleted. Pick the servers again before running.',
        drafts: [
          {
            id: "draft-1",
            revision: "r1",
            authoring: {
              draftId: "d1",
              source: { fileName: "cases.md" },
              issues: [],
              additions: [],
            },
            input: {
              suiteId: "suite-1",
              title: "Imported billing case",
              query: "Fetch the latest invoice.",
              expectedOutput: "The latest invoice renders.",
              steps: [],
            },
          },
        ],
      } as never,
    },
  });
  renderWithProviders(
    <SuiteDetailOverview
      projectId="project-1"
      suite={makeSuite()}
      cases={[makeCase({ _id: "case-1" })]}
      runs={[]}
      runsLoading={false}
      metricsByRun={metricsByRunFromIterations([])}
      hostNamesById={hostNamesById}
      onRerun={vi.fn()}
      onEditSuite={onEditSuite}
      onClearImportJob={onClearImportJob}
      onRunClick={vi.fn()}
      onTestCaseClick={vi.fn()}
      rerunningSuiteId={null}
    />,
  );
  expect(screen.getByTestId("suite-import-review")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(
    'Server "billing" in this environment\'s server group was deleted.',
  );
  expect(
    screen.queryByRole("button", { name: "Try the import again" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Suite settings" }));
  expect(onClearImportJob).toHaveBeenCalledOnce();
  expect(onEditSuite).toHaveBeenCalledOnce();
});

it("keeps Run off when a server in the suite group was deleted", () => {
  const onRerun = vi.fn();
  renderWithProviders(
    <SuiteDetailOverview
      projectId="project-1"
      suite={makeSuite({
        environmentIds: ["env_1"],
        environmentTargets: [
          {
            environmentId: "env_1",
            hostName: "Claude",
            serverNames: ["search"],
            deletedServerNames: ["billing"],
            pluginVersionCount: 0,
          },
        ],
      })}
      cases={[makeCase({ _id: "case-1" })]}
      runs={[]}
      runsLoading={false}
      metricsByRun={metricsByRunFromIterations([])}
      hostNamesById={hostNamesById}
      onRerun={onRerun}
      onEditSuite={vi.fn()}
      onRunClick={vi.fn()}
      onTestCaseClick={vi.fn()}
      rerunningSuiteId={null}
    />,
  );
  const run = screen.getByRole("button", { name: "Run" });
  expect(run).toBeDisabled();
  fireEvent.click(run);
  expect(screen.queryByRole("button", { name: "Start run" })).toBeNull();
  expect(onRerun).not.toHaveBeenCalled();
});

it("keeps Run enabled when one environment is broken and another is healthy", () => {
  renderWithProviders(
    <SuiteDetailOverview
      projectId="project-1"
      suite={makeSuite({
        environmentIds: ["env_healthy", "env_broken"],
        environmentTargets: [
          {
            environmentId: "env_healthy",
            hostName: "Claude",
            serverNames: ["search"],
            pluginVersionCount: 0,
          },
          {
            environmentId: "env_broken",
            hostName: "MCPJam",
            serverNames: [],
            deletedServerNames: ["billing"],
            pluginVersionCount: 0,
          },
        ],
      })}
      cases={[makeCase({ _id: "case-1" })]}
      runs={[]}
      runsLoading={false}
      metricsByRun={metricsByRunFromIterations([])}
      hostNamesById={hostNamesById}
      onRerun={vi.fn()}
      onEditSuite={vi.fn()}
      onRunClick={vi.fn()}
      onTestCaseClick={vi.fn()}
      rerunningSuiteId={null}
    />,
  );
  const run = screen.getByRole("button", { name: "Run" });
  expect(run).not.toBeDisabled();
  fireEvent.click(run);
  expect(screen.getByRole("button", { name: "Start run" })).toBeTruthy();
});

/**
 * A suite whose configuration lives in a repository.
 *
 * The lock's shape: the app stops OFFERING edits it knows the backend will
 * refuse, says why, and points at the one way forward. Running it is untouched
 * — running a CI-owned suite from the app is the point, and a lock that took
 * Run away would make the suite look broken rather than managed.
 */
describe("SuiteDetailOverview — a CI-managed suite", () => {
  function renderLocked(overrides: Partial<EvalSuite> = {}) {
    const onEditSuite = vi.fn();
    const onDuplicateSuite = vi.fn();
    const onRerun = vi.fn();
    renderWithProviders(
      <SuiteDetailOverview
        suite={makeSuite(overrides)}
        cases={[makeCase({ _id: "case-1" })]}
        runs={[makeRun({ _id: "run-1" })]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([
          makeIteration({ _id: "i1", suiteRunId: "run-1" }),
        ])}
        hostNamesById={hostNamesById}
        onRerun={onRerun}
        onEditSuite={onEditSuite}
        onDuplicateSuite={onDuplicateSuite}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
        configLocked
      />,
    );
    return { onEditSuite, onDuplicateSuite, onRerun };
  }

  it("replaces Edit with the reason and a way forward", () => {
    renderLocked({ declaredSuiteId: "s_from_file" });

    expect(
      screen.queryByRole("button", { name: "Suite settings" }),
    ).toBeNull();
    // The reason and the remedy TOGETHER. A disabled Edit with a tooltip would
    // make the way out discoverable only by hovering the thing that does not
    // work.
    expect(screen.getByTestId("suite-detail-ci-owned")).toHaveTextContent(
      /Managed by CI/i,
    );
    expect(screen.getByTestId("suite-detail-duplicate-to-edit")).toBeTruthy();
  });

  it("takes an editable copy when Duplicate is used", async () => {
    const user = userEvent.setup();
    const { onDuplicateSuite } = renderLocked({
      declaredSuiteId: "s_from_file",
    });

    await user.click(screen.getByTestId("suite-detail-duplicate-to-edit"));
    // `duplicateTestSuite` stamps the copy `source: 'ui'` and drops the
    // declared id, so the copy really is editable.
    expect(onDuplicateSuite).toHaveBeenCalledTimes(1);
  });

  it("keeps the case list readable but offers no case authoring", () => {
    renderLocked({ declaredSuiteId: "s_from_file" });

    // The cases are the point of looking at the suite; only writing them is
    // refused.
    expect(screen.getByTestId("suite-detail-test-cases")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add case/i })).toBeNull();
  });

  it("locks an SDK-created suite the same way", () => {
    renderLocked({ source: "sdk" });
    expect(screen.getByTestId("suite-detail-ci-owned")).toBeTruthy();
  });

  it("leaves an app-authored suite alone", () => {
    renderWithProviders(
      <SuiteDetailOverview
        suite={makeSuite()}
        cases={[makeCase({ _id: "case-1" })]}
        runs={[makeRun({ _id: "run-1" })]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([
          makeIteration({ _id: "i1", suiteRunId: "run-1" }),
        ])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onDuplicateSuite={vi.fn()}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Suite settings" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("suite-detail-ci-owned")).toBeNull();
    // …and the escape hatch is not offered where there is nothing to escape.
    expect(screen.queryByTestId("suite-detail-duplicate-to-edit")).toBeNull();
  });
});

it("offers Markdown import in populated editable suites", async () => {
  const onImportCases = vi.fn();
  renderWithProviders(
    <SuiteDetailOverview
      suite={makeSuite()}
      cases={[makeCase({ _id: "case-import" })]}
      runs={[]}
      runsLoading={false}
      metricsByRun={metricsByRunFromIterations([])}
      hostNamesById={new Map()}
      onRerun={vi.fn()}
      onEditSuite={vi.fn()}
      onImportCases={onImportCases}
      onRunClick={vi.fn()}
      onTestCaseClick={vi.fn()}
      rerunningSuiteId={null}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Add case" }));
  await user.click(
    screen.getByRole("menuitem", { name: "Import", exact: true }),
  );
  expect(onImportCases).toHaveBeenCalledOnce();
});

it("opens SDK setup from the suite header", async () => {
  const onSetupSdk = vi.fn();
  renderWithProviders(
    <SuiteDetailOverview
      suite={makeSuite()}
      cases={[]}
      runs={[]}
      runsLoading={false}
      metricsByRun={metricsByRunFromIterations([])}
      hostNamesById={new Map()}
      onRerun={vi.fn()}
      onEditSuite={vi.fn()}
      onSetupSdk={onSetupSdk}
      onEditCases={vi.fn()}
      onRunClick={vi.fn()}
      onTestCaseClick={vi.fn()}
      rerunningSuiteId={null}
    />,
  );
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Set up SDK" }));
  expect(onSetupSdk).toHaveBeenCalledTimes(1);
});

it("deletes a test case from its row after confirming", async () => {
  const onDeleteTestCasesBatch = vi.fn().mockResolvedValue(undefined);
  const onTestCaseClick = vi.fn();
  const user = userEvent.setup();

  renderWithProviders(
    <SuiteDetailOverview
      suite={makeSuite()}
      cases={[
        makeCase({ _id: "case-1" }),
        makeCase({ _id: "case-2", title: "Refund order" }),
      ]}
      runs={[]}
      runsLoading={false}
      metricsByRun={metricsByRunFromIterations([])}
      hostNamesById={new Map()}
      onRerun={vi.fn()}
      onEditSuite={vi.fn()}
      onEditCases={vi.fn()}
      onDeleteTestCasesBatch={onDeleteTestCasesBatch}
      onRunClick={vi.fn()}
      onTestCaseClick={onTestCaseClick}
      rerunningSuiteId={null}
    />,
  );

  await user.click(screen.getByTestId("suite-test-case-delete-case-2"));
  // Opening the confirm is not opening the case.
  expect(onTestCaseClick).not.toHaveBeenCalled();
  expect(
    within(screen.getByRole("dialog")).getByText(/Refund order/),
  ).toBeTruthy();

  await user.click(screen.getByTestId("suite-test-case-delete-confirm"));
  expect(onDeleteTestCasesBatch).toHaveBeenCalledWith(["case-2"]);
});

it("hides the row delete button when the suite config is locked", () => {
  renderWithProviders(
    <SuiteDetailOverview
      suite={makeSuite()}
      cases={[makeCase({ _id: "case-1" })]}
      runs={[]}
      runsLoading={false}
      metricsByRun={metricsByRunFromIterations([])}
      hostNamesById={new Map()}
      onRerun={vi.fn()}
      onEditSuite={vi.fn()}
      onEditCases={vi.fn()}
      onDeleteTestCasesBatch={vi.fn()}
      onRunClick={vi.fn()}
      onTestCaseClick={vi.fn()}
      rerunningSuiteId={null}
      configLocked
    />,
  );

  expect(screen.getByTestId("suite-test-case-row-case-1")).toBeTruthy();
  expect(screen.queryByTestId("suite-test-case-delete-case-1")).toBeNull();
});

describe("SuiteDetailOverview cancel", () => {
  const runningRun = (
    overrides: Partial<EvalSuiteRun> & { _id: string },
  ): EvalSuiteRun =>
    makeRun({
      status: "running",
      result: "pending",
      completedAt: undefined,
      ...overrides,
    });

  function renderSuite(props: Record<string, unknown> = {}) {
    return renderWithProviders(
      <SuiteDetailOverview
        suite={makeSuite()}
        cases={[]}
        runs={[]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
        {...props}
      />,
    );
  }

  it("cancels every in-flight run of the suite from the header", async () => {
    const user = userEvent.setup();
    const onCancelRun = vi.fn();
    renderSuite({
      runs: [
        runningRun({ _id: "run-1", runNumber: 1 }),
        runningRun({ _id: "run-2", runNumber: 2, status: "grading" }),
        makeRun({ _id: "run-3", runNumber: 3 }),
      ],
      onCancelRun,
    });

    await user.click(screen.getByTestId("suite-detail-cancel"));
    expect(onCancelRun).toHaveBeenCalledWith(["run-1", "run-2"]);
  });

  it("hides the header cancel when nothing is running", () => {
    renderSuite({
      runs: [makeRun({ _id: "run-1", runNumber: 1 })],
      onCancelRun: vi.fn(),
    });

    expect(screen.queryByTestId("suite-detail-cancel")).toBeNull();
  });

  it("offers no cancel on a running history row", () => {
    renderSuite({
      runs: [runningRun({ _id: "run-1", runNumber: 1 })],
      onCancelRun: vi.fn(),
    });

    expect(
      screen.getByRole("button", { name: "Open run #1" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel run #1" })).toBeNull();
  });

  it("disables the header cancel while one is in flight", () => {
    renderSuite({
      runs: [runningRun({ _id: "run-1", runNumber: 1 })],
      onCancelRun: vi.fn(),
      cancellingRunId: "run-1",
    });

    expect(screen.getByTestId("suite-detail-cancel")).toBeDisabled();
  });
});

describe("SuiteDetailOverview run delete", () => {
  function renderSuite(props: Record<string, unknown> = {}) {
    return renderWithProviders(
      <SuiteDetailOverview
        suite={makeSuite()}
        cases={[]}
        runs={[
          makeRun({ _id: "run-1", runNumber: 1 }),
          makeRun({ _id: "run-2", runNumber: 2, createdBy: "someone-else" }),
        ]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations([])}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
        {...props}
      />,
    );
  }

  it("asks before deleting a run, then deletes it without opening it", async () => {
    const user = userEvent.setup();
    const onDeleteRun = vi.fn(async () => {});
    const onRunClick = vi.fn();
    renderSuite({ onDeleteRun, onRunClick });

    await user.click(
      screen.getByRole("button", { name: /Actions for .*Run #1/ }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Delete run" }));
    expect(onDeleteRun).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent("Delete run #1");

    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(onDeleteRun).toHaveBeenCalledWith("run-1");
    expect(onRunClick).not.toHaveBeenCalled();
  });

  it("offers delete only on runs the caller may delete", () => {
    renderSuite({
      onDeleteRun: vi.fn(),
      canDeleteRun: (run: EvalSuiteRun) => run.createdBy === "u1",
    });

    expect(
      screen.getByRole("button", { name: /Actions for .*Run #1/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Actions for .*Run #2/ }),
    ).toBeNull();
  });

  it("shows no delete column without a delete handler", () => {
    renderSuite();
    expect(screen.queryByRole("button", { name: /Delete run/ })).toBeNull();
  });
});

describe("SuiteDetailOverview — Runs card behind eval-suite-results-page", () => {
  afterEach(() => vi.mocked(useSuiteResultsPageEnabled).mockReturnValue(undefined));
  const run = makeRun({ _id: "run-1", runNumber: 1 });
  const rows = [
    makeIteration({ _id: "it-1", suiteRunId: "run-1", resultSource: "reported" }),
  ];
  function renderRunsCard(onRunClick = vi.fn()) {
    renderWithProviders(
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[makeCase({ _id: "case-1" })]}
        runs={[run]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations(rows)}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onEditSuite={vi.fn()}
        onEditCases={vi.fn()}
        onRunClick={onRunClick}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
      />,
    );
    return onRunClick;
  }

  it("puts the health above a strip without its pass cell, with hints, and opens runs", async () => {
    vi.mocked(useSuiteResultsPageEnabled).mockReturnValue(true);
    const onRunClick = renderRunsCard();
    expect(screen.getByTestId("nav-suite-health")).toHaveTextContent(
      "average across the last run",
    );
    expect(screen.queryByTestId("metric-strip-pass-rate")).toBeNull();
    // The strip's labels and the table's headers each carry their own ⓘ.
    for (const [name, count] of [
      ["About Latency", 2],
      ["About Tokens", 2],
      ["About Tool calls", 1],
      ["About Calls", 1],
    ] as const) {
      expect(screen.getAllByRole("button", { name })).toHaveLength(count);
    }
    await userEvent
      .setup()
      .click(
        within(screen.getByTestId("nav-suite-health")).getByRole("button", {
          name: "#1",
        }),
      );
    expect(onRunClick).toHaveBeenCalledWith("run-1");
  });

  it.each([undefined, false])(
    "keeps today's Runs card while the flag is %s",
    (flag) => {
      vi.mocked(useSuiteResultsPageEnabled).mockReturnValue(flag);
      renderRunsCard();
      expect(screen.queryByTestId("nav-suite-health")).toBeNull();
      expect(screen.getByTestId("metric-strip-pass-rate")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^About / })).toBeNull();
    },
  );
});

describe("SuiteDetailOverview — header and results only behind eval-suite-results-page", () => {
  afterEach(() => {
    vi.mocked(useSuiteResultsPageEnabled).mockReturnValue(undefined);
    vi.mocked(SuiteRunsAsLine).mockImplementation(() => null);
    vi.mocked(track).mockClear();
  });
  const pageViews = () =>
    vi
      .mocked(track)
      .mock.calls.filter(([event]) => event === "eval_nav_page_viewed");
  const run = makeRun({
    _id: "run-1",
    runNumber: 1,
    effectiveModelId: "openai/gpt-5-nano",
  });
  const rows = [
    makeIteration({
      _id: "it-1",
      suiteRunId: "run-1",
      resultSource: "reported",
    }),
  ];
  function renderSuitePage(
    overrides: Partial<Parameters<typeof SuiteDetailOverview>[0]> = {},
    flag: boolean | undefined = true,
  ) {
    vi.mocked(useSuiteResultsPageEnabled).mockReturnValue(flag);
    const props = {
      onEditSuite: vi.fn(),
      onDescribeCases: vi.fn(),
      ...overrides,
    };
    const view = (updatedProps?: typeof overrides) => (
      <SuiteDetailOverview
        projectId="project-1"
        suite={makeSuite()}
        cases={[makeCase({ _id: "case-1" })]}
        runs={[run]}
        runsLoading={false}
        metricsByRun={metricsByRunFromIterations(rows)}
        hostNamesById={hostNamesById}
        onRerun={vi.fn()}
        onSetupSdk={vi.fn()}
        onEditCases={vi.fn()}
        onGenerateTestCases={vi.fn()}
        canGenerateTestCases
        onImportCases={vi.fn()}
        onDeleteTestCasesBatch={vi.fn()}
        onRunClick={vi.fn()}
        onTestCaseClick={vi.fn()}
        rerunningSuiteId={null}
        {...props}
        {...updatedProps}
      />
    );
    const { rerender } = renderWithProviders(view());
    return {
      ...props,
      rerender: (updatedProps: typeof overrides) => rerender(view(updatedProps)),
    };
  }
  const headerButtons = () =>
    within(screen.getByTestId("suite-page-header"))
      .getAllByRole("button")
      .map((button) => button.textContent?.trim());

  it("shows Export as SDK, Suite settings, Run in CI/CD and Run, in that order, and the pills", () => {
    renderSuitePage();
    expect(headerButtons()).toEqual([
      "Export as SDK",
      "Suite settings",
      "Run in CI/CD",
      "Run",
    ]);
    expect(screen.getByRole("button", { name: "Run" })).toHaveAttribute(
      "title",
      "Pick clients, models and iterations, then run",
    );
    const header = screen.getByTestId("suite-page-header");
    expect(within(header).getByTitle("Model")).toHaveTextContent("GPT-5 Nano");
    expect(within(header).getByTitle("Client")).toHaveTextContent("Claude");
  });

  it("renders none of today's case authoring", () => {
    renderSuitePage();
    for (const text of [
      "Test Cases",
      "Add case",
      "Configure suite evaluators",
      "Set up SDK",
      "Set up run",
    ]) {
      expect(screen.queryByText(text)).toBeNull();
    }
    expect(screen.queryByTestId("suite-detail-test-cases")).toBeNull();
    expect(screen.queryByTestId("suite-detail-empty-cases")).toBeNull();
  });

  it("opens today's settings page from Suite settings, and hides it when the reader cannot edit", async () => {
    const { onEditSuite } = renderSuitePage();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Suite settings" }));
    expect(onEditSuite).toHaveBeenCalled();
  });

  it.each([
    [{ readOnlyConfig: true }, ["Export as SDK", "Run in CI/CD", "Run"]],
    [{ onSetupSdk: undefined }, ["Suite settings", "Run in CI/CD", "Run"]],
    [
      { configLocked: true, onDuplicateSuite: vi.fn() },
      ["Duplicate to edit", "Export as SDK", "Run in CI/CD", "Run"],
    ],
  ])("drops what the reader cannot use (%#)", (overrides, buttons) => {
    renderSuitePage(overrides);
    expect(headerButtons()).toEqual(buttons);
  });

  it.each(["runs", "test-cases"] as const)(
    "shows today's No cases yet on the %s tab of an empty suite",
    (view) => {
      renderSuitePage({ cases: [], runs: [], view });
      expect(screen.getByTestId("suite-detail-empty-cases")).toBeVisible();
      expect(screen.getByTestId("suite-page-tabs")).toBeVisible();
      expect(screen.queryByTestId("nav-suite-no-runs")).toBeNull();
    },
  );

  it("opens Test cases first when adding cases from the Runs tab", async () => {
    const onViewChange = vi.fn();
    const { onDescribeCases } = renderSuitePage({
      cases: [],
      runs: [],
      onViewChange,
    });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /^Describe/ }));
    expect(onViewChange).toHaveBeenCalledWith("test-cases");
    expect(onDescribeCases).toHaveBeenCalled();
  });

  it("offers no way to add cases on a CI-locked empty suite", () => {
    renderSuitePage({ cases: [], runs: [], configLocked: true });
    expect(screen.getByTestId("suite-detail-empty-cases")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Describe/ })).toBeNull();
  });

  it("nudges a first run on the Runs tab, with Run and View test cases", async () => {
    const onViewChange = vi.fn();
    renderSuitePage({ runs: [], onViewChange });
    const panel = screen.getByTestId("nav-suite-no-runs");
    expect(panel).toHaveTextContent("No runs yet");
    expect(panel).toHaveTextContent("Run your 1 test case to start a trend.");
    expect(screen.queryByTestId("suite-detail-run-history")).toBeNull();
    const user = userEvent.setup();
    await user.click(
      within(panel).getByRole("button", { name: "View test cases" }),
    );
    expect(onViewChange).toHaveBeenCalledWith("test-cases");
    await user.click(within(panel).getByRole("button", { name: "Run" }));
    expect(await screen.findByText(/^Set up run · /)).toBeInTheDocument();
  });

  it("shows today's Test Cases list on the Test cases tab, without the Runs card", () => {
    renderSuitePage({ view: "test-cases" });
    expect(screen.getByTestId("suite-detail-test-cases")).toBeVisible();
    expect(screen.getByRole("button", { name: /Add case/ })).toBeVisible();
    expect(screen.queryByTestId("suite-detail-run-history")).toBeNull();
    expect(screen.queryByTestId("nav-suite-no-runs")).toBeNull();
  });

  it("asks for the other tab from the tab bar", async () => {
    const onViewChange = vi.fn();
    renderSuitePage({ onViewChange });
    const tabs = screen.getByTestId("suite-page-tabs");
    expect(
      within(tabs).getByRole("button", { name: "Runs" }),
    ).toHaveAttribute("aria-current", "page");
    await userEvent
      .setup()
      .click(within(tabs).getByRole("button", { name: "Test cases" }));
    expect(onViewChange).toHaveBeenCalledWith("test-cases");
  });

  it("blocks the no-runs Run for the same reason as the header's", () => {
    renderSuitePage({
      runs: [],
      evalRunsDisabledReason: "Runs are paused for this organization.",
    });
    for (const scope of ["suite-page-header", "nav-suite-no-runs"]) {
      expect(
        within(screen.getByTestId(scope)).getByRole("button", { name: "Run" }),
      ).toBeDisabled();
    }
  });

  it.each([
    ["suite-page-header", "Out of MCPJam credits"],
    ["nav-suite-no-runs", "Out of MCPJam credits"],
    [
      "suite-page-header",
      "Not enough MCPJam credits · a model call needs at least 25",
    ],
  ])(
    "opens the Run sheet from %s when the suite is already locked: %s",
    async (scope, label) => {
      const user = userEvent.setup();
      readRunPreflight.mockReturnValue({
        disconnected: [],
        removed: [],
        refused: [],
        disabledProviders: [],
        organizationId: "org-eval",
        serverName: (ref) => ref,
        outOfCreditsReason: `${label} · resets in 59m`,
      });
      try {
        renderSuitePage({
          runs: [],
          evalRunsDisabledReason: `${label} · resets in 1h`,
        });

        const run = within(screen.getByTestId(scope)).getByRole("button", {
          name: "Run",
        });
        expect(run).toBeEnabled();
        await user.click(run);
        expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
        expect(
          screen.getByRole("button", { name: "See credit options" }),
        ).toBeVisible();
      } finally {
        readRunPreflight.mockReset();
      }
    },
  );

  it("keeps Run blocked while another run is in progress, even out of credits", () => {
    renderSuitePage({
      replayingRunId: "run-1",
      evalRunsDisabledReason: "Out of MCPJam credits · resets in 1h",
    });
    expect(
      within(screen.getByTestId("suite-page-header")).getByRole("button", {
        name: "Run",
      }),
    ).toBeDisabled();
  });

  it("offers credit recovery when the suite runs out of credits with the Run sheet open", async () => {
    const onRerun = vi.fn();
    const user = userEvent.setup();
    const notifyLimitHit = vi
      .spyOn(useMCPJamLimitDialogStore.getState(), "notifyLimitHit")
      .mockImplementation(() => {});
    try {
      const { rerender } = renderSuitePage({ onRerun });
      const header = screen.getByTestId("suite-page-header");
      await user.click(within(header).getByRole("button", { name: "Run" }));
      const start = screen.getByRole("button", { name: "Start run" });
      expect(start).toBeEnabled();

      readRunPreflight.mockReturnValue({
        disconnected: [],
        removed: [],
        refused: [],
        disabledProviders: [],
        organizationId: "org-eval",
        serverName: (ref) => ref,
        outOfCreditsReason: "Out of MCPJam credits · resets in 59m",
      });
      rerender({ evalRunsDisabledReason: "Out of MCPJam credits · resets in 1h" });

      expect(start).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "See credit options" }));
      expect(notifyLimitHit).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: "org-eval", userInitiated: true }),
      );
      expect(onRerun).not.toHaveBeenCalled();
    } finally {
      readRunPreflight.mockReset();
      notifyLimitHit.mockRestore();
    }
  });

  it("keeps the Runs as you line under the name", () => {
    vi.mocked(SuiteRunsAsLine).mockImplementation(() => (
      <p data-testid="suite-runs-as">Runs as you · Asana Dummy</p>
    ));
    renderSuitePage();
    expect(
      within(screen.getByTestId("suite-page-header")).getByTestId(
        "suite-runs-as",
      ),
    ).toHaveTextContent("Runs as you · Asana Dummy");
  });

  it("counts one suite page view with the flag on", () => {
    renderSuitePage();
    expect(pageViews()).toEqual([
      [
        "eval_nav_page_viewed",
        expect.objectContaining({
          page: "suite",
          ui: "nav",
          project_id: "project-1",
        }),
      ],
    ]);
  });

  it("keeps today's header and Test Cases card with the flag off", () => {
    renderSuitePage({}, false);
    expect(pageViews()).toEqual([]);
    expect(screen.queryByTestId("suite-page-header")).toBeNull();
    expect(screen.queryByTestId("suite-page-tabs")).toBeNull();
    expect(
      within(screen.getByTestId("suite-detail-identity")).getByRole("button", {
        name: "Suite settings",
      }),
    ).toBeVisible();
    expect(screen.getByTestId("suite-detail-test-cases")).toBeVisible();
  });

  it("labels a CLI-launched API run as CLI and prefers verified attribution over launcher", () => {
    renderSuitePage({
      runs: [
        makeRun({
          _id: "run-cli",
          runNumber: 2,
          source: "api",
          launcher: { kind: "cli", client: "mcpjam-cli", version: "6.4.1" },
          attribution: { surface: "rest", apiKeyId: "key_1234" },
        }),
        makeRun({
          _id: "run-slack",
          runNumber: 1,
          source: "api",
          launcher: { kind: "mcp", client: "mcpjam-slack/2.0.0" },
          attribution: { surface: "slack", apiKeyId: "key_5678" },
        }),
      ],
    });

    const cliRow = screen.getByTestId("suite-run-row-run-cli");
    expect(within(cliRow).getByText("CLI")).toBeVisible();
    expect(within(cliRow).queryByText("API")).toBeNull();

    const slackRow = screen.getByTestId("suite-run-row-run-slack");
    expect(within(slackRow).getByText("Slack")).toBeVisible();
    expect(within(slackRow).queryByText("MCP")).toBeNull();
  });
});
