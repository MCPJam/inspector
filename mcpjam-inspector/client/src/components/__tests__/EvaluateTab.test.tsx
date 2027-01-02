import { buildEvalServerPreview } from "../evaluate/eval-server-preview-model";
import {
  readEvalServerPreviewDraft,
  writeEvalServerPreviewDraft,
} from "../evaluate/eval-server-preview-state";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { withPageServices } from "@/test/page-services";
import userEvent from "@testing-library/user-event";
import { executeInspectorCommand } from "@/lib/inspector-command-handlers";
import { readSurfaceSnapshot } from "@/lib/webmcp/surface-snapshot-registry";
import { usePlanLimitDialogStore } from "@/stores/plan-limit-dialog-store";
import { DbUserReadyProvider } from "@/contexts/db-user-ready-context";
import type { OrganizationBillingStatus } from "@/hooks/useOrganizationBilling";
import type {
  InspectorCommand,
  InspectorCommandResponse,
} from "@/shared/inspector-command.js";

const mocks = vi.hoisted(() => ({
  route: {
    current: { type: "suite-overview" as const, suiteId: "suite-a" },
  },
  useEvalQueries: vi.fn(),
  navigatePlaygroundEvalsRoute: vi.fn(),
  toSuiteOverview: vi.fn(),
  toTestEdit: vi.fn(),
  createTestSuiteMutation: vi.fn(),
  createSuitePage: vi.fn(() => null),
  suiteIterationsView: vi.fn(),
  projectRunsTable: vi.fn(),
  evaluateFlag: { enabled: undefined as boolean | undefined },
  updateSuiteMutation: vi.fn(),
  handleGenerateTests: vi.fn(),
  handleRerun: vi.fn(),
  handleCancelRun: vi.fn(),
  handleRunTestCase: vi.fn(),
  useEvalHandlers: vi.fn(),
  confirmDelete: vi.fn(async () => true),
  setSuiteToDelete: vi.fn(),
  getEffectiveSuiteServers: vi.fn((..._args: unknown[]): string[] => []),
  isDirectGuest: false,
  isAuthenticated: true,
  useQuery: vi.fn(),
  billingStatus: undefined as
    | Pick<OrganizationBillingStatus, "pricingVersion" | "catalogPlanId">
    | undefined,
  evalIterationQuota: undefined as
    | {
        used: number;
        allowed: number | null;
        resetsAt: number;
        windowKind: "day" | "month";
      }
    | undefined,
}));

vi.mock("../evaluate/suite-list-run-review", () => ({
  SuiteListRunReview: ({ suite, onClose, onStart }: any) => (
    <div role="dialog" aria-label={`Run ${suite.name}`}>
      <button onClick={onClose}>Close run review</button>
      <button onClick={() => onStart(suite, { iterationOverride: 3 })}>Start reviewed run</button>
    </div>
  ),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    user: { id: "user-1" },
    getAccessToken: vi.fn().mockResolvedValue("token"),
  }),
}));

vi.mock("@/hooks/useClients", () => ({
  useHostList: () => ({ hosts: [], isLoading: false }),
}));

// Soft reads (billing, credits, quota, notifications) go through useQueries;
// withUseQueries answers them from this mock's useQuery.
vi.mock("convex/react", async () =>
  (await import("@/test/mocks/convex-use-queries")).withUseQueries({
  useAction: () => vi.fn(),
  useConvexAuth: () => ({
    isAuthenticated: mocks.isAuthenticated,
    isLoading: false,
  }),
  useConvex: () => ({ query: vi.fn().mockResolvedValue([]) }),
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
  useMutation: () => vi.fn().mockResolvedValue({ _id: "stub-id" }),
  usePaginatedQuery: () => ({
    results: [],
    status: "Exhausted",
    isLoading: false,
    loadMore: vi.fn(),
  }),
}));

vi.mock("posthog-js", () => ({
  default: { capture: vi.fn() },
}));

// Decision summaries remain enabled regardless of the legacy flag.
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: () => mocks.evaluateFlag.enabled,
}));
const stepsEditorFlag = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/hooks/use-test-case-steps-editor-enabled", () => ({
  useTestCaseStepsEditorEnabled: () => stepsEditorFlag.enabled,
}));

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: () => "light",
}));

vi.mock("@/lib/evals/generate-and-persist-tests", () => ({
  generateAndPersistEvalTests: vi.fn().mockResolvedValue({
    skippedBecauseExistingCases: false,
    createdCount: 0,
    apiReturnedTests: 0,
    createdTestCaseIds: [],
  }),
}));

vi.mock("@/hooks/use-eval-tab-context", () => ({
  useEvalTabContext: () => ({
    organizationId: "org-1",
    connectedServerNames: new Set(["server-a", "server-b"]),
    userMap: new Map(),
    canManageEvalArtifacts: false,
    // Nobody's artifacts are deletable in this fixture: not a manager, and
    // the suites under test were made by someone else.
    canDeleteArtifact: () => false,
    canDeleteRuns: false,
    availableModels: [],
  }),
}));

vi.mock("@/hooks/useViews", () => ({
  useProjectServers: () => ({
    servers: [
      { _id: "srv-a", name: "server-a", transportType: "http" },
      { _id: "srv-b", name: "server-b", transportType: "stdio" },
    ],
  }),
}));

vi.mock("@/hooks/use-is-direct-guest", () => ({
  useIsDirectGuest: () => mocks.isDirectGuest,
}));

vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => ({
    servers: {
      "server-a": { connectionStatus: "connected" },
      "server-b": { connectionStatus: "connected" },
    },
  }),
}));

vi.mock("@/lib/eval-route-url", () => ({
  useEvaluateRouteFromUrl: () => mocks.route.current,
}));

vi.mock("../evals/helpers", async (importOriginal) => ({
  // The generation-target helpers are pure and read the suite passed in;
  // the real ones keep a legacy suite (no environmentIds) on its old path.
  ...(await importOriginal<typeof import("../evals/helpers")>()),
  aggregateSuite: () => null,
  // EvaluateTab's `generateState` memo and the agent bridge's generate handler
  // call this to compute the effective server set. Configurable so the
  // bridge tests can give a suite servers; defaults to [] for the rest.
  getEffectiveSuiteServers: (...args: unknown[]) =>
    mocks.getEffectiveSuiteServers(...args),
  // The bridge's run resolver accepts the shortened display id.
  formatRunId: (runId: string) => runId.substring(0, 8),
}));

vi.mock("../evaluate/create-suite-navigation", () => ({
  navigatePlaygroundEvalsRoute: (...args: unknown[]) =>
    mocks.navigatePlaygroundEvalsRoute(...args),
  createPlaygroundSuiteNavigation: () => ({
    toSuiteOverview: (...args: unknown[]) => mocks.toSuiteOverview(...args),
    toRunDetail: vi.fn(),
    toTestDetail: vi.fn(),
    toTestEdit: mocks.toTestEdit,
    toSuiteEdit: vi.fn(),
  }),
}));

vi.mock("../evals/EvalTabGate", () => ({
  // Mirror the real gate's `header` slot: the Evaluate chrome and the
  // breadcrumb render there, above whichever gate state is active.
  EvalTabGate: ({
    header,
    children,
  }: {
    header?: ReactNode;
    children: ReactNode;
  }) => (
    <>
      {header}
      {children}
    </>
  ),
}));

vi.mock("../evals/ConfirmationDialogs", () => ({
  ConfirmationDialogs: () => null,
}));

vi.mock("../evals/evals-suite-list-sidebar", () => ({
  EvalsSuiteListSidebar: () => <div data-testid="suite-sidebar" />,
}));

vi.mock("../evals/use-playground-project-executions", () => ({
  usePlaygroundProjectExecutions: () => ({
    status: "ready" as const,
    cases: [],
    iterations: [],
    iterationToSuiteId: new Map<string, string>(),
  }),
}));

vi.mock("../evaluate/create-suite-page", () => ({
  CreateSuitePage: (props: Record<string, unknown>) => {
    mocks.createSuitePage(props);
    return <div data-testid="create-suite-page" />;
  },
}));

vi.mock("../evals/suite-iterations-view", () => ({
  SuiteIterationsView: (props: Record<string, unknown>) => {
    mocks.suiteIterationsView(props);
    return <div data-testid="suite-iterations-view" />;
  },
}));

