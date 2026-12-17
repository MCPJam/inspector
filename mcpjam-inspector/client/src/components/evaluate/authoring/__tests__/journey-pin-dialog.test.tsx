import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, expect, it, vi } from "vitest";
import { JourneyPinDialog } from "../journey-pin-dialog";
import type { Revision } from "../authoring-api";

const state = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  query: vi.fn(),
  read: vi.fn(),
  cases: [] as {
    _id: string;
    testSuiteId: string;
    title: string;
    revisionNumber: number;
    evalScenarioRevisionId?: string;
  }[],
}));
const benchmark = {
  _id: "benchmark",
  projectId: "project",
  name: "First Benchmark",
};
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: state.query }),
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "testSuites:createTestCase"
      ? state.create
      : state.update,
}));
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: (name: string, args: unknown) => state.read(name, args),
}));
vi.mock("../../journey-run-review", () => ({
  JourneyRunReview: () => <div>Real run review entry</div>,
}));
const revision: Revision = {
  _id: "revision",
  scenarioId: "scenario",
  journeyId: "goal",
  revision: 2,
  persona: {
    personaRefId: "traveler",
    personaId: "traveler",
    name: "Traveler",
    role: "Planner",
    notes: "Synthetic",
  },
  goal: { name: "Find a hotel", goal: "Find a hotel within budget" },
  goalCompletion: { role: "advisory", threshold: 0.5 },
  content: {
    caseDefinition: {
      title: "Hotel search",
      steps: [{ id: "step", kind: "prompt", prompt: "Find a hotel" }],
    },
    userPlan: "",
    continueSimulation: false,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  state.cases = [];
  state.read.mockImplementation((name, args) => ({
    data:
      args === "skip"
        ? undefined
        : name === "testSuites:getTestSuitesOverview"
          ? [{ suite: benchmark }]
          : state.cases,
  }));
  state.create.mockImplementation(async () => {
    const row = {
      _id: `case-${state.cases.length + 1}`,
      testSuiteId: benchmark._id,
      title: "Hotel search",
      revisionNumber: 1,
    };
    state.cases = [...state.cases, row];
    return row._id;
  });
  state.query.mockImplementation(async (_ref, { testCaseId }) =>
    state.cases.find((row) => row._id === testCaseId),
  );
  state.update.mockImplementation(async ({ testCaseId, adoptJourney }) => {
    state.cases = state.cases.map((row) =>
      row._id === testCaseId
        ? { ...row, evalScenarioRevisionId: adoptJourney.revisionId }
        : row,
    );
    return state.cases.find((row) => row._id === testCaseId);
  });
});

async function chooseNewCase() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Pin to Benchmark" }));
  await user.click(screen.getByRole("combobox", { name: "Case" }));
  await user.click(
    await screen.findByRole("option", { name: "Create a new case" }),
  );
  await user.click(screen.getByRole("button", { name: "Review new case" }));
  expect(
    await screen.findByRole("button", { name: "Create and pin" }),
  ).toBeEnabled();
  return user;
}

it("allocates a different key for a second new-case intent in the same Benchmark", async () => {
  render(
    <JourneyPinDialog
      projectId="project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
    />,
  );
  let user = await chooseNewCase();
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  expect(
    await screen.findByText("Revision 2 is pinned to this case."),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Done", exact: true }));
  user = await chooseNewCase();
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  await waitFor(() => expect(state.create).toHaveBeenCalledTimes(2));
  expect(state.create.mock.calls[1][0].idempotencyKey).not.toBe(
    state.create.mock.calls[0][0].idempotencyKey,
  );
  expect(state.cases).toHaveLength(2);
  await waitFor(() => expect(state.update).toHaveBeenCalledTimes(2));
});

it("keeps the creation key across an uncertain retry within one intent", async () => {
  state.create.mockRejectedValueOnce(new Error("Connection lost"));
  render(
    <JourneyPinDialog
      projectId="project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
    />,
  );
  const user = await chooseNewCase();
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Connection lost");
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  expect(
    await screen.findByText("Revision 2 is pinned to this case."),
  ).toBeVisible();
  expect(state.create).toHaveBeenCalledTimes(2);
  expect(state.create.mock.calls[1][0]).toEqual(state.create.mock.calls[0][0]);
  expect(state.update).toHaveBeenCalledTimes(1);
});

it("leaves an empty Benchmark unchanged when new-case review is cancelled", async () => {
  render(
    <JourneyPinDialog
      projectId="project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
    />,
  );
  const user = await chooseNewCase();
  expect(state.create).not.toHaveBeenCalled();
  expect(state.update).not.toHaveBeenCalled();
  await user.click(
    screen.getAllByRole("button", { name: "Close", exact: true })[0],
  );
  expect(state.cases).toHaveLength(0);
  expect(state.create).not.toHaveBeenCalled();
});

it("creates valid Journey content only at confirmation, and recovers the same case after a partial pin failure", async () => {
  state.update.mockRejectedValueOnce(new Error("Pin temporarily refused"));
  const onCaseSelected = vi.fn();
  render(
    <JourneyPinDialog
      projectId="project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
      onCaseSelected={onCaseSelected}
    />,
  );
  const user = await chooseNewCase();
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Review this same case to recover",
  );
  expect(state.create).toHaveBeenCalledWith({
    suiteId: benchmark._id,
    title: "Hotel search",
    query: "Find a hotel",
    expectedOutput: revision.goal.goal,
    steps: revision.content.caseDefinition.steps,
    models: [],
    idempotencyKey: expect.any(String),
  });
  expect(onCaseSelected).toHaveBeenLastCalledWith(benchmark._id, "case-1");
  await user.click(screen.getByRole("button", { name: "Review case" }));
  await user.click(await screen.findByRole("button", { name: "Pin revision" }));
  expect(
    await screen.findByText("Revision 2 is pinned to this case."),
  ).toBeVisible();
  expect(state.create).toHaveBeenCalledTimes(1);
  expect(state.update).toHaveBeenLastCalledWith({
    testCaseId: "case-1",
    adoptJourney: {
      revisionId: revision._id,
      previous: null,
      expectedCaseRevisionNumber: 1,
    },
  });
});

