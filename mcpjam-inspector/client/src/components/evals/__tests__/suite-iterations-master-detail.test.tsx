import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type { ComponentProps } from "react";
import { withDataRouter } from "./settings-sheet-harness";
import { render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useResultNavigation } from "../use-result-navigation";
import { previewResultOrigin } from "../../evaluate/authoring/preview-result-navigation";
import userEvent from "@testing-library/user-event";
import { SuiteIterationsView } from "../suite-iterations-view";
import type { EvalSuite } from "../types";
import type { CaseStepsPageProps } from "../../evaluate/case-steps/case-steps-page";
import { OUT_OF_CREDITS_MODEL_REASON } from "@/components/chat-v2/shared/available-models";

// The judge model picker's logo reads the preferences store.
vi.mock("@/components/chat-v2/chat-input/model/provider-logo", () => ({
  ProviderLogo: () => <span aria-hidden="true" />,
}));

const mocks = vi.hoisted(() => ({
  origin: vi.fn(),
  navigate: vi.fn(),
  insights: vi.fn(),
  savedRuns: new Map<string, unknown>(),
  diff: vi.fn(async () => new Promise<never>(() => {})),
  useMutation: vi.fn(() => vi.fn()),
  useQuery: vi.fn(),
  suiteHeader: vi.fn(),
  runOverview: vi.fn(),
  evaluateRunContent: vi.fn(),
  runDetailView: vi.fn(),
  suiteDashboard: vi.fn(),
  testCasesOverview: vi.fn(),
  useQueries: vi.fn(
    (_queries: Record<string, { args: { runId: string } }>) =>
      ({}) as Record<string, unknown>,
  ),
}));

vi.mock("@/lib/app-navigation", async (original) => ({
  ...(await original<typeof import("@/lib/app-navigation")>()),
  useAppNavigate: () => mocks.navigate,
}));
vi.mock("../../evaluate/authoring/use-preview-result-origin", () => ({
  useVerifiedPreviewResultOrigin: mocks.origin,
}));
vi.mock("../../shared/actionable-insights/use-insights-envelope", () => ({
  useInsightsEnvelope: mocks.insights,
}));

const creditsState = vi.hoisted(() => ({
  reason: null as string | null,
}));
vi.mock("@/hooks/useCreditBalance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useCreditBalance")>()),
  useOutOfCreditsReason: () => creditsState.reason,
}));

const cloudState = vi.hoisted(() => ({
  ephemeralAvailable: true as boolean | undefined,
  environments: [] as Array<{
    environmentId: string;
    computerEnvironmentId?: string;
    hostId?: string;
  }>,
}));
// Signed out by default; a test that reads environment resolutions signs in.
const session = vi.hoisted(() => ({
  signedIn: false,
  hostModelId: undefined as string | undefined,
}));
vi.mock("@/hooks/useClients", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useClients")>()),
  useHostList: () => ({
    hosts: [
      {
        hostId: "client-a1b2c3",
        name: "Claude",
        config: {},
        ...(session.hostModelId ? { modelId: session.hostModelId } : {}),
      },
    ],
    isLoading: false,
  }),
}));
vi.mock("@/contexts/db-user-ready-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/contexts/db-user-ready-context")
  >()),
  useDbUserReady: () => session.signedIn,
}));
vi.mock("@/hooks/useProjectComputer", () => ({
  useEphemeralCloudAvailable: () => cloudState.ephemeralAvailable,
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => cloudState.environments,
}));

vi.mock("../test-template-editor", () => ({
  TestTemplateEditor: ({ readOnly, openCompareIterationId, onRunCase, launchReview, onEditJudge }: any) => (
    <div data-testid="case-workspace" data-readonly={String(readOnly)} data-iteration={openCompareIterationId} data-run-block={launchReview?.disabledReason} data-run-clients={JSON.stringify(Array.from(launchReview?.hostNamesById ?? []))} data-run-environments={JSON.stringify(launchReview?.environments)}>
      {onEditJudge && <button onClick={onEditJudge}>Open suite settings</button>}
      <button onClick={() => onRunCase("case-1", {
        suiteOverride: { _id: "suite-1", environmentIds: ["one-run"] },
        iterationOverride: 3, ephemeralEnvironment: true, throwOnFailure: true,
      })}>Launch case overrides</button>
    </div>
  ),
}));

// Off for the whole file, so every other case opens in today's editor.
const stepsEditor = vi.hoisted(() => ({
  enabled: false as boolean | undefined,
}));
vi.mock("@/hooks/use-test-case-steps-editor-enabled", () => ({
  useTestCaseStepsEditorEnabled: () => stepsEditor.enabled,
}));
vi.mock(
  "../../evaluate/case-steps/case-steps-page",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../evaluate/case-steps/case-steps-page")
    >()),
    CaseStepsPage: ({
      testCaseId,
      readOnly,
      onRunCase,
      onDeleteTestCasesBatch,
      navigation,
    }: Partial<CaseStepsPageProps>) => (
      <div
        data-testid="case-steps-page"
        data-case={testCaseId}
        data-readonly={String(readOnly)}
        data-run={String(Boolean(onRunCase))}
      >
        <button onClick={() => void onDeleteTestCasesBatch?.([testCaseId!])}>
          Delete case
        </button>
        <button
          onClick={() =>
            navigation?.toTestEdit("suite-1", testCaseId!, { checks: true })
          }
        >
          Open evaluators
        </button>
      </div>
    ),
  }),
);

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: async () => null }),
  useAction: () => mocks.diff,
  useMutation: (name: any) => (mocks.useMutation as any)(name),
  useQuery: (name: any, args: any) => (mocks.useQuery as any)(name, args),
  useConvexAuth: () => ({ isAuthenticated: session.signedIn, isLoading: false }),
  // Per-run row loads (Evaluate only); legacy suite views request none.
  useQueries: (queries: any) => queries.selectedRun ? { selectedRun: mocks.savedRuns.get(queries.selectedRun.args.runId) ?? {
    _id: queries.selectedRun.args.runId, suiteId: "suite-1", createdBy: "u", runNumber: 1,
    configRevision: "r", configSnapshot: { tests: [], environment: { servers: [] } },
    status: "completed", result: "failed", createdAt: 2, completedAt: 3, source: "ui",
  } } : (mocks.useQueries as any)(queries),
}));

// S3 — the settings sheet reads per-suite capabilities. `unavailable` is the
// pre-capabilities behaviour, which is what every assertion in this file was
// written against; a real read here would also need `useConvex` on the mock
// above, which this file deliberately does not provide.
// Overridable per test: the CI-owned lock reads BOTH the suite row and this,
// and the case they disagree is the one worth pinning.
const capabilitiesResult = vi.hoisted(() => ({
  current: { state: "unavailable", capabilities: null } as {
    state: string;
    capabilities: unknown;
  },
}));

vi.mock("@/hooks/use-suite-capabilities", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/hooks/use-suite-capabilities")
  >();
  return {
    ...actual,
    // RESPECTS ITS ARGUMENT, or it cannot prove anything about gating: a mock
    // that answers `ready` for every call passes on a surface where the real
    // hook is handed `null` and answers `unavailable`.
    useSuiteCapabilities: (suiteId: string | null) =>
      suiteId
        ? capabilitiesResult.current
        : { state: "unavailable", capabilities: null },
  };
});

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: null, isLoading: false, signIn: vi.fn() }),
}));

// `SuiteDetailOverview` (Evaluate (New)) reads this; the shipped tab's
// dashboard does not, so it is only exercised by the opt-in block below.
vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => false,
}));

vi.mock("../use-suite-data", () => ({
  useSuiteData: () => ({
    runTrendData: [],
    modelStats: [],
  }),
  useSuiteDataFromMetrics: () => ({
    runTrendData: [],
    modelStats: [],
  }),
  useRunDetailData: () => ({
    caseGroupsForSelectedRun: [],
  }),
}));