vi.mock("../evals/project-runs-table", () => ({
  ProjectRunsTable: (props: Record<string, unknown>) => {
    mocks.projectRunsTable(props);
    return <div data-testid="project-runs-table" />;
  },
}));

vi.mock("../evals/use-eval-mutations", () => ({
  useEvalMutations: () => ({
    createTestSuiteMutation: mocks.createTestSuiteMutation,
    updateTestSuiteMutation: vi.fn().mockResolvedValue(undefined),
    createTestCaseMutation: vi.fn().mockResolvedValue("tc-1"),
  }),
}));

vi.mock("../evals/use-eval-handlers", () => ({
  useEvalHandlers: (props: unknown) => {
    mocks.useEvalHandlers(props);
    return {
      deletingSuiteId: null,
      suiteToDelete: null,
      setSuiteToDelete: mocks.setSuiteToDelete,
      runToDelete: null,
      setRunToDelete: vi.fn(),
      testCaseToDelete: null,
      setTestCaseToDelete: vi.fn(),
      deletingRunId: null,
      deletingTestCaseId: null,
      rerunningSuiteId: null,
      cancellingRunId: null,
      runningTestCaseId: null,
      isGeneratingTests: false,
      handleGenerateTests: mocks.handleGenerateTests,
      handleCreateTestCase: vi.fn(),
      handleRerun: mocks.handleRerun,
      handleCancelRun: mocks.handleCancelRun,
      handleDelete: vi.fn(),
      handleDeleteRun: vi.fn(),
      directDeleteRun: vi.fn().mockResolvedValue(undefined),
      directDeleteTestCase: vi.fn().mockResolvedValue(undefined),
      handleRunTestCase: mocks.handleRunTestCase,
      confirmDelete: mocks.confirmDelete,
      confirmDeleteRun: vi.fn(),
      confirmDeleteTestCase: vi.fn(),
    };
  },
}));

vi.mock("../evals/use-eval-queries", () => ({
  useEvalQueries: (...args: unknown[]) => mocks.useEvalQueries(...args),
}));

import { EvaluateTab } from "../EvaluateTab";
import {
  invokeQuickRun,
  makeQuickRunNavigationFixture,
  type OnRunQuickCase,
} from "../evals/__tests__/quick-run-navigation-test-helper";

function makeSuiteEntry(
  serverNames: string[],
  suiteId: string,
  overrides?: {
    source?: "ui" | "sdk";
    declaredSuiteId?: string;
    latestRun?: { _id: string; completedAt: number } | null;
  },
) {
  return {
    suite: {
      _id: suiteId,
      createdBy: "user-1",
      name: `Suite ${suiteId}`,
      description: "",
      configRevision: "rev-1",
      environment: { servers: serverNames },
      createdAt: 1,
      updatedAt: 1,
      source: overrides?.source ?? ("ui" as const),
      ...(overrides?.declaredSuiteId
        ? { declaredSuiteId: overrides.declaredSuiteId }
        : {}),
      tags: ["explore"],
    },
    latestRun: overrides?.latestRun ?? null,
    recentRuns: [],
    passRateTrend: [],
    totals: { passed: 0, failed: 0, runs: 0 },
  };
}

function makeQueryState(selectedSuiteId: string | null) {
  const suiteA = makeSuiteEntry(["server-a"], "suite-a");
  const suiteB = makeSuiteEntry(["server-b", "server-c"], "suite-b");
  const sortedSuites = [suiteA, suiteB];
  const selectedSuiteEntry =
    sortedSuites.find((entry) => entry.suite._id === selectedSuiteId) ?? null;

  return {
    suiteOverview: sortedSuites,
    suiteDetails: selectedSuiteEntry
      ? {
          testCases: [],
          iterations: [],
        }
      : undefined,
    suiteRuns: selectedSuiteEntry ? [] : undefined,
    selectedSuiteEntry,
    selectedSuite: selectedSuiteEntry?.suite ?? null,
    sortedIterations: [],
    runsForSelectedSuite: [],
    activeIterations: [],
    sortedSuites,
    isOverviewLoading: false,
    isSuiteDetailsLoading: false,
    isSuiteRunsLoading: false,
    enableOverviewQuery: true,
    enableSuiteDetailsQuery: Boolean(selectedSuiteId),
  };
}

/**
 * Make the suite every agent-command spec addresses ("Suite suite-a") CI-owned,
 * by the row alone — no capability query, which is also what an older backend
 * answers forever.
 */
function withCiOwnedSuiteA() {
  mocks.useEvalQueries.mockImplementation(
    ({ selectedSuiteId }: { selectedSuiteId: string | null }) => {
      const state = makeQueryState(selectedSuiteId);
      const ciOwned = makeSuiteEntry(["server-a"], "suite-a", {
        source: "sdk",
      });
      const sortedSuites = state.sortedSuites.map((entry) =>
        entry.suite._id === "suite-a" ? ciOwned : entry,
      );
      const selectedSuiteEntry =
        sortedSuites.find((entry) => entry.suite._id === selectedSuiteId) ??
        null;
      return {
        ...state,
        suiteOverview: sortedSuites,
        sortedSuites,
        selectedSuiteEntry,
        selectedSuite: selectedSuiteEntry?.suite ?? null,
      };
    },
  );
}

/** Make "Suite suite-a" an environment suite whose environments differ. */
function withMixedEnvironmentSuiteA() {
  mocks.useEvalQueries.mockImplementation(
    ({ selectedSuiteId }: { selectedSuiteId: string | null }) => {
      const state = makeQueryState(selectedSuiteId);
      const base = makeSuiteEntry([], "suite-a");
      const mixed = {
        ...base,
        suite: {
          ...base.suite,
          environmentIds: ["env-a", "env-b"],
          environmentTargets: [
            {
              environmentId: "env-a",
              hostName: "Claude",
              modelId: "opus",
              serverAttachmentId: "group-1",
              serverNames: ["billing"],
              pluginVersionCount: 0,
            },
            {
              environmentId: "env-b",
              hostName: "Cursor",
              modelId: "sonnet",
              serverAttachmentId: "group-2",
              serverNames: ["search"],
              pluginVersionCount: 0,
            },
          ],
        },
      };
      const sortedSuites = state.sortedSuites.map((entry) =>
        entry.suite._id === "suite-a" ? mixed : entry,
      );
      const selectedSuiteEntry =
        sortedSuites.find((entry) => entry.suite._id === selectedSuiteId) ??
        null;
      return {
        ...state,
        suiteOverview: sortedSuites,
        sortedSuites,
        selectedSuiteEntry,
        selectedSuite: selectedSuiteEntry?.suite ?? null,
      };
    },
  );
}

