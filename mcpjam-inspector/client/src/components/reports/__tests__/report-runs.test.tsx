/**
 * From the launch to the draft: the swarm run and the conformance run with
 * links to their pages, and what the draft waits for, reason by reason.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EVALUATION_REPORT_WAITING_FOR,
  type EvaluationReportWaitingFor,
} from "@mcpjam/sdk/contract";
import {
  LAUNCH,
  MEMBERS,
  NOTES_SERVER,
  PROJECT_ID,
  after,
  answer,
  at,
  conformanceRun,
  postedBody,
  swarmRun,
} from "./report-fixtures";

const data: Record<string, unknown> = {};
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (ref: never, args: unknown) => {
    if (args === "skip") return undefined;
    const value = data[getFunctionName(ref)];
    if (value instanceof Error) throw value;
    return value;
  },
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

/** Each line of what the draft waits for, by key, with its state. */
function waitStates() {
  const lines = screen
    .getByTestId("report-waiting")
    .querySelectorAll("[data-wait]");
  return Object.fromEntries(
    [...lines].map((line) => [
      line.getAttribute("data-wait"),
      line.getAttribute("data-wait-state"),
    ]),
  );
}

function waitLine(key: string) {
  const line = screen
    .getByTestId("report-waiting")
    .querySelector(`[data-wait="${key}"]`);
  if (!(line instanceof HTMLElement)) throw new Error(`No line ${key}`);
  return line;
}

beforeEach(() => {
  for (const key of Object.keys(data)) delete data[key];
  state.you = "user_ada";
  state.navigate.mockReset();
  state.authFetch.mockReset();
  data["servers:getProjectServers"] = [NOTES_SERVER];
  data["swarmRuns:getSwarmRun"] = swarmRun();
  data["conformanceRuns:getRun"] = conformanceRun();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(after(900));
});

