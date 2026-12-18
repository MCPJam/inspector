import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import {
  createMemoryRouter,
  Link,
  MemoryRouter,
  useLocation,
} from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PersonaCoverage } from "../persona-coverage";
import { Candidate } from "../goal-discovery-review";
import { EvalsAuthoring } from "../evals-authoring";
import type { Goal, ScenarioHead } from "../authoring-api";

const mutation = vi.hoisted(() => vi.fn());
vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: { id: "member" } }),
}));
vi.mock("@/hooks/useEvalsPreview", () => ({
  useEvalsPreviewStatus: () => ({ enabled: true }),
}));
vi.mock("../scenario-editor", () => ({
  ScenarioEditor: ({
    onBack,
    onSaved,
  }: React.ComponentProps<
    typeof import("../scenario-editor").ScenarioEditor
  >) => (
    <>
      <button onClick={() => onSaved("r5")}>Save revision</button>
      <button onClick={onBack}>Back</button>
    </>
  ),
}));
vi.mock("convex/react", () => ({
  useAction: () => vi.fn(),
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
    switch (getFunctionName(ref)) {
      case "personas:listPersonas":
        return people;
      case "journeys:listJourneysByProject":
        return goals;
      default:
        return [];
    }
  },
  useQueries: ({
    result,
  }: {
    result?: { query: Parameters<typeof getFunctionName>[0] };
  }) =>
    result
      ? {
          result:
            getFunctionName(result.query) === "journeys:listCoverageBenchmarks"
              ? []
              : { journeyId: "g1" },
        }
      : {},
  usePaginatedQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) =>
    getFunctionName(ref) === "journeys:getProjectCoverage"
      ? { results: coverage(args), status: evidenceStatus }
      : { results: [head], status: "Exhausted" },
  useMutation:
    (ref: Parameters<typeof getFunctionName>[0]) => (patch: unknown) =>
      mutation(getFunctionName(ref), patch),
}));
const projectId = "k5700000000000000000000000a";
const base = `/p/${projectId}/evaluate/preview`;
const people = [
  {
    _id: "one",
    personaId: "ann",
    name: "Ann",
    role: "Seller",
    notes: "Tracks revenue",
  },
  {
    _id: "two",
    personaId: "bob",
    name: "Bob",
    role: "Buyer",
    notes: "Checks stock",
  },
];
const goals: Goal[] = [
  {
    _id: "g1",
    personaRefId: "one",
    goal: "Find deals",
    possibleGap: true,
    sources: [{ url: "https://example.org/docs", title: "Deal docs" }],
  },
  { _id: "g2", personaRefId: "two", goal: "Find deals" },
  { _id: "g3", personaRefId: "two", goal: "Find deals" },
];
const head: ScenarioHead = {
  scenarioId: "s1",
  journeyId: "g1",
  revisionId: "r4",
  revision: 4,
  title: "Review forecast",
};
const openEditor = vi.fn();
const loadMore = vi.fn();
const coverage = vi.fn();
let evidenceStatus = "Exhausted";
function Path() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}
function panel(
  path = "?tab=coverage",
  status: "CanLoadMore" | "LoadingMore" | "Exhausted" = "Exhausted",
  results = [head],
  personas = people,
  items = goals,
  benchmarkIds: string[] = [],
) {
  return (
    <MemoryRouter initialEntries={[base + path]}>
      <PersonaCoverage
        benchmarkIds={benchmarkIds}
        projectId={projectId}
        personas={personas}
        goals={items}
        clients={[{ hostId: "client", name: "Desktop" }]}
        scenarios={{ results, status, loadMore }}
        openEditor={openEditor}
      />
      <Path />
    </MemoryRouter>
  );
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  evidenceStatus = "Exhausted";
  coverage.mockReset().mockReturnValue([]);
  mutation.mockReset();
  openEditor.mockClear();
  loadMore.mockClear();
});
it.each([
  "/personas?benchmark=b1&persona=one&from=coverage&by=goal&gaps=1&q=Ann",
  "?tab=coverage&benchmark=b1&by=goal&gaps=1&q=Ann",
])(
  "keeps the exact panel URL through Journey open, save and Back: %s",
  (path) => {
    vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
    render(
      <MemoryRouter initialEntries={[base + path]}>
        <EvalsAuthoring projectId={projectId} />
        <Path />
      </MemoryRouter>,
    );
    if (path.startsWith("?")) fireEvent.click(screen.getByText("View Journeys"));
    fireEvent.click(screen.getByText("Review forecast"));
    const url = () => screen.getByRole("status").textContent;
    expect(url()).toBe(base + path + "&goal=g1&revision=r4");
    fireEvent.click(screen.getByText("Save revision"));
    expect(url()).toBe(base + path + "&goal=g1&revision=r5");
    fireEvent.click(screen.getByText("Back"));
    expect(url()).toBe(base + path);
    expect(
      screen.getByText(path.startsWith("?") ? "Gaps" : "Persona profile"),
    ).toBeVisible();
  },
);
it("lets an author add a first goal without counting empty profiles as gaps", () => {
  render(panel(undefined, "Exhausted", [], people, []));
  fireEvent.click(screen.getByText("New goal"));
  fireEvent.click(screen.getByRole("button", { name: "Add Ann" }));
  expect(screen.getByRole("dialog")).toHaveAccessibleName("New goal for Ann");
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("Gaps"));
  expect(screen.queryByText("Ann")).toBeNull();
  expect(screen.queryByText("No Journey")).toBeNull();
});
it("groups only explicit references and keeps evidence and Benchmark grades separate", () => {
  const row = {
    goalId: "g1",
    projectGoalId: "g1",
    ui: [
      {
        status: "observed",
        observedAt: 1720000000000,
        url: "https://docs.example.org/ui",
      },
    ],
    api: [{ status: "possibleGap", scope: "List deals" }],
    mcp: [],
    journeyIds: ["s1"],
    results: ["North", "South"].map((name, i) => ({
      benchmarkId: name,
      benchmarkName: name,
      journeyId: "s1",
      revisionId: i ? head.revisionId : "r3",
      revision: i ? head.revision : 3,
      environmentName: i ? "Sandbox" : "Staging",
      status: "graded",
      met: i,
      graded: 1,
      iterations: [
        {
          runId: name,
          caseId: "case1",
          iterationId: "it1",
          passed: !!i,
          observedAt: 1720000000000,
        },
      ],
    })),
  };
  coverage.mockReturnValue([
    row,
    { ...row, goalId: "g2", results: [], ui: [], api: [] },
  ]);
  const { rerender } = render(panel());
  expect(coverage).toHaveBeenCalledWith({ projectId, benchmarkIds: [] });
  expect(screen.queryByText("North")).toBeNull();
  expect(screen.getAllByRole("heading", { name: "Find deals" })).toHaveLength(
    2,
  );
  expect(
    screen.getByRole("link", { name: "docs.example.org" }),
  ).toHaveAttribute("href", "https://docs.example.org/ui");
  expect(screen.getByText("Gap flagged").closest("tr")).toHaveTextContent(
    /UIObserved.*APIGap flagged.*MCPUnknown/,
  );
  const ids = ["North", "South"];
  rerender(panel(undefined, "Exhausted", [head], people, goals, ids));
  expect(coverage).toHaveBeenLastCalledWith({ projectId, benchmarkIds: ids });
  expect(screen.getByText("0/1 met").closest("td")).toHaveTextContent(
    /North.*older pin.*Staging/,
  );
  expect(screen.getByText("1/1 met").closest("td")).toHaveTextContent(
    /South.*Sandbox/,
  );
  expect(screen.getByText("Staging")).not.toBeVisible();
  fireEvent.click(screen.getAllByText("Details")[0]);
  expect(screen.getByText("Staging")).toBeVisible();
  expect(screen.getByText("Staging").closest("td")).not.toHaveTextContent(
    head.title,
  );
  expect(screen.getByText("Sandbox").closest("td")).toHaveTextContent(
    head.title,
  );
  expect(
    screen.getByText(/Iteration 1: Not met/).getAttribute("href"),
  ).toContain("/runs/North/cases/case1/iterations/it1?previewTab=benchmarks&benchmark=North");
  expect(screen.getAllByText("1 Journey")).toHaveLength(1);
});
it("explains an ungraded iteration only in Details and links to its checks", () => {
  coverage.mockReturnValue([
    {
      goalId: "g1",
      projectGoalId: "g1",
      ui: [],
      api: [],
      mcp: [],
      results: [
        {
          benchmarkId: "b1",
          benchmarkName: "North",
          status: "noGrade",
          met: 0,
          graded: 0,
          iterations: [
            {
              runId: "run1",
              caseId: "case1",
              iterationId: "it1",
              observedAt: 1720000000000,
            },
          ],
        },
      ],
    },
  ]);
  render(panel(undefined, "Exhausted", [head], people, [goals[0]], ["b1"]));
  expect(screen.getByText("No grade")).toBeVisible();
  const message = screen.getByText(
    "No goal grade for this iteration. Open the run to see its checks.",
  );
  expect(message).not.toBeVisible();
  fireEvent.click(screen.getByText("Details"));
  expect(message).toBeVisible();
  expect(
    screen
      .getByRole("link", { name: /Iteration 1: No grade/ })
      .getAttribute("href"),
  ).toContain("/runs/run1/cases/case1/iterations/it1?previewTab=benchmarks&benchmark=b1");
  expect(screen.queryByText(/\d+\/\d+ met/)).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: /Iteration 1: No grade/ }));
  expect(screen.getByRole("status")).toHaveTextContent(
    `/p/${projectId}/evaluate/suite/b1/runs/run1/cases/case1/iterations/it1?previewTab=benchmarks&benchmark=b1`,
  );
});
it.each([0, 1, 2, 8])(
  "aligns %i selected Benchmarks with the evidence columns",
  (count) => {
    const ids = Array.from({ length: count }, (_, i) => `Plan ${i}`);
    coverage.mockReturnValue([
      {
        goalId: "g1",
        projectGoalId: "g1",
        ui: [],
        api: [],
        mcp: [],
        results: ids
          .map((id, i) => ({
            benchmarkId: id,
            benchmarkName: id,
            iterations: [],
            status: i ? "notPinned" : "noGrade",
          }))
          .reverse(),
      },
    ]);
    render(panel(undefined, "Exhausted", [head], people, [goals[0]], ids));
    const table = screen.getByRole("table");
    expect(table.parentElement).toHaveClass("overflow-x-auto");
    expect(
      screen.getAllByRole("columnheader").map((cell) => cell.textContent),
    ).toEqual(["Goal / persona", "UI", "API", "MCP", "Journeys", ...ids]);
    expect(screen.getAllByText("Find deals")).toHaveLength(1);
    expect(screen.queryByText("MCP tool")).toBeNull();
    const cells = screen.getAllByRole("cell");
    expect(cells).toHaveLength(4 + count);
    expect(cells[2]).toHaveTextContent("Unknown");
    if (count) expect(cells[4]).toHaveTextContent("No grade");
    if (count > 1) expect(cells[5]).toHaveTextContent("Not pinned");
  },
);
it("defaults to distinct goal IDs even for matching titles under one persona", async () => {
  const user = userEvent.setup();
  render(panel());
  expect(screen.getByText("By goal")).toHaveAttribute("aria-checked", "true");
  expect(screen.getAllByRole("heading", { name: "Find deals" })).toHaveLength(
    3,
  );
  await user.click(screen.getByText("By persona"));
  expect(screen.getByRole("status")).toHaveTextContent("by=persona");
  await user.click(screen.getByText("By goal"));
  expect(screen.getAllByRole("link", { name: "Bob" })).toHaveLength(2);
  await user.click(screen.getAllByRole("button", { name: "New Journey" })[1]);
  expect(openEditor).toHaveBeenCalledWith("g3");
  await user.click(screen.getByRole("button", { name: "View Journeys" }));
  expect(screen.getByRole("link", { name: "Deal docs" })).toHaveAttribute(
    "href",
    "https://example.org/docs",
  );
  await user.click(screen.getByRole("button", { name: /Review forecast/ }));
  expect(openEditor).toHaveBeenCalledWith("g1", "r4");
});
it("does not rule out gaps when the evidence page is missing", () => {
  evidenceStatus = "CanLoadMore";
  const view = () => panel("?tab=coverage&gaps=1", "Exhausted", [head], people, [
    { ...goals[0], possibleGap: false },
  ]);
  const { rerender } = render(view());
  expect(screen.queryByText("No known gaps.")).toBeNull();
  expect(screen.getByText("Load more evidence to check for gaps.")).toBeVisible();
  evidenceStatus = "LoadingMore";
  rerender(view());
  expect(screen.getByText("Checking evidence…")).toBeVisible();
  evidenceStatus = "Exhausted";
  coverage.mockReturnValue([{ goalId: "g1", ui: [], api: [], mcp: [], results: [] }]);
  rerender(view());
  expect(screen.getByText("No known gaps.")).toBeVisible();
});

