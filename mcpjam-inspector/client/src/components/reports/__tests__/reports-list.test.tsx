/**
 * The Reports tab: the route behind `evaluation-reports`, the reports list
 * grouped by server, and the new report dialog.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MEMBERS,
  NOTES_SERVER,
  PROJECT_ID,
  TASKS_SERVER,
  after,
  answer,
  at,
  postedBody,
  summary,
} from "./report-fixtures";

const data: Record<string, unknown> = {};
const failures: Record<string, Error> = {};
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (ref: never, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (failures[name]) throw failures[name];
    return data[name];
  },
}));

const state = vi.hoisted(() => ({
  flag: true as boolean | undefined,
  projectId: "proj_1" as string | null,
  navigate: vi.fn(),
  authFetch: vi.fn(),
}));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: (key: string) =>
    key === "evaluation-reports" ? state.flag : undefined,
}));
vi.mock("@/lib/app-route-context", () => ({
  useAppRouteContext: () => ({ convexProjectId: state.projectId }),
}));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => state.navigate,
}));
vi.mock("@/components/routing/scoped-navigate", () => ({
  ScopedNavigate: ({ to }: { to: string }) => (
    <div data-testid="navigate" data-to={to} />
  ),
}));
vi.mock("@/lib/session-token", () => ({ authFetch: state.authFetch }));
vi.mock("@/hooks/use-task-owner-id", () => ({
  useTaskOwnerId: () => "user_ada",
}));
vi.mock("@/hooks/useProjects", async (orig) => ({
  ...(await orig<object>()),
  useProjectMembers: () => ({ members: MEMBERS }),
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => [
    { environmentId: "env_desktop", hostId: "host_desktop" },
  ],
}));
vi.mock("@/hooks/useClients", () => ({
  useHostList: () => ({
    hosts: [
      {
        hostId: "host_desktop",
        name: "claude",
        displayName: "Claude",
        hostStyle: "claude",
      },
    ],
    isLoading: false,
  }),
}));

import { ReportsRoute } from "../ReportsRoute";

function renderRoute(path = "/reports") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/reports" element={<ReportsRoute />} />
        <Route path="/reports/:reportId" element={<ReportsRoute />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  for (const key of Object.keys(data)) delete data[key];
  for (const key of Object.keys(failures)) delete failures[key];
  state.flag = true;
  state.projectId = PROJECT_ID;
  data["servers:getProjectServers"] = [NOTES_SERVER, TASKS_SERVER];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(after(3600));
});

describe("ReportsRoute", () => {
  it("sends people without the flag to Servers", () => {
    state.flag = false;
    renderRoute();
    expect(screen.getByTestId("navigate")).toHaveAttribute(
      "data-to",
      "/servers",
    );
  });

  it("shows nothing while the flag loads", () => {
    state.flag = undefined;
    const { container } = renderRoute();
    expect(container).toBeEmptyDOMElement();
  });

  it("asks for a project when there is none", () => {
    state.projectId = null;
    renderRoute();
    expect(screen.getByText("Reports need a project")).toBeInTheDocument();
  });

  it("opens one report at /reports/:reportId", () => {
    data["reports:get"] = at.coverage();
    renderRoute("/reports/rep_1");
    expect(screen.getByTestId("report-page")).toHaveAttribute(
      "data-step",
      "coverage",
    );
  });

  it("shows a failed read with a way to try again", () => {
    failures["reports:list"] = new Error(
      "You can't read this project's reports.",
    );
    renderRoute();
    expect(
      screen.getByText(/You can't read this project's reports/),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("reports-list")).toBeNull();
  });
});

describe("ReportsList", () => {
  it("shows a loading state", () => {
    renderRoute();
    expect(
      screen.getByRole("status", { name: "Loading reports" }),
    ).toBeInTheDocument();
  });

  it("explains reports when there are none, with one way to start", () => {
    data["reports:list"] = [];
    renderRoute();
    expect(screen.getByText("No reports yet")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "New report" })).toHaveLength(
      1,
    );
  });

  it("groups reports by server, newest first", () => {
    data["reports:list"] = [
      summary({
        reportId: "rep_old",
        createdAt: after(-86_400),
        step: "published",
        latestVersion: 2,
      }),
      summary({
        reportId: "rep_new",
        createdAt: after(60),
        step: "running",
        environmentIds: ["env_desktop"],
        createdBy: "user_ben",
      }),
      summary({
        reportId: "rep_tasks",
        serverId: TASKS_SERVER._id,
        step: "inventory_review",
      }),
      summary({
        reportId: "rep_gone",
        serverId: "srv_removed",
        step: "cancelled",
      }),
    ];
    renderRoute();

    const groups = screen.getAllByTestId(/^report-group-/);
    expect(groups.map((group) => group.dataset.testid)).toEqual([
      "report-group-srv_notes",
      "report-group-srv_tasks",
      "report-group-srv_removed",
    ]);
    expect(within(groups[0]).getByText("2 reports")).toBeInTheDocument();
    expect(within(groups[2]).getByText("Removed server")).toBeInTheDocument();

    const rows = screen
      .getAllByTestId(/^report-row-/)
      .map((row) => row.dataset.testid);
    expect(rows.slice(0, 2)).toEqual([
      "report-row-rep_new",
      "report-row-rep_old",
    ]);

    const running = within(screen.getByTestId("report-row-rep_new"));
    expect(
      running.getByText("Started by Ben Ortiz at 15:01"),
    ).toBeInTheDocument();
    expect(running.getByText("Running")).toBeInTheDocument();
    expect(running.getByText("Not published")).toBeInTheDocument();
    expect(running.getByLabelText("Claude")).toBeInTheDocument();

    const published = within(screen.getByTestId("report-row-rep_old"));
    expect(published.getByText("Version 2")).toBeInTheDocument();
    expect(published.getByText("None")).toBeInTheDocument();

    const review = within(screen.getByTestId("report-row-rep_tasks"));
    expect(review.getByText("Needs review")).toBeInTheDocument();
    expect(review.getByText("Checkpoint 1 of 3")).toBeInTheDocument();
    expect(review.getByText("Chosen at checkpoint 2")).toBeInTheDocument();
  });

  it("says when a launch failed", () => {
    data["reports:list"] = [
      summary({ step: "launching", launchError: "No credits left." }),
    ];
    renderRoute();
    expect(screen.getByText("Launch failed")).toBeInTheDocument();
  });

  it("filters by server, product, person and client", async () => {
    const user = userEvent.setup();
    data["reports:list"] = [
      summary({
        reportId: "rep_notes",
        environmentIds: ["env_desktop"],
        step: "running",
      }),
      summary({
        reportId: "rep_tasks",
        serverId: TASKS_SERVER._id,
        createdBy: "user_ben",
      }),
    ];
    renderRoute();
    const search = screen.getByRole("searchbox", { name: "Search reports" });

    await user.type(search, "tasks");
    expect(screen.queryByTestId("report-row-rep_notes")).toBeNull();
    expect(screen.getByTestId("report-row-rep_tasks")).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "ben");
    expect(screen.getAllByTestId(/^report-row-/)).toHaveLength(1);

    await user.clear(search);
    await user.type(search, "claude");
    expect(screen.getByTestId("report-row-rep_notes")).toBeInTheDocument();
    expect(screen.queryByTestId("report-row-rep_tasks")).toBeNull();

    await user.clear(search);
    await user.type(search, "spreadsheet");
    expect(
      screen.getByText("No reports match “spreadsheet”."),
    ).toBeInTheDocument();
  });

  it("opens a report from its row", async () => {
    const user = userEvent.setup();
    data["reports:list"] = [summary({ reportId: "rep_7" })];
    renderRoute();
    await user.click(screen.getByTestId("report-row-rep_7"));
    expect(state.navigate).toHaveBeenCalledWith("/reports/rep_7");
  });
});

describe("NewReportDialog", () => {
  const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "New report" }));
    return within(await screen.findByTestId("new-report-dialog"));
  };

  beforeEach(() => {
    data["reports:list"] = [];
  });

  it("asks for each field it needs", async () => {
    const user = userEvent.setup();
    renderRoute();
    const dialog = await openDialog(user);
    await user.click(dialog.getByRole("button", { name: "Start report" }));
    expect(
      dialog.getByText("Choose the server to evaluate."),
    ).toBeInTheDocument();
    expect(dialog.getByText("Enter the product's name.")).toBeInTheDocument();
    expect(
      dialog.getByText("Enter the product's website."),
    ).toBeInTheDocument();

    await user.type(dialog.getByLabelText("Product website"), "not a site");
    await user.click(dialog.getByRole("button", { name: "Start report" }));
    expect(
      dialog.getByText("Enter the product's website, such as https://example.com."),
    ).toBeInTheDocument();
    expect(state.authFetch).not.toHaveBeenCalled();
  });

  it("chooses the only server, starts the report and opens it", async () => {
    const user = userEvent.setup();
    data["servers:getProjectServers"] = [NOTES_SERVER];
    state.authFetch.mockImplementation(async () => answer(at.coverage()));
    renderRoute();
    const dialog = await openDialog(user);
    expect(dialog.getByText(NOTES_SERVER.url ?? "")).toBeInTheDocument();

    await user.type(dialog.getByLabelText("Product name"), " Acme Notes ");
    await user.type(
      dialog.getByLabelText("Product website"),
      "acme-notes.example",
    );
    await user.click(dialog.getByRole("button", { name: "Start report" }));

    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith("/reports/rep_1"),
    );
    expect(state.authFetch).toHaveBeenCalledWith(
      `/api/v1/projects/${PROJECT_ID}/reports`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(postedBody(state.authFetch.mock.calls)).toEqual({
      serverId: NOTES_SERVER._id,
      productName: "Acme Notes",
      website: "https://acme-notes.example/",
      idempotencyKey: expect.any(String),
    });
  });

  it("keeps one idempotency key per opening and shows why a start failed", async () => {
    const user = userEvent.setup();
    state.authFetch.mockImplementation(async () =>
      answer(
        {
          code: "forbidden",
          message: "Only project members can start a report.",
        },
        403,
      ),
    );
    renderRoute();
    let dialog = await openDialog(user);
    await user.click(dialog.getByRole("combobox", { name: "Server" }));
    await user.type(
      screen.getByRole("searchbox", { name: "Search servers…" }),
      "tasks",
    );
    await user.click(
      await screen.findByRole("option", { name: TASKS_SERVER.name }),
    );
    await user.type(dialog.getByLabelText("Product name"), "Acme Tasks");
    await user.type(
      dialog.getByLabelText("Product website"),
      "https://acme-tasks.example",
    );
    await user.click(dialog.getByRole("button", { name: "Start report" }));
    expect(
      await dialog.findByText("Couldn't start the report"),
    ).toBeInTheDocument();
    expect(
      dialog.getByText("Only project members can start a report."),
    ).toBeInTheDocument();
    // A refusal says what to change, so the card offers no Retry.
    expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull();

    await user.click(dialog.getByRole("button", { name: "Start report" }));
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(2));
    const first = postedBody(state.authFetch.mock.calls, 0) as {
      idempotencyKey: string;
      serverId: string;
    };
    const second = postedBody(state.authFetch.mock.calls, 1) as {
      idempotencyKey: string;
    };
    expect(first.serverId).toBe(TASKS_SERVER._id);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);

    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByTestId("new-report-dialog")).toBeNull(),
    );
    dialog = await openDialog(user);
    expect(dialog.getByLabelText("Product name")).toHaveValue("");
    await user.type(dialog.getByLabelText("Product name"), "Acme Tasks");
    await user.type(
      dialog.getByLabelText("Product website"),
      "https://acme-tasks.example",
    );
    await user.click(dialog.getByRole("combobox", { name: "Server" }));
    await user.click(
      await screen.findByRole("option", { name: TASKS_SERVER.name }),
    );
    await user.click(dialog.getByRole("button", { name: "Start report" }));
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(3));
    const third = postedBody(state.authFetch.mock.calls, 2) as {
      idempotencyKey: string;
    };
    expect(third.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it("says when the project has no servers", async () => {
    const user = userEvent.setup();
    data["servers:getProjectServers"] = [];
    renderRoute();
    const dialog = await openDialog(user);
    expect(
      dialog.getByText(
        "This project has no servers. Add one in Servers, then start a report.",
      ),
    ).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Start report" })).toBeDisabled();
  });
});
