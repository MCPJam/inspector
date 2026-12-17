import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, expect, it, vi } from "vitest";
import { ScenarioEditor } from "../scenario-editor";
import { journeySources, readJourneySources, type Revision } from "../authoring-api";

const { save, query, useQueries } = vi.hoisted(() => ({ save: vi.fn(), query: vi.fn(), useQueries: vi.fn() }));
vi.mock("convex/react", () => ({
  useMutation: () => save,
  useConvex: () => ({ query, url: "https://example.convex.cloud" }),
  useQueries,
}));
vi.mock("@/hooks/use-convex-access-token", () => ({ useConvexAccessToken: () => async () => "test-token" }));
vi.mock("../authoring-api", async (original) => ({
  ...await original<typeof import("../authoring-api")>(),
  readJourneySources: vi.fn(),
}));
const goal = {
  _id: "goal-1",
  personaRefId: "persona-1",
  goal: "Find an accessible hotel",
};
const persona = { _id: "persona-1", personaId: "jules", name: "Jules", role: "Planner", notes: "Notes" };
const original = {
  _id: "r1",
  scenarioId: "s1",
  journeyId: goal._id,
  revision: 1,
  goalCompletion: { role: "required", threshold: 0.8 },
  persona: { personaRefId: persona._id, personaId: persona.personaId, name: persona.name, role: persona.role, notes: persona.notes },
  goal: { goal: goal.goal },
  content: {
    caseDefinition: {
      title: "Hotel search",
      steps: [{ id: "p1", kind: "prompt", prompt: "Show accessible hotels" }],
      rubric: [
        {
          id: "criterion",
          label: "Retain this criterion",
          predicate: { type: "responseContains", needle: "hotel" },
        },
      ],
    },
    userPlan: "Private instructions",
    continueSimulation: false,
  },
} satisfies Revision;
beforeEach(() => {
  save.mockReset();
  query.mockReset();
  useQueries.mockReset().mockReturnValue({});
  vi.mocked(readJourneySources).mockReset();
  vi.mocked(readJourneySources).mockResolvedValue(journeySources(goal, persona));
});

