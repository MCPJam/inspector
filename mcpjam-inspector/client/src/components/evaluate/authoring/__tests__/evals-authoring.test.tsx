import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { EvalsAuthoring } from "../evals-authoring";
import type { ScenarioHead } from "../authoring-api";
const PROJECT_ID = "k5700000000000000000000000a";

function CurrentPath() {
  return <span data-testid="path">{useLocation().pathname}</span>;
}

const mocks = vi.hoisted(() => ({
  climbs: false as boolean | undefined,
  enabled: true as boolean | undefined,
  gateError: undefined as Error | undefined,
  decide: vi.fn(),
  navigate: vi.fn(),
  read: vi.fn(),
  scenarioStatus: "Exhausted",
  heads: [] as ScenarioHead[],
}));
vi.mock("@/hooks/useEvalsPreview", () => ({
  useEvalsPreviewStatus: () => ({ enabled: mocks.enabled, error: mocks.gateError }),
}));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: (key: string) => key === "climbs-enabled" && mocks.climbs,
}));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => mocks.navigate,
}));
vi.mock("../create-benchmark-dialog", () => ({ CreateBenchmarkDialog: () => <button>New Benchmark</button> }));
vi.mock("convex/react", () => ({
  useMutation: () => mocks.decide,
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) =>
    mocks.read(getFunctionName(ref)),
  useQueries: (queries: Record<string, { query: Parameters<typeof getFunctionName>[0] }>) =>
    queries.result ? { result: mocks.read(getFunctionName(queries.result.query)) } : {},
  usePaginatedQuery: () => ({
    results: mocks.heads,
    status: mocks.scenarioStatus,
  }),
}));
beforeEach(() => {
  mocks.climbs = false;
  mocks.read.mockReset();
  mocks.decide.mockReset();
  mocks.enabled = true;
  mocks.gateError = undefined;
  mocks.navigate.mockClear();
  mocks.scenarioStatus = "Exhausted";
  mocks.heads = [];
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
});
it.each(["LoadingMore", "Exhausted"])(
  "keeps persona actions available and waits for all scenario heads before creating: %s",
  (status) => {
    mocks.scenarioStatus = status;
    mocks.read.mockImplementation((name: string) => {
      if (name === "personas:listPersonas")
        return [
          {
            _id: "persona",
            personaId: "jules",
            name: "Jules",
            role: "Travel planner",
            notes: "Synthetic",
          },
        ];
      if (name === "journeys:listJourneysByProject")
        return [{ _id: "goal", personaRefId: "persona", goal: "Find a hotel" }];
      return [];
    });
    render(
      <MemoryRouter initialEntries={["/evaluate/preview?tab=journeys"]}>
        <EvalsAuthoring projectId={PROJECT_ID} />
      </MemoryRouter>,
    );
    expect(screen.getByText("Find a hotel")).toBeVisible();
    expect(screen.getByRole("button", { name: "New goal" })).toBeEnabled();
    if (status === "Exhausted")
      expect(
        screen.getByRole("button", { name: "New Journey" }),
      ).toBeEnabled();
    else
      expect(
        screen.getByRole("button", { name: "New Journey" }),
      ).toBeDisabled();
  },
);
it("shows multiple journeys under their goal without mixing another goal's journeys", () => {
  mocks.read.mockImplementation((name: string) => {
    if (name === "personas:listPersonas")
      return [
        {
          _id: "persona",
          personaId: "jules",
          name: "Jules",
          role: "Travel planner",
          notes: "Synthetic",
        },
      ];
    if (name === "journeys:listJourneysByProject")
      return [{ _id: "goal", personaRefId: "persona", goal: "Find a hotel" }];
    return [];
  });
  mocks.heads = [
    {
      scenarioId: "s1",
      journeyId: "goal",
      revisionId: "r1",
      revision: 1,
      title: "Business trip",
    },
    {
      scenarioId: "s2",
      journeyId: "goal",
      revisionId: "r2",
      revision: 2,
      title: "Family holiday",
    },
    {
      scenarioId: "s3",
      journeyId: "other-goal",
      revisionId: "r3",
      revision: 1,
      title: "Unrelated journey",
    },
  ];
  render(
    <MemoryRouter initialEntries={["/evaluate/preview?tab=journeys"]}>
      <EvalsAuthoring projectId={PROJECT_ID} />
    </MemoryRouter>,
  );
  expect(screen.getByText("2 saved Journeys")).toBeVisible();
  expect(screen.getByRole("button", { name: /Business trip/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /Family holiday/ })).toBeVisible();
  expect(screen.queryByText("Unrelated journey")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "New Journey" })).toBeEnabled();
});
it.each([false, undefined])(
  "does not read private authoring data until member and Preview checks explicitly pass: %s",
  (enabled) => {
    mocks.enabled = enabled;
    render(
      <MemoryRouter initialEntries={[`/p/${PROJECT_ID}/evaluate/preview`]}>
        <EvalsAuthoring projectId={PROJECT_ID} />
        <CurrentPath />
      </MemoryRouter>,
    );
    expect(mocks.read).not.toHaveBeenCalled();
    expect(screen.getByTestId("path").textContent).toBe(
      `/p/${PROJECT_ID}/evaluate${enabled === false ? "" : "/preview"}`,
    );
  },
);
it("keeps the unpublished candidate off unless its private build gate is enabled", () => {
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "false");
  render(
    <MemoryRouter initialEntries={[`/p/${PROJECT_ID}/evaluate/preview`]}>
      <EvalsAuthoring projectId={PROJECT_ID} />
      <CurrentPath />
    </MemoryRouter>,
  );
  expect(screen.getByTestId("path").textContent).toBe(
    `/p/${PROJECT_ID}/evaluate`,
  );
  expect(mocks.read).not.toHaveBeenCalled();
});
it("offers a dedicated Personas page with the real creation action", () => {
  mocks.read.mockReturnValue([]);
  render(
    <MemoryRouter initialEntries={["/evaluate/preview/personas"]}>
      <EvalsAuthoring projectId={PROJECT_ID} />
    </MemoryRouter>,
  );
  expect(screen.getByRole("heading", { name: "Personas" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add Benchmark" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "New persona" })).toHaveLength(
    1,
  );
});

it("fails closed on an access error and offers retry and Back to Evaluate", () => {
  mocks.enabled = false;
  mocks.gateError = new Error("Backend response");
  render(<MemoryRouter initialEntries={["/evaluate/preview?tab=journeys"]}><EvalsAuthoring projectId={PROJECT_ID} /></MemoryRouter>);
  expect(screen.getByRole("alert")).toHaveTextContent("Retry or go back to Evaluate");
  expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Back to Evaluate" }));
  expect(mocks.navigate).toHaveBeenCalledWith("/evaluate");
  expect(mocks.read).not.toHaveBeenCalled();
});

it("recovers from an exact revision read failure without opening another revision", () => {
  mocks.read.mockImplementation((name: string) =>
    name === "testSuites:getEvalScenarioRevision" ? new Error("Revision unavailable") : [],
  );
  render(<MemoryRouter initialEntries={["/evaluate/preview?goal=goal&revision=r1"]}><EvalsAuthoring projectId={PROJECT_ID} /></MemoryRouter>);
  expect(screen.getByRole("alert")).toHaveTextContent("Retry or choose a saved revision from Goals");
  expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Back to Preview" }));
  expect(screen.getByRole("heading", { name: "Create your first Benchmark" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save journey" })).not.toBeInTheDocument();
});

it("resolves old experiment links to their Benchmark and preserves sign-in", async () => {
  mocks.climbs = true;
  mocks.read.mockImplementation((name) => {
    if (name === "climbs:get")
      return { climb: { projectId: PROJECT_ID, suiteId: "s1" } };
    if (name === "testSuites:getTestSuitesOverview") return [];
    return [];
  });
  function Search() {
    return <output>{useLocation().search}</output>;
  }
  render(
    <MemoryRouter
      initialEntries={["/evaluate/preview?tab=experiments&climb=c&signIn=m"]}
    >
      <EvalsAuthoring projectId={PROJECT_ID} />
      <Search />
    </MemoryRouter>,
  );
  expect(
    await screen.findByText("?tab=experiments&climb=c&signIn=m&benchmark=s1"),
  ).toBeVisible();
  expect(mocks.read).not.toHaveBeenCalledWith("climbs:listForProject");
});

it("offers Benchmark recovery when a linked experiment belongs to another project", () => {
  mocks.climbs = true;
  mocks.read.mockImplementation(name => name === "climbs:get"
    ? {climb:{projectId:"other",suiteId:"s1"}} : []);
  render(<MemoryRouter initialEntries={["/evaluate/preview?tab=experiments&climb=c"]}>
    <EvalsAuthoring projectId={PROJECT_ID} />
  </MemoryRouter>);
  expect(screen.getByText(/Couldn't open this experiment/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", {name:"Back to Benchmarks"}));
  expect(mocks.navigate).toHaveBeenCalledWith("/evaluate/preview");
});

it("keeps comparisons local, opt-in and scoped to the current project and member", () => {
  let user = "a";
  const items = [{ id: "s1", name: "Travel" }];
  mocks.read.mockImplementation((name) => {
    if (name === "users:getCurrentUser") return { _id: user };
    if (name === "journeys:listCoverageBenchmarks") return items;
    return [];
  });
  const page = (projectId: string) => (
    <MemoryRouter initialEntries={["/evaluate/preview?tab=coverage"]}>
      <EvalsAuthoring projectId={projectId} />
    </MemoryRouter>
  );
  const { rerender } = render(page(PROJECT_ID));
  const select = () => {
    expect(screen.queryByText("Travel")).toBeNull();
    fireEvent.click(screen.getByText("Add Benchmark"));
    fireEvent.click(screen.getByText("Travel"));
    fireEvent.click(screen.getByText("Apply"));
    expect(screen.getByLabelText("Hide Travel column")).toBeVisible();
  };
  select();
  items.push({ id: "s2", name: "Another" });
  rerender(page(PROJECT_ID));
  expect(screen.queryByText("Another")).toBeNull();
  expect(screen.getByLabelText("Hide Travel column")).toBeVisible();
  user = "b";
  rerender(page(PROJECT_ID));
  select();
  rerender(page("other"));
  expect(screen.queryByText("Travel")).toBeNull();
  expect(mocks.read).not.toHaveBeenCalledWith(
    "testSuites:getTestSuitesOverview",
  );
  expect(mocks.decide).not.toHaveBeenCalled();
});

it("mounts Experiments on refresh only after Climb access resolves", () => {
  mocks.climbs = undefined;
  mocks.read.mockImplementation((name) =>
    name === "testSuites:getTestSuitesOverview"
      ? [{ suite: { _id: "s1", projectId: PROJECT_ID, name: "Travel" } }]
      : [],
  );
  const workspace = () => (
    <MemoryRouter
      initialEntries={["/evaluate/preview?tab=experiments&benchmark=s1"]}
    >
      <EvalsAuthoring projectId={PROJECT_ID} />
    </MemoryRouter>
  );
  const { rerender } = render(workspace());
  expect(screen.queryByRole("link", { name: "Experiments" })).toBeNull();
  expect(mocks.read).not.toHaveBeenCalledWith("climbs:listForProject");
  mocks.climbs = true;
  rerender(workspace());
  expect(screen.getByRole("link", { name: "Experiments" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByText("No experiments yet")).toBeVisible();
  mocks.enabled = false;
  mocks.read.mockClear();
  rerender(workspace());
  expect(screen.queryByRole("link", { name: "Experiments" })).toBeNull();
  expect(mocks.read).not.toHaveBeenCalled();
});

it("keeps an unavailable Experiments destination out of the nav and offers working recovery", () => {
  mocks.read.mockReturnValue([]);
  render(<MemoryRouter initialEntries={["/evaluate/preview?tab=experiments"]}><EvalsAuthoring projectId={PROJECT_ID} /></MemoryRouter>);
  expect(screen.queryByRole("link", { name: "Experiments" })).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Climbs are unavailable" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Back to Benchmarks" }));
  expect(mocks.navigate).toHaveBeenCalledWith("/evaluate/preview");
});

const approval = {
  projectId: PROJECT_ID, requestId: "saved", name: "MCPJam checks",
  inputHash: "inputs", planHash: "plan", limitMicros: 0,
  coveredCosts: ["benchmark", "repetition"], allowedVariants: ["benchmark"],
  status: "pending", expiresAt: Date.now() + 60000, requiresNarrowing: true,
  cells: [
    { title: "Lookup", environmentId: "mock", repetition: 1 },
    { title: "Summary", environmentId: "mock", repetition: 1, reason: "EVAL_COST_UNBOUNDED" },
  ],
};
function openApproval() {
  render(<MemoryRouter initialEntries={["/evaluate/preview?tab=benchmarks&approval=saved"]}>
    <EvalsAuthoring projectId={PROJECT_ID} />
  </MemoryRouter>);
}
it("opens only the saved request and requires agreement to exclusions", () => {
  mocks.read.mockReturnValue(approval);
  openApproval();
  expect(mocks.read).toHaveBeenCalledWith("evalRunStarts:reviewBenchmarkApproval");
  expect(screen.getByText("benchmark, repetition")).toBeDefined();
  expect(screen.getByText("benchmark")).toBeDefined();
  expect(screen.getByText(/No verified cost limit/)).toBeDefined();
  const approve = screen.getByRole("button", { name: "Approve Benchmark" });
  fireEvent.click(approve);
  expect(mocks.decide).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(approve);
  expect(mocks.decide).toHaveBeenCalledWith({
    projectId: PROJECT_ID, requestId: "saved", approve: true, approveNarrowing: true,
  });
});
it("explains unsupported Benchmark targets once and keeps unavailable environments generic", () => {
  const reasons = ["JOURNEY_ISOLATION_UNAVAILABLE", "UNSUPPORTED_TARGET", "ENVIRONMENT_UNAVAILABLE"];
  mocks.read.mockReturnValue({
    ...approval,
    cells: reasons.map((reason, index) => ({ ...approval.cells[0], repetition: index + 1, reason })),
  });
  openApproval();
  expect(screen.getByText(/standalone mock without authentication or a registered disposable preview/)).toBeVisible();
  expect(screen.getByText("Excluded: Can’t isolate this run")).toBeVisible();
  expect(screen.getByText("Excluded: Environment unavailable")).toBeVisible();
  expect(screen.queryByText(/Journey reference server/)).toBeNull();
  expect(mocks.decide).not.toHaveBeenCalled();
});

it("keeps access failures separate from unsupported Benchmark targets", () => {
  mocks.read.mockReturnValue({
    ...approval,
    cells: [{ ...approval.cells[0], reason: "ENVIRONMENT_UNAVAILABLE" }],
  });
  openApproval();
  expect(screen.getByText("Excluded: Environment unavailable")).toBeVisible();
  expect(screen.queryByText(/standalone mock|disposable preview/)).toBeNull();
});

it("lets a member decline without agreeing to exclusions", () => {
  mocks.read.mockReturnValue(approval);
  openApproval();
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  expect(mocks.decide).toHaveBeenCalledWith({
    projectId: PROJECT_ID, requestId: "saved", approve: false, approveNarrowing: false,
  });
});
it.each([{ ...approval, status: "active" }, { ...approval, requestId: "other" }, new Error("stale")])(
  "offers no decision for a resolved or unavailable link", (result) => {
    mocks.read.mockReturnValue(result);
    openApproval();
    expect(screen.queryByText("Approve Benchmark")).toBeNull();
    expect(mocks.decide).not.toHaveBeenCalled();
  },
);

it("shows the exact reviewed pair and only withdraws on click", () => {
  const inventory = ["control", "candidate"].map((name) => ({
    name, serverId: name, buildId: name + "-001", catalogHash: name + "-hash",
    allowedTools: ["lookup"], expiresAt: approval.expiresAt,
  }));
  mocks.read.mockReturnValue({ ...approval, inventory, status: "active" });
  openApproval();
  expect(screen.getByText("Build: control-001")).toBeVisible();
  expect(screen.getByText("Build: candidate-001")).toBeVisible();
  expect(screen.getAllByText("Allowed tools: lookup")).toHaveLength(2);
  expect(mocks.decide).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Withdraw approval" }));
  expect(mocks.decide).toHaveBeenCalledWith({ projectId: PROJECT_ID, requestId: "saved" });
});

it("shows one maximum and distinguishes pinned Journeys from legacy cases", () => {
  mocks.read.mockReturnValue({ ...approval, limitMicros: 500000, cells: [
    ...approval.cells, { title: "Search", journeyRevision: 2, environmentName: "Sandbox",
      environmentRevision: 7, judgeModel: "synthetic", maximumMicros: 125000, repetition: 1 },
  ] });
  openApproval();
  for (const text of ["Lookup", "Journey · revision 2", "Sandbox", "Revision 7", "Judge: synthetic", "$0.50 USD across all included work"]) {
    expect(screen.getByText(text)).toBeVisible();
  }
  expect(mocks.decide).not.toHaveBeenCalled();
});

it.each(["expired", "stale"])("keeps withdrawal available for %s grants", (status) => {
  mocks.read.mockReturnValue({ ...approval, status, canWithdraw: true, stale: true, cells: [] });
  openApproval();
  expect(screen.queryByText("Approve Benchmark")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Withdraw approval" }));
  expect(mocks.decide).toHaveBeenCalledWith({ projectId: PROJECT_ID, requestId: "saved" });
});

function openPair(remainingMicros?: number) {
  mocks.read.mockReturnValue({
    ...approval, limitMicros: 5000000, remainingMicros, requiredMicros: 2000000,
    requiresNarrowing: false, cells: [], allowedVariants: ["control", "change"],
    targets: { control: { kind: "mock", serverId: "mock", mockVersion: 1 }, candidate: { mockVersion: 2 } },
  });
  openApproval();
}

it("explains how to change targets without requesting another approval", async () => {
  mocks.decide.mockRejectedValueOnce(new ConvexError({ code: "EVAL_PAIR_NEW_EXPERIMENT" }));
  openPair(2000000);
  fireEvent.click(screen.getByRole("button", { name: "Approve control and change" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Start a new Experiment on the original Benchmark to use different targets. The same spending limit applies.",
  );
  expect(mocks.decide).toHaveBeenCalledTimes(1);
});

it("explains an active Experiment only for the matching approval refusal", async () => {
  mocks.decide
    .mockRejectedValueOnce(new ConvexError({ code: "EVAL_PAIR_ACTIVE", message: "internal detail" }))
    .mockRejectedValueOnce(new ConvexError({ code: "EVAL_ALLOWANCE_MISMATCH", message: "EVAL_PAIR_ACTIVE" }));
  openPair(2000000);
  const approve = screen.getByRole("button", { name: "Approve control and change" });
  fireEvent.click(approve);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Wait for the active Experiment to finish or stop it, then approve the next pair.",
  );
  expect(mocks.decide).toHaveBeenCalledTimes(1);
  fireEvent.click(approve);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not save this decision. Reload to check the current plan.",
  );
  expect(mocks.decide).toHaveBeenCalledTimes(2);
});

it.each([undefined, 0, 1999999, 2000000])("checks both runs against %s remaining micros", (remainingMicros) => {
  openPair(remainingMicros);
  expect(screen.getByText("Original maximum")).toBeVisible();
  expect(screen.getByText("$5.00 USD across all included work")).toBeVisible();
  expect(screen.getByText("Both runs combined")).toBeVisible();
  const button = screen.getByRole("button", { name: "Approve control and change" });
  if (remainingMicros === 2000000) expect(button).toBeEnabled();
  else expect(button).toBeDisabled();
  if (remainingMicros === 0) expect(screen.getByText("$0.00")).toBeVisible();
  expect(mocks.decide).not.toHaveBeenCalled();
});