describe("the runs", () => {
  it("shows the swarm run's progress and opens its page", async () => {
    show(at.later("running"));
    const swarm = within(screen.getByTestId("report-swarm-run"));
    expect(swarm.getByText("Running")).toBeInTheDocument();
    expect(
      swarm.getByText("Started at 15:10. 5 of 8 sessions finished."),
    ).toBeInTheDocument();
    expect(
      swarm.getByRole("progressbar", { name: "Sessions finished" }),
    ).toBeInTheDocument();

    const link = swarm.getByRole("link", { name: "Open the swarm run" });
    expect(link).toHaveAttribute("href", "/swarms/swarm_run_1");
    await userEvent.click(link);
    expect(state.navigate).toHaveBeenCalledWith("/swarms/swarm_run_1", {
      unscoped: true,
    });
    // The contents rail links to the run sections this view draws.
    expect(
      within(
        screen.getByRole("navigation", { name: "Report contents" }),
      ).getByRole("link", { name: /Results by client/ }),
    ).toHaveAttribute("href", "#report-section-2");
  });

  it("shows the conformance run's result and links to it", () => {
    show(at.later("running"));
    const conformance = within(screen.getByTestId("report-conformance-run"));
    expect(
      conformance.getByText("20 of 22 applicable checks passed."),
    ).toBeInTheDocument();
    expect(
      conformance.getByRole("link", { name: "Open the conformance run" }),
    ).toHaveAttribute("href", "/conformance/runs/conf_run_1");
  });

  it("says a conformance run that's still going is running", () => {
    data["conformanceRuns:getRun"] = conformanceRun({
      status: "running",
      completedAt: null,
    });
    show(at.later("running"));
    expect(
      within(screen.getByTestId("report-conformance-run")).getByText(
        "Running.",
      ),
    ).toBeInTheDocument();
  });

  it("says when a run can't be found, and where to look", () => {
    data["swarmRuns:getSwarmRun"] = null;
    data["conformanceRuns:getRun"] = null;
    show(at.later("running"));
    expect(
      screen.getByText(
        "Couldn't find the swarm run. Open the Swarms page to check that it still exists.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Couldn't find the conformance run. Open the Conformance page to check that it still exists.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Open the/ })).toBeNull();
  });

  it("keeps the rest of the page when the runs can't be read", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    data["swarmRuns:getSwarmRun"] = new Error("Not authorized");
    show(at.later("running"));
    expect(screen.getByTestId("report-runs-failed")).toHaveTextContent(
      "Couldn't show the runsThe report keeps going. Reload the page, or open the runs from the Swarms and Conformance pages.",
    );
    expect(screen.getByTestId("now-card")).toBeInTheDocument();
    quiet.mockRestore();
  });

  it("says when the server wasn't captured at launch", () => {
    show(
      at.later("running", { launch: { ...LAUNCH, launchRevisionId: null } }),
    );
    expect(
      screen.getByText(
        "The server wasn't captured when the runs started, so the report can't say which revision the runs started on.",
      ),
    ).toBeInTheDocument();
  });
});

describe("the launch", () => {
  it("shows the launch error with Try again, and runs that didn't start", async () => {
    data["swarmRuns:getSwarmRun"] = null;
    state.authFetch.mockImplementation(async () => answer(at.launching()));
    show(at.launching("No credits left on this project."));
    expect(screen.getByText("The swarm run is unavailable. Check the launch details and retry.")).toBeInTheDocument();
    expect(
      screen.getByText("The report is waiting for its conformance run. Check the launch details and retry."),
    ).toBeInTheDocument();
    // Nothing waits for a draft until the runs start.
    expect(screen.queryByTestId("report-waiting")).toBeNull();

    const failed = within(screen.getByTestId("launch-failed"));
    expect(
      failed.getByText("No credits left on this project."),
    ).toBeInTheDocument();
    await userEvent.click(failed.getByRole("button", { name: "Try again" }));
    expect(postedBody(state.authFetch.mock.calls)).toEqual({
      step: "launching",
      action: "retry",
    });
    await waitFor(() =>
      expect(failed.getByRole("button", { name: "Try again" })).toBeEnabled(),
    );
  });

  it("says the runs are starting", () => {
    data["swarmRuns:getSwarmRun"] = null;
    show({ ...at.launching(), stepStartedAt: after(840) });
    expect(screen.getByText("Starting the swarm run.")).toBeInTheDocument();
    expect(
      screen.getByText("Starting the conformance run."),
    ).toBeInTheDocument();
  });
});

describe("what the draft waits for", () => {
  it.each(EVALUATION_REPORT_WAITING_FOR)(
    "shows a report waiting for %s",
    (reason) => {
      show(at.later("running", { waitingFor: [reason] }));
      const states = waitStates();
      expect(states[reason]).toBe("active");
      expect(states.draft).toBe("waiting");
      const others = EVALUATION_REPORT_WAITING_FOR.filter(
        (key: EvaluationReportWaitingFor) => key !== reason && key !== "runs",
      );
      for (const key of others) {
        // Grading, findings and analysis are checked once the swarm run ends.
        expect(states[key]).toBe(reason === "runs" ? "waiting" : "done");
      }
      if (reason !== "runs") expect(states.runs).toBe("done");
    },
  );

  it("names what each line is doing", () => {
    show(
      at.later("running", {
        waitingFor: ["judge", "analysis"],
        runsSettledAt: after(840),
      }),
    );
    expect(waitLine("runs")).toHaveTextContent("Swarm runEnded at 15:14.");
    expect(waitLine("judge")).toHaveTextContent(
      "Goal gradingThe judge is still grading sessions.",
    );
    expect(waitLine("analysis")).toHaveTextContent(
      "Session analysisSome sessions are still being analyzed.",
    );
    expect(waitLine("findings")).toHaveTextContent("FindingsFinished.");
    expect(waitLine("draft")).toHaveTextContent(
      "DraftWritten when everything above is finished.",
    );
  });

  it("names the cut-off", () => {
    show(at.later("running", { waitingFor: ["runs"] }));
    expect(screen.getByTestId("report-waiting")).toHaveTextContent(
      "After Dec 5, 15:10, the draft uses the results available.",
    );
    expect(waitLine("runs")).toHaveTextContent(
      "Swarm run5 of 8 sessions finished.",
    );
  });

  it("works from the swarm run alone until the report says what it waits for", () => {
    const { rerender } = show(at.later("running"));
    expect(waitStates()).toEqual({
      runs: "active",
      judge: "waiting",
      findings: "waiting",
      analysis: "waiting",
      draft: "waiting",
    });
    expect(waitLine("judge")).toHaveTextContent(
      "Checked when the swarm run ends.",
    );

    data["swarmRuns:getSwarmRun"] = swarmRun({
      state: "complete",
      settled: true,
    });
    rerender(<ReportPage reportId="rep_1" projectId={PROJECT_ID} />);
    expect(waitStates()).toMatchObject({ runs: "done", judge: "waiting" });
    expect(waitLine("judge")).toHaveTextContent(
      "Checked before drafting starts.",
    );
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("says what was missing when the draft started at the cut-off", () => {
    show(at.later("drafting", { waitingFor: ["analysis"] }));
    expect(screen.getByText("Writing the draft")).toBeInTheDocument();
    expect(
      screen.getByText(
        "The cut-off came first, so the draft is written with what exists and says what's missing.",
      ),
    ).toBeInTheDocument();
    expect(waitStates()).toEqual({
      runs: "done",
      judge: "done",
      findings: "done",
      analysis: "missing",
      draft: "active",
    });
    expect(waitLine("analysis")).toHaveTextContent(
      "Not finished at the cut-off. The draft says so.",
    );
  });

  it("shows everything finished while the draft is written", () => {
    show(at.later("drafting"));
    expect(
      screen.getByText("Everything the draft needs has finished."),
    ).toBeInTheDocument();
    expect(waitLine("draft")).toHaveTextContent("DraftWriting.");
  });
});
