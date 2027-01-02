/**
 * The launch after checkpoint 2: the runs starting, and a launch that failed,
 * which only the person who approved checkpoint 2 can try again.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MEMBERS,
  NOTES_SERVER,
  PROJECT_ID,
  after,
  answer,
  at,
  postedBody,
} from "./report-fixtures";

const data: Record<string, unknown> = {};
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (ref: never, args: unknown) =>
    args === "skip" ? undefined : data[getFunctionName(ref)],
}));

const state = vi.hoisted(() => ({
  you: "user_ada",
  navigate: vi.fn(),
  authFetch: vi.fn(),
}));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => state.navigate,
}));
vi.mock("@/lib/session-token", () => ({ authFetch: state.authFetch }));
vi.mock("@/hooks/use-task-owner-id", () => ({
  useTaskOwnerId: () => state.you,
}));
vi.mock("@/hooks/useProjects", async (orig) => ({
  ...(await orig<object>()),
  useProjectMembers: () => ({ members: MEMBERS }),
}));

import { ReportPage } from "../ReportPage";

function show(report: unknown) {
  data["reports:get"] = report;
  return render(<ReportPage reportId="rep_1" projectId={PROJECT_ID} />);
}

beforeEach(() => {
  for (const key of Object.keys(data)) delete data[key];
  state.you = "user_ada";
  data["servers:getProjectServers"] = [NOTES_SERVER];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(after(900));
});

describe("a failed launch", () => {
  it("lets the person who approved checkpoint 2 try again", async () => {
    state.authFetch.mockImplementation(async () =>
      answer(
        { code: "launch_failed", message: "The swarm still can't start." },
        502,
      ),
    );
    show(at.launching("No credits left on this project."));
    expect(screen.getAllByText("Launch failed")[0]).toBeInTheDocument();
    const failed = within(screen.getByTestId("launch-failed"));
    expect(failed.getByText("Check the launch details before trying again.")).toBeInTheDocument();
    expect(
      failed.getByText("No credits left on this project."),
    ).toBeInTheDocument();
    expect(
      failed.getByText("Trying again doesn't start runs that already started."),
    ).toBeInTheDocument();

    await userEvent.click(failed.getByRole("button", { name: "Try again" }));
    expect(await failed.findByText("Couldn't try again")).toBeInTheDocument();
    expect(
      failed.getByText("The swarm still can't start."),
    ).toBeInTheDocument();
    expect(postedBody(state.authFetch.mock.calls)).toEqual({
      step: "launching",
      action: "retry",
    });
    // MCPJam's own failure, so the same request may work again.
    await userEvent.click(failed.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(2));
  });

  it("names who can try again to everyone else", () => {
    state.you = "user_ben";
    show(at.launching("No credits left on this project."));
    const failed = within(screen.getByTestId("launch-failed"));
    expect(failed.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      failed.getByText("Only Ada Park can try again."),
    ).toBeInTheDocument();
  });

  it("says the runs are starting while the launch goes", () => {
    show({ ...at.launching(), stepStartedAt: after(840) });
    expect(screen.getByTestId("now-card")).toHaveTextContent(
      "Starting the swarm and the conformance run.",
    );
  });

  it("offers Try again once a launch with no error stops moving", async () => {
    state.authFetch.mockImplementation(async () => answer(at.later("running")));
    show({ ...at.launching(), stepStartedAt: after(600) });
    const failed = within(screen.getByTestId("launch-failed"));
    expect(
      failed.getByText("The runs haven't started after 5 minutes"),
    ).toBeInTheDocument();
    expect(
      failed.getByText("Starting them usually takes under a minute."),
    ).toBeInTheDocument();
    await userEvent.click(failed.getByRole("button", { name: "Try again" }));
    expect(postedBody(state.authFetch.mock.calls)).toEqual({
      step: "launching",
      action: "retry",
    });
  });
});
