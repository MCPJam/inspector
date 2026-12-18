import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { GoalDiscoveryActions } from "../goal-discovery-actions";
import type { Scope } from "../goal-discovery-api";

const explore = vi.fn();
const read = vi.fn();
let member = "member";
const ann = { _id: "one", name: "Ann", role: "Buyer" };
const bob = { _id: "two", name: "Bob", role: "Seller" };
let people = [ann, bob];
vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: { id: member } }),
}));
vi.mock("convex/react", () => ({
  useAction: () => explore,
  useQuery: () => people,
  useQueries: ({ review }: { review?: { args: Scope } }) =>
    review ? { review: read(review.args) } : {},
}));

const result = {
  personaId: ann._id,
  sources: [],
  suggestions: [],
  outcome: "complete",
};
beforeEach(() => {
  people = [ann, bob];
  member = "member";
  read.mockReset().mockReturnValue(result);
  explore.mockReset();
  sessionStorage.clear();
});
const actions = () => <GoalDiscoveryActions projectId="project" />;
it("keeps the submitted persona when the list changes during review", async () => {
  const view = render(actions());
  fireEvent.click(screen.getByText("Add goal"));
  fireEvent.change(screen.getByLabelText("Goal"), {
    target: { value: "Find deals" },
  });
  fireEvent.click(screen.getByText("Review goal"));
  await screen.findByText(/saved for Ann/);
  people = [bob, ann];
  view.rerender(actions());
  expect(screen.getByText(/saved for Ann/)).toBeVisible();
  read.mockReturnValue({ ...result, personaId: bob._id });
  view.rerender(actions());
  expect(screen.getByText(/saved for Bob/)).toBeVisible();
});

function startSearch() {
  fireEvent.click(screen.getByText("Explore goals"));
  fireEvent.change(screen.getByLabelText("Public product"), {
    target: { value: "Cloud Notes" },
  });
  fireEvent.change(screen.getByLabelText("Public domain"), {
    target: { value: "notes.example.com" },
  });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Search public pages"));
}

it.each(["complete", "unavailable", "interrupted"])(
  "resumes only the pending member/project read and clears %s",
  (outcome) => {
    let stored = "";
    explore.mockImplementation(() => {
      stored = JSON.stringify(sessionStorage);
      return new Promise(() => {});
    });
    const view = render(actions());
    startSearch();
    expect(explore).toHaveBeenCalledTimes(1);
    const { requestId } = explore.mock.calls[0][0];
    expect(stored).toContain(requestId);
    expect(stored).not.toMatch(/Cloud Notes|notes.example.com|publicProduct/);
    view.unmount();
    member = "other";
    const other = render(actions());
    fireEvent.click(screen.getByText("Explore goals"));
    expect(screen.getByLabelText("Public product")).toHaveValue("");
    member = "member";
    other.rerender(<GoalDiscoveryActions projectId="other" />);
    expect(read).not.toHaveBeenCalled();
    other.unmount();
    const manual = render(actions());
    fireEvent.click(screen.getByText("Add goal"));
    expect(screen.getByLabelText("Goal")).toBeEnabled();
    manual.unmount();
    read.mockReturnValue({ ...result, outcome: "searching" });
    const reload = render(actions());
    fireEvent.click(screen.getByText("Explore goals"));
    expect(read).toHaveBeenCalledWith({ projectId: "project", requestId });
    expect(screen.getByText(/Searching public pages/)).toBeVisible();
    expect(JSON.stringify(sessionStorage)).toContain(requestId);
    read.mockReturnValue(
      outcome === "unavailable"
        ? new Error("unavailable")
        : { ...result, outcome },
    );
    reload.rerender(actions());
    expect(JSON.stringify(sessionStorage)).not.toContain(requestId);
    expect(explore).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Add manually"));
    expect(screen.getByLabelText("Goal")).toBeEnabled();
  },
);

it("carries the resumed persona into manual entry", () => {
  sessionStorage.setItem("pending-goal-search:member:project", "pending");
  read.mockReturnValue({ ...result, personaId: bob._id });
  render(actions());
  fireEvent.click(screen.getByText("Explore goals"));
  fireEvent.click(screen.getByText("Add manually"));
  fireEvent.change(screen.getByLabelText("Goal"), {
    target: { value: "Find orders" },
  });
  fireEvent.click(screen.getByText("Review goal"));
  expect(explore).toHaveBeenCalledWith(
    expect.objectContaining({ personaId: bob._id }),
  );
});
it("lets users correct a failed search without resubmitting it", async () => {
  explore.mockRejectedValue(new Error("Invalid domain"));
  read.mockReturnValue(new Error("Unavailable"));
  render(actions());
  startSearch();
  fireEvent.click(await screen.findByText("Edit search"));
  expect(screen.getByLabelText("Public product")).toHaveValue("Cloud Notes");
  expect(screen.getByLabelText("Public domain")).toHaveValue(
    "notes.example.com",
  );
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  expect(explore).toHaveBeenCalledTimes(1);
});