vi.mock("../suite-header", () => ({
  SuiteHeader: (props: any) => {
    mocks.suiteHeader(props);
    return (
      <div data-testid="suite-header">{props.overviewModeSelector}</div>
    );
  },
}));

vi.mock("../eval-export-modal", () => ({
  EvalExportModal: () => null,
}));

vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => ({ servers: {} }),
}));

vi.mock("../run-overview", () => ({
  RunOverview: (props: unknown) => {
    mocks.runOverview(props);
    return <div data-testid="run-overview" />;
  },
}));

vi.mock("../suite-hero-stats", () => ({
  SuiteHeroStats: () => <div data-testid="suite-hero-stats" />,
}));

vi.mock("../suite-dashboard", () => ({
  SuiteDashboard: (props: {
    onTestCaseClick: (testCaseId: string) => void;
    onOpenLastRun?: (testCaseId: string, iterationId: string) => void;
    selectedRunId?: string | null;
  }) => {
    mocks.suiteDashboard(props);
    const { onTestCaseClick, onOpenLastRun, selectedRunId } = props;
    return (
    <div data-testid="suite-dashboard">
      All runs latest + trends per client
      {selectedRunId ? null : (
        <>
          <button
            type="button"
            data-testid="test-cases-overview"
            onClick={() => onTestCaseClick("case-1")}
          >
            Click on a case to view its run history and performance.
          </button>
          <button
            type="button"
            data-testid="test-cases-open-last-run"
            onClick={() => onOpenLastRun?.("case-1", "iter-1")}
          >
            Open last run
          </button>
        </>
      )}
    </div>
    );
  },
}));

vi.mock("../../evaluate/evaluate-run-content", () => ({
  EvaluateRunContent: (props: Record<string, unknown>) => {
    mocks.evaluateRunContent(props);
    return <div data-testid="evaluate-run-content" />;
  },
}));

vi.mock("../run-detail-view", () => ({
  RunDetailView: (props: unknown) => { mocks.runDetailView(props); return <div data-testid="run-detail-view" />; },
}));

vi.mock("../test-cases-overview", () => ({
  TestCasesOverview: (props: {
    onTestCaseClick: (testCaseId: string) => void;
    onOpenLastRun?: (testCaseId: string, iterationId: string) => void;
  }) => {
    mocks.testCasesOverview(props);
    const { onTestCaseClick, onOpenLastRun } = props;
    return (
    <div>
      <button
        type="button"
        data-testid="test-cases-overview"
        onClick={() => onTestCaseClick("case-1")}
      >
        Click on a case to view its run history and performance.
      </button>
      <button
        type="button"
        data-testid="test-cases-open-last-run"
        onClick={() => onOpenLastRun?.("case-1", "iter-1")}
      >
        Open last run
      </button>
    </div>
    );
  },
}));

const noopNav = {
  toSuiteOverview: vi.fn(),
  toRunDetail: vi.fn(),
  toTestDetail: vi.fn(),
  toTestEdit: vi.fn(),
  toSuiteEdit: vi.fn(),
};

const baseSuite: EvalSuite = {
  _id: "suite-1",
  createdBy: "u",
  name: "Test Suite",
  description: "",
  configRevision: "r",
  environment: { servers: [] },
  createdAt: 1,
  updatedAt: 1,
  source: "ui",
};

