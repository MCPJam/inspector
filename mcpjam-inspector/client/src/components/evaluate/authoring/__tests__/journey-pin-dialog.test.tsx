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
    getFunctionName(ref) === "testSuites:addJourney"
      ? state.create
      : state.update,
}));
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: (name: string, args: unknown) => state.read(name, args),
}));
vi.mock("../../journey-run-review", () => ({
  JourneyRunReview: ({
    caseId,
    revisionId,
  }: {
    caseId: string;
    revisionId: string;
  }) => (
    <div data-testid={caseId + ":" + revisionId}>Real run review entry</div>
  ),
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
          : name === "testSuites:getJourneyPin"
            ? null
            : state.cases,
  }));
  state.create.mockResolvedValue("case-1");
});

const props = {
  projectId: "project",
  revision,
  disabled: false,
  initialSuiteId: benchmark._id,
};
async function open() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Choose Benchmark" }));
  return user;
}
it("retries an uncertain add with the same Benchmark and revision, without a separate create or edit", async () => {
  state.create.mockRejectedValueOnce(new Error("Connection lost"));
  render(<JourneyPinDialog {...props} />);
  const user = await open();
  expect(screen.getAllByRole("combobox")).toHaveLength(1);
  const add = screen.getByRole("button", { name: "Add Journey" });
  await user.click(add);
  expect(await screen.findByRole("alert")).toHaveTextContent("Connection lost");
  await user.dblClick(add);
  expect(state.create).toHaveBeenCalledTimes(2);
  expect(state.create.mock.calls[1]).toEqual(state.create.mock.calls[0]);
  expect(state.update).not.toHaveBeenCalled();
});
it("cancels without writing", async () => {
  render(<JourneyPinDialog {...props} />);
  const user = await open();
  await user.keyboard("{Escape}");
  expect(state.create).not.toHaveBeenCalled();
});
it.each([1, 2, 3])(
  "resolves revision %i without a case picker",
  async (number) => {
    const previous = number === 2 ? revision._id : "other";
    const testCaseId = "case-1";
    const row = {
      _id: testCaseId,
      title: "Trip",
      testSuiteId: benchmark._id,
      evalScenarioRevisionId: previous,
    };
    state.read.mockImplementation((name, args) => ({
      data:
        args === "skip"
          ? undefined
          : name === "testSuites:getTestSuitesOverview"
            ? [{ suite: benchmark }]
            : name === "testSuites:getJourneyPin"
              ? { testCaseId, previous, revision: number, revisionNumber: 6 }
              : [row],
    }));
    render(<JourneyPinDialog {...props} />);
    const user = await open();
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Add Journey" })).toBeNull();
    if (number === 1) {
      await user.click(screen.getByRole("button", { name: "Update revision" }));
      expect(state.create).toHaveBeenCalledWith({
        projectId: "project",
        suiteId: benchmark._id,
        revisionId: revision._id,
        target: { testCaseId, previous, expectedCaseRevisionNumber: 6 },
      });
    } else {
      expect(
        screen.queryByRole("button", { name: "Update revision" }),
      ).toBeNull();
      if (number === 2) {
        await user.click(screen.getByRole("button", { name: "Review run" }));
        expect(screen.getByText("Real run review entry")).toBeVisible();
      }
      expect(state.create).not.toHaveBeenCalled();
    }
  },
);
function duplicatePins() {
  state.cases = ["first", "second"].map((_id) => ({
    _id,
    title: "Trip",
    testSuiteId: benchmark._id,
    revisionNumber: 1,
    evalScenarioRevisionId: revision._id,
  }));
  state.read.mockImplementation((name, args) => {
    if (args === "skip") return {};
    if (name === "testSuites:getJourneyPin")
      return { error: new Error("Duplicate entries") };
    return {
      data:
        name === "testSuites:getTestSuitesOverview"
          ? [{ suite: benchmark }]
          : state.cases,
    };
  });
}

it.each(["pin", "run"] as const)(
  "blocks ambiguous %s selections",
  async (intent) => {
    duplicatePins();
    render(<JourneyPinDialog {...props} intent={intent} />);
    await userEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("alert")).toHaveTextContent("Duplicate entries");
    expect(
      screen.queryByRole("button", {
        name: /Add Journey|Update revision|Review run/,
      }),
    ).toBeNull();
    expect(screen.queryByText("Real run review entry")).toBeNull();
  },
);

it.each([
  { _id: "replacement" },
  { testSuiteId: "other" },
  { evalScenarioRevisionId: "changed" },
  { lastSdkWriteAt: 1 },
])(
  "reviews only the explicit duplicate row until it changes: %o",
  async (change) => {
    duplicatePins();
    const dialog = (
      <JourneyPinDialog {...props} intent="run" initialCaseId="second" />
    );
    const view = render(dialog);
    await userEvent.click(screen.getByRole("button", { name: "Run journey" }));
    expect(screen.getByTestId("second:revision")).toBeVisible();
    state.cases[1] = { ...state.cases[1], ...change };
    view.rerender(
      <JourneyPinDialog {...props} intent="run" initialCaseId="second" />,
    );
    expect(screen.queryByText("Real run review entry")).toBeNull();
    expect(screen.getByText(/no longer matches/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Review run" })).toBeNull();
    expect(state.create).not.toHaveBeenCalled();
  },
);

it("closes explicit review when access to the Benchmark is lost", async () => {
  duplicatePins();
  const run = { ...props, initialCaseId: "first" };
  const view = render(<JourneyPinDialog {...run} intent="run" />);
  await userEvent.click(screen.getByRole("button", { name: "Run journey" }));
  expect(screen.getByTestId("first:revision")).toBeVisible();
  state.read.mockReturnValue({ error: new Error("Access denied") });
  view.rerender(<JourneyPinDialog {...run} intent="run" />);
  expect(screen.queryByText("Real run review entry")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("Access denied");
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
    .click(screen.getByRole("button", { name: "Choose Benchmark" }));
  expect(
    state.read.mock.calls
      .filter(([name]) => name !== "testSuites:getTestSuitesOverview")
      .every(([, args]) => args === "skip"),
  ).toBe(true);
  expect(screen.queryByRole("button", { name: "Add Journey" })).toBeNull();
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
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Choose Benchmark" }));
  await user.click(
    screen.getByRole("button", { name: "Use a standalone test instead" }),
  );
  expect(
    screen.getByRole("combobox", { name: "Standalone test" }),
  ).toBeEnabled();
  state.read.mockClear();
  view.rerender(
    <JourneyPinDialog
      projectId="second-project"
      revision={revision}
      disabled={false}
      initialSuiteId={benchmark._id}
    />,
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Choose Benchmark" }));
  expect(
    state.read.mock.calls
      .filter(([name]) => name !== "testSuites:getTestSuitesOverview")
      .every(([, args]) => args === "skip"),
  ).toBe(true);
  expect(screen.queryByText("Project one case")).not.toBeInTheDocument();
});