it("refuses to overwrite a fresh case changed between creation and adoption", async () => {
  state.query.mockImplementation(async () => ({
    ...state.cases[0],
    revisionNumber: 2,
  }));
  render(
    <JourneyPinDialog
      projectId="project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
    />,
  );
  const user = await chooseNewCase();
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The new case changed",
  );
  expect(state.update).not.toHaveBeenCalled();
  expect(state.create).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Review case" })).toBeEnabled();
});

it("retains an unresolved key after closing and reopening the dialog", async () => {
  state.create.mockRejectedValueOnce(new Error("Connection lost"));
  render(
    <JourneyPinDialog
      projectId="project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
    />,
  );
  let user = await chooseNewCase();
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Connection lost");
  await user.click(
    screen.getAllByRole("button", { name: "Close", exact: true })[0],
  );
  user = await chooseNewCase();
  expect(
    screen.getByText(/recover that same case, not create another/),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  expect(
    await screen.findByText("Revision 2 is pinned to this case."),
  ).toBeVisible();
  expect(state.create.mock.calls[1][0]).toEqual(state.create.mock.calls[0][0]);
});

it("does not reuse an unresolved creation key for a different Benchmark", async () => {
  const second = {
    ...benchmark,
    _id: "second-benchmark",
    name: "Second Benchmark",
  };
  state.read.mockImplementation((name, args) => ({
    data:
      args === "skip"
        ? undefined
        : name === "testSuites:getTestSuitesOverview"
          ? [{ suite: benchmark }, { suite: second }]
          : state.cases,
  }));
  state.create
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockRejectedValueOnce(new Error("Connection lost again"));
  render(
    <JourneyPinDialog
      projectId="project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
    />,
  );
  const user = await chooseNewCase();
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Connection lost");
  await user.click(screen.getByRole("combobox", { name: "Benchmark" }));
  await user.click(await screen.findByRole("option", { name: second.name }));
  await user.click(screen.getByRole("combobox", { name: "Case" }));
  await user.click(
    await screen.findByRole("option", { name: "Create a new case" }),
  );
  await user.click(screen.getByRole("button", { name: "Review new case" }));
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Connection lost again",
  );
  expect(state.create.mock.calls[1][0].suiteId).toBe(second._id);
  expect(state.create.mock.calls[1][0].idempotencyKey).not.toBe(
    state.create.mock.calls[0][0].idempotencyKey,
  );
});

it("does not read cases for a stale Benchmark belonging to another accessible project", async () => {
  state.read.mockImplementation((name, args) => ({
    data:
      args === "skip"
        ? undefined
        : name === "testSuites:getTestSuitesOverview"
          ? [{ suite: benchmark }]
          : [
              {
                _id: "foreign-case",
                testSuiteId: benchmark._id,
                title: "Foreign case",
              },
            ],
  }));
  render(
    <JourneyPinDialog
      projectId="second-project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
    />,
  );
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Pin to Benchmark" }));
  expect(
    state.read.mock.calls
      .filter(([name]) => name === "testSuites:listTestCases")
      .every(([, args]) => args === "skip"),
  ).toBe(true);
  expect(screen.getByRole("combobox", { name: "Case" })).toBeDisabled();
  expect(screen.queryByText("Foreign case")).not.toBeInTheDocument();
});

it("clears a previously selected case when the active project changes", async () => {
  state.cases = [
    {
      _id: "case-1",
      testSuiteId: benchmark._id,
      title: "Project one case",
      revisionNumber: 1,
    },
  ];
  const view = render(
    <JourneyPinDialog
      projectId="project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
      initialCaseId="case-1"
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Pin to Benchmark" }));
  expect(screen.getByRole("combobox", { name: "Case" })).toHaveTextContent(
    "Project one case",
  );
  state.read.mockClear();
  view.rerender(
    <JourneyPinDialog
      projectId="second-project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
      initialCaseId="case-1"
    />,
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Pin to Benchmark" }));
  expect(
    state.read.mock.calls
      .filter(([name]) => name === "testSuites:listTestCases")
      .every(([, args]) => args === "skip"),
  ).toBe(true);
  expect(screen.queryByText("Project one case")).not.toBeInTheDocument();
});
