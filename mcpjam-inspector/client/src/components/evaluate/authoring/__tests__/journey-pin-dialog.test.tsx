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
it("blocks writes on ambiguous pins", async () => {
  state.read.mockImplementation((name) =>
    name === "testSuites:getJourneyPin"
      ? { error: new Error("Duplicate entries") }
      : {
          data:
            name === "testSuites:getTestSuitesOverview"
              ? [{ suite: benchmark }]
              : [],
        },
  );
  render(<JourneyPinDialog {...props} />);
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent("Duplicate entries");
  expect(screen.queryByRole("button", { name: "Add Journey" })).toBeNull();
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