describe("SuiteIterationsView caseListInSidebar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useMutation.mockReturnValue(vi.fn());
    mocks.useQuery.mockImplementation((_name: string, args: unknown) => {
      if (args === "skip") {
        return undefined;
      }
      return undefined;
    });
  });

  it("does not mount TestCasesOverview when case index is in the parent sidebar", () => {
    render(
      withDataRouter(
      <SuiteIterationsView
        suite={baseSuite}
        cases={[]}
        iterations={[]}
        allIterations={[]}
        runs={[]}
        runsLoading={false}
        aggregate={null}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        onDelete={vi.fn()}
        onDeleteRun={vi.fn()}
        onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
        connectedServerNames={new Set()}
        canDeleteSuite={false}
        rerunningSuiteId={null}
        cancellingRunId={null}
        deletingSuiteId={null}
        deletingRunId={null}
        availableModels={[]}
        route={{
          type: "suite-overview",
          suiteId: "suite-1",
          view: "test-cases",
        }}
        navigation={noopNav}
        caseListInSidebar
      />,)
    );

    expect(screen.queryByTestId("test-cases-overview")).toBeNull();
    expect(
      screen.getByText(/Select a case from the list on the left/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId("suite-hero-stats")).toBeInTheDocument();
  });

  it("replaces run-oriented overview chrome when run actions are hidden", () => {
    render(
      withDataRouter(
      <SuiteIterationsView
        suite={baseSuite}
        cases={[]}
        iterations={[]}
        allIterations={[]}
        runs={[]}
        runsLoading={false}
        aggregate={null}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        onDelete={vi.fn()}
        onDeleteRun={vi.fn()}
        onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
        connectedServerNames={new Set()}
        canDeleteSuite={false}
        rerunningSuiteId={null}
        cancellingRunId={null}
        deletingSuiteId={null}
        deletingRunId={null}
        availableModels={[]}
        route={{
          type: "suite-overview",
          suiteId: "suite-1",
          view: "test-cases",
        }}
        navigation={noopNav}
        caseListInSidebar
        hideRunActions
      />,)
    );

    expect(screen.queryByTestId("suite-hero-stats")).toBeNull();
    expect(screen.getByText(/run it individually/i)).toBeInTheDocument();
  });

  it("still mounts TestCasesOverview without caseListInSidebar", () => {
    render(
      withDataRouter(
      <SuiteIterationsView
        suite={baseSuite}
        cases={[]}
        iterations={[]}
        allIterations={[]}
        runs={[]}
        runsLoading={false}
        aggregate={null}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        onDelete={vi.fn()}
        onDeleteRun={vi.fn()}
        onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
        connectedServerNames={new Set()}
        canDeleteSuite={false}
        rerunningSuiteId={null}
        cancellingRunId={null}
        deletingSuiteId={null}
        deletingRunId={null}
        availableModels={[]}
        route={{
          type: "suite-overview",
          suiteId: "suite-1",
          view: "test-cases",
        }}
        navigation={noopNav}
      />,)
    );

    expect(screen.getByTestId("test-cases-overview")).toBeInTheDocument();
  });

  it("opens test edit with compare deep link from the cases list when run actions are hidden", async () => {
    const user = userEvent.setup();
    const navigation = {
      ...noopNav,
      toTestEdit: vi.fn(),
    };

    render(
      withDataRouter(
      <SuiteIterationsView
        suite={baseSuite}
        cases={[
          {
            _id: "case-1",
            testSuiteId: "suite-1",
            createdBy: "u",
            title: "Case 1",
            query: "Prompt",
            models: [],
            runs: 1,
            expectedToolCalls: [],
          },
        ]}
        iterations={[]}
        allIterations={[]}
        runs={[]}
        runsLoading={false}
        aggregate={null}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        onDelete={vi.fn()}
        onDeleteRun={vi.fn()}
        onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
        connectedServerNames={new Set()}
        canDeleteSuite={false}
        rerunningSuiteId={null}
        cancellingRunId={null}
        deletingSuiteId={null}
        deletingRunId={null}
        availableModels={[]}
        route={{
          type: "suite-overview",
          suiteId: "suite-1",
          view: "test-cases",
        }}
        navigation={navigation}
        hideRunActions
      />,)
    );

    await user.click(screen.getByTestId("test-cases-overview"));

    expect(navigation.toTestEdit).toHaveBeenCalledWith("suite-1", "case-1");
  });

  it("preserves the clicked iteration when opening compare from the cases list", async () => {
    const user = userEvent.setup();
    const navigation = {
      ...noopNav,
      toTestEdit: vi.fn(),
    };

    render(
      withDataRouter(
      <SuiteIterationsView
        suite={baseSuite}
        cases={[
          {
            _id: "case-1",
            testSuiteId: "suite-1",
            createdBy: "u",
            title: "Case 1",
            query: "Prompt",
            models: [],
            runs: 1,
            expectedToolCalls: [],
          },
        ]}
        iterations={[]}
        allIterations={[]}
        runs={[]}
        runsLoading={false}
        aggregate={null}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        onDelete={vi.fn()}
        onDeleteRun={vi.fn()}
        onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
        connectedServerNames={new Set()}
        canDeleteSuite={false}
        rerunningSuiteId={null}
        cancellingRunId={null}
        deletingSuiteId={null}
        deletingRunId={null}
        availableModels={[]}
        route={{
          type: "suite-overview",
          suiteId: "suite-1",
          view: "test-cases",
        }}
        navigation={navigation}
        hideRunActions
      />,)
    );

    await user.click(screen.getByTestId("test-cases-open-last-run"));

    expect(navigation.toTestEdit).toHaveBeenCalledWith("suite-1", "case-1", {
      openCompare: true,
      iteration: "iter-1",
    });
  });

  it("passes canDeleteSuite through to RunOverview in read-only overview (runs view)", () => {
    render(
      withDataRouter(
      <SuiteIterationsView
        suite={baseSuite}
        cases={[]}
        iterations={[]}
        allIterations={[]}
        runs={[]}
        runsLoading={false}
        aggregate={null}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        onDelete={vi.fn()}
        onDeleteRun={vi.fn()}
        onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
        connectedServerNames={new Set()}
        canDeleteSuite
        rerunningSuiteId={null}
        cancellingRunId={null}
        deletingSuiteId={null}
        deletingRunId={null}
        availableModels={[]}
        route={{
          type: "suite-overview",
          suiteId: "suite-1",
          view: "runs",
        }}
        navigation={noopNav}
        readOnlyConfig
      />,)
    );

    expect(mocks.runOverview).toHaveBeenCalledWith(
      expect.objectContaining({
        canDeleteSuite: true,
      }),
    );
  });
  /*
   * DELETE SURVIVES BOTH LOCKS, and that is the whole point of this pair.
   *
   * The test above passes `readOnlyConfig`; this one passes `configLocked`.
   * Neither is about deleting. `readOnlyConfig` means "this surface does not
   * offer suite controls"; `configLocked` means "this suite's configuration
   * lives in a repository". Deleting edits no configuration — it removes the
   * row — so the ROLE prop is the whole answer, and `suite.delete` is no
   * longer in the backend's CI-locked set either.
   *
   * Wiring delete back to `editingDisabled` or `configLocked` would restore
   * the dead end from issue #5381: a suite the SDK re-mints on every
   * `suiteName` change, with duplicate as the only "way out" and the original
   * left behind. Both tests are here so that regression fails loudly.
   */
  it("keeps suite delete on RunOverview when CI owns the suite", () => {
    render(
      withDataRouter(
      <SuiteIterationsView
        suite={baseSuite}
        cases={[]}
        iterations={[]}
        allIterations={[]}
        runs={[]}
        runsLoading={false}
        aggregate={null}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        onDelete={vi.fn()}
        onDeleteRun={vi.fn()}
        onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
        connectedServerNames={new Set()}
        canDeleteSuite
        rerunningSuiteId={null}
        cancellingRunId={null}
        deletingSuiteId={null}
        deletingRunId={null}
        availableModels={[]}
        route={{
          type: "suite-overview",
          suiteId: "suite-1",
          view: "runs",
        }}
        navigation={noopNav}
        configLocked
      />,)
    );

    expect(mocks.runOverview).toHaveBeenCalledWith(
      expect.objectContaining({
        canDeleteSuite: true,
      })
    );
  })
  /*
   * THE ROW LOCKS THE SUITE WITHOUT ANY CALLER'S HELP.
   *
   * `CiEvalsTab` never passed `configLocked` — no prop, no import — so on the
   * CI Runs tab, the surface most likely to be SHOWING a CI-owned suite, the
   * row half of the lock was simply absent. The suite stayed fully editable
   * until `useSuiteCapabilities` resolved, and `capabilitiesResult` is
   * `unavailable` here, which is also what a backend predating the ownership
   * query answers forever.
   *
   * So: an SDK-ingested suite, NO `configLocked` prop, no capability answer.
   * It must still be locked, from the row alone.
   */
  it("locks from the suite row when no caller passes configLocked", () => {
    render(
      withDataRouter(
      <SuiteIterationsView
        suite={{ ...baseSuite, source: "sdk" }}
        cases={[]}
        iterations={[]}
        allIterations={[]}
        runs={[]}
        runsLoading={false}
        aggregate={null}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        onDelete={vi.fn()}
        onDeleteRun={vi.fn()}
        onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
        onCreateTestCase={vi.fn()}
        onGenerateTestCases={vi.fn()}
        connectedServerNames={new Set()}
        canDeleteSuite
        rerunningSuiteId={null}
        cancellingRunId={null}
        deletingSuiteId={null}
        deletingRunId={null}
        availableModels={[]}
        route={{
          type: "suite-overview",
          suiteId: "suite-1",
          view: "runs",
        }}
        navigation={noopNav}
      />,)
    );

    // `RunOverview` takes no `configLocked` — every control it renders runs,
    // stops a run, or deletes the suite, and none of those edits the suite —
    // so delete is untouched here and the lock shows up on the header as the
    // withheld case authoring.
    expect(mocks.runOverview).toHaveBeenCalledWith(
      expect.objectContaining({
        canDeleteSuite: true,
      })
    );

    const header = mocks.suiteHeader.mock.calls.at(-1)?.[0];
    expect(header.configLocked).toBe(true);
    expect(header.onCreateTestCase).toBeUndefined();
    expect(header.onGenerateTestCases).toBeUndefined();
    // Running is untouched: the lock is on edits, not on the suite.
    expect(header.onRerun).toBeTypeOf("function");
  });
});

describe("SuiteIterationsView cloud-sandbox gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cloudState.ephemeralAvailable = true;
    cloudState.environments = [];
    mocks.useMutation.mockReturnValue(vi.fn());
    mocks.useQuery.mockReturnValue(undefined);
  });

  function renderView(suite: EvalSuite, projectId?: string) {
    render(
      withDataRouter(
      <SuiteIterationsView
        suite={suite}
        {...(projectId ? { projectId } : {})}
        cases={[]}
        iterations={[]}
        allIterations={[]}
        runs={[]}
        runsLoading={false}
        aggregate={null}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        onDelete={vi.fn()}
        onDeleteRun={vi.fn()}
        onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
        connectedServerNames={new Set()}
        canDeleteSuite={false}
        rerunningSuiteId={null}
        cancellingRunId={null}
        deletingSuiteId={null}
        deletingRunId={null}
        availableModels={[]}
        route={{
          type: "suite-overview",
          suiteId: "suite-1",
          view: "test-cases",
        }}
        navigation={noopNav}
      />,)
    );
  }

  it("folds the preflight into the reason handed to EVERY run control", () => {
    // The parent derives the gate exactly once; the header (and the per-case
    // dashboards, which read the same shadowed variable) receive it as the
    // ordinary disabled-reason prop.
    cloudState.ephemeralAvailable = false;
    renderView({
      ...baseSuite,
      environment: { servers: [], computerEnvironmentId: "img-1" },
    });
    expect(mocks.suiteHeader).toHaveBeenCalledWith(
      expect.objectContaining({
        evalRunsDisabledReason: expect.stringMatching(
          /can't run MCPJam cloud sandboxes/,
        ),
      }),
    );
  });

  it("catches a pin carried by an ATTACHED environment", () => {
    cloudState.ephemeralAvailable = false;
    cloudState.environments = [
      { environmentId: "env-9", computerEnvironmentId: "img-9" },
    ];
    renderView({ ...baseSuite, environmentIds: ["env-9"] }, "proj-1");
    expect(mocks.suiteHeader).toHaveBeenCalledWith(
      expect.objectContaining({
        evalRunsDisabledReason: expect.stringMatching(
          /can't run MCPJam cloud sandboxes/,
        ),
      }),
    );
  });

  it("keeps the suite's own scripts out of the reason a replay is given", () => {
    // New runs need the suite's scripts; a replay runs the run's frozen config.
    cloudState.ephemeralAvailable = false;
    renderView({ ...baseSuite, scripts: { runSetup: "seed" } });
    expect(mocks.suiteHeader).toHaveBeenCalledWith(
      expect.objectContaining({
        evalRunsDisabledReason: expect.stringMatching(
          /can't run MCPJam cloud sandboxes/,
        ),
        evalReplayDisabledReason: null,
      }),
    );
  });

  it("gives a replay the pinned-image block too", () => {
    cloudState.ephemeralAvailable = false;
    renderView({
      ...baseSuite,
      environment: { servers: [], computerEnvironmentId: "img-1" },
    });
    expect(mocks.suiteHeader).toHaveBeenCalledWith(
      expect.objectContaining({
        evalReplayDisabledReason: expect.stringMatching(
          /can't run MCPJam cloud sandboxes/,
        ),
      }),
    );
  });

  it("passes no reason when the pinned suite CAN reach cloud sandboxes", () => {
    renderView({
      ...baseSuite,
      environment: { servers: [], computerEnvironmentId: "img-1" },
    });
    expect(mocks.suiteHeader).toHaveBeenCalledWith(
      expect.objectContaining({ evalRunsDisabledReason: null }),
    );
  });
});

