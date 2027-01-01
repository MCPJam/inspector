import { act, fireEvent, render as mount, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useSearchParams } from "react-router";
import { PreviewNavigation, previewEditorSearch } from "../preview-navigation";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScenarioEditor } from "../scenario-editor";
import { EvalsAuthoring } from "../evals-authoring";
import { journeySources, readJourneySources, type Revision } from "../authoring-api";

const { save, query, useQueries } = vi.hoisted(() => ({ save: vi.fn(), query: vi.fn(), useQueries: vi.fn() }));
vi.mock("@/components/ui/sidebar", async (original) => ({
  ...(await original<object>()),
  useSidebar: () => ({ isMobile: false }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function render(element: React.ReactElement) {
  const router = createMemoryRouter([{ path: "*", element }], {
    initialEntries: ["/evaluate/preview?goal=goal-1&revision=r1"],
  });
  return { ...mount(<RouterProvider router={router} />), router };
}
vi.mock("@/hooks/useEvalsPreview", () => ({
  useEvalsPreviewStatus: () => ({ enabled: true }),
}));
vi.mock("@/lib/feature-flags", () => ({ useFeatureFlagEnabled: () => false }));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
    switch (getFunctionName(ref)) {
      case "users:getCurrentUser": return { _id: "member" };
      case "journeys:listJourneysByProject": return [goal];
      case "personas:listPersonas": return [persona];
      default: return [];
    }
  },
  usePaginatedQuery: () => ({ results: [], status: "Exhausted" }),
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

function EditorRoute() {
  const [params, setParams] = useSearchParams();
  const revision = params.get("revision");
  return (
    <>
      <PreviewNavigation projectId="project" access={{ preview: true, experiments: true }} />
      {revision && (
        <ScenarioEditor
          key={revision}
          projectId="project"
          goal={goal}
          revision={{ ...original, _id: revision }}
          persona={persona}
          onBack={() => setParams({})}
          onSaved={(id) => setParams(previewEditorSearch(params, goal._id, id), { replace: true })}
        />
      )}
    </>
  );
}

function editJourney() {
  const user = userEvent.setup();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
  const view = render(<EditorRoute />);
  const title = screen.getByLabelText("Journey name");
  fireEvent.change(title, { target: { value: "Edited journey" } });
  const exit = () => {
    screen.getByRole("link", { name: "Coverage" }).focus();
    return user.keyboard("{Enter}");
  };
  return { ...view, title, exit, user, confirm, alert };
}

it("keeps the draft on keyboard Cancel and leaves only after discard", async () => {
  const { title, exit, confirm, router } = editJourney();
  await exit();
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(title).toBeVisible();
  expect(title).toHaveValue("Edited journey");
  expect(router.state.location.search).toContain("revision=r1");
  confirm.mockReturnValue(true);
  await exit();
  expect(router.state.location.search).toBe("?tab=coverage");
  expect(title).not.toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
});

it("blocks exit during a save, permits its revision replace and guards subsequent edits", async () => {
  const pending = Promise.withResolvers<{ revisionId: string }>();
  save.mockReturnValue(pending.promise);
  const { user, exit, confirm, alert, router } = editJourney();
  await user.click(screen.getByRole("button", { name: "Save journey" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  await exit();
  expect(alert).toHaveBeenCalledOnce();
  expect(router.state.location.search).toContain("revision=r1");
  await act(async () => pending.resolve({ revisionId: "r2" }));
  expect(router.state.location.search).toContain("revision=r2");
  expect(router.state.historyAction).toBe("REPLACE");
  expect(confirm).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledOnce();
  await user.type(screen.getByLabelText("Journey name"), " again");
  await user.click(screen.getByRole("button", { name: "Back to Preview" }));
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Journey name")).toHaveValue("Hotel search again");
});

it("does not replace the destination after the editor unmounts mid-save", async () => {
  const pending = Promise.withResolvers<{ revisionId: string }>();
  save.mockReturnValue(pending.promise);
  const { user, unmount, router } = editJourney();
  const navigation = vi.spyOn(router, "navigate");
  await user.click(screen.getByRole("button", { name: "Save journey" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  unmount();
  await router.navigate("/other");
  await act(async () => pending.resolve({ revisionId: "r2" }));
  expect(router.state.location.pathname).toBe("/other");
  expect(navigation).toHaveBeenCalledTimes(1);
});

it("keeps the pin dialog open as Benchmark and case selections update the editor URL", async () => {
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
  const user = userEvent.setup();
  const suite = { _id: "travel", projectId: "project", name: "Travel" };
  useQueries.mockImplementation(({ result }) => {
    if (!result) return {};
    switch (getFunctionName(result.query)) {
      case "testSuites:getEvalScenarioRevision":
        return { result: {
          ...original,
          content: {
            ...original.content,
            caseDefinition: { ...original.content.caseDefinition, rubric: [] },
          },
        } };
      case "testSuites:getTestSuitesOverview": return { result: [{ suite }] };
      case "testSuites:getJourneyPin": return { result: null };
      default: return { result: [] };
    }
  });
  save.mockResolvedValue("new-case");
  const { router } = render(<EvalsAuthoring projectId="project" />);
  await user.click(screen.getByRole("button", { name: "Choose Benchmark" }));
  await user.click(screen.getByRole("combobox", { name: "Benchmark" }));
  await user.click(await screen.findByRole("option", { name: suite.name }));
  expect(router.state.location.search).toContain("benchmark=travel");
  expect(screen.getByRole("combobox", { name: "Benchmark" })).toHaveTextContent(suite.name);
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Add Journey" }));
  await waitFor(() => expect(router.state.location.search).toContain("case=new-case"));
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(save).toHaveBeenCalledOnce();
  await user.keyboard("{Escape}");
  const name = screen.getByLabelText("Journey name");
  await user.type(name, " draft");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const previous = "/evaluate/preview?goal=goal-1&revision=r1&benchmark=other";
  await act(async () => { await router.navigate(previous); });
  expect(confirm).toHaveBeenCalledOnce();
  expect(name).toHaveValue("Hotel search draft");
  expect(router.state.location.search).toContain("benchmark=travel");
  confirm.mockReturnValue(true);
  await act(async () => { await router.navigate(previous); });
  expect(router.state.location.search).toContain("benchmark=other");
  expect(screen.getByLabelText("Journey name")).toHaveValue("Hotel search");
});

it("warns which case data will be replaced before writing an explicitly selected pin", async () => {
  const benchmark = { _id: "benchmark", projectId: "project", name: "Mobile Benchmark" };
  const row = { _id: "case", testSuiteId: benchmark._id, title: "Mobile case", revisionNumber: 8 };
  useQueries.mockImplementation(({ result }) => {
    if (!result) return {};
    return { result: getFunctionName(result.query) === "testSuites:getTestSuitesOverview" ? [{ suite: benchmark }] : getFunctionName(result.query) === "testSuites:getJourneyPin" ? null : [row] };
  });
  query.mockResolvedValue(row);
  save.mockResolvedValue(row._id);
  const revision = { ...original, content: { ...original.content, caseDefinition: { ...original.content.caseDefinition, rubric: [] } } };
  render(<ScenarioEditor projectId="project" goal={goal} revision={revision} persona={persona} onBack={vi.fn()} onSaved={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Choose Benchmark" }));
  await user.click(screen.getByRole("combobox", { name: "Benchmark" }));
  await user.click(await screen.findByRole("option", { name: benchmark.name }));
  await user.click(screen.getByRole("button", { name: "Use a standalone test instead" }));
  await user.click(screen.getByRole("combobox", { name: "Standalone test" }));
  await user.click(await screen.findByRole("option", { name: row.title }));
  await user.click(screen.getByRole("button", { name: "Review test" }));
  expect(await screen.findByText(/This replaces the title/)).toHaveTextContent(
    "title, query, expected output, steps, input answers, tool approvals, intent, scenario, and negative test setting",
  );
  expect(getFunctionName(query.mock.calls[0][0])).toBe("testSuites:getTestCase");
  expect(query.mock.calls[0][1]).toEqual({ testCaseId: row._id, includeRevisionNumber: true });
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Replace test" }));
  expect(save).toHaveBeenCalledWith({ projectId: "project", suiteId: benchmark._id, revisionId: revision._id, target: {testCaseId: row._id, previous: null, expectedCaseRevisionNumber: 8 } });
});

it.each(["prompt", "tool-only"])("adds a saved %s Journey with a single confirmed write", async (kind) => {
  const onCaseSelected = vi.fn();
  const benchmark = { _id: "benchmark", projectId: "project", name: "First Benchmark" };
  useQueries.mockImplementation(({ result }) => !result ? {} : { result: getFunctionName(result.query) === "testSuites:getTestSuitesOverview" ? [{ suite: benchmark }] : getFunctionName(result.query) === "testSuites:getJourneyPin" ? null : [] });
  save.mockResolvedValue("new-case");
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
  await user.click(screen.getByRole("button", { name: "Choose Benchmark" }));
  expect(screen.getByRole("combobox", { name: "Benchmark" })).toHaveTextContent(benchmark.name);
  expect(screen.queryByRole("combobox", { name: "Case" })).toBeNull();
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", {name:"Add Journey"}));
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith({projectId:"project",suiteId:benchmark._id,revisionId:revision._id});
  expect(onCaseSelected).toHaveBeenLastCalledWith(benchmark._id,"new-case");
});

it("opens a saved tool call without dirtying its binding and blocks invalid arguments", async () => {
  const toolCall = { id: "t1", kind: "toolCall" as const, serverId: "stable-server", serverName: "Hotels", toolName: "search", arguments: { location: "Paris" } };
  const revision = { ...original, content: { ...original.content, caseDefinition: { title: "Hotel search", steps: [toolCall] } } };
  save.mockResolvedValue({ revisionId: "r2" });
  render(<ScenarioEditor projectId="project" goal={goal} revision={revision} persona={persona} onBack={vi.fn()} onSaved={vi.fn()} />);
  const saveButton = screen.getByRole("button", { name: "Save journey" });
  const pinButton = screen.getByRole("button", { name: "Choose Benchmark" });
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
