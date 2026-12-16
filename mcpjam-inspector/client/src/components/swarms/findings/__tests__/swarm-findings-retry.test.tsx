import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SwarmOverviewRun, SwarmWaveSignals } from "@/lib/swarm-api";
import { waveOf } from "../../__tests__/swarm-run-fixtures";
import { brokenWire } from "../../__tests__/swarm-findings-wire-fixtures";
import { SwarmFindingsTab } from "../swarm-findings-tab";
import { classifyJourneyFindingsRetryError } from "../use-retry-journey-findings";

const NOW = 1_700_000_000_000;

const authState = vi.hoisted(() => ({
  isAuthenticated: true,
  isLoading: false,
  currentUser: { isAnonymous: false } as { isAnonymous?: boolean } | null | undefined,
  requestJourneyFindings: vi.fn<(args: unknown) => Promise<unknown>>(),
}));

vi.mock("@/hooks/use-actor-can-query", () => ({
  useActorCanQuery: () => true,
}));

vi.mock("convex/react", () => ({
  useQuery: (query: string | FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = typeof query === "string" ? query : getFunctionName(query);
    if (name === "users:getCurrentUser") return authState.currentUser;
    return undefined;
  },
  useMutation: (mutation: string | FunctionReference<"mutation">) => {
    const name =
      typeof mutation === "string" ? mutation : getFunctionName(mutation);
    if (name === "swarmJourneyFindings:requestJourneyFindings") {
      return authState.requestJourneyFindings;
    }
    return vi.fn();
  },
  useConvexAuth: () => ({
    isAuthenticated: authState.isAuthenticated,
    isLoading: authState.isLoading,
  }),
}));

const sampleRun: SwarmOverviewRun = {
  runId: "run-1",
  journeyRefId: "journey-1",
  journeyName: "Export the board",
  journeyArchived: false,
  personaName: "Maya Chen",
  createdAt: NOW,
  swarmRunGroupId: "wave-1",
  status: "completed",
  summary: { total: 4, succeeded: 3, failed: 1, rateLimited: 0 },
  findings: [],
  goalScoreSummary: { gradedCount: 4, passedCount: 3, avgScore: 0.75 },
};

const waveSignals: SwarmWaveSignals = {
  candidates: [],
  sessionCount: 4,
  unanalyzedSessionCount: 0,
  judgeCoverage: { graded: 4, total: 4 },
  truncated: false,
  lowConfidence: false,
  terminal: true,
};

const personas = [
  { _id: "persona-1", name: "Maya Chen", role: "Product designer" },
];

