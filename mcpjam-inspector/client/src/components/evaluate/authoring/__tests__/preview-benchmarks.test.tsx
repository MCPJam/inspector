import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { MemoryRouter, useSearchParams } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { PreviewBenchmarks } from "../preview-benchmarks";
import { GOAL_COMPLETION_DEFAULTS } from "@/shared/judge-defaults";
import type { EvalSuite } from "@/components/evals/types";
import type { Revision } from "../authoring-api";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  revisionRead: vi.fn(),
  revisions: {},
  create: vi.fn(),
  navigate: vi.fn(),
  runDialog: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args === "skip" ? undefined : mocks.read(getFunctionName(ref)),
  useQueries: (queries: object) => {
    if (Object.keys(queries).length) mocks.revisionRead(queries);
    return mocks.revisions;
  },
  useMutation: () => mocks.create,
  usePaginatedQuery: () => ({ results: [], status: "Exhausted" }),
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => [],
}));
vi.mock("@/lib/feature-flags", () => ({ useFeatureFlagEnabled: () => true }));
vi.mock("@/lib/app-navigation", async (original) => ({
  ...(await original<typeof import("@/lib/app-navigation")>()),
  useAppNavigate: () => mocks.navigate,
}));
vi.mock("../journey-pin-dialog", () => ({
  JourneyPinDialog: (props: object) => {
    mocks.runDialog(props);
    return <button>Run journey</button>;
  },
}));
const projectId = "k5700000000000000000000000a";
const suite: EvalSuite = {
  _id: "benchmark",
  projectId,
  createdBy: "tester",
  name: "Travel",
  description: "Synthetic travel checks",
  configRevision: "1",
  environment: { servers: [] },
  createdAt: 0,
  updatedAt: 0,
};
const revision: Revision = {
  _id: "r1",
  scenarioId: "s1",
  journeyId: "goal1",
  revision: 1,
  persona: {
    personaRefId: "p1",
    personaId: "jules",
    name: "Jules",
    role: "Planner",
    notes: "Synthetic",
  },
  goal: { goal: "Find a hotel" },
  content: {
    caseDefinition: {
      title: "Trip",
      steps: [{ id: "prompt", kind: "prompt", prompt: "Find a hotel" }],
    },
    userPlan: "",
    continueSimulation: false,
  },
};
const props = () => ({
  projectId,
  benchmarkId: null as string | null,
  onSelect: vi.fn(),
  openEditor: vi.fn(),
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.read.mockReturnValue([]);
  mocks.revisions = {};
});
it("creates the first real Benchmark and keeps Journeys reachable when empty", async () => {
  const callbacks = props();
  mocks.create.mockResolvedValue(suite);
  render(
    <MemoryRouter>
      <PreviewBenchmarks {...callbacks} />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole("heading", { name: "Create your first Benchmark" }),
  ).toBeVisible();
  expect(screen.getByRole("link", { name: "Journeys" })).toHaveAttribute(
    "href",
    `/p/${projectId}/evaluate/preview?tab=journeys`,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "New Benchmark" }));
  await user.type(
    screen.getByRole("textbox", { name: "Benchmark name" }),
    "Travel",
  );
  await user.click(screen.getByRole("button", { name: "Create Benchmark" }));
  await waitFor(() =>
    expect(callbacks.onSelect).toHaveBeenCalledWith(suite._id),
  );
  expect(mocks.create).toHaveBeenCalledWith({
    projectId,
    name: "Travel",
    verdictPolicyVersion: 2,
    verdictPolicyDefaults: { repetitions: 1, passThreshold: 1 },
    verdictPolicyRolloutMode: "enforce",
    gradingEngine: { mode: "enforce" },
    judgeConfig: { goalCompletion: GOAL_COMPLETION_DEFAULTS },
    idempotencyKey: expect.any(String),
  });
});
it("retains the creation request after an uncertain failure without opening a different Benchmark", async () => {
  const callbacks = props();
  mocks.create
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce(suite);
  render(
    <MemoryRouter>
      <PreviewBenchmarks {...callbacks} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "New Benchmark" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Benchmark name" }), {
    target: { value: "Travel" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create Benchmark" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(callbacks.onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Create Benchmark" }));
  await waitFor(() =>
    expect(callbacks.onSelect).toHaveBeenCalledWith(suite._id),
  );
  expect(mocks.create.mock.calls[1][0]).toEqual(mocks.create.mock.calls[0][0]);
});
it("groups exact pinned revisions by their saved Goal and Persona and carries the case into launch", () => {
  mocks.read.mockImplementation((name: string) =>
    name.endsWith("getTestSuitesOverview")
      ? [{ suite }]
      : [
          {
            _id: "case1",
            testSuiteId: suite._id,
            title: "Trip",
            evalScenarioRevisionId: "r1",
          },
          { _id: "legacy", testSuiteId: suite._id, title: "Legacy case" },
        ],
  );
  mocks.revisions = { r1: revision };
  const callbacks = props();
  render(
    <MemoryRouter>
      <PreviewBenchmarks {...callbacks} benchmarkId={suite._id} />
    </MemoryRouter>,
  );
  expect(screen.getByText("Jules · Planner")).toBeVisible();
  expect(screen.getByText("Find a hotel")).toBeVisible();
  expect(screen.getByText("Pinned revision 1")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Trip" }));
  expect(callbacks.openEditor).toHaveBeenCalledWith("goal1", "r1", "case1");
  expect(mocks.runDialog).toHaveBeenCalledWith(
    expect.objectContaining({
      revision,
      initialSuiteId: suite._id,
      initialCaseId: "case1",
      intent: "run",
    }),
  );
  expect(screen.getByRole("button", { name: "Legacy case" })).toBeEnabled();
  expect(screen.getByRole("link", { name: "Add a Journey" })).toHaveAttribute(
    "href",
    `/p/${projectId}/evaluate/preview?tab=journeys&benchmark=${suite._id}`,
  );
});
it("opens a Benchmark by keyboard without taking over the latest run link", async () => {
  const user = userEvent.setup();
  mocks.read.mockImplementation((name) =>
    name.endsWith("getTestSuitesOverview")
      ? [
          {
            suite,
            latestRun: { _id: "run1", runNumber: 3, status: "completed" },
          },
        ]
      : [],
  );
  function Page() {
    const [params] = useSearchParams();
    return (
      <PreviewBenchmarks
        {...props()}
        benchmarkId={params.get("benchmark")}
        showExperiments
      />
    );
  }
  render(
    <MemoryRouter>
      <Page />
    </MemoryRouter>,
  );
  expect(screen.getByRole("link", { name: /Run #3/ })).toHaveAttribute(
    "href",
    expect.stringContaining("/runs/run1?"),
  );
  screen.getByRole("link", { name: "Travel" }).focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("link", { name: "Journeys" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("link", { name: "Experiments" })).toHaveAttribute(
    "href",
    `/p/${projectId}/evaluate/preview?benchmark=benchmark&tab=experiments`,
  );
  await user.click(screen.getByRole("link", { name: "Runs" }));
  expect(screen.getByRole("link", { name: "Runs" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.queryByText("Add a Journey")).toBeNull();
});

it.each([
  ["runs", "No runs yet."],
  ["experiments", "No experiments yet"],
])("opens %s without reading Journey pins or revisions", (tab, expected) => {
  mocks.read.mockImplementation(name => {
    if (name === "testSuites:listTestCases") throw new Error("Journey reads denied");
    if (name === "testSuites:getTestSuitesOverview") return [{suite}];
    return [];
  });
  render(
    <MemoryRouter initialEntries={[`/evaluate/preview?benchmark=benchmark&tab=${tab}`]}>
      <PreviewBenchmarks {...props()} benchmarkId={suite._id} showExperiments />
    </MemoryRouter>
  );
  expect(screen.getByText(expected, {exact:false})).toBeVisible();
  expect(mocks.read).not.toHaveBeenCalledWith("testSuites:listTestCases");
  expect(mocks.revisionRead).not.toHaveBeenCalled();
});

it("does not open a Benchmark from another project", () => {
  mocks.read.mockReturnValue([{ suite: { ...suite, projectId: "other" } }]);
  render(
    <MemoryRouter>
      <PreviewBenchmarks {...props()} benchmarkId={suite._id} />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole("heading", { name: "Benchmark unavailable" }),
  ).toBeVisible();
  expect(screen.queryByText(suite.name)).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Back to Benchmarks" }),
  ).toBeEnabled();
});

it("keeps two pinned snapshots with the same Persona and Goal IDs beside their own Run actions", () => {
  const changed: Revision = {
    ...revision,
    _id: "r2",
    revision: 2,
    persona: {
      ...revision.persona,
      name: "Updated Jules",
      role: "Business traveler",
    },
    goal: { goal: "Find an accessible hotel" },
    content: {
      ...revision.content,
      caseDefinition: {
        ...revision.content.caseDefinition,
        title: "Accessible trip",
      },
    },
  };
  mocks.read.mockImplementation((name: string) =>
    name.endsWith("getTestSuitesOverview")
      ? [{ suite }]
      : [
          {
            _id: "case1",
            testSuiteId: suite._id,
            title: "Old trip",
            evalScenarioRevisionId: revision._id,
          },
          {
            _id: "case2",
            testSuiteId: suite._id,
            title: "Accessible trip",
            evalScenarioRevisionId: changed._id,
          },
        ],
  );
  mocks.revisions = { r1: revision, r2: changed };
  render(
    <MemoryRouter>
      <PreviewBenchmarks {...props()} benchmarkId={suite._id} />
    </MemoryRouter>,
  );
  const oldGroup = screen.getByText("Jules · Planner").closest("section")!;
  const newGroup = screen
    .getByText("Updated Jules · Business traveler")
    .closest("section")!;
  expect(oldGroup).not.toBe(newGroup);
  expect(within(oldGroup).getByText("Find a hotel")).toBeVisible();
  expect(
    within(oldGroup).getByRole("button", { name: "Old trip" }),
  ).toBeVisible();
  expect(
    within(oldGroup).queryByText("Accessible trip"),
  ).not.toBeInTheDocument();
  expect(within(newGroup).getByText("Find an accessible hotel")).toBeVisible();
  expect(
    within(newGroup).getByRole("button", { name: "Accessible trip" }),
  ).toBeVisible();
  expect(mocks.runDialog).toHaveBeenCalledWith(
    expect.objectContaining({ revision: changed, initialCaseId: "case2" }),
  );
});