describe("EvaluateTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handleRunTestCase.mockReset().mockResolvedValue(undefined);
    mocks.isDirectGuest = false;
    mocks.isAuthenticated = true;
    // Default OFF, matching `useFeatureFlagEnabled`'s own "still loading"
    // value. Specs that care about the redesign flag opt in explicitly.
    mocks.evaluateFlag.enabled = undefined;
    mocks.evalIterationQuota = undefined;
    mocks.billingStatus = { pricingVersion: "v1" };
    mocks.getEffectiveSuiteServers.mockImplementation(() => []);
    mocks.useQuery.mockImplementation((name: unknown) => {
      if (name === "billing:getEvalIterationQuota")
        return mocks.evalIterationQuota;
      if (name === "billing:getOrganizationBillingStatus")
        return mocks.billingStatus;
      return undefined;
    });
    mocks.route.current = { type: "suite-overview", suiteId: "suite-a" };
    sessionStorage.clear();
    mocks.useEvalQueries.mockImplementation(
      ({ selectedSuiteId }: { selectedSuiteId: string | null }) =>
        makeQueryState(selectedSuiteId),
    );
  });

  it("opens and closes run review over the list without navigating", async () => {
    mocks.route.current = { type: "list" };
    mocks.getEffectiveSuiteServers.mockReturnValue(["server-a"]);
    render(<EvaluateTab projectId="ws-1" />);
    await userEvent.click(screen.getByRole("button", { name: /^suites$/i }));
    await userEvent.click(screen.getByRole("button", { name: "Run Suite suite-a" }));
    expect(screen.getByRole("dialog", { name: "Run Suite suite-a" })).toBeInTheDocument();
    expect(screen.getByTestId("evals-suites-overview")).toBeInTheDocument();
    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
    expect(mocks.suiteIterationsView).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Close run review" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
  });

  it("opens a test definition without selecting the run comparison view", () => {
    render(<EvaluateTab projectId="ws-1" />);
    const props = mocks.suiteIterationsView.mock.calls.at(-1)?.[0];
    props.onEditTestCase("case-a");
    expect(mocks.toTestEdit).toHaveBeenCalledWith("suite-a", "case-a");
  });

  it("renders from suite-driven route state without depending on an active server", () => {
    render(<EvaluateTab projectId="ws-1" />);

    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Evaluate" })).toBeNull();
    expect(
      screen.getByRole("button", { name: /^evaluate$/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("/")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Suite suite-a", current: "page" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Switch suite/ })).toBeNull();
    expect(mocks.suiteIterationsView).toHaveBeenCalled();
    expect(
      screen.queryByRole("navigation", { name: "Evaluate view" }),
    ).toBeNull();
    expect(mocks.suiteIterationsView.mock.calls.at(-1)?.[0]).toMatchObject({
      suite: expect.objectContaining({ _id: "suite-a" }),
      projectServers: expect.arrayContaining([
        expect.objectContaining({ name: "server-a" }),
        expect.objectContaining({ name: "server-b" }),
      ]),
    });
  });

  it.each(["root-summary-id", "run-summary-id", "later-model", "multi-model-saved-siblings", "environment-key"] as const)(
    "opens Quick Compare from a %s saved row",
    async (scenario) => {
      const fixture = makeQuickRunNavigationFixture(scenario);
      mocks.handleRunTestCase.mockResolvedValue(fixture.data);
      render(<EvaluateTab projectId="ws-1" />);
      const props = mocks.suiteIterationsView.mock.calls.at(-1)?.[0] as {
        onRunTestCase: OnRunQuickCase;
      };
      await invokeQuickRun(props.onRunTestCase, () => mocks.toTestEdit.mock.calls.length === 1);
      expect(fixture.data.iteration).toBeNull();
      expect(mocks.toTestEdit).toHaveBeenCalledWith(
        "suite-a",
        "case-1",
        expect.objectContaining(fixture.expected),
      );
    },
  );

  it.each([false, true])("leaves grading of launched case runs to the backend (skipJudge: %s)", async (skipJudge) => {
    mocks.handleRerun.mockResolvedValueOnce({
      status: "started",
      runIds: ["new-a", "new-b"],
      failedCount: 0,
    });
    const view = render(<EvaluateTab projectId="ws-1" />);
    const props = mocks.suiteIterationsView.mock.calls.at(-1)?.[0] as any;
    await act(async () => {
      await props.onRerun(props.suite, { caseIds: ["case-a"], skipJudge });
    });
    const runQueries = () => mocks.useQuery.mock.calls
      .filter(([name]) => name === "testSuites:getTestSuiteRun")
      .map(([, args]) => (args as { runId: string }).runId);
    expect(runQueries()).toEqual([]);
    mocks.useQuery.mockClear();
    mocks.route.current = { type: "list" };
    view.rerender(<EvaluateTab projectId="ws-1" />);
    expect(runQueries()).toEqual([]);
  });

  it("does not request judging for a refused launch or ordinary suite rerun", async () => {
    mocks.handleRerun
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({
        status: "started",
        runIds: ["full-suite-run"],
        failedCount: 0,
      });
    render(<EvaluateTab projectId="ws-1" />);
    const props = mocks.suiteIterationsView.mock.calls.at(-1)?.[0] as any;
    await act(async () => {
      await props.onRerun(props.suite, { caseIds: ["case-a"] });
      await props.onRerun(props.suite);
    });
    expect(mocks.useQuery.mock.calls.some(([name]) => name === "testSuites:getTestSuiteRun")).toBe(false);
  });

  it("keeps handler-driven navigation on /evaluate", () => {
    render(<EvaluateTab projectId="ws-1" />);

    expect(mocks.useEvalHandlers.mock.calls.at(-1)?.[0]).toMatchObject({
      evalsNavigationContext: "evaluate",
    });
  });

  describe("Add case and Run with no suite yet", () => {
    function withSuites(sortedSuites: unknown[], isOverviewLoading = false) {
      mocks.useEvalQueries.mockImplementation(
        ({ selectedSuiteId }: { selectedSuiteId: string | null }) => ({
          ...makeQueryState(selectedSuiteId),
          suiteOverview: sortedSuites,
          sortedSuites,
          selectedSuiteEntry: null,
          selectedSuite: null,
          isOverviewLoading,
        }),
      );
    }

    beforeEach(() => {
      mocks.route.current = { type: "list" };
    });

    it("Run goes straight to creating a suite instead of an empty picker", async () => {
      withSuites([]);
      render(<EvaluateTab projectId="ws-1" />);

      await userEvent.click(screen.getByRole("button", { name: /^run$/i }));

      expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith({
        type: "create",
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("Add test case goes straight to creating a suite too", async () => {
      withSuites([]);
      render(<EvaluateTab projectId="ws-1" />);
      await userEvent.click(screen.getByRole("button", { name: /^suites$/i }));

      await userEvent.click(
        screen.getByRole("button", { name: "More evaluate actions" }),
      );
      await userEvent.click(
        screen.getByRole("menuitem", { name: "Add test case" }),
      );

      expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith({
        type: "create",
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("still opens the picker when a suite exists", async () => {
      render(<EvaluateTab projectId="ws-1" />);
      await userEvent.click(screen.getByRole("button", { name: /^suites$/i }));

      await userEvent.click(
        screen.getByRole("button", { name: "More evaluate actions" }),
      );
      await userEvent.click(
        screen.getByRole("menuitem", { name: "Add test case" }),
      );

      expect(
        screen.getByText("Choose a suite for the new case."),
      ).toBeInTheDocument();
      expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
    });

    it("waits for suites to load before deciding there are none", async () => {
      withSuites([], true);
      const view = render(<EvaluateTab projectId="ws-1" />);
      await userEvent.click(screen.getByRole("button", { name: /^run$/i }));
      expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
      expect(screen.getByText("Loading suites…")).toBeInTheDocument();

      withSuites([]);
      view.rerender(<EvaluateTab projectId="ws-1" />);

      expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith({
        type: "create",
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("opens the picker once suites arrive, without sending anyone to create one", async () => {
      withSuites([], true);
      const view = render(<EvaluateTab projectId="ws-1" />);
      await userEvent.click(screen.getByRole("button", { name: /^run$/i }));

      mocks.useEvalQueries.mockImplementation(
        ({ selectedSuiteId }: { selectedSuiteId: string | null }) =>
          makeQueryState(selectedSuiteId),
      );
      view.rerender(<EvaluateTab projectId="ws-1" />);

      expect(
        screen.getByText("Choose a suite to configure its next run."),
      ).toBeInTheDocument();
      expect(screen.queryByText("Loading suites…")).toBeNull();
      expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
    });

    it("drops a pending action when the route leaves the list", async () => {
      withSuites([], true);
      const view = render(<EvaluateTab projectId="ws-1" />);
      await userEvent.click(screen.getByRole("button", { name: /^run$/i }));

      // Back to another page while suites load, then the overview answers.
      mocks.route.current = { type: "suite-overview", suiteId: "suite-a" };
      view.rerender(<EvaluateTab projectId="ws-1" />);
      withSuites([]);
      view.rerender(<EvaluateTab projectId="ws-1" />);

      // (The overview's own redirect for a suite that no longer exists may
      // run; Create suite must not.)
      expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalledWith({
        type: "create",
      });
    });
  });

  it("defaults the bare Evaluate route to Runs, with Runs first", () => {
    mocks.route.current = { type: "list" };
    render(<EvaluateTab projectId="ws-1" />);
    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
    expect(screen.getByTestId("evals-runs-landing")).toBeInTheDocument();
    expect(screen.getByTestId("project-runs-table")).toBeInTheDocument();
    expect(screen.queryByTestId("evals-suites-landing")).toBeNull();
    const tabs = screen.getByRole("navigation", { name: "Evaluate view" });
    expect(tabs.querySelector("button")).toHaveTextContent("Overview");
    expect(screen.getByRole("button", { name: /^overview$/i })).toHaveAttribute("aria-current", "page");
  });

  describe("public decision summaries", () => {
    it("enables run summaries even when the legacy flag is off", async () => {
      mocks.route.current = { type: "list" };
      const user = userEvent.setup();
      render(<EvaluateTab projectId="ws-1" />);
      await user.click(screen.getByRole("button", { name: /^overview$/i }));

      expect(mocks.projectRunsTable.mock.calls.at(-1)?.[0]).toMatchObject({
        decisionSummaryEnabled: true,
      });
    });

    it("is on for both surfaces once the flag is on", async () => {
      mocks.evaluateFlag.enabled = true;
      mocks.route.current = { type: "list" };
      const user = userEvent.setup();
      render(<EvaluateTab projectId="ws-1" />);
      await user.click(screen.getByRole("button", { name: /^overview$/i }));

      expect(mocks.projectRunsTable.mock.calls.at(-1)?.[0]).toMatchObject({
        projectId: "ws-1",
        decisionSummaryEnabled: true,
      });
    });

    it("threads the flag and the project id into the suite surface", () => {
      mocks.evaluateFlag.enabled = true;
      render(<EvaluateTab projectId="ws-1" />);

      expect(mocks.suiteIterationsView.mock.calls.at(-1)?.[0]).toMatchObject({
        // Never resolved in the browser — the tab already has it.
        projectId: "ws-1",
        evaluateDecisionSummary: true,
      });
    });

    it("enables suite summaries even when the legacy flag is off", () => {
      render(<EvaluateTab projectId="ws-1" />);

      expect(mocks.suiteIterationsView.mock.calls.at(-1)?.[0]).toMatchObject({
        evaluateDecisionSummary: true,
      });
    });
  });

  it("switches between Suites and Runs via the header tabs", async () => {
    mocks.route.current = { type: "list" };
    const user = userEvent.setup();
    render(<EvaluateTab projectId="ws-1" />);

    await user.click(screen.getByRole("button", { name: /^suites$/i }));
    expect(screen.getByTestId("evals-suites-landing")).toBeInTheDocument();
    expect(screen.queryByTestId("evals-runs-landing")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^overview$/i }));

    expect(screen.getByTestId("evals-runs-landing")).toBeInTheDocument();
    expect(screen.getByTestId("project-runs-table")).toBeInTheDocument();
    expect(screen.queryByTestId("evals-suites-landing")).toBeNull();
    expect(screen.getByRole("button", { name: /^overview$/i })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("does not auto-navigate to the most recently run suite on the list route", async () => {
    mocks.route.current = { type: "list" };
    mocks.useEvalQueries.mockImplementation(() => {
      const suiteA = makeSuiteEntry(["server-a"], "suite-a");
      const suiteB = makeSuiteEntry(["server-b"], "suite-b", {
        latestRun: { _id: "run-b", completedAt: 500 },
      });
      const state = makeQueryState(null);
      return { ...state, sortedSuites: [suiteA, suiteB] };
    });

    render(<EvaluateTab projectId="ws-1" />);
    await userEvent.click(screen.getByRole("button", { name: /^suites$/i }));

    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
    expect(screen.getByTestId("evals-suites-landing")).toBeInTheDocument();
    expect(screen.getByText("Suite suite-b")).toBeInTheDocument();
  });

  it("navigates into a suite dashboard from the list overview", async () => {
    mocks.route.current = { type: "list" };
    const user = userEvent.setup();
    render(<EvaluateTab projectId="ws-1" />);
    await userEvent.click(screen.getByRole("button", { name: /^suites$/i }));

    await user.click(screen.getByText("Suite suite-a"));

    expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith({
      type: "suite-overview",
      suiteId: "suite-a",
    });
  });

  it("reviews a run requested from the suite list before executing it", async () => {
    mocks.route.current = { type: "list" };
    mocks.getEffectiveSuiteServers.mockImplementation(() => ["server-a"]);
    const user = userEvent.setup();
    render(<EvaluateTab projectId="ws-1" />);
    await userEvent.click(screen.getByRole("button", { name: /^suites$/i }));
    await user.click(screen.getByRole("button", { name: "Run Suite suite-a" }));
    expect(mocks.handleRerun).not.toHaveBeenCalled();
    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Start reviewed run" }));
    expect(mocks.handleRerun).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "suite-a" }),
      { iterationOverride: 3 },
    );
  });

  it("shows the empty hero on the list route when there are no suites", async () => {
    mocks.route.current = { type: "list" };
    mocks.useEvalQueries.mockImplementation(() => ({
      ...makeQueryState(null),
      sortedSuites: [],
      suiteOverview: [],
    }));

    render(<EvaluateTab projectId="ws-1" />);
    await userEvent.click(screen.getByRole("button", { name: /^suites$/i }));

    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
    expect(screen.getByTestId("evals-empty-hero")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Eval my server: server-a" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("evals-suites-landing")).toBeNull();
    expect(screen.queryByTestId("project-runs-table")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Switch suite/ }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: /^suites$/i })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("shows the empty hero on Runs when there are no suites", () => {
    mocks.route.current = { type: "list" };
    mocks.useEvalQueries.mockImplementation(() => ({
      ...makeQueryState(null),
      sortedSuites: [],
      suiteOverview: [],
    }));

    render(<EvaluateTab projectId="ws-1" />);

    expect(screen.getByTestId("evals-empty-hero")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Eval my server: server-a" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("evals-runs-landing")).toBeNull();
    expect(screen.queryByTestId("project-runs-table")).toBeNull();
    expect(screen.getByRole("button", { name: /^overview$/i })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("opens Create suite from Eval my server with that server prefilled, and header Create suite stays blank", async () => {
    mocks.route.current = { type: "list" };
    mocks.useEvalQueries.mockImplementation(() => ({
      ...makeQueryState(null),
      sortedSuites: [],
      suiteOverview: [],
    }));

    const user = userEvent.setup();
    const view = render(<EvaluateTab projectId="ws-1" />);
    await user.click(screen.getByRole("button", { name: /^suites$/i }));

    await user.click(
      screen.getByRole("button", { name: "Eval my server: server-a" }),
    );
    expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith({
      type: "create",
    });

    mocks.route.current = { type: "create" };
    view.rerender(<EvaluateTab projectId="ws-1" />);

    expect(screen.getByTestId("create-suite-page")).toBeInTheDocument();
    expect(screen.queryByTestId("evals-empty-hero")).toBeNull();
    expect(mocks.createSuitePage).toHaveBeenCalledWith(
      expect.objectContaining({
        initialName: "server-a",
        initialServerId: "srv-a",
      }),
    );

    mocks.route.current = { type: "list" };
    view.rerender(<EvaluateTab projectId="ws-1" />);
    await user.click(screen.getByRole("button", { name: /^suites$/i }));
    await user.click(screen.getByRole("button", { name: /^create suite$/i }));
    expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith({
      type: "create",
    });

    mocks.route.current = { type: "create" };
    view.rerender(<EvaluateTab projectId="ws-1" />);
    expect(mocks.createSuitePage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        initialName: null,
        initialServerId: null,
      }),
    );
  });

  it("reopens and edits the first-run case draft without preparation queries", async () => {
    const preview = buildEvalServerPreview({
      id: "srv-a",
      name: "server-a",
    });
    const suiteId = preview.suites[0]!.id;
    const draftCase = preview.suites[0]!.cases[0]!;
    writeEvalServerPreviewDraft("srv-a", {
      suites: preview.suites,
      openSuiteIds: [suiteId],
      step: "suites",
      clients: [],
      iterationsPerCase: 10,
    });

    mocks.route.current = {
      type: "test-edit",
      suiteId,
      testId: draftCase.id,
      fromEvalServer: "srv-a",
    };
    mocks.useEvalQueries.mockImplementation(() => ({
      ...makeQueryState(null),
      sortedSuites: [],
      suiteOverview: [],
    }));

    const user = userEvent.setup();
    const view = render(<EvaluateTab projectId="ws-1" />);

    // Preview IDs must never reach queries that validate persisted suite IDs.
    for (const [args] of mocks.useEvalQueries.mock.calls) {
      expect(args.selectedSuiteId).toBeNull();
    }
    expect(screen.getByTestId("eval-server-case-edit")).toBeInTheDocument();
    expect(screen.getByTestId("simple-case-form")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: draftCase.title }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: draftCase.title }));
    const titleField = screen.getByRole("textbox", { name: "Case title" });
    await user.clear(titleField);
    await user.type(titleField, "Updated draft");
    await user.keyboard("{Enter}");
    expect(readEvalServerPreviewDraft("srv-a")?.suites[0]?.cases[0]?.title).toBe(
      "Updated draft",
    );

    const header = within(screen.getByTestId("evals-header"));
    await user.click(header.getByRole("button", { name: "Evaluate" }));
    expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenLastCalledWith({
      type: "list",
    });

    await user.click(screen.getByRole("button", { name: "Create suite" }));
    expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenLastCalledWith({
      type: "eval-server",
      serverId: "srv-a",
    });
    mocks.route.current = { type: "eval-server", serverId: "srv-a" };
    view.rerender(<EvaluateTab projectId="ws-1" />);
    expect(screen.getByTestId("create-suite-page")).toBeInTheDocument();
    expect(
      mocks.useQuery.mock.calls.some(([name]) =>
        String(name).startsWith("evalPreparations:"),
      ),
    ).toBe(false);
  });

  it("opens Create suite from a saved first-run case without a session draft", () => {
    mocks.route.current = {
      type: "test-edit",
      suiteId: "first-run-suite",
      testId: "first-run-case",
      fromEvalServer: "srv-a",
    };
    render(<EvaluateTab projectId="ws-1" />);

    expect(screen.getByTestId("create-suite-page")).toBeInTheDocument();
    expect(mocks.createSuitePage).toHaveBeenCalledWith(
      expect.objectContaining({
        initialName: "server-a",
        initialServerId: "srv-a",
        recoveringCaseDraft: true,
      }),
    );
    expect(
      mocks.useQuery.mock.calls.some(([name]) =>
        String(name).startsWith("evalPreparations:"),
      ),
    ).toBe(false);
    expect(mocks.createTestSuiteMutation).not.toHaveBeenCalled();
    for (const [args] of mocks.useEvalQueries.mock.calls) {
      expect(args.selectedSuiteId).toBeNull();
    }
  });

  it("renders the create-suite page instead of the landing header on /evaluate/create", () => {
    mocks.route.current = { type: "create" };

    render(<EvaluateTab projectId="ws-1" />);

    expect(screen.getByTestId("create-suite-page")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Evaluate" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^create suite$/i }),
    ).toBeNull();
    expect(screen.queryByTestId("evals-suites-landing")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["srv-a", "server-a"],
    ["removed-server", undefined],
  ])(
    "uses the create-suite form for a saved first-run link to %s",
    (serverId, name) => {
      mocks.route.current = { type: "eval-server", serverId };

      render(<EvaluateTab projectId="ws-1" />);

      expect(screen.getByTestId("create-suite-page")).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Evaluate" })).toBeNull();
      expect(mocks.createSuitePage).toHaveBeenCalledWith(
        expect.objectContaining({
          initialName: name,
          initialServerId: serverId,
        }),
      );
    },
  );

  it("resets the create form when switching from a saved server link to ordinary creation", () => {
    mocks.route.current = { type: "eval-server", serverId: "srv-a" };
    const view = render(<EvaluateTab projectId="ws-1" />);
    const linkedForm = screen.getByTestId("create-suite-page");

    mocks.route.current = { type: "create" };
    view.rerender(<EvaluateTab projectId="ws-1" />);

    expect(screen.getByTestId("create-suite-page")).not.toBe(linkedForm);
    expect(mocks.createSuitePage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        initialName: null,
        initialServerId: null,
      }),
    );
  });

  it("renders sdk-created suites instead of redirecting them away", () => {
    mocks.route.current = { type: "suite-overview", suiteId: "suite-sdk" };
    mocks.useEvalQueries.mockImplementation(
      ({ selectedSuiteId }: { selectedSuiteId: string | null }) => {
        const sdkEntry = makeSuiteEntry(["server-a"], "suite-sdk", {
          source: "sdk",
        });
        const state = makeQueryState(selectedSuiteId);
        return {
          ...state,
          sortedSuites: [sdkEntry],
          selectedSuiteEntry: selectedSuiteId === "suite-sdk" ? sdkEntry : null,
          selectedSuite:
            selectedSuiteId === "suite-sdk" ? sdkEntry.suite : null,
          suiteDetails:
            selectedSuiteId === "suite-sdk"
              ? { testCases: [], iterations: [] }
              : undefined,
          suiteRuns: selectedSuiteId === "suite-sdk" ? [] : undefined,
        };
      },
    );

    render(<EvaluateTab projectId="ws-1" />);

    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();
    expect(mocks.suiteIterationsView).toHaveBeenCalled();
    expect(mocks.suiteIterationsView.mock.calls.at(-1)?.[0]).toMatchObject({
      suite: expect.objectContaining({ _id: "suite-sdk", source: "sdk" }),
    });
  });

  it("navigates to the suites list from the Evaluate crumb", async () => {
    const user = userEvent.setup();
    render(<EvaluateTab projectId="ws-1" />);
    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /^evaluate$/i }));

    expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith({
      type: "list",
    });
  });

  it("keeps Evaluate / suite-name on test detail and goes to the list", async () => {
    mocks.route.current = {
      type: "test-detail",
      suiteId: "suite-a",
      testId: "tc-1",
    };
    mocks.useEvalQueries.mockImplementation(
      ({ selectedSuiteId }: { selectedSuiteId: string | null }) =>
        makeQueryState(selectedSuiteId),
    );

    const user = userEvent.setup();
    render(<EvaluateTab projectId="ws-1" />);

    expect(screen.queryByRole("heading", { name: "Evaluate" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^create suite$/i }),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "Test case", current: "page" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Switch suite/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Suite suite-a" }));
    expect(mocks.toSuiteOverview).toHaveBeenCalledWith("suite-a");

    await user.click(screen.getByRole("button", { name: /^evaluate$/i }));

    expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith({
      type: "list",
    });
  });

  it("opens the suite's test cases from a case's crumb behind eval-test-case-steps-editor", async () => {
    stepsEditorFlag.enabled = true;
    mocks.route.current = {
      type: "test-edit",
      suiteId: "suite-a",
      testId: "tc-1",
    };
    mocks.useEvalQueries.mockImplementation(
      ({ selectedSuiteId }: { selectedSuiteId: string | null }) =>
        makeQueryState(selectedSuiteId),
    );
    try {
      render(<EvaluateTab projectId="ws-1" />);
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Suite suite-a" }));
      expect(mocks.toSuiteOverview).toHaveBeenCalledWith(
        "suite-a",
        "test-cases",
      );
    } finally {
      stepsEditorFlag.enabled = false;
    }
  });

  it("redirects invalid suite routes back to the eval list", async () => {
    mocks.route.current = { type: "suite-overview", suiteId: "missing-suite" };

    render(<EvaluateTab projectId="ws-1" />);

    await waitFor(() => {
      expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith(
        { type: "list" },
        { replace: true },
      );
    });
  });

  it("does not bounce a just-created suite the cached overview hasn't caught up to", () => {
    // "Save as test case" into a NEW suite runs as an action; its result
    // can arrive before the overview subscription's update, so the page
    // mounts on an overview that does not list the suite yet — while the
    // suite's own query is still in flight.
    mocks.route.current = {
      type: "test-edit",
      suiteId: "new-suite",
      testId: "case-1",
    } as any;
    let caughtUp = false;
    mocks.useEvalQueries.mockImplementation(
      ({ selectedSuiteId }: { selectedSuiteId: string | null }) => {
        const state = makeQueryState(selectedSuiteId);
        if (caughtUp) {
          const created = makeSuiteEntry([], "new-suite");
          const sortedSuites = [...state.sortedSuites, created];
          const selectedSuiteEntry =
            selectedSuiteId === "new-suite" ? created : null;
          return {
            ...state,
            suiteOverview: sortedSuites,
            sortedSuites,
            selectedSuiteEntry,
            selectedSuite: selectedSuiteEntry?.suite ?? null,
            suiteDetails: selectedSuiteEntry
              ? { testCases: [], iterations: [] }
              : undefined,
            isSuiteDetailsLoading: false,
          };
        }
        return {
          ...state,
          // The stale overview: no "new-suite". Its own query has not
          // answered yet.
          isSuiteDetailsLoading: selectedSuiteId === "new-suite",
        };
      },
    );

    const { rerender } = render(<EvaluateTab projectId="ws-1" />);
    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalledWith(
      { type: "list" },
      { replace: true },
    );

    // The suite's query answers in the same transition that brings the
    // overview up to date.
    caughtUp = true;
    rerender(<EvaluateTab projectId="ws-1" />);
    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalledWith(
      { type: "list" },
      { replace: true },
    );
  });

  it("bounces a missing suite once its own query answers empty", async () => {
    // The real shape of a deleted (or unauthorized) suite: its query is in
    // flight first, then `listTestCases` answers []. The existing "invalid
    // suite routes" spec starts at the answer; this one walks through the
    // wait, so a guard that also held on an empty answer would fail here
    // instead of stranding the user on a spinner.
    mocks.route.current = { type: "suite-overview", suiteId: "gone-suite" };
    let answered = false;
    mocks.useEvalQueries.mockImplementation(
      ({ selectedSuiteId }: { selectedSuiteId: string | null }) => ({
        ...makeQueryState(selectedSuiteId),
        suiteDetails:
          answered && selectedSuiteId
            ? { testCases: [], iterations: [] }
            : undefined,
        isSuiteDetailsLoading: !answered && selectedSuiteId === "gone-suite",
      }),
    );

    const { rerender } = render(<EvaluateTab projectId="ws-1" />);
    expect(mocks.navigatePlaygroundEvalsRoute).not.toHaveBeenCalledWith(
      { type: "list" },
      { replace: true },
    );

    answered = true;
    rerender(<EvaluateTab projectId="ws-1" />);
    await waitFor(() =>
      expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith(
        { type: "list" },
        { replace: true },
      ),
    );
  });

  it("rejects a case sheet launch when the quota guard refuses it", async () => {
    mocks.evalIterationQuota = { used: 25, allowed: 25, resetsAt: Date.UTC(2026, 5, 2), windowKind: "day" };
    render(<EvaluateTab projectId="ws-1" />);
    const props = mocks.suiteIterationsView.mock.calls.at(-1)?.[0] as any;
    await act(async () => {
      await expect(props.onRerun(props.suite, { caseIds: ["case-a"], throwOnFailure: true }))
        .rejects.toThrow("Eval iteration limit reached.");
    });
    expect(mocks.handleRerun).not.toHaveBeenCalled();
  });

  it("offers upgrade options while the eval iteration limit blocks launches", async () => {
    mocks.evalIterationQuota = {
      used: 25,
      allowed: 25,
      resetsAt: Date.UTC(2026, 5, 2),
      windowKind: "day",
    };

    render(<EvaluateTab projectId="ws-1" />, {
      wrapper: ({ children }) => (
        <DbUserReadyProvider isUserReady>{children}</DbUserReadyProvider>
      ),
    });

    expect(mocks.suiteIterationsView.mock.calls.at(-1)?.[0]).toMatchObject({
      evalRunsDisabledReason: expect.stringMatching(
        /^Eval iteration limit reached\. Resets /,
      ),
    });
    await userEvent.click(
      screen.getByRole("button", { name: "See upgrade options" }),
    );
    expect(usePlanLimitDialogStore.getState().limit).toMatchObject({
      kind: "evalIterations",
      organizationId: "org-1",
      origin: "evals",
      ...mocks.evalIterationQuota,
    });
    expect(mocks.handleRerun).not.toHaveBeenCalled();
    usePlanLimitDialogStore.getState().close();
  });

  it("hides upgrade options while eval iterations are available", () => {
    mocks.evalIterationQuota = {
      used: 24,
      allowed: 25,
      resetsAt: Date.UTC(2026, 5, 2),
      windowKind: "day",
    };
    render(<EvaluateTab projectId="ws-1" />);

    expect(screen.queryByRole("button", { name: "See upgrade options" })).toBeNull();
  });

  it.each([
    { label: "V2 pricing", billingStatus: { pricingVersion: "v2" as const } },
    { label: "a catalog ID alone", billingStatus: { catalogPlanId: "free_v2" } },
    { label: "unknown pricing", billingStatus: {} },
    { label: "missing billing status", billingStatus: undefined },
  ])(
    "keeps a reported quota blocker without offering the legacy dialog for $label",
    ({ billingStatus }) => {
      mocks.billingStatus = billingStatus;
      mocks.evalIterationQuota = {
        used: 25,
        allowed: 25,
        resetsAt: Date.UTC(2026, 5, 2),
        windowKind: "day",
      };

      render(<EvaluateTab projectId="ws-1" />, {
        wrapper: ({ children }) => (
          <DbUserReadyProvider isUserReady>{children}</DbUserReadyProvider>
        ),
      });

      expect(mocks.suiteIterationsView.mock.calls.at(-1)?.[0]).toMatchObject({
        evalRunsDisabledReason: expect.stringMatching(/^Eval iteration limit reached/),
      });
      expect(screen.queryByRole("button", { name: "See upgrade options" })).toBeNull();
    },
  );

  it("fetches eval iteration quota for guest org sessions", () => {
    mocks.isAuthenticated = false;

    render(<EvaluateTab projectId="ws-1" />);

    expect(mocks.useQuery).toHaveBeenCalledWith(
      "billing:getEvalIterationQuota",
      { organizationId: "org-1" },
    );
  });

  it("shows the generic error fallback when the suites overview query throws", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      mocks.useEvalQueries.mockImplementation(() => {
        throw new Error(
          "[CONVEX Q(testSuites:getTestSuitesOverview)] [Request ID: test] Server Error",
        );
      });

      render(<EvaluateTab projectId="project-1" />);

      expect(screen.getByText("Could not load Testing")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Try again" }),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("suite-sidebar")).toBeNull();
    } finally {
      consoleError.mockRestore();
    }
  });

  it.each([
    "Failed to fetch dynamically imported module: https://app.mcpjam.com/assets/trace-timeline-old.js",
    "error loading dynamically imported module: https://app.mcpjam.com/assets/trace-timeline-old.js",
  ])("reloads the page for a rejected module: %s", (message) => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    // The boundary reports through its surface's telemetry sink.
    const reportBoundaryError = vi.fn();
    const error = new TypeError(message);
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });

    try {
      mocks.useEvalQueries.mockImplementation(() => {
        throw error;
      });
      render(<EvaluateTab projectId="project-1" />, {
        wrapper: withPageServices({
          telemetry: { reportError: reportBoundaryError },
        }),
      });

      expect(
        screen.getByRole("heading", { name: "Please refresh the page" }),
      ).toBeInTheDocument();
      expect(
        screen.getByText("Something didn’t load. Refresh to try again."),
      ).toBeInTheDocument();
      expect(screen.queryByText(message)).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Try again" }),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      expect(reload).toHaveBeenCalledTimes(1);
      expect(reportBoundaryError).toHaveBeenCalledTimes(1);
      expect(reportBoundaryError).toHaveBeenCalledWith(
        error,
        expect.objectContaining({ source: "react_boundary" }),
      );
    } finally {
      consoleError.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  describe("agent bridge handlers", () => {
    let commandSeq = 0;
    async function dispatch(command: Omit<InspectorCommand, "id">) {
      commandSeq += 1;
      let response!: InspectorCommandResponse;
      // Handlers call the component's own callbacks and setState, so the
      // dispatch is a React state update and belongs inside act().
      await act(async () => {
        response = await executeInspectorCommand({
          ...command,
          id: `evals-bridge-${commandSeq}`,
        } as InspectorCommand);
      });
      return response;
    }

    it("runEvalSuite resolves the suite and starts the run through the quota-gated wrapper", async () => {
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "runEvalSuite",
        payload: { suite: "Suite suite-b" },
      });

      expect(response).toMatchObject({
        status: "success",
        result: { status: "run_requested", suiteId: "suite-b" },
      });
      expect(mocks.handleRerun).toHaveBeenCalledWith(
        expect.objectContaining({ _id: "suite-b" }),
        { iterationOverride: 5, throwOnFailure: true },
      );
    });

    it("runEvalSuite launches the count the Set up run sheet would start at, not each case's saved runs", async () => {
      localStorage.setItem("mcpjam:suite-run-iterations:suite-b", "1");
      try {
        render(<EvaluateTab projectId="ws-1" />);

        const response = await dispatch({
          type: "runEvalSuite",
          payload: { suite: "Suite suite-b" },
        });

        expect(response).toMatchObject({
          status: "success",
          result: { iterations: 1 },
        });
        expect(mocks.handleRerun).toHaveBeenCalledWith(
          expect.objectContaining({ _id: "suite-b" }),
          { iterationOverride: 1, throwOnFailure: true },
        );
      } finally {
        localStorage.removeItem("mcpjam:suite-run-iterations:suite-b");
      }
    });

    it("runEvalSuite uses the agent's iterations and rejects an out-of-range count", async () => {
      render(<EvaluateTab projectId="ws-1" />);

      await dispatch({
        type: "runEvalSuite",
        payload: { suite: "Suite suite-b", iterations: 3 },
      });
      expect(mocks.handleRerun).toHaveBeenCalledWith(
        expect.objectContaining({ _id: "suite-b" }),
        { iterationOverride: 3, throwOnFailure: true },
      );

      mocks.handleRerun.mockClear();
      const invalid = await dispatch({
        type: "runEvalSuite",
        payload: { suite: "Suite suite-b", iterations: 11 },
      });
      expect(invalid).toMatchObject({
        status: "error",
        error: { code: "invalid_request" },
      });
      expect(mocks.handleRerun).not.toHaveBeenCalled();
    });

    it("runEvalSuite returns an error when the launch refuses the count", async () => {
      mocks.handleRerun.mockRejectedValueOnce(new Error("Replay cannot honor the requested iteration count"));
      render(<EvaluateTab projectId="ws-1" />);
      const response = await dispatch({
        type: "runEvalSuite",
        payload: { suite: "Suite suite-b", iterations: 1 },
      });
      expect(response).toMatchObject({ status: "error" });
    });

    it("runEvalSuite refuses when the eval iteration quota is exhausted — never a bypass", async () => {
      mocks.evalIterationQuota = {
        used: 25,
        allowed: 25,
        resetsAt: Date.UTC(2026, 5, 2),
        windowKind: "day",
      };
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "runEvalSuite",
        payload: { suite: "Suite suite-a" },
      });

      expect(response).toMatchObject({
        status: "error",
        error: { code: "execution_failed" },
      });
      const message = response.status === "error" ? response.error.message : "";
      expect(message).toMatch(/Eval iteration limit reached/);
      expect(message).toMatch(/25\/25 eval iterations used/);
      // The raw un-gated run path must not have been touched.
      expect(mocks.handleRerun).not.toHaveBeenCalled();
    });

    it("rejects an unknown suite as invalid_request without touching any callback", async () => {
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "runEvalSuite",
        payload: { suite: "Not A Suite" },
      });

      expect(response).toMatchObject({
        status: "error",
        error: { code: "invalid_request" },
      });
      expect(mocks.handleRerun).not.toHaveBeenCalled();
    });

    it("asks for the suite id when a name matches more than one suite", async () => {
      mocks.useEvalQueries.mockImplementation(
        ({ selectedSuiteId }: { selectedSuiteId: string | null }) => {
          const first = makeSuiteEntry(["server-a"], "suite-a");
          const second = makeSuiteEntry(["server-a"], "suite-dup");
          second.suite.name = first.suite.name;
          const state = makeQueryState(selectedSuiteId);
          return { ...state, sortedSuites: [first, second] };
        },
      );
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "deleteEvalSuite",
        payload: { suite: "Suite suite-a" },
      });

      expect(response).toMatchObject({
        status: "error",
        error: { code: "invalid_request" },
      });
      expect(response.status === "error" && response.error.message).toMatch(
        /suite id/i,
      );
      expect(mocks.setSuiteToDelete).not.toHaveBeenCalled();
      expect(mocks.confirmDelete).not.toHaveBeenCalled();
    });

    it("deleteEvalSuite stages via setSuiteToDelete and commits via confirmDelete", async () => {
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "deleteEvalSuite",
        payload: { suite: "suite-b" },
      });

      expect(response).toMatchObject({
        status: "success",
        result: { status: "deleted", suiteId: "suite-b" },
      });
      expect(mocks.setSuiteToDelete).toHaveBeenCalledWith(
        expect.objectContaining({ _id: "suite-b" }),
      );
      expect(mocks.confirmDelete).toHaveBeenCalledTimes(1);
      // Staged before committed, and the staging dialog is closed after.
      expect(mocks.setSuiteToDelete.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.confirmDelete.mock.invocationCallOrder[0],
      );
      expect(mocks.setSuiteToDelete).toHaveBeenLastCalledWith(null);
    });

    it("deleteEvalSuite propagates a failed delete as an error", async () => {
      mocks.confirmDelete.mockResolvedValueOnce(false);
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "deleteEvalSuite",
        payload: { suite: "suite-b" },
      });

      // confirmDelete swallows the backend error to a toast but now returns
      // false — the agent must see a real failure, not a claimed deletion.
      expect(response).toMatchObject({
        status: "error",
        error: { code: "execution_failed" },
      });
    });

    it("cancelEvalRun cancels visible running runs and reports finished ones instead", async () => {
      mocks.useEvalQueries.mockImplementation(
        ({ selectedSuiteId }: { selectedSuiteId: string | null }) => ({
          ...makeQueryState(selectedSuiteId),
          runsForSelectedSuite: [
            { _id: "run-live-1", status: "running" },
            { _id: "run-done-1", status: "completed" },
          ],
        }),
      );
      render(<EvaluateTab projectId="ws-1" />);

      const cancelled = await dispatch({
        type: "cancelEvalRun",
        payload: { runId: "run-live-1" },
      });
      expect(cancelled).toMatchObject({
        status: "success",
        result: { status: "cancel_requested", runId: "run-live-1" },
      });
      expect(mocks.handleCancelRun).toHaveBeenCalledWith("run-live-1");

      mocks.handleCancelRun.mockClear();
      const finished = await dispatch({
        type: "cancelEvalRun",
        payload: { runId: "run-done-1" },
      });
      expect(finished).toMatchObject({
        status: "success",
        result: { status: "already_finished", runId: "run-done-1" },
      });
      expect(mocks.handleCancelRun).not.toHaveBeenCalled();

      const unknown = await dispatch({
        type: "cancelEvalRun",
        payload: { runId: "run-nope" },
      });
      expect(unknown).toMatchObject({
        status: "error",
        error: { code: "invalid_request" },
      });
    });

    it("generateEvalTests routes through the button's generation path with the suite's servers", async () => {
      mocks.getEffectiveSuiteServers.mockImplementation(() => ["server-a"]);
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "generateEvalTests",
        payload: { suite: "Suite suite-a" },
      });

      expect(response).toMatchObject({
        status: "success",
        result: { status: "generation_started", suiteId: "suite-a" },
      });
      // Fire-and-forget: the same handleGenerateTests callback the Generate
      // button uses, with the suite's effective servers.
      await waitFor(() => {
        expect(mocks.handleGenerateTests).toHaveBeenCalledWith(
          "suite-a",
          ["server-a"],
          expect.objectContaining({ generationOptions: expect.anything() }),
        );
      });
    });

    it("generateEvalTests asks a mixed environment suite which environment to use", async () => {
      withMixedEnvironmentSuiteA();
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "generateEvalTests",
        payload: { suite: "Suite suite-a" },
      });

      expect(response).toMatchObject({
        status: "error",
        error: {
          code: "invalid_request",
          message: expect.stringMatching(/Claude · opus, Cursor · sonnet/),
        },
      });
      expect(mocks.handleGenerateTests).not.toHaveBeenCalled();
    });

    it("generateEvalTests generates for the named environment, not the legacy servers", async () => {
      withMixedEnvironmentSuiteA();
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "generateEvalTests",
        payload: { suite: "Suite suite-a", environment: "cursor · sonnet" },
      });

      expect(response).toMatchObject({
        status: "success",
        result: { status: "generation_started", suiteId: "suite-a" },
      });
      await waitFor(() => {
        expect(mocks.handleGenerateTests).toHaveBeenCalledWith(
          "suite-a",
          [],
          expect.objectContaining({ environmentId: "env-b" }),
        );
      });
    });

    it("generateEvalTests rejects a suite with no servers attached", async () => {
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "generateEvalTests",
        payload: { suite: "Suite suite-a" },
      });

      expect(response).toMatchObject({
        status: "error",
        error: { code: "invalid_request" },
      });
      expect(mocks.handleGenerateTests).not.toHaveBeenCalled();
    });

    /*
     * AN AGENT COMMAND IS A SECOND DOOR INTO THE SAME MUTATIONS.
     *
     * The CI-owned lock lives in the rendered controls — withheld callbacks and
     * a disabled fieldset. An agent command passes none of them: it resolves a
     * suite by name and calls the handler directly. So a lock that only hides
     * affordances leaves `case.create` — in the platform's locked set —
     * reachable, and the agent gets a `409` it can do nothing with.
     *
     * `resolveSuiteEntry` takes a REQUIRED intent, so a command added later
     * cannot compile without deciding which of the two groups it is in:
     * `"edit_config"` writes what CI owns, `"lifecycle"` does not.
     */
    it("generateEvalTests refuses a CI-owned suite instead of earning a 409", async () => {
      mocks.getEffectiveSuiteServers.mockImplementation(() => ["server-a"]);
      withCiOwnedSuiteA();
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "generateEvalTests",
        payload: { suite: "Suite suite-a" },
      });

      expect(response).toMatchObject({
        status: "error",
        error: { code: "invalid_request" },
      });
      expect(mocks.handleGenerateTests).not.toHaveBeenCalled();
    });

    it("deleteEvalSuite deletes a CI-owned suite — removing a row is not editing it", async () => {
      // The other side of the same rule. Generation above writes cases the
      // next sync owns; deleting writes nothing CI owns, and it is the only
      // cleanup a suite minted by `createEvalRunReporter()` has (issue #5381).
      withCiOwnedSuiteA();
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "deleteEvalSuite",
        payload: { suite: "Suite suite-a" },
      });

      expect(response).toMatchObject({ status: "success" });
      expect(mocks.setSuiteToDelete).toHaveBeenCalledWith(
        expect.objectContaining({ _id: "suite-a" }),
      );
      expect(mocks.confirmDelete).toHaveBeenCalledTimes(1);
    });

    it("still runs a CI-owned suite — the lock is on edits, not on the suite", async () => {
      mocks.getEffectiveSuiteServers.mockImplementation(() => ["server-a"]);
      withCiOwnedSuiteA();
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "runEvalSuite",
        payload: { suite: "Suite suite-a" },
      });

      // The guard against over-refusing, and the reason the refusal above
      // means something: `"lifecycle"` is not a weaker check, it is a
      // different question.
      expect(response).toMatchObject({ status: "success" });
    });

    it("openEvalSuiteForm opens the create page with a name-only prefill — no suite is created", async () => {
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "openEvalSuiteForm",
        payload: { name: "Asana smoke tests" },
      });

      expect(response).toMatchObject({
        status: "success",
        result: { status: "form_opened", prefilledName: "Asana smoke tests" },
      });
      expect(mocks.navigatePlaygroundEvalsRoute).toHaveBeenCalledWith({
        type: "create",
      });
      expect(mocks.createTestSuiteMutation).not.toHaveBeenCalled();
    });

    it("refuses every command as unsupported_in_mode while the tab gate blocks the screen", async () => {
      mocks.isAuthenticated = false;
      render(<EvaluateTab projectId="ws-1" />);

      const response = await dispatch({
        type: "runEvalSuite",
        payload: { suite: "Suite suite-a" },
      });

      expect(response).toMatchObject({
        status: "error",
        error: { code: "unsupported_in_mode" },
      });
      expect(mocks.handleRerun).not.toHaveBeenCalled();
    });

    it.each([
      ["previewTab=benchmarks&benchmark=suite-a", "review", true],
      ["previewTab=experiments&climb=c1", "review", true],
      ["", "review", false],
      ["previewTab=benchmarks&benchmark=suite-a", undefined, false],
    ] as const)("limits snapshot outcomes for %s in %s", async (hint, view, blind) => {
      mocks.route.current = { type: "run-detail", suiteId: "suite-a", runId: "r1", view };
      const run = {
        _id: "r1", status: "completed", completedAt: 1,
        summary: { passed: 1, failed: 2, passRate: 33 },
      };
      const state = makeQueryState("suite-a");
      state.sortedSuites[0].latestRun = run;
      mocks.useEvalQueries.mockReturnValue({ ...state, runsForSelectedSuite: [run] });
      render(
        <MemoryRouter initialEntries={[`/evaluate/suite/suite-a/runs/r1?${hint}`]}>
          <EvaluateTab projectId="ws-1" />
        </MemoryRouter>,
      );
      const snapshot = await readSurfaceSnapshot("evals");
      expect(snapshot).toMatchObject({ ok: true, data: { currentRun: { id: "r1" } } });
      if (blind) {
        expect(JSON.stringify(snapshot)).not.toMatch(/passRate|summary|totals|passed|failed/);
      } else {
        expect(snapshot).toMatchObject({ data: {
          currentRun: { summary: run.summary },
          suites: expect.arrayContaining([expect.objectContaining({
            totals: state.sortedSuites[0].totals,
            latestRun: expect.objectContaining({ passRate: 33 }),
          })]),
        } });
      }
    });

    it("snapshot reports redacted suite state — names, ids, quota, and counters only", async () => {
      mocks.evalIterationQuota = {
        used: 3,
        allowed: 25,
        resetsAt: Date.UTC(2026, 5, 2),
        windowKind: "day",
      };
      render(<EvaluateTab projectId="ws-1" />);

      const snapshot = await readSurfaceSnapshot("evals");
      expect(snapshot).toMatchObject({
        ok: true,
        data: {
          view: "suite-overview",
          quota: {
            iterationsUsed: 3,
            iterationsAllowed: 25,
            windowKind: "day",
          },
          selectedSuite: expect.objectContaining({
            id: "suite-a",
            name: "Suite suite-a",
          }),
          totalSuites: 2,
          suites: [
            expect.objectContaining({ id: "suite-a", name: "Suite suite-a" }),
            expect.objectContaining({ id: "suite-b", name: "Suite suite-b" }),
          ],
          isGeneratingTests: false,
        },
      });
    });
  });
});

