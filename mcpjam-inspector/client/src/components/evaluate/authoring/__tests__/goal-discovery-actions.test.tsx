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