describe("SuiteIterationsView out-of-credits gate", () => {
  const REASON = "Out of MCPJam credits · resets in 3h";
  const LOCKED = "anthropic/claude-haiku-4.5";
  const BYOK = "custom:acme:acme-large";
  const lockedCase = {
    _id: "case-locked",
    title: "Locked",
    models: [{ model: LOCKED, provider: "anthropic" }],
  } as any;
  const byokCase = {
    _id: "case-byok",
    title: "Own key",
    models: [{ model: BYOK, provider: "custom" }],
  } as any;
  const availableModels = [
    {
      id: LOCKED,
      name: "Haiku",
      provider: "anthropic",
      disabled: true,
      disabledReason: OUT_OF_CREDITS_MODEL_REASON,
      disabledReasonCode: "out_of_credits",
    },
    { id: BYOK, name: "Acme", provider: "custom" },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    cloudState.ephemeralAvailable = true;
    cloudState.environments = [];
    creditsState.reason = REASON;
    mocks.useMutation.mockReturnValue(vi.fn());
    mocks.useQuery.mockReturnValue(undefined);
  });

  function renderView(
    cases: unknown[],
    overrides: Partial<ComponentProps<typeof SuiteIterationsView>> = {},
  ) {
    render(
      withDataRouter(
        <SuiteIterationsView
          suite={baseSuite}
          cases={cases as any}
          iterations={[]}
          allIterations={[]}
          runs={[]}
          runsLoading={false}
          aggregate={null}
          onRerun={vi.fn()}
          onCancelRun={vi.fn()}
          onDelete={vi.fn()}
          onDeleteRun={vi.fn()}
          onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
          connectedServerNames={new Set()}
          canDeleteSuite={false}
          rerunningSuiteId={null}
          cancellingRunId={null}
          deletingSuiteId={null}
          deletingRunId={null}
          availableModels={availableModels}
          route={{
            type: "suite-overview",
            suiteId: "suite-1",
            view: "test-cases",
          }}
          navigation={noopNav}
          {...overrides}
        />,
      ),
    );
  }

  const caseReason = () => {
    const props = [
      ...mocks.suiteDashboard.mock.calls,
      ...mocks.testCasesOverview.mock.calls,
    ].at(-1)?.[0] as {
      runTestCaseOutOfCreditsReason?: (testCase: unknown) => string | null;
      runTestCaseDisabledReason?: string | null;
    };
    return props;
  };

  it("turns Run all off, with the reset text, when every case's model is locked", () => {
    renderView([lockedCase]);

    expect(mocks.suiteHeader).toHaveBeenLastCalledWith(
      expect.objectContaining({ evalRunsDisabledReason: REASON }),
    );
    expect(caseReason().runTestCaseOutOfCreditsReason?.(lockedCase)).toBe(
      REASON,
    );
  });

  it("gates each case's Run on its own models, and keeps Run all for a suite that can still run", () => {
    renderView([lockedCase, byokCase]);

    expect(mocks.suiteHeader).toHaveBeenLastCalledWith(
      expect.objectContaining({ evalRunsDisabledReason: null }),
    );
    const props = caseReason();
    // The suite-wide reason never reaches a case row.
    expect(props.runTestCaseDisabledReason ?? null).toBeNull();
    expect(props.runTestCaseOutOfCreditsReason?.(lockedCase)).toBe(REASON);
    expect(props.runTestCaseOutOfCreditsReason?.(byokCase)).toBeNull();
  });

  describe("an environment inheriting its client's organization-key model", () => {
    const CANONICAL = "openai/gpt-5";
    const inheritingCase = { _id: "case-env", title: "Inherits", models: [] };

    afterEach(() => {
      session.signedIn = false;
      session.hostModelId = undefined;
      mocks.useQueries.mockImplementation(() => ({}));
    });

    it("keeps Run all and each case's Run on", () => {
      session.signedIn = true;
      session.hostModelId = CANONICAL;
      cloudState.environments = [
        { environmentId: "env-1", hostId: "client-a1b2c3" },
      ];
      // The launch resolution names the client's saved org connection.
      mocks.useQueries.mockImplementation((queries) =>
        queries["env-1"]
          ? {
              "env-1": {
                servers: [],
                hostId: "client-a1b2c3",
                modelSource: "host",
                effectiveModelId: CANONICAL,
                effectiveModelSelection: {
                  modelId: CANONICAL,
                  source: "org",
                  connectionRef: { kind: "orgProvider", id: "org-openai" },
                  nativeModelId: "gpt-5",
                },
              },
            }
          : {},
      );

      renderView([inheritingCase], {
        suite: { ...baseSuite, environmentIds: ["env-1"] },
        projectId: "proj-1",
        availableModels: [
          {
            id: CANONICAL,
            name: "GPT-5",
            provider: "openai",
            hosted: true,
            disabled: true,
            disabledReason: OUT_OF_CREDITS_MODEL_REASON,
            disabledReasonCode: "out_of_credits",
          },
          {
            id: "gpt-5",
            name: "GPT-5 (organization)",
            provider: "openai",
            hosted: false,
            orgProvider: { providerKey: "openai", id: "org-openai" },
          },
        ],
      });

      expect(mocks.suiteHeader).toHaveBeenLastCalledWith(
        expect.objectContaining({ evalRunsDisabledReason: null }),
      );
      expect(
        caseReason().runTestCaseOutOfCreditsReason?.(inheritingCase),
      ).toBeNull();
    });

    it("keeps runs on when the browser cannot resolve the client's selection", () => {
      session.signedIn = true;
      session.hostModelId = CANONICAL;
      cloudState.environments = [
        { environmentId: "env-1", hostId: "client-a1b2c3" },
      ];
      // Local servers: the browser resolves as hosted, so the backend refuses
      // and never says which connection the client's model is saved on.
      mocks.useQueries.mockImplementation((queries) =>
        queries["env-1"]
          ? {
              "env-1": Object.assign(new Error("Local servers required"), {
                data: { code: "ENV_LOCAL_SERVERS_REQUIRED" },
              }),
            }
          : {},
      );

      renderView([inheritingCase], {
        suite: { ...baseSuite, environmentIds: ["env-1"] },
        projectId: "proj-1",
        availableModels: [
          {
            id: CANONICAL,
            name: "GPT-5",
            provider: "openai",
            hosted: true,
            disabled: true,
            disabledReason: OUT_OF_CREDITS_MODEL_REASON,
            disabledReasonCode: "out_of_credits",
          },
        ],
      });

      expect(mocks.suiteHeader).toHaveBeenLastCalledWith(
        expect.objectContaining({ evalRunsDisabledReason: null }),
      );
      expect(
        caseReason().runTestCaseOutOfCreditsReason?.(inheritingCase),
      ).toBeNull();
    });
  });
});