it("waits for the last page, even under Gaps, and keeps possible tool gaps distinct", () => {
  const { rerender } = render(panel(undefined, "CanLoadMore"));
  expect(screen.queryByText("No Journey")).toBeNull();
  expect(screen.getAllByText("More to check")).toHaveLength(2);
  expect(screen.queryByText("Checking Journeys…")).toBeNull();
  expect(screen.getByText("Load more Journeys").parentElement).toContainElement(
    screen.getByText("Gaps"),
  );
  expect(
    screen.getAllByRole("button", { name: "New Journey" })[0],
  ).toBeDisabled();
  fireEvent.click(screen.getByText("Gaps"));
  expect(screen.getByText("Tool gap flagged")).toBeVisible();
  fireEvent.click(screen.getByText("View Journeys"));
  fireEvent.click(screen.getByText("New Journey"));
  expect(openEditor).toHaveBeenCalledWith("g1");
  fireEvent.click(screen.getByText("Hide Journeys"));
  expect(screen.queryByText("Bob")).toBeNull();
  fireEvent.click(screen.getByText("Load more Journeys"));
  expect(loadMore).toHaveBeenCalledWith(50);
  rerender(panel(undefined, "LoadingMore"));
  expect(screen.getByText("Loading Journeys…")).toBeDisabled();
  expect(screen.queryByText("Load more Journeys")).toBeNull();
  expect(screen.queryByText("No Journey")).toBeNull();
  rerender(
    panel(undefined, "Exhausted", [
      head,
      { ...head, scenarioId: "s2", journeyId: "g2" },
    ]),
  );
  expect(screen.getByText("No Journey")).toBeVisible();
  expect(screen.getByText("Tool gap flagged")).toBeVisible();
  expect(screen.getByText("1 Journey")).toBeVisible();
  fireEvent.click(screen.getByText("New Journey"));
  expect(openEditor).toHaveBeenCalledWith("g3");
});
it("retains an archived persona's goals and revision without offering a new Journey", () => {
  render(panel(undefined, "Exhausted", [head], [], [goals[0]]));
  expect(screen.getByText("Unavailable persona")).toBeVisible();
  fireEvent.click(screen.getByText("View Journeys"));
  fireEvent.click(screen.getByText("Review forecast"));
  expect(openEditor).toHaveBeenCalledWith("g1", "r4");
  expect(screen.queryByText("New Journey")).toBeNull();
});
it("opens the full profile by keyboard and returns to filtered coverage", async () => {
  const user = userEvent.setup();
  render(panel("?tab=coverage&benchmark=b1&by=goal&gaps=1"));
  await user.type(screen.getByRole("searchbox"), "Ann");
  expect(screen.queryByText("Bob")).toBeNull();
  screen.getByRole("link", { name: "Ann" }).focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("status")).toHaveTextContent(
    "/personas?benchmark=b1&by=goal&gaps=1&q=Ann&persona=one&from=coverage",
  );
  expect(
    screen.getByRole("heading", { name: "Persona profile" }),
  ).toBeVisible();
  expect(screen.getByText("Review forecast")).toBeVisible();
  expect(screen.queryByText("Bob")).toBeNull();
  await user.click(screen.getByText("Back to Coverage"));
  expect(screen.getByRole("status")).toHaveTextContent(
    "?tab=coverage&benchmark=b1&by=goal&gaps=1&q=Ann",
  );
  expect(screen.getByRole("searchbox")).toHaveValue("Ann");
  expect(screen.getByText("By goal")).toHaveAttribute("aria-checked", "true");
  expect(screen.getByText("Gaps")).toHaveAttribute("aria-checked", "true");
});
it("expands saved Journeys when opening a profile from By persona", () => {
  render(panel("?tab=coverage&by=persona"));
  expect(screen.queryByText("Review forecast")).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Ann" }));
  expect(screen.getByText("Review forecast")).toBeVisible();
});
it("keeps the caret when inserting text before an existing Coverage query", async () => {
  const user = userEvent.setup();
  renderWorkspace("?tab=coverage&q=renewals");
  await user.click(screen.getByRole("searchbox"));
  await user.keyboard("{Home}XY");
  expect(screen.getByRole("searchbox")).toHaveValue("XYrenewals");
});
function renderWorkspace(path = "/personas?benchmark=b1&persona=one") {
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <>
            <Link to={base}>Benchmarks</Link>
            <EvalsAuthoring projectId={projectId} />
          </>
        ),
      },
    ],
    { initialEntries: [base + "?tab=coverage&benchmark=b1", base + path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}
it.each([
  ["Name", 120],
  ["Role", 120],
  ["Use cases and context", 2000],
] as const)("blocks oversized profile %s without dropping the draft", (label, limit) => {
  renderWorkspace();
  const field = screen.getByLabelText(label);
  fireEvent.change(field, { target: { value: "a".repeat(limit + 1) } });
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(field).toHaveAccessibleDescription(/Shorten/);
  expect(field).toHaveValue("a".repeat(limit + 1));
  expect(screen.getByText("Save changes")).toBeDisabled();
  fireEvent.change(field, { target: { value: "a".repeat(limit) } });
  expect(screen.getByText("Save changes")).toBeEnabled();
  expect(mutation).not.toHaveBeenCalled();
});
it("guards drafts on Journey open, Back, tab change, history and reload until discarded", async () => {
  const router = renderWorkspace();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const notes = screen.getByLabelText("Use cases and context");
  fireEvent.change(notes, { target: { value: "Draft notes" } });
  fireEvent.click(screen.getByText("Review forecast"));
  fireEvent.click(screen.getByText("New Journey"));
  fireEvent.click(screen.getByText("Back to Personas"));
  fireEvent.click(screen.getByRole("link", { name: "Benchmarks" }));
  await act(async () => {
    await router.navigate(-1);
  });
  expect(confirm).toHaveBeenCalledTimes(5);
  expect(notes).toHaveValue("Draft notes");
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(false);
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByText("Review forecast"));
  fireEvent.click(await screen.findByText("Back"));
  expect(await screen.findByLabelText("Use cases and context")).toHaveValue(
    people[0].notes,
  );
});
it("blocks opening a Journey while the profile is saving", async () => {
  renderWorkspace();
  const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
  const pending = Promise.withResolvers<void>();
  mutation.mockReturnValueOnce(pending.promise);
  fireEvent.change(screen.getByLabelText("Role"), {
    target: { value: "Analyst" },
  });
  fireEvent.click(screen.getByText("Save changes"));
  fireEvent.click(screen.getByText("New Journey"));
  expect(alert).toHaveBeenCalledWith(
    "Wait for your persona changes to finish saving.",
  );
  expect(screen.queryByText("Save revision")).toBeNull();
  await act(async () => pending.resolve());
  fireEvent.click(screen.getByText("New Journey"));
  expect(await screen.findByText("Save revision")).toBeVisible();
});
it("patches only edited fields and leaves a denied goal edit open for retry", async () => {
  const router = renderWorkspace();
  fireEvent.change(screen.getByLabelText("Role"), {
    target: { value: "Analyst" },
  });
  fireEvent.click(screen.getByText("Save changes"));
  await waitFor(() =>
    expect(mutation).toHaveBeenCalledWith("personas:updatePersona", {
      personaRefId: "one",
      role: "Analyst",
    }),
  );
  fireEvent.click(screen.getByText("Edit goal"));
  expect(screen.queryByText("Client")).toBeNull();
  mutation.mockRejectedValueOnce(
    new Error(
      "[CONVEX M(journeys:updateJourney)] [Request ID: 1234567890abcdef] Server Error",
    ),
  );
  fireEvent.change(screen.getByLabelText("Goal"), {
    target: { value: "Find renewals" },
  });
  fireEvent.click(screen.getByText("Save goal"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't save this goal. Try again. (ref 1234567890abcdef)",
  );
  expect(screen.getByLabelText("Goal")).toHaveValue("Find renewals");
  fireEvent.click(screen.getByText("Save goal"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(mutation).toHaveBeenLastCalledWith("journeys:updateJourney", {
    journeyRefId: "g1",
    goal: "Find renewals",
  });
  expect(router.state.location.search).toBe("?benchmark=b1&persona=one");
});
it("uses the saved persona ID after creation, then creates a goal for that persona", async () => {
  const { rerender } = render(
    panel("/personas?benchmark=b1", "Exhausted", [], [], []),
  );
  mutation.mockResolvedValueOnce(people[0]);
  fireEvent.click(screen.getByText("New persona"));
  for (const [label, value] of [
    ["Name", "Ann"],
    ["Role", "Seller"],
    ["Background", "Tracks revenue"],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByText("Save persona"));
  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent(
      base + "/personas?benchmark=b1&persona=one",
    ),
  );
  rerender(panel("/personas", "Exhausted", [], people, []));
  expect(screen.getByText("Back to Personas").closest("a")).toHaveAttribute(
    "href",
    base + "/personas?benchmark=b1",
  );
  fireEvent.click(screen.getByText("New goal"));
  fireEvent.change(screen.getByLabelText("Goal"), {
    target: { value: "Find deals" },
  });
  fireEvent.click(screen.getByText("Save goal"));
  await waitFor(() =>
    expect(mutation).toHaveBeenLastCalledWith("journeys:createJourney", {
      projectId,
      personaRefId: "one",
      goal: "Find deals",
      hostIds: ["client"],
      config: { sessionsPerTarget: 1, maxTurns: 10 },
    }),
  );
});

it("opens goal discovery from Coverage without starting a search", () => {
  renderWorkspace("?tab=coverage");
  fireEvent.click(screen.getByRole("button", { name: "Explore goals" }));
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(screen.getByRole("button", { name: "Search public pages" })).toBeDisabled();
});

it.each(["goal", "persona"])(
  "offers one manual entry alongside Explore on Coverage by %s",
  (by) => {
    renderWorkspace("?tab=coverage&by=" + by);
    expect(screen.getByRole("button", { name: "Add goal" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Explore goals" })).toBeVisible();
    expect(screen.queryAllByRole("button", { name: "New goal" })).toHaveLength(0);
  },
);

it("does not confirm an edited goal with its original wording", () => {
  const item = { id: "s1", goal: "Export events", matches: [], sources: [] };
  const scope = { projectId, requestId: "r1" };
  const review = {
    personaId: "one",
    outcome: "manual",
    matching: "unknown",
    inventory: "unknown",
    suggestions: [item],
    goals: [],
    observations: [],
    sources: [],
    decisions: [],
  };
  const { rerender } = render(
    <Candidate item={item} scope={scope} review={review} />,
  );
  fireEvent.change(screen.getByLabelText("Goal to save"), {
    target: { value: "Export events with timestamps" },
  });
  const decisions = [{ suggestionId: item.id, goalId: "g1" }];
  rerender(
    <Candidate item={item} scope={scope} review={{ ...review, decisions }} />,
  );
  expect(screen.getByRole("status")).toHaveTextContent(/^Saved$/);
});

it.each(["Add goal", "Explore goals"])(
  "returns focus to %s after Escape",
  async (label) => {
    const user = userEvent.setup();
    renderWorkspace("?tab=coverage");
    const trigger = screen.getByRole("button", { name: label });
    await user.click(trigger);
    expect(screen.getByRole("dialog")).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  },
);

it("keeps saved HTTP citations readable but not clickable", () => {
  const url = "http://example.org/legacy";
  render(panel(undefined, "Exhausted", [head], people, [
    { ...goals[0], sources: [{ title: "Legacy docs", url }] },
  ]));
  fireEvent.click(screen.getByText("View Journeys"));
  expect(screen.getByText(/Legacy docs/)).toHaveTextContent(url);
  expect(screen.queryByRole("link", { name: /Legacy docs/ })).toBeNull();
});