it("warns which case data will be replaced before writing an explicitly selected pin", async () => {
  const benchmark = { _id: "benchmark", projectId: "project", name: "Mobile Benchmark" };
  const row = { _id: "case", testSuiteId: benchmark._id, title: "Mobile case", revisionNumber: 8 };
  useQueries.mockImplementation(({ result }) => {
    if (!result) return {};
    return { result: getFunctionName(result.query) === "testSuites:getTestSuitesOverview" ? [{ suite: benchmark }] : [row] };
  });
  query.mockResolvedValue(row);
  save.mockResolvedValue({ ...row, evalScenarioRevisionId: original._id });
  const revision = { ...original, content: { ...original.content, caseDefinition: { ...original.content.caseDefinition, rubric: [] } } };
  render(<ScenarioEditor projectId="project" goal={goal} revision={revision} persona={persona} onBack={vi.fn()} onSaved={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Pin to Benchmark" }));
  await user.click(screen.getByRole("combobox", { name: "Benchmark" }));
  await user.click(await screen.findByRole("option", { name: benchmark.name }));
  await user.click(screen.getByRole("combobox", { name: "Case" }));
  await user.click(await screen.findByRole("option", { name: row.title }));
  await user.click(screen.getByRole("button", { name: "Review case" }));
  expect(await screen.findByText(/Pinning replaces the case title/)).toHaveTextContent(
    "title, query, expected output, steps, input answers, tool approvals, intent, scenario, and negative test setting",
  );
  expect(getFunctionName(query.mock.calls[0][0])).toBe("testSuites:getTestCase");
  expect(query.mock.calls[0][1]).toEqual({ testCaseId: row._id, includeRevisionNumber: true });
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Pin revision" }));
  expect(save).toHaveBeenCalledWith({ testCaseId: row._id, adoptJourney: { revisionId: revision._id, previous: null, expectedCaseRevisionNumber: 8 } });
});

it.each(["prompt", "tool-only"])("creates a first %s case in the selected Benchmark, then requires explicit revision-aware pin review", async (kind) => {
  const onCaseSelected = vi.fn();
  const benchmark = { _id: "benchmark", projectId: "project", name: "First Benchmark" };
  let rows: { _id: string; testSuiteId: string; title: string; revisionNumber: number }[] = [];
  const row = { _id: "new-case", testSuiteId: benchmark._id, title: "Hotel search", revisionNumber: 1 };
  useQueries.mockImplementation(({ result }) => !result ? {} : { result: getFunctionName(result.query) === "testSuites:getTestSuitesOverview" ? [{ suite: benchmark }] : rows });
  query.mockResolvedValue(row);
  save.mockImplementation(async (args) => {
    if (args.idempotencyKey) { rows = [row]; return row._id; }
    return { ...row, evalScenarioRevisionId: original._id };
  });
  const steps: Revision["content"]["caseDefinition"]["steps"] = kind === "prompt"
    ? original.content.caseDefinition.steps
    : [
      { id: "t1", kind: "toolCall", serverId: "stable-server", serverName: "Hotels", toolName: "search", arguments: { location: "Paris", limit: 0 } },
      { id: "t2", kind: "toolCall", serverId: "stable-server", serverName: "Hotels", toolName: "search", arguments: { location: "Rome", exact: true } },
    ];
  const revision = { ...original, content: { ...original.content, caseDefinition: { ...original.content.caseDefinition, steps, rubric: [] } } };
  render(<ScenarioEditor projectId="project" goal={goal} revision={revision} persona={persona} benchmarkId={benchmark._id} onBack={vi.fn()} onSaved={vi.fn()} onCaseSelected={onCaseSelected} />);
  const user = userEvent.setup();
  expect(screen.getByRole("heading", { name: "Scripted steps" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Pin to Benchmark" }));
  expect(screen.getByRole("combobox", { name: "Benchmark" })).toHaveTextContent(benchmark.name);
  await user.click(screen.getByRole("combobox", { name: "Case" }));
  await user.click(await screen.findByRole("option", { name: "Create a new case" }));
  await user.click(screen.getByRole("button", { name: "Review new case" }));
  expect(await screen.findByText(/Nothing is created until you confirm/)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Create and pin" }));
  expect(await screen.findByText("Revision 1 is pinned to this case.")).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  expect(onCaseSelected).toHaveBeenLastCalledWith(benchmark._id, row._id);
  expect(save).toHaveBeenCalledWith({ suiteId: benchmark._id, title: "Hotel search", query: kind === "prompt" ? "Show accessible hotels" : "", expectedOutput: revision.goal.goal, steps: revision.content.caseDefinition.steps, models: [], idempotencyKey: expect.any(String) });
  expect(save).toHaveBeenLastCalledWith({ testCaseId: row._id, adoptJourney: { revisionId: revision._id, previous: null, expectedCaseRevisionNumber: 1 } });
  expect(await screen.findByRole("button", { name: "Review run" })).toBeEnabled();
  expect(screen.getByRole("combobox", { name: "Case" })).toHaveTextContent(row.title);
});

it("opens a saved tool call without dirtying its binding and blocks invalid arguments", async () => {
  const toolCall = { id: "t1", kind: "toolCall" as const, serverId: "stable-server", serverName: "Hotels", toolName: "search", arguments: { location: "Paris" } };
  const revision = { ...original, content: { ...original.content, caseDefinition: { title: "Hotel search", steps: [toolCall] } } };
  save.mockResolvedValue({ revisionId: "r2" });
  render(<ScenarioEditor projectId="project" goal={goal} revision={revision} persona={persona} onBack={vi.fn()} onSaved={vi.fn()} />);
  const saveButton = screen.getByRole("button", { name: "Save journey" });
  const pinButton = screen.getByRole("button", { name: "Pin to Benchmark" });
  const runButton = screen.getByRole("button", { name: "Run journey" });
  expect(saveButton).toBeDisabled();
  expect(pinButton).toBeEnabled();
  expect(runButton).toBeEnabled();
  const args = screen.getByLabelText("Arguments (JSON)");
  fireEvent.change(args, { target: { value: "{" } });
  expect(saveButton).toBeDisabled();
  expect(pinButton).toBeDisabled();
  expect(runButton).toBeDisabled();
  fireEvent.click(saveButton);
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(args, { target: { value: '{"location":"Paris"}' } });
  expect(pinButton).toBeEnabled();
  expect(runButton).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Journey name"), { target: { value: "New title" } });
  fireEvent.change(args, { target: { value: "{" } });
  expect(saveButton).toBeDisabled();
  fireEvent.change(args, { target: { value: '{"location":"Lyon"}' } });
  fireEvent.click(saveButton);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].content.caseDefinition.steps).toEqual([{ ...toolCall, arguments: { location: "Lyon" } }]);
});

it("shows both saved and live sources and blocks writing until the changed sources are reviewed", async () => {
  const current = { ...goal, goal: "Compare hotels near transit" };
  const latest = { ...current, goal: "Book a hotel near transit" };
  const latestPersona = { ...persona, name: "Sam" };
  vi.mocked(readJourneySources).mockResolvedValue(journeySources(latest, latestPersona));
  save.mockResolvedValue({ revisionId: "r2" });
  render(<ScenarioEditor projectId="project" goal={current} revision={original} persona={persona} onBack={vi.fn()} onSaved={vi.fn()} />);
  expect(screen.getByText(goal.goal)).toBeVisible();
  expect(screen.getByText(current.goal)).toBeVisible();
  fireEvent.change(screen.getByLabelText("Journey name"), { target: { value: "Keep this draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Save journey" }));
  expect(await screen.findByText(latest.goal)).toBeVisible();
  expect(screen.getByText(/Sam · Planner/)).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Review the updated sources");
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Journey name")).toHaveValue("Keep this draft");
  fireEvent.click(screen.getByRole("button", { name: "Save journey" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
});

it("saves a new immutable revision, preserves non-editor fields and never launches", async () => {
  save.mockResolvedValue({ scenarioId: "s1", revisionId: "r2", revision: 2 });
  const onSaved = vi.fn();
  render(
    <ScenarioEditor
      projectId="project"
      goal={goal}
      revision={original}
      persona={persona}
      onBack={vi.fn()}
      onSaved={onSaved}
    />,
  );
  expect(
    screen.getByText("Advanced settings").closest("details"),
  ).not.toHaveAttribute("open");
  expect(screen.getByRole("button", { name: "Run journey" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Journey name"), {
    target: { value: "Hotel search, revised" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save journey" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("r2"));
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "project",
      journeyId: goal._id,
      scenarioId: "s1",
      expectedHeadRevision: 1,
      goalCompletion: original.goalCompletion,
      content: {
        ...original.content,
        caseDefinition: {
          ...original.content.caseDefinition,
          title: "Hotel search, revised",
        },
      },
    }),
  );
  expect(original.content.caseDefinition.title).toBe("Hotel search");
  expect(save).toHaveBeenCalledTimes(1);
});

it("retries an uncertain save with the same key and preserves drafts on conflict", async () => {
  save.mockRejectedValue(
    Object.assign(
      new Error(
        "[CONVEX M(testSuites:saveEvalScenarioRevision)] [Request ID: synthetic] Server Error\nUncaught ConvexError: Scenario changed.\n at handler (convex/lib/example.ts:1:1)",
      ),
      {
        data: "Scenario changed. Reload the latest revision before saving.",
      },
    ),
  );
  render(
    <ScenarioEditor
      projectId="project"
      goal={goal}
      revision={original}
      persona={persona}
      onBack={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("Journey name"), {
    target: { value: "Keep my draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save journey" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Journey changed. Copy your draft",
  );
  expect(screen.getByRole("alert")).not.toHaveTextContent(
    /CONVEX|Convex|Request ID|example.ts|Scenario/,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save journey" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[0][0]).toEqual(save.mock.calls[1][0]);
  expect(screen.getByLabelText("Journey name")).toHaveValue("Keep my draft");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save journey" }),
    ).not.toBeDisabled(),
  );
  fireEvent.change(screen.getByLabelText("Journey name"), {
    target: { value: "Changed draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save journey" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(3));
  expect(save.mock.calls[2][0].idempotencyKey).not.toBe(
    save.mock.calls[0][0].idempotencyKey,
  );
});
