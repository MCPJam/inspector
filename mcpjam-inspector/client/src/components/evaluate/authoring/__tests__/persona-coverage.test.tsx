import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { PersonaCoverage } from "../persona-coverage";
import type { Goal, ScenarioHead } from "../authoring-api";

const mutation = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({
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
) {
  return (
    <MemoryRouter initialEntries={[base + path]}>
      <PersonaCoverage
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
beforeEach(() => {
  mutation.mockReset();
  openEditor.mockClear();
  loadMore.mockClear();
});
it("groups equal goals without merging IDs, including two from one persona", async () => {
  const user = userEvent.setup();
  render(panel());
  expect(screen.getByText("By persona")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await user.click(screen.getByText("By goal"));
  expect(screen.getByRole("heading", { name: "Find deals" })).toBeVisible();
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
it("waits for the last page, even under Gaps, and keeps possible tool gaps distinct", () => {
  const { rerender } = render(panel(undefined, "CanLoadMore"));
  expect(screen.queryByText("No Journey")).toBeNull();
  expect(screen.getAllByText("Checking Journeys…")).toHaveLength(2);
  expect(
    screen.getAllByRole("button", { name: "New Journey" })[0],
  ).toBeDisabled();
  fireEvent.click(screen.getByText("Gaps"));
  expect(screen.getByText("Possible tool gap")).toBeVisible();
  expect(screen.queryByText("Bob")).toBeNull();
  fireEvent.click(screen.getByText("Load more Journeys"));
  expect(loadMore).toHaveBeenCalledWith(50);
  rerender(panel(undefined, "LoadingMore"));
  expect(screen.queryByText("No Journey")).toBeNull();
  rerender(
    panel(undefined, "Exhausted", [
      head,
      { ...head, scenarioId: "s2", journeyId: "g2" },
    ]),
  );
  expect(screen.getByText("No Journey")).toBeVisible();
  expect(screen.getByText("Possible tool gap")).toBeVisible();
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
  render(panel("?tab=coverage&by=goal&gaps=1"));
  await user.type(screen.getByRole("searchbox"), "Ann");
  expect(screen.queryByText("Bob")).toBeNull();
  screen.getByRole("link", { name: "Ann" }).focus();
  await user.keyboard("{Enter}");
  expect(
    screen.getByRole("heading", { name: "Persona profile" }),
  ).toBeVisible();
  expect(screen.getByText("Review forecast")).toBeVisible();
  expect(screen.queryByText("Bob")).toBeNull();
  await user.click(screen.getByText("Back to Coverage"));
  expect(screen.getByRole("searchbox")).toHaveValue("Ann");
  expect(screen.getByText("By goal")).toHaveAttribute("aria-checked", "true");
  expect(screen.getByText("Gaps")).toHaveAttribute("aria-checked", "true");
});
it("patches only edited fields and leaves a denied goal edit open for retry", async () => {
  render(panel("/personas?persona=one"));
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
});
it("uses the saved persona ID after creation, then creates a goal for that persona", async () => {
  const { rerender } = render(panel("/personas", "Exhausted", [], [], []));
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
      base + "/personas?persona=one",
    ),
  );
  rerender(panel("/personas", "Exhausted", [], people, []));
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