/**
 * `suiteDetailOverview` is the one opt-in the shipped Evaluate tab does NOT
 * pass. These assert both halves of that: off is exactly the behaviour every
 * current caller has, on is the Evaluate (New) suite page.
 */
describe("SuiteIterationsView suiteDetailOverview", () => {
  const detailCase = {
    _id: "case-1",
    testSuiteId: "suite-1",
    createdBy: "u",
    title: "Case 1",
    query: "Prompt",
    models: [],
    runs: 1,
    expectedToolCalls: [],
  };

  const renderOverview = (
    props: Partial<Record<string, unknown>> = {},
    navigation = noopNav,
  ) =>
    render(
      withDataRouter(
      <SuiteIterationsView
        suite={{ ...baseSuite, name: "checkout-flow" }}
        cases={[detailCase as any]}
        iterations={[]}
        allIterations={[]}
        runs={[]}
        runsLoading={false}
        aggregate={null}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        onDelete={vi.fn()}
        onDeleteRun={vi.fn()}
        onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
        connectedServerNames={new Set()}
        canDeleteSuite={false}
        rerunningSuiteId={null}
        cancellingRunId={null}
        deletingSuiteId={null}
        deletingRunId={null}
        availableModels={[]}
        route={{
          type: "suite-overview",
          suiteId: "suite-1",
          view: "test-cases",
        }}
        navigation={navigation}
        hideRunActions
        {...(props as any)}
      />,)
    );

  it("keeps the unified dashboard when the flag-gated tab has not opted in", () => {
    renderOverview();

    expect(screen.queryByTestId("suite-detail-overview")).toBeNull();
    expect(screen.getByTestId("suite-header")).toBeInTheDocument();
  });

  it("passes case authoring through on the legacy dashboard for an app-authored suite", () => {
    // The guard against over-locking, and the reason the next test means
    // something: these callbacks reach the header to begin with.
    const onCreateTestCase = vi.fn();
    const onGenerateTestCases = vi.fn();
    renderOverview({ onCreateTestCase, onGenerateTestCases });

    const props = mocks.suiteHeader.mock.calls.at(-1)?.[0];
    expect(props.onCreateTestCase).toBe(onCreateTestCase);
    expect(props.onGenerateTestCases).toBe(onGenerateTestCases);
  });

  it("locks on the BACKEND's answer when the cached row still says otherwise", () => {
    // The row and the capability can disagree: the row is a cached document,
    // the capability is the predicate that will actually refuse the write. When
    // only the capability says CI owns this, everything has to move together —
    // an earlier revision locked the settings column off the combined answer
    // while the case callbacks and the CI-owned notice still read the row, so a
    // suite the backend calls CI's greyed out its settings, offered Add case
    // anyway, and explained nothing.
    capabilitiesResult.current = {
      state: "ready",
      capabilities: {
        suiteId: "suite-1",
        organizationId: "org-1",
        permissions: {},
        features: { computers: { enabled: true, reason: null } },
        verdictPolicyV2: {
          deploymentMode: "enforce",
          suiteMode: null,
          canUpgrade: false,
        },
        ownership: { ciOwned: true },
      },
    };
    try {
      renderOverview({
        configLocked: false,
        onCreateTestCase: vi.fn(),
        onGenerateTestCases: vi.fn(),
      });

      const props = mocks.suiteHeader.mock.calls.at(-1)?.[0];
      expect(props.configLocked).toBe(true);
      expect(props.onCreateTestCase).toBeUndefined();
      expect(props.onGenerateTestCases).toBeUndefined();
    } finally {
      capabilitiesResult.current = {
        state: "unavailable",
        capabilities: null,
      };
    }
  });

  /*
   * A CAPABILITY THAT ARRIVES WITHOUT `verdictPolicyV2` MUST NOT TAKE THE PAGE
   * DOWN.
   *
   * Every capability read in this component is optional except one, which
   * dereferenced `capabilities.verdictPolicyV2.canUpgrade` directly — so a
   * backend answering without that block threw during render.
   *
   * It matters more since this component started asking for capabilities on
   * EVERY suite view rather than only in edit mode: the same response now
   * breaks the page for anyone looking at a suite, not just someone editing
   * one. The hook's own contract is that a partial or failed answer costs
   * nothing.
   */
  it("survives a capabilities answer with no verdictPolicyV2 block", () => {
    capabilitiesResult.current = {
      state: "ready",
      capabilities: {
        suiteId: "suite-1",
        organizationId: "org-1",
        permissions: {},
        features: {},
        ownership: { ciOwned: false },
      },
    };
    try {
      renderOverview();
      expect(mocks.suiteHeader).toHaveBeenCalled();
    } finally {
      capabilitiesResult.current = {
        state: "unavailable",
        capabilities: null,
      };
    }
  });

  it("withholds case authoring on the legacy dashboard when CI owns the suite", () => {
    // The legacy Evals surface never renders `suite-detail-overview`, so a
    // lock that lived only on the opted-in overview missed it entirely — Add
    // case, Generate and batch delete stayed reachable on exactly the suite
    // the platform answers with `CI_OWNED_SUITE_READ_ONLY`.
    //
    // Asserted as WITHHELD CALLBACKS rather than as absent buttons: the
    // callbacks are dropped once, at the top of the view, so every consumer
    // below — header, dashboard, folded dashboard, sidebar case list, run
    // page — is covered by the same act, including the one added next.
    renderOverview({
      configLocked: true,
      onCreateTestCase: vi.fn(),
      onGenerateTestCases: vi.fn(),
      onRecordTestCase: vi.fn(),
      onDeleteTestCasesBatch: vi.fn(),
    });

    const props = mocks.suiteHeader.mock.calls.at(-1)?.[0];
    expect(props.onCreateTestCase).toBeUndefined();
    expect(props.onGenerateTestCases).toBeUndefined();
    expect(props.configLocked).toBe(true);
    // Running is NOT withheld: running a CI-owned suite from the app is the
    // whole point of locking edits rather than the suite.
    expect(props.onRerun).toBeTypeOf("function");
  });

  it("renders the Evaluate (New) suite-detail identity row when opted in", () => {
    renderOverview({ suiteDetailOverview: true });

    expect(screen.getByTestId("suite-detail-overview")).toBeInTheDocument();
    expect(screen.getByTestId("suite-detail-identity")).toHaveTextContent(
      "checkout-flow",
    );
    expect(screen.queryByTestId("suite-header")).toBeNull();
  });

  it("passes resolved client names and ad-hoc environments into case launch review", () => {
    cloudState.environments = [{ environmentId: "env-1", hostId: "client-a1b2c3", modelId: "sonnet" } as any];
    renderOverview({
      evaluateCaseEditor: true,
      suite: { ...baseSuite, environmentIds: ["env-1"], hostAttachments: [] },
      route: { type: "test-edit", suiteId: "suite-1", testId: "case-1" },
    });
    expect(screen.getByTestId("case-workspace")).toHaveAttribute("data-run-clients", '[["client-a1b2c3","Claude"]]');
    expect(screen.getByTestId("case-workspace").getAttribute("data-run-environments")).toContain("env-1");
    cloudState.environments = [];
  });

  it.each(["quota", "sandbox", "pending"])("passes the %s block to the case editor", (block) => {
    const reason = block === "quota" ? "Eval iteration limit reached." :
      block === "sandbox" ? "Cloud sandboxes are unavailable." : "A run is already starting.";
    if (block === "sandbox") cloudState.ephemeralAvailable = false;
    renderOverview({
      evaluateCaseEditor: true,
      ...(block === "quota" ? { evalRunsDisabledReason: reason } : {}),
      ...(block === "sandbox" ? { suite: { ...baseSuite, environment: { servers: [], computerEnvironmentId: "img-1" } } } : {}),
      ...(block === "pending" ? { rerunningSuiteId: "suite-1" } : {}),
      route: { type: "test-edit", suiteId: "suite-1", testId: "case-1" },
    });
    expect(screen.getByTestId("case-workspace").getAttribute("data-run-block")).toMatch(
      block === "sandbox" ? /can't run MCPJam cloud sandboxes/ : reason,
    );
  });

  it("forwards ephemeral case setup to the suite runner with only that case", async () => {
    const user = userEvent.setup();
    const onRerun = vi.fn();
    renderOverview({
      suiteDetailOverview: true, evaluateCaseEditor: true, onRerun,
      route: { type: "test-edit", suiteId: "suite-1", testId: "case-1" },
    });
    await user.click(screen.getByRole("button", { name: "Launch case overrides" }));
    expect(onRerun).toHaveBeenCalledWith({ _id: "suite-1", environmentIds: ["one-run"] }, {
      caseIds: ["case-1"], iterationOverride: 3, ephemeralEnvironment: true, throwOnFailure: true,
    });
    expect(baseSuite.environmentIds).not.toEqual(["one-run"]);
  });

  it("opens test edit from the opted-in suite-detail case list", async () => {
    const user = userEvent.setup();
    const navigation = { ...noopNav, toTestEdit: vi.fn() };

    renderOverview({ suiteDetailOverview: true }, navigation);

    await user.click(screen.getByTestId("suite-test-case-row-case-1"));

    expect(navigation.toTestEdit).toHaveBeenCalledWith("suite-1", "case-1");
  });

  it("keeps the suite header on the edit route so rename and Done stay reachable", () => {
    // `viewMode` falls through to "overview" for suite-edit, so the opt-in has
    // to exclude edit mode explicitly. SuiteHeader is the ONLY mount point for
    // the edit chrome (name editor + Done). The environment composer lives on
    // the settings sheet, not the overview header.
    renderOverview({
      suiteDetailOverview: true,
      route: { type: "suite-edit", suiteId: "suite-1" },
    });

    expect(screen.getByTestId("suite-header")).toBeInTheDocument();
    expect(screen.queryByTestId("suite-detail-overview")).toBeNull();
    expect(mocks.suiteHeader).toHaveBeenCalledWith(
      expect.objectContaining({ isEditMode: true }),
    );
  });

  const detailRun = {
    _id: "run-1",
    suiteId: "suite-1",
    createdBy: "u",
    runNumber: 1,
    configRevision: "r",
    configSnapshot: { tests: [], environment: { servers: [] } },
    status: "completed" as const,
    result: "failed" as const,
    createdAt: 2,
    completedAt: 3,
    source: "ui" as const,
  };

  const otherRun = {
    ...detailRun,
    _id: "run-0",
    createdAt: 1,
    completedAt: 2,
  };

  it.each(["test-edit", "test-detail"] as const)("opens locked SDK %s routes in the new read-only workspace", (type) => {
    renderOverview({
      suite: { ...baseSuite, source: "sdk" },
      suiteDetailOverview: true,
      evaluateCaseEditor: true,
      route: { type, suiteId: "suite-1", testId: "case-1", iteration: "iter-1" },
    });
    expect(screen.getByTestId("case-workspace")).toHaveAttribute("data-readonly", "true");
    expect(screen.getByTestId("case-workspace")).toHaveAttribute("data-iteration", "iter-1");
    expect(screen.queryByTestId("evaluate-run-page")).toBeNull();
  });

  it("opens a locked SDK case from the run sidebar in the workspace", () => {
    const navigation = {...noopNav, toTestEdit: vi.fn()};
    renderOverview({suite: {...baseSuite, source: "sdk"}, evaluateCaseEditor: true, suiteDetailOverview: true,
      runs: [detailRun], route: {type: "run-detail", suiteId: "suite-1", runId: "run-1"}}, navigation);
    mocks.runDetailView.mock.calls.at(-1)![0].onSelectTestCase({testCaseId: "case-1"});
    expect(navigation.toTestEdit).toHaveBeenCalledWith("suite-1", "case-1");
  });

  it("lets locked SDK run titles open their definition without enabling evaluator edits", () => {
    const navigation = { ...noopNav, toTestEdit: vi.fn() };
    renderOverview({
      suite: { ...baseSuite, source: "sdk" },
      configLocked: true,
      projectId: "project-1",
      suiteDetailOverview: true,
      runs: [{ ...detailRun, source: "sdk" }],
      route: { type: "run-detail", suiteId: "suite-1", runId: "run-1" },
    }, navigation);
    const props = mocks.evaluateRunContent.mock.calls.at(-1)?.[0];
    expect(props.onEditCase).toEqual(expect.any(Function));
    expect(props.onEditEvaluator).toBeUndefined();
    props.onEditCase("case-1");
    expect(navigation.toTestEdit).toHaveBeenCalledWith("suite-1", "case-1");
  });

  describe("Compare with paginated history", () => {
    const mock = { tests: [], environment: { servers: ["same-mock"] } };
    const page = {
      suiteDetailOverview: true,
      runHistoryStatus: "CanLoadMore",
      runs: [otherRun, { ...detailRun, configSnapshot: mock, runNumber: 4 }],
    };
    const route = { type: "run-detail", suiteId: "suite-1" };

    beforeEach(() => {
      mocks.diff.mockClear();
      for (const run of page.runs) mocks.savedRuns.set(run._id, run);
      for (const round of [0, 1]) {
        mocks.savedRuns.set(`round-${round}`, {
          ...detailRun,
          _id: `round-${round}`,
          configSnapshot: mock,
          runNumber: round + 2,
          experimentOrigin: { kind: round ? "change" : "baseline" },
        });
      }
    });
    afterEach(() => {
      mocks.savedRuns.clear();
      mocks.origin.mockReset();
      mocks.navigate.mockReset();
      mocks.insights.mockReset();
    });

    it.each([
      ["unverified", null, "suite-1"],
      ["different suite", previewResultOrigin("previewTab=experiments&climb=c1", "suite-1"), "suite-2"],
    ] as const)("uses ordinary Compare navigation for %s", (_, origin, suiteId) => {
      const navigation = { ...noopNav, toRunDetail: vi.fn() };
      const { result } = renderHook(() => useResultNavigation("suite-1", origin, navigation));
      result.current(suiteId, "run-1", undefined, { comparison: true });
      expect(navigation.toRunDetail).toHaveBeenCalledWith(suiteId, "run-1", undefined, { comparison: true });
      expect(mocks.navigate).not.toHaveBeenCalled();
    });

    it.each(["previewTab=benchmarks&benchmark=suite-1", "previewTab=experiments&climb=c1"])(
      "keeps %s through Compare runs, open run and Back",
      async (search) => {
        mocks.origin.mockReturnValue({ search, label: "Back to Preview" });
        mocks.insights.mockReturnValue({ status: "completed", findings: [] });
        const run = { ...route, runId: "run-1" };
        const path = "/evaluate/suite/suite-1/runs/run-1";
        const result = renderOverview({ ...page, route: run });
        await waitFor(() => expect(screen.getByText("Findings (0)")).toBeVisible());
        await userEvent.click(screen.getByTestId("evaluate-run-compare-open"));
        expect(mocks.navigate).toHaveBeenCalledWith(`${path}/compare?${search}`);
        result.unmount();
        const comparison = renderOverview({ ...page, route: { ...run, comparison: true } });
        expect(screen.queryByText("Findings (0)")).toBeNull();
        const table = within(screen.getByTestId("run-comparison-page"));
        const sibling = table.getAllByRole("row").find(
          (row) => row.closest("tbody") && !row.hasAttribute("aria-current"),
        );
        if (!sibling) throw new Error("Expected another run in Compare");
        await userEvent.click(within(sibling).getByRole("button"));
        expect(mocks.navigate).toHaveBeenLastCalledWith(`/evaluate/suite/suite-1/runs/run-0?${search}`);
        await userEvent.click(screen.getByRole("button", { name: "Back to run" }));
        expect(mocks.navigate).toHaveBeenLastCalledWith(`${path}?${search}`);
        comparison.unmount();
        renderOverview({ ...page, route: run });
        await waitFor(() => expect(screen.getByText("Findings (0)")).toBeVisible());
      },
    );

    it.each(["previewTab=benchmarks&benchmark=suite-1", "previewTab=experiments&climb=c1"])(
      "keeps %s through manual skill Compare and Back",
      async (search) => {
        mocks.origin.mockReturnValue({ search, label: "Back to Preview" });
        mocks.insights.mockReturnValue({ status: "completed", findings: [] });
        const run = { ...route, runId: "run-1" };
        const path = "/evaluate/suite/suite-1/runs/run-1";
        const manual = { ...detailRun, manualSkills: { serverId: "server", excludedUris: [] } };
        mocks.savedRuns.set(run.runId, manual);
        const props = { ...page, runs: [otherRun, manual] };
        const result = renderOverview({ ...props, route: run });
        await userEvent.click(screen.getByTestId("evaluate-run-compare-open"));
        expect(screen.queryByText("Findings (0)")).toBeNull();
        await userEvent.click(screen.getByTestId("evaluate-run-compare-option-run-0"));
        await userEvent.click(screen.getByTestId("evaluate-run-compare-confirm"));
        expect(mocks.navigate).toHaveBeenCalledWith(`${path}?compareTo=run-0&${search}`);
        result.unmount();
        mocks.diff.mockRejectedValueOnce(new Error("Diff unavailable"));
        const diff = renderOverview({ ...props, route: { ...run, compareToRunId: "run-0" } });
        expect(screen.queryByText("Findings (0)")).toBeNull();
        await userEvent.click(await screen.findByRole("button", { name: "Back to run" }));
        expect(mocks.navigate).toHaveBeenLastCalledWith(`${path}?insights=1&${search}`);
        diff.unmount();
        renderOverview({ ...props, route: run });
        await waitFor(() => expect(screen.getByText("Findings (0)")).toBeVisible());
      },
    );

    it("opens a round on the real result with scoped Back and saved findings", async () => {
      mocks.origin.mockImplementation(({ experimentsAvailable }) => experimentsAvailable && ({
        path: "/evaluate/preview?tab=experiments&climb=c1",
        label: "Back to Climb",
        search: "previewTab=experiments&climb=c1",
      }));
      mocks.insights.mockReturnValue({ status: "completed", findings: [] });
      try {
        renderOverview({ route: { ...route, runId: "round-1" } });
        await waitFor(() => expect(screen.getByTestId("evaluate-run-page")).toBeVisible());
        expect(screen.getByRole("button", { name: "Back to Climb" })).toBeVisible();
        expect(screen.getByRole("button", { name: "Findings (0)" })).toBeVisible();
        expect(mocks.insights).toHaveBeenCalledWith({ kind: "eval_run", suiteRunId: "round-1" });
      } finally {
        mocks.origin.mockReset();
        mocks.insights.mockReset();
      }
    });

    it.each(["round-0", "round-1"])("keeps %s readable without Compare navigation", async (runId) => {
      const navigation = { ...noopNav, toRunDetail: vi.fn() };
      renderOverview({ ...page, route: { ...route, runId } }, navigation);
      expect(screen.getByTestId("evaluate-run-page")).toBeInTheDocument();
      const button = screen.getByTestId("evaluate-run-compare-open");
      expect(button).toBeDisabled();
      await userEvent.click(button);
      expect(navigation.toRunDetail).not.toHaveBeenCalled();
    });

    it.each(["round-0", "round-1"])("does not open Compare from a %s URL", (runId) => {
      renderOverview({ ...page, route: { ...route, runId, comparison: true } });
      expect(screen.queryByTestId("run-comparison-page")).toBeNull();
    });

    it.each([["round-0", "run-1"], ["run-1", "round-1"]])("does not request an experiment pair %s vs %s", (runId, compareToRunId) => {
      renderOverview({ ...page, route: { ...route, runId, compareToRunId } });
      expect(mocks.diff).not.toHaveBeenCalled();
    });

    it("opens Compare for an older ordinary run and includes the original and same mock", async () => {
      const navigation = { ...noopNav, toRunDetail: vi.fn() };
      const older = { ...route, runId: "older" };
      const { unmount } = renderOverview({ ...page, route: older }, navigation);
      await userEvent.click(screen.getByTestId("evaluate-run-compare-open"));
      expect(navigation.toRunDetail).toHaveBeenCalledWith("suite-1", "older", undefined, { comparison: true });
      unmount();
      renderOverview({ ...page, route: { ...older, comparison: true } });
      expect(screen.getByTestId("run-comparison-page").querySelectorAll("tbody tr")).toHaveLength(3);
    });

    it("still requests a pair with an older ordinary run outside the page", () => {
      renderOverview({ ...page, route: { ...route, runId: "run-1", compareToRunId: "older" } });
      expect(mocks.diff).toHaveBeenCalledWith(expect.objectContaining({ baseRunId: "older", compareRunId: "run-1" }));
    });
  });

  it("opens Evaluate (New) run page instead of the unified split", () => {
    renderOverview({
      suiteDetailOverview: true,
      runs: [detailRun, otherRun],
      route: {
        type: "run-detail",
        suiteId: "suite-1",
        runId: "run-1",
      },
    });

    expect(screen.getByTestId("evaluate-run-page")).toBeInTheDocument();
    expect(screen.getByTestId("run-detail-view")).toBeInTheDocument();
    expect(screen.queryByTestId("suite-dashboard")).toBeNull();
    expect(screen.queryByText(/All runs/i)).toBeNull();
    expect(screen.queryByTestId("suite-header")).toBeNull();
  });

  it.each([
    { state: "ready", canConfigure: true },
    { state: "ready", canConfigure: false },
    { state: "ready", canConfigure: undefined },
    { state: "loading", canConfigure: undefined },
    { state: "unavailable", canConfigure: undefined },
  ])(
    "only links to judge settings with confirmed access ($state, $canConfigure)",
    async ({ state, canConfigure }) => {
      capabilitiesResult.current = {
        state,
        capabilities:
          state === "ready"
            ? { permissions: { "suite.configure": canConfigure } }
            : null,
      };
      const navigation = { ...noopNav, toSuiteEdit: vi.fn() };
      try {
        const { unmount } = renderOverview(
          {
            projectId: "project-1",
            suiteDetailOverview: true,
            runs: [detailRun],
            route: { type: "run-detail", suiteId: "suite-1", runId: "run-1" },
          },
          navigation,
        );
        const { onEditJudge } = mocks.evaluateRunContent.mock.calls.at(-1)![0];
        expect(onEditJudge).toEqual(
          canConfigure ? expect.any(Function) : undefined,
        );
        unmount();

        renderOverview(
          {
            suiteDetailOverview: true,
            evaluateCaseEditor: true,
            route: { type: "test-edit", suiteId: "suite-1", testId: "case-1" },
          },
          navigation,
        );
        if (canConfigure) {
          await userEvent.click(screen.getByRole("button", { name: "Open suite settings" }));
          expect(navigation.toSuiteEdit).toHaveBeenCalledWith(
            "suite-1",
            undefined,
            "evaluators",
          );
        } else {
          expect(
            screen.queryByRole("button", { name: "Open suite settings" }),
          ).not.toBeInTheDocument();
        }
      } finally {
        capabilitiesResult.current = { state: "unavailable", capabilities: null };
      }
    },
  );

  it("reads only the open run's rows when history comes from run metrics", () => {
    const row = { _id: "iter-1", suiteRunId: "run-1", testCaseId: "case-1" };
    mocks.useQueries.mockImplementation((queries) =>
      Object.fromEntries(
        Object.keys(queries).map((runId) => [
          runId,
          { run: { _id: runId }, iterations: runId === "run-1" ? [row] : [] },
        ]),
      ),
    );
    renderOverview({
      suiteDetailOverview: true,
      metricsByRun: new Map(),
      iterations: undefined,
      allIterations: undefined,
      projectId: "project-1",
      runs: [detailRun, otherRun],
      route: { type: "run-detail", suiteId: "suite-1", runId: "run-1" },
    });

    const requested = mocks.useQueries.mock.calls.flatMap(([queries]) => Object.keys(queries));
    expect(requested).toContain("run-1");
    expect(mocks.useQuery).not.toHaveBeenCalledWith(
      "testSuites:getAllTestCasesAndIterationsBySuite",
      expect.anything(),
    );
    const props = mocks.evaluateRunContent.mock.calls.at(-1)?.[0];
    expect(props.allIterations).toEqual([row]);
    mocks.useQueries.mockReset();
    mocks.useQueries.mockImplementation(() => ({}));
  });

  it("does not read history for a draft case", () => {
    renderOverview({
      suiteDetailOverview: true,
      evaluateCaseEditor: true,
      metricsByRun: new Map(),
      iterations: undefined,
      allIterations: undefined,
      route: { type: "test-edit", suiteId: "suite-1", testId: "draft:record" },
    });

    expect(mocks.useQuery).not.toHaveBeenCalledWith(
      "testSuites:listTestIterations",
      expect.objectContaining({ testCaseId: "draft:record" }),
    );
    expect(screen.queryByTestId("suite-rows-loading")).toBeNull();
  });

  it("shows a loader, not an empty run, while the run's rows load", () => {
    mocks.useQueries.mockImplementation(() => ({}));
    renderOverview({
      suiteDetailOverview: true,
      metricsByRun: new Map(),
      iterations: undefined,
      allIterations: undefined,
      runs: [detailRun, otherRun],
      route: { type: "run-detail", suiteId: "suite-1", runId: "run-1" },
    });

    expect(screen.getByTestId("suite-rows-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("evaluate-run-page")).toBeNull();
  });

  it("keeps the unified split on run-detail when the opt-in is off", () => {
    renderOverview({
      hideRunActions: true,
      runs: [detailRun, otherRun],
      route: {
        type: "run-detail",
        suiteId: "suite-1",
        runId: "run-1",
      },
    });

    expect(screen.getByTestId("suite-dashboard")).toBeInTheDocument();
    expect(screen.getByText(/All runs/i)).toBeInTheDocument();
    expect(screen.queryByTestId("evaluate-run-page")).toBeNull();
  });
});

describe("SuiteIterationsView behind eval-test-case-steps-editor", () => {
  const savedCase = {
    _id: "case-1",
    testSuiteId: "suite-1",
    createdBy: "u",
    title: "Case 1",
    query: "Prompt",
    models: [],
    runs: 1,
    expectedToolCalls: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    stepsEditor.enabled = false;
  });

  afterEach(() => {
    stepsEditor.enabled = false;
  });

  const renderCase = (
    route: Record<string, unknown>,
    props: Partial<Record<string, unknown>> = {},
    navigation = noopNav,
  ) =>
    render(
      withDataRouter(
        <SuiteIterationsView
          suite={baseSuite}
          cases={[savedCase as any]}
          iterations={[]}
          allIterations={[]}
          runs={[]}
          runsLoading={false}
          aggregate={null}
          onRerun={vi.fn()}
          onCancelRun={vi.fn()}
          onDelete={vi.fn()}
          onDeleteRun={vi.fn()}
          onDirectDeleteRun={vi.fn().mockResolvedValue(undefined)}
          connectedServerNames={new Set()}
          canDeleteSuite={false}
          rerunningSuiteId={null}
          cancellingRunId={null}
          deletingSuiteId={null}
          deletingRunId={null}
          availableModels={[]}
          route={
            {
              type: "test-edit",
              suiteId: "suite-1",
              testId: "case-1",
              ...route,
            } as any
          }
          navigation={navigation}
          evaluateCaseEditor
          onRunCase={vi.fn()}
          {...(props as any)}
        />,
      ),
    );

  it("waits while the flag loads instead of opening today's editor", () => {
    stepsEditor.enabled = undefined;
    renderCase({});
    expect(screen.getByTestId("suite-rows-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("case-workspace")).toBeNull();
    expect(screen.queryByTestId("case-steps-page")).toBeNull();
  });

  it("keeps today's editor with the flag off", () => {
    stepsEditor.enabled = false;
    renderCase({});
    expect(screen.getByTestId("case-workspace")).toBeInTheDocument();
    expect(screen.queryByTestId("case-steps-page")).toBeNull();
  });

  it("opens a saved case in the steps editor with the flag on", () => {
    stepsEditor.enabled = true;
    renderCase({});
    expect(screen.getByTestId("case-steps-page")).toHaveAttribute(
      "data-case",
      "case-1",
    );
    expect(screen.queryByTestId("case-workspace")).toBeNull();
  });

  it.each([
    ["the evaluators page", { checks: true }, {}],
    ["a link into past results", { openCompare: true }, {}],
    ["a link to one iteration", { iteration: "it-1" }, {}],
    ["a Describe draft", { testId: "draft:describe" }, {}],
    ["the legacy Evals tab", {}, { evaluateCaseEditor: false }],
  ])("keeps today's editor for %s with the flag on", (_name, route, props) => {
    stepsEditor.enabled = true;
    renderCase(route, props);
    expect(screen.getByTestId("case-workspace")).toBeInTheDocument();
    expect(screen.queryByTestId("case-steps-page")).toBeNull();
  });

  it("passes the suite's lock, and Run only to a viewer who can run", () => {
    stepsEditor.enabled = true;
    renderCase({}, { readOnlyConfig: true });
    const page = screen.getByTestId("case-steps-page");
    expect(page).toHaveAttribute("data-readonly", "true");
    expect(page).toHaveAttribute("data-run", "true");
  });

  it("keeps a direct guest on today's editor, which has their runner", () => {
    stepsEditor.enabled = true;
    renderCase({}, { isDirectGuest: true });
    expect(screen.getByTestId("case-workspace")).toBeInTheDocument();
    expect(screen.queryByTestId("case-steps-page")).toBeNull();
  });

  it("opens a New case from Add manually in the steps editor with the flag on", () => {
    stepsEditor.enabled = true;
    renderCase({ testId: "draft:prompt" });
    expect(screen.getByTestId("case-steps-page")).toHaveAttribute(
      "data-case",
      "draft:prompt",
    );
    expect(screen.queryByTestId("case-workspace")).toBeNull();
  });

  it("hands the page the suite's delete and navigation", async () => {
    stepsEditor.enabled = true;
    const onDeleteTestCasesBatch = vi.fn().mockResolvedValue(undefined);
    const navigation = { ...noopNav, toTestEdit: vi.fn() };
    renderCase({}, { onDeleteTestCasesBatch }, navigation);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Delete case" }));
    await user.click(screen.getByRole("button", { name: "Open evaluators" }));
    expect(onDeleteTestCasesBatch).toHaveBeenCalledWith(["case-1"]);
    expect(navigation.toTestEdit).toHaveBeenCalledWith("suite-1", "case-1", {
      checks: true,
    });
  });
});
