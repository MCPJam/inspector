import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  withDataRouter,
} from "./settings-sheet-harness";
import { StrictMode, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { saveImportDialogResume } from "@/lib/import-dialog-resume";
import { SuiteIterationsView } from "../suite-iterations-view";
import type { EvalSuite } from "../types";

/** Coming back from a server sign-in started in Import test cases reopens it. */

const mocks = vi.hoisted(() => ({
  useMutation: vi.fn(() => vi.fn()),
  useQuery: vi.fn(),
  availability: vi.fn(),
  reportBoundaryError: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useMutation: (name: any) => (mocks.useMutation as any)(name),
  useQuery: (name: any, args: any) => (mocks.useQuery as any)(name, args),
  useQueries: () => ({}),
  useConvex: () => ({ query: vi.fn(async () => undefined) }),
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: null, isLoading: false, signIn: vi.fn() }),
}));

vi.mock("@/hooks/useGithubChecksSettings", () => ({
  useGithubChecksAvailability: (organizationId: unknown) =>
    mocks.availability(organizationId),
  useGithubChecksSettings: () => ({
    availability: { state: "enabled" },
    repos: [],
  }),
}));

vi.mock("../suite-github-checks-section", () => ({
  SuiteGithubChecksSection: () => <div data-testid="github-checks-section" />,
}));

vi.mock("@/lib/error-reporting", () => ({
  reportBoundaryError: (...args: unknown[]) =>
    mocks.reportBoundaryError(...args),
}));

vi.mock("@/hooks/useProjectComputer", () => ({
  useEphemeralCloudAvailable: () => true,
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => [],
}));

vi.mock("../use-suite-data", () => ({
  useSuiteData: () => ({ runTrendData: [], modelStats: [] }),
  useSuiteDataFromMetrics: () => ({ runTrendData: [], modelStats: [] }),
  useRunDetailData: () => ({ caseGroupsForSelectedRun: [] }),
}));

vi.mock("../suite-header", () => ({
  SuiteHeader: () => <div data-testid="suite-header" />,
}));

vi.mock("@/components/evals/suite-environment-composer-bar", () => ({
  SuiteEnvironmentComposerBar: () => (
    <div data-testid="suite-environment-bar">composer</div>
  ),
}));

vi.mock("../eval-export-modal", () => ({ EvalExportModal: () => null }));

vi.mock("@/components/evaluate/import-dataset-dialog", () => ({
  ImportDatasetDialog: (props: {
    open: boolean;
    returnedFrom?: { fileName?: string } | null;
  }) =>
    props.open ? (
      <div data-testid="import-dialog">{props.returnedFrom?.fileName ?? "fresh"}</div>
    ) : null,
}));

vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => ({ servers: {} }),
}));

// S3 — capabilities `unavailable` is the "behave exactly as before" case, and
// it is what these tests want: the GitHub row's own gate is the availability
// read, not the capabilities query.
vi.mock("@/hooks/use-suite-capabilities", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/hooks/use-suite-capabilities")
  >();
  return {
    ...actual,
    useSuiteCapabilities: () => ({
      state: "unavailable",
      capabilities: null,
    }),
  };
});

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

function suiteView(suite: EvalSuite) {
  return (
    <SuiteIterationsView
      suite={suite}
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
      organizationId="org-1"
      projectId="project-1"
      route={{ type: "suite-overview", suiteId: suite._id }}
      navigation={noopNav}
    />
  );
}

function renderSuite() {
  return render(<StrictMode>{withDataRouter(suiteView(baseSuite))}</StrictMode>);
}

/** Keeps one mounted view and switches its suite, as a route change does. */
function SuiteSwitcher() {
  const [suite, setSuite] = useState(baseSuite);
  return (
    <>
      <button type="button" onClick={() => setSuite({ ...baseSuite, _id: "suite-2" })}>
        switch suite
      </button>
      {suiteView(suite)}
    </>
  );
}

describe("SuiteIterationsView import reopen", () => {
  beforeEach(() => {
    class FakeIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    vi.clearAllMocks();
    mocks.useMutation.mockReturnValue(vi.fn());
    mocks.useQuery.mockImplementation(() => undefined);
    mocks.availability.mockReturnValue({ state: "disabled" });
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("reopens Import test cases with the file to choose again, under StrictMode", () => {
    saveImportDialogResume({
      suiteId: "suite-1",
      serverId: "srv_1",
      fileName: "cases.md",
    });

    renderSuite();

    expect(screen.getByTestId("import-dialog")).toHaveTextContent("cases.md");
  });

  it("drops the record when the view moves to another suite", () => {
    saveImportDialogResume({
      suiteId: "suite-1",
      serverId: "srv_1",
      fileName: "cases.md",
    });
    render(<StrictMode>{withDataRouter(<SuiteSwitcher />)}</StrictMode>);
    expect(screen.getByTestId("import-dialog")).toHaveTextContent("cases.md");

    fireEvent.click(screen.getByRole("button", { name: "switch suite" }));

    expect(screen.queryByTestId("import-dialog")).not.toBeInTheDocument();
  });

  it("stays closed without a record for this suite", () => {
    saveImportDialogResume({ suiteId: "other", serverId: "srv_1" });

    renderSuite();

    expect(screen.queryByTestId("import-dialog")).not.toBeInTheDocument();
  });
});