describe("SwarmFindingsTab Try again button", () => {
  beforeEach(() => {
    authState.isAuthenticated = true;
    authState.isLoading = false;
    authState.currentUser = { isAnonymous: false };
    authState.requestJourneyFindings.mockReset();
    authState.requestJourneyFindings.mockResolvedValue("job-2");
  });

  it("shows Try again and the daily-run note beside failed status for a signed-in member", () => {
    render(
      <SwarmFindingsTab
        wave={waveOf([sampleRun])}
        waveSignals={waveSignals}
        personas={personas}
        projectId="proj_123"
        journeyFindingsJob={{
          status: "failed",
          errorCode: "analysis_failed",
          updatedAt: NOW,
        }}
      />,
    );

    expect(
      screen.getByText("Couldn't finish session analysis."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Uses one of your organization's daily analysis runs.",
      ),
    ).toBeInTheDocument();
  });

  it("calls requestJourneyFindings, immediately shows Reading session evidence…, and blocks a second click", async () => {
    let resolveMutation!: (value: unknown) => void;
    authState.requestJourneyFindings.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMutation = resolve;
        }),
    );

    const view = render(
      <SwarmFindingsTab
        wave={waveOf([sampleRun])}
        waveSignals={waveSignals}
        personas={personas}
        projectId="proj_123"
        swarmRunGroupId="wave-1"
        journeyFindingsJob={{
          status: "failed",
          errorCode: "analysis_failed",
          updatedAt: NOW,
        }}
      />,
    );

    const button = screen.getByRole("button", { name: "Try again" });
    fireEvent.click(button);

    expect(authState.requestJourneyFindings).toHaveBeenCalledTimes(1);
    expect(authState.requestJourneyFindings).toHaveBeenCalledWith({
      projectId: "proj_123",
      swarmRunGroupId: "wave-1",
    });
    expect(screen.getByText("Reading session evidence…")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();

    // Even after the mutation resolves before the subscription updates, keep
    // showing Reading session evidence… so a second click stays blocked.
    await act(async () => {
      resolveMutation("job-2");
    });
    expect(screen.getByText("Reading session evidence…")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();

    // Once the server finishes, the status disappears and findings render.
    view.rerender(
      <SwarmFindingsTab
        wave={waveOf([sampleRun])}
        waveSignals={waveSignals}
        personas={personas}
        projectId="proj_123"
        swarmRunGroupId="wave-1"
        journeyFindings={brokenWire()}
        journeyFindingsJob={{
          status: "completed",
          updatedAt: NOW + 5_000,
        }}
      />,
    );
    expect(
      screen.queryByText("Reading session evidence…"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    "provider_auth_failed",
    "org_keys_required",
    "org_model_unconfigured",
    "org_model_unavailable",
  ])("hides Try again when the organization's AI key policy stopped the analysis (%s)", (errorCode) => {
    render(
      <SwarmFindingsTab
        wave={waveOf([sampleRun])}
        waveSignals={waveSignals}
        personas={personas}
        projectId="proj_123"
        journeyFindingsJob={{
          status: "failed",
          errorCode,
          updatedAt: NOW,
        }}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
  });

  it.each(["pending", "completed", "skipped"] as const)(
    "hides Try again when analysis status is %s",
    (status) => {
      render(
        <SwarmFindingsTab
          wave={waveOf([sampleRun])}
          waveSignals={waveSignals}
          personas={personas}
          projectId="proj_123"
          journeyFindingsJob={{ status, updatedAt: NOW }}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "Try again" }),
      ).not.toBeInTheDocument();
    },
  );

  it("hides Try again when the viewer is anonymous or signed out", () => {
    authState.currentUser = { isAnonymous: true };
    const view = render(
      <SwarmFindingsTab
        wave={waveOf([sampleRun])}
        waveSignals={waveSignals}
        personas={personas}
        projectId="proj_123"
        journeyFindingsJob={{
          status: "failed",
          errorCode: "analysis_failed",
          updatedAt: NOW,
        }}
      />,
    );

    expect(
      screen.getByText(
        "Couldn't finish session analysis. A signed-in project member can run it again.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();

    authState.isAuthenticated = false;
    authState.currentUser = null;
    view.rerender(
      <SwarmFindingsTab
        wave={waveOf([sampleRun])}
        waveSignals={waveSignals}
        personas={personas}
        projectId="proj_123"
        journeyFindingsJob={{
          status: "failed",
          errorCode: "analysis_failed",
          updatedAt: NOW,
        }}
      />,
    );
    expect(
      screen.getByText(
        "Couldn't finish session analysis. A signed-in project member can run it again.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    [
      "daily limit reached",
      new Error(
        '[CONVEX M(swarmJourneyFindings:requestJourneyFindings)] Uncaught ConvexError: {"code":"billing_limit_reached","limit":"insightsPerDay"}',
      ),
      "Couldn't start session analysis because this organization has used all of its daily analysis runs. Try again tomorrow.",
    ],
    [
      "grading still running",
      new Error(
        "[CONVEX M(swarmJourneyFindings:requestJourneyFindings)] Uncaught ConvexError: grading_pending",
      ),
      "Couldn't start session analysis while session grading is still running. Wait for grading to finish, then try again.",
    ],
    [
      "run not finished",
      new Error(
        "[CONVEX M(swarmJourneyFindings:requestJourneyFindings)] Uncaught ConvexError: wave_not_terminal",
      ),
      "Couldn't start session analysis because this swarm run hasn't finished yet. Wait for it to finish, then try again.",
    ],
  ])("shows plain-language error when %s", async (_label, err, expected) => {
    authState.requestJourneyFindings.mockRejectedValueOnce(err);

    render(
      <SwarmFindingsTab
        wave={waveOf([sampleRun])}
        waveSignals={waveSignals}
        personas={personas}
        projectId="proj_123"
        journeyFindingsJob={{
          status: "failed",
          errorCode: "analysis_failed",
          updatedAt: NOW,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(expected);
    });
    expect(
      screen.getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
  });

  it("never leaks raw Convex error strings on unknown failures", () => {
    expect(
      classifyJourneyFindingsRetryError(
        new Error("[CONVEX M(swarmJourneyFindings:requestJourneyFindings)] Server Error secret_token_123"),
      ),
    ).toBe("Couldn't start session analysis. Try again in a moment.");
  });
});