/**
 * A suite whose configuration lives in a repository reaches the detail view
 * already locked.
 *
 * The TAB is the only place that can answer this: it holds the suite row, and
 * the row is where both halves of the predicate live (`declaredSuiteId` from a
 * committed suite file, `source: 'sdk'` from ingest). Getting it wrong here
 * means every control below is offered against a backend that will refuse it.
 */
describe("EvaluateTab — CI-managed suites", () => {
  // This describe sits OUTSIDE the suite that owns the shared `beforeEach`, so
  // it restores the two pieces of module state its tests depend on itself —
  // otherwise a `selectedSuite` override from one case leaks into the next and
  // the unlocked assertion reads a locked suite.
  beforeEach(() => {
    mocks.route.current = { type: "suite-overview", suiteId: "suite-a" };
    mocks.useEvalQueries.mockImplementation(
      ({ selectedSuiteId }: { selectedSuiteId: string | null }) =>
        makeQueryState(selectedSuiteId),
    );
  });

  function lockedQueryState(overrides: {
    source?: "ui" | "sdk";
    declaredSuiteId?: string;
  }) {
    mocks.useEvalQueries.mockImplementation(
      ({ selectedSuiteId }: { selectedSuiteId: string | null }) => {
        const state = makeQueryState(selectedSuiteId);
        if (!state.selectedSuite) return state;
        return {
          ...state,
          selectedSuite: { ...state.selectedSuite, ...overrides },
        };
      },
    );
  }

  function lastProps(): Record<string, unknown> {
    return (mocks.suiteIterationsView.mock.calls.at(-1)?.[0] ?? {}) as Record<
      string,
      unknown
    >;
  }

  it("locks a file-declared suite and wires the way out", () => {
    lockedQueryState({ declaredSuiteId: "s_from_file" });
    render(<EvaluateTab projectId="ws-1" />);

    expect(lastProps().configLocked).toBe(true);
    // The escape hatch has to be WIRED, not merely rendered: `duplicateTestSuite`
    // stamps the copy `source: 'ui'` and drops the declared id, which is what
    // makes the copy editable.
    expect(typeof lastProps().onDuplicateSuite).toBe("function");
  });

  it("locks an SDK-created suite the same way", () => {
    lockedQueryState({ source: "sdk" });
    render(<EvaluateTab projectId="ws-1" />);
    expect(lastProps().configLocked).toBe(true);
  });

  it("leaves an app-authored suite unlocked", () => {
    render(<EvaluateTab projectId="ws-1" />);
    expect(lastProps().configLocked).toBe(false);
  });
});
