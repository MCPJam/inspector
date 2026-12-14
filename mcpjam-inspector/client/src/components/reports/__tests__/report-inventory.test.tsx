/**
 * Checkpoint 1: the inventory editor, its approval, and the approved
 * inventory shown while goals are drafted.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AT,
  MEMBERS,
  NOTES_SERVER,
  PROJECT_ID,
  after,
  answer,
  at,
  postedBody,
  view,
} from "./report-fixtures";

const data: Record<string, unknown> = {};
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (ref: never, args: unknown) =>
    args === "skip" ? undefined : data[getFunctionName(ref)],
}));

const state = vi.hoisted(() => ({ navigate: vi.fn(), authFetch: vi.fn() }));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => state.navigate,
}));
vi.mock("@/lib/session-token", () => ({ authFetch: state.authFetch }));
vi.mock("@/hooks/use-task-owner-id", () => ({
  useTaskOwnerId: () => "user_ada",
}));
vi.mock("@/hooks/useProjects", async (orig) => ({
  ...(await orig<object>()),
  useProjectMembers: () => ({ members: MEMBERS }),
}));

import { ReportPage } from "../ReportPage";

const CONTINUE = `/api/v1/projects/${PROJECT_ID}/reports/rep_1/continue`;

function show(report: unknown) {
  data["reports:get"] = report;
  return render(<ReportPage reportId="rep_1" projectId={PROJECT_ID} />);
}

beforeEach(() => {
  for (const key of Object.keys(data)) delete data[key];
  data["servers:getProjectServers"] = [NOTES_SERVER];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(after(5));
});

describe("checkpoint 1", () => {
  it("preserves local edits while the reviewer compares a newer saved plan", async () => {
    const initial = { ...at.inventoryReview(), planningRevision: 0, planning: null };
    const { rerender } = show(initial);
    await userEvent.click(within(screen.getByTestId("decide-feat_export_api")).getByRole("radio", { name: "Keep" }));
    expect(screen.getByText("Unsaved edits")).toBeInTheDocument();
    const inventory = { features: [{ id: "remote-feature", name: "Cloud sync", surface: "ui", sources: [{ url: "https://example.org/sync" }] }] };
    const remote = { ...initial, planningRevision: 1, planning: { step: "inventory_review", inventory, editedBy: "user_ada", editedAt: AT } };
    data["reports:get"] = remote;
    rerender(<ReportPage reportId="rep_1" projectId={PROJECT_ID} />);
    expect(screen.getByTestId("approve-checkpoint-1")).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Review the saved changes" }));
    expect(screen.getByTestId("inventory-row-remote-feature")).toHaveTextContent("Cloud sync");
    await userEvent.click(screen.getByRole("button", { name: "Keep my edits" }));
    expect(screen.getByTestId("decide-feat_export_api")).toBeInTheDocument();
    state.authFetch.mockImplementation(async () => answer({ ...remote, planningRevision: 2 }));
    await userEvent.click(screen.getByRole("button", { name: "Save planning edits" }));
    await waitFor(() => expect(postedBody(state.authFetch.mock.calls)).toMatchObject({
      action: "save", expectedPlanningRevision: 1, planning: { inventory: { features: expect.arrayContaining([
        expect.objectContaining({ id: "feat_export_api" }),
      ]) } },
    }));
  });

  it("keeps unsaved edits visible after a save fails and lets the reviewer retry", async () => {
    show({ ...at.inventoryReview(), planningRevision: 0, planning: null });
    await userEvent.click(within(screen.getByTestId("decide-feat_export_api")).getByRole("radio", { name: "Keep" }));
    state.authFetch.mockRejectedValueOnce(new Error("request failed"));
    await userEvent.click(screen.getByRole("button", { name: "Save planning edits" }));
    expect(await screen.findByText("Couldn't save your planning edits. Review them and try again.")).toBeInTheDocument();
    expect(screen.getByText("Your edits are still on this page.")).toBeInTheDocument();
    expect(screen.getByText("Unsaved edits")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save planning edits" })).toBeEnabled();
    expect(screen.queryByText(/Reload the report to see its latest changes/)).not.toBeInTheDocument();
  });

  const approve = () => screen.getByTestId("approve-checkpoint-1");

  it("says the search stopped and asks about features only unread pages describe", async () => {
    show(at.inventoryReview());
    const notice = screen.getByTestId("search-partial");
    expect(notice).toHaveTextContent("The search didn't read every page");
    expect(notice).toHaveTextContent("The search stopped at 15 seconds.");
    expect(notice).toHaveTextContent(
      "It didn't read acme-notes.example/changelog.",
    );
    expect(approve()).toBeDisabled();
    expect(
      screen.getByText("Keep or remove 1 feature first."),
    ).toBeInTheDocument();

    const decision = within(screen.getByTestId("decide-feat_export_api"));
    await userEvent.click(decision.getByRole("radio", { name: "Keep" }));
    expect(screen.getByTestId("decide-feat_export_api")).toHaveTextContent(
      "Export to PDF. Kept in the inventory",
    );
    expect(approve()).toBeEnabled();
  });

  it("changes surfaces, removes with undo, and approves one feature per surface", async () => {
    state.authFetch.mockImplementation(async () => answer(at.generation()));
    show(at.inventoryReview());
    await userEvent.click(
      within(screen.getByTestId("decide-feat_export_api")).getByRole("radio", {
        name: "Remove",
      }),
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Share a notebook on the MCP" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Remove Search notes" }),
    );
    expect(screen.getByTestId("inventory-row-feat_search_ui")).toHaveAttribute(
      "data-removed",
      "true",
    );
    expect(screen.getByTestId("checkpoint-1")).toHaveTextContent(
      "1 feature, 1 on the MCP server.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Undo removing Search notes" }),
    );
    expect(screen.getByTestId("checkpoint-1")).toHaveTextContent(
      "2 features, 2 on the MCP server.",
    );

    await userEvent.click(approve());
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(1));
    expect(state.authFetch.mock.calls[0][0]).toBe(CONTINUE);
    const body = postedBody(state.authFetch.mock.calls) as {
      inventory: { features: { id?: string; name: string; surface: string }[] };
    };
    expect(body).toMatchObject({ step: "inventory_review", action: "approve" });
    expect(
      body.inventory.features.map(({ id, name, surface }) => [
        id,
        name,
        surface,
      ]),
    ).toEqual([
      ["feat_search_ui", "Search notes", "ui"],
      ["feat_search_mcp", "Search notes", "mcp"],
      ["feat_share_ui", "Share a notebook", "ui"],
      [undefined, "Share a notebook", "mcp"],
    ]);
  });

  it("adds a feature by hand only with a link, then asks where it is", async () => {
    show(at.inventoryReview());
    const form = within(screen.getByTestId("add-feature"));
    await userEvent.click(form.getByRole("button", { name: "Add feature" }));
    expect(form.getByText("Enter the feature's name.")).toBeInTheDocument();
    expect(
      form.getByText("Add a link to a page that describes the feature."),
    ).toBeInTheDocument();

    await userEvent.type(form.getByLabelText("Feature"), "Templates");
    await userEvent.type(form.getByLabelText("Source link"), "not a link");
    await userEvent.click(form.getByRole("button", { name: "Add feature" }));
    expect(
      form.getByText("Enter a source link, such as https://example.com/help."),
    ).toBeInTheDocument();

    await userEvent.clear(form.getByLabelText("Source link"));
    await userEvent.type(
      form.getByLabelText("Source link"),
      "acme-notes.example/templates",
    );
    await userEvent.click(form.getByRole("button", { name: "Add feature" }));
    const row = within(screen.getByTestId("inventory-row-hand-1"));
    expect(row.getByText("Added by hand")).toBeInTheDocument();
    expect(
      row.getByRole("link", { name: "acme-notes.example/templates" }),
    ).toBeInTheDocument();
    expect(form.getByLabelText("Feature")).toHaveValue("");

    await userEvent.click(
      within(screen.getByTestId("decide-feat_export_api")).getByRole("radio", {
        name: "Keep",
      }),
    );
    expect(
      screen.getByText("Choose where Templates is: UI, API or MCP."),
    ).toBeInTheDocument();
    expect(screen.getByTestId("checkpoint-1")).toHaveTextContent(
      "Tick UI, API or MCP for each feature",
    );
    await userEvent.click(
      row.getByRole("checkbox", { name: "Templates on the UI" }),
    );
    expect(approve()).toBeEnabled();
  });

  it("asks for the inventory by hand when the search couldn't run", () => {
    show(
      view({
        step: "inventory_review",
        inventory: {
          features: [],
          outcome: "by_hand",
          outcomeReason: "The site refused the search.",
          writtenAt: AT,
        },
      }),
    );
    const notice = screen.getByTestId("search-by-hand");
    expect(notice).toHaveTextContent("Add the features from acme-notes.example by hand");
    expect(notice).toHaveTextContent("The site refused the search.");
    expect(
      screen.getByText(
        "No features yet. Add the ones the report should cover.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Add at least one feature first."),
    ).toBeInTheDocument();
  });

  it("shows why an approval failed", async () => {
    state.authFetch.mockImplementation(async () =>
      answer(
        { code: "conflict", message: "Checkpoint 1 was already approved." },
        409,
      ),
    );
    show(at.inventoryReview());
    await userEvent.click(
      within(screen.getByTestId("decide-feat_export_api")).getByRole("radio", {
        name: "Keep",
      }),
    );
    await userEvent.click(approve());
    expect(
      await screen.findByText("Couldn't approve the inventory. Check the features and try again."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Checkpoint 1 was already approved."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("offers Retry when MCPJam didn't answer", async () => {
    state.authFetch
      .mockImplementationOnce(async () => {
        throw new TypeError("Failed to fetch");
      })
      .mockImplementationOnce(async () => answer(at.generation()));
    show(at.inventoryReview());
    await userEvent.click(
      within(screen.getByTestId("decide-feat_export_api")).getByRole("radio", {
        name: "Keep",
      }),
    );
    await userEvent.click(approve());
    expect(
      await screen.findByText(
        "MCPJam didn't answer. Check your connection and try again.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText("Couldn't approve the inventory. Check the features and try again.")).toBeNull(),
    );
  });
});

describe("after checkpoint 1", () => {
  it("shows the approved inventory while goals are drafted", () => {
    show(at.generation());
    expect(screen.getByTestId("approved-inventory")).toHaveTextContent(
      "3 features approved at checkpoint 1, 1 on the MCP server.",
    );
  });
});
