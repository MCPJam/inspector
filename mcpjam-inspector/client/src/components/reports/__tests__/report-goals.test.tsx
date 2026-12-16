/**
 * Checkpoint 2: the test-account question, drafted goals with no MCP tool,
 * the coverage map, personas, launch settings and the approval that starts
 * the runs.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MEMBERS,
  NOTES_SERVER,
  PROJECT_GOALS,
  PROJECT_ID,
  PROJECT_PERSONAS,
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
// The New swarm controls read the project's clients and models; these stand-ins pick fixed ones.
vi.mock("@/components/environment-composer/clients-pill", () => ({
  ClientsPill: ({
    value,
    onChange,
  }: {
    value: string[];
    onChange: (next: string[]) => void;
  }) => (
    <div>
      {["host_desktop", "host_cli"].map((hostId) => (
        <button
          key={hostId}
          type="button"
          onClick={() => onChange([...value, hostId])}
        >
          Add {hostId}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/components/swarms/new-swarm-judge-row", () => ({
  NewSwarmJudgeRow: ({ onChange }: { onChange: (next: unknown) => void }) => (
    <button
      type="button"
      onClick={() =>
        onChange({ goalCompletion: { judgeModel: "test-judge-model" } })
      }
    >
      Use the test judge
    </button>
  ),
}));

import { ReportPage } from "../ReportPage";

function show(report: unknown) {
  data["reports:get"] = report;
  return render(<ReportPage reportId="rep_1" projectId={PROJECT_ID} />);
}

const approve = () => screen.getByTestId("approve-checkpoint-2");
const answerTestAccount = async (label: "Yes" | "No") =>
  userEvent.click(
    within(screen.getByTestId("decide-test-account")).getByRole("radio", {
      name: label,
    }),
  );
const decideSharing = async (label: "Keep" | "Drop") =>
  userEvent.click(
    within(screen.getByTestId("decide-goal-draft:draft_share")).getByRole(
      "radio",
      { name: label },
    ),
  );

beforeEach(() => {
  for (const key of Object.keys(data)) delete data[key];
  data["servers:getProjectServers"] = [NOTES_SERVER];
  data["personas:listPersonas"] = PROJECT_PERSONAS;
  data["journeys:listJourneysByProject"] = PROJECT_GOALS;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(after(900));
});

describe("checkpoint 2", () => {
  it.each(["Yes", "No"] as const)(
    "allows approval when the test-account answer is %s",
    async (label) => {
      show(at.goalsReview());
      expect(approve()).toBeDisabled();
      expect(
        screen.getByText("Answer the test-account question."),
      ).toBeInTheDocument();

      await decideSharing("Drop");
      await userEvent.click(
        screen.getByRole("button", { name: "Add host_desktop" }),
      );
      await answerTestAccount(label);
      expect(screen.getByTestId("decide-test-account")).toHaveTextContent(
        label === "Yes"
          ? "Is the Acme Notes account a test account? Yes, a test account"
          : "Is the Acme Notes account a test account? No, not a test account. The report says so.",
      );
      expect(approve()).toBeEnabled();
    },
  );

  it("holds back a drafted goal with no MCP tool until someone keeps or drops it", async () => {
    show(at.goalsReview());
    const decision = screen.getByTestId("decide-goal-draft:draft_share");
    expect(decision).toHaveTextContent(
      "Jo: “Share the planning notebook with the design team”",
    );
    expect(decision).toHaveTextContent(
      "Drafted for Share a notebook, which the server has no MCP tool for.",
    );
    const review = within(screen.getByTestId("goals-review"));
    expect(
      review.getByText(/The runs use 1 persona with 2 goals\./),
    ).toBeInTheDocument();

    await decideSharing("Keep");
    expect(
      screen.getByTestId("decide-goal-draft:draft_share"),
    ).toHaveTextContent(
      "Kept. The report shows how clients handle the missing tool.",
    );
    expect(
      review.getByText(/The runs use 2 personas with 3 goals\./),
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: /^Change: Keep or drop Jo's goal/ }),
    );
    await decideSharing("Drop");
    expect(
      screen.getByTestId("decide-goal-draft:draft_share"),
    ).toHaveTextContent("Dropped from this report");
  });

  it("maps goals to the features on the MCP server", () => {
    show(at.goalsReview());
    const map = within(screen.getByTestId("coverage-map"));
    const search = within(map.getByRole("row", { name: /^Search notes/ }));
    expect(
      search.getByText("Find last week's meeting notes"),
    ).toBeInTheDocument();
    expect(
      search.getByText("Find every note tagged launch"),
    ).toBeInTheDocument();
    expect(search.getByText("New")).toBeInTheDocument();
    expect(
      screen.getByText(
        "2 features aren't on the MCP server, so no goal tests them.",
      ),
    ).toBeInTheDocument();
  });

  it("shows each persona's goals and where it came from, and removes one", async () => {
    show(at.goalsReview());
    const personas = within(
      screen.getByRole("navigation", { name: "Report personas" }),
    );
    expect(personas.getByText("Drafted for this report")).toBeInTheDocument();
    expect(personas.getByText("From the project")).toBeInTheDocument();

    const summary = within(screen.getByTestId("goals-personas"));
    expect(
      summary.getByText("Find every note tagged launch (new)"),
    ).toBeInTheDocument();
    expect(
      summary.getByText(
        "Saved in this project. Goals marked new are drafted for Search notes; approving saves them.",
      ),
    ).toBeInTheDocument();

    await userEvent.click(personas.getByRole("button", { name: /Jo/ }));
    expect(
      summary.getByText(
        "Drafted for Share a notebook, which no project goal covers. Approving saves this persona and its goals to the project.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(
      summary.getByRole("button", { name: "Remove Jo from this report" }),
    );
    expect(personas.queryByRole("button", { name: /Jo/ })).toBeNull();
    expect(screen.queryByTestId("decide-goal-draft:draft_share")).toBeNull();
  });

  it("says why no goals were drafted, and still offers the project's goals", () => {
    const outcomeReason =
      "Drafting goals did not run: MCPJam's daily budget for this analysis is used up. Nothing is charged to your account — try again after 00:00 UTC.";
    show({
      ...at.goalsReview(),
      proposals: { goals: [], drafts: [], outcomeReason },
    });
    expect(screen.getByTestId("coverage-not-drafted")).toHaveTextContent(
      `${outcomeReason} You can still choose the project's goals below.`,
    );
    expect(screen.getByTestId("choose-project-personas")).toBeInTheDocument();
  });

  it("runs the goals of project personas when goals weren't matched to features", async () => {
    show({ ...at.goalsReview(), proposals: undefined });
    expect(screen.getByTestId("coverage-unmatched")).toHaveTextContent(
      "Goals weren't matched to features for this report, so coverage isn't shown.",
    );
    expect(
      screen.getByText(
        "No personas yet. Choose personas saved in this project; the runs use their goals.",
      ),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("choose-project-personas"));
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "Include Sam" }),
    );
    expect(
      within(screen.getByTestId("goals-personas")).getByText(
        "List who can see the planning notebook",
      ),
    ).toBeInTheDocument();
  });

  it("approves with the clients, sessions, judge and answer it was given", async () => {
    state.authFetch.mockImplementation(async () => answer(at.launching()));
    show(at.goalsReview());
    await decideSharing("Keep");
    await answerTestAccount("Yes");
    await userEvent.click(
      screen.getByRole("button", { name: "Add host_desktop" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add host_cli" }));
    await userEvent.click(
      screen.getByRole("button", { name: "More sessions per goal" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Use the test judge" }),
    );

    expect(screen.getByTestId("launch-total")).toHaveTextContent(
      "18 sessions: 3 goals, 2 clients, 3 each. A conformance run starts at the same time.",
    );
    const card = screen.getByTestId("checkpoint-2");
    expect(card).toHaveTextContent(
      "Approving saves 2 drafted goals to the project and starts 18 sessions and a conformance run.",
    );
    expect(card).toHaveTextContent(
      "The judge model is saved on each goal, so later runs of those goals use it too.",
    );

    await userEvent.click(approve());
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(1));
    expect(state.authFetch.mock.calls[0][0]).toBe(
      `/api/v1/projects/${PROJECT_ID}/reports/rep_1/continue`,
    );
    expect(postedBody(state.authFetch.mock.calls)).toEqual({
      step: "goals_review",
      action: "approve",
      goals: {
        personaIds: ["per_riley"],
        goalIds: ["goal_find"],
        drafts: [
          expect.objectContaining({ draftId: "draft_tag" }),
          expect.objectContaining({ draftId: "draft_share" }),
        ],
        hostIds: ["host_desktop", "host_cli"],
        sessionsPerGoal: 3,
        judgeModel: "test-judge-model",
        testAccount: true,
      },
    });
  });

  it("shows why an approval was refused", async () => {
    state.authFetch.mockImplementation(async () =>
      answer(
        {
          code: "invalid_environment",
          message: "The desktop client can't reach this server.",
        },
        400,
      ),
    );
    show(at.goalsReview());
    await decideSharing("Drop");
    await answerTestAccount("No");
    await userEvent.click(screen.getByRole("button", { name: "Add host_cli" }));
    await userEvent.click(approve());
    expect(
      await screen.findByText("Couldn't approve the personas and goals. Check your choices and try again."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("The desktop client can't reach this server."),
    ).toBeInTheDocument();
  });
});
