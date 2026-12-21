/**
 * Running-step session click → live stream pane.
 *
 * The create-flow matrix is the place to watch a just-launched swarm. Clicking
 * a session chip must open the shared SwarmLiveStreamPane on the right with
 * that session's selection — not leave the wizard.
 *
 * Findings is the other half: "Open findings" is the single door while the
 * wave runs, and a finished wave announces itself and walks through it.
 */
import { getFunctionName, type FunctionReference } from "convex/server";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JourneyRun } from "@/lib/swarm-api";
import { swarmLaunchRows } from "../swarm-launch-progress";

const streamState = {
  sessions: {} as Record<string, unknown>,
  cellStatus: {} as Record<string, string>,
  runComplete: false,
  connected: true,
  error: null as string | null,
};

/**
 * The live SSE envelope, when one exists. Hard-wired to `null` before, which
 * left the `displayTrace` merge branch unreachable — the very branch where a
 * completed session still held in the stream buffer decides whether it shows
 * the persisted spans or nothing at all.
 */
const liveTraceState = { trace: null as Record<string, unknown> | null };
const streamSubscriptions = new Map<string, boolean>();

vi.mock("@/lib/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/components/swarms/use-journey-run-stream", () => ({
  useJourneyRunStream: (runId: string, enabled: boolean) => {
    streamSubscriptions.set(runId, enabled);
    return streamState;
  },
  liveSessionTrace: () => liveTraceState.trace,
  swarmCellKey: (targetKey: string, sessionIndex: number) =>
    `${targetKey}:${sessionIndex}`,
}));

/** Mutable so one test can hand the pane a persisted, clock-anchored trace. */
const persistedState = {
  trace: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  spanError: null as string | null,
  pluginVersions: [] as unknown[],
};

vi.mock("@/components/swarms/use-persisted-session-trace", () => ({
  usePersistedSessionTrace: () => persistedState,
}));

const traceViewerProps = vi.fn();

vi.mock("@/components/evals/trace-viewer", () => ({
  TraceViewer: (props: Record<string, unknown>) => {
    traceViewerProps(props);
    return <div data-testid="trace-viewer-stub" />;
  },
}));

vi.mock("@/components/evals/trace-view-mode-tabs", () => ({
  TraceViewModeTabs: () => null,
}));

const runFixture: JourneyRun = {
  _id: "run-1",
  status: "running",
  summary: { total: 2, succeeded: 0, failed: 0, rateLimited: 0 },
  hostSummaries: [
    {
      hostId: "host-1",
      targetId: "environment:env-1",
      total: 2,
      succeeded: 0,
      failed: 0,
      rateLimited: 0,
    },
  ],
  snapshot: {
    sessionsPerTarget: 2,
    maxTurns: 6,
    hosts: [
      {
        hostId: "host-1",
        hostName: "MCPJam",
        targetId: "environment:env-1",
        environmentRef: {
          environmentId: "env-1",
          name: "Prod-like",
          revision: 1,
        },
      },
    ],
  },
  createdAt: 1,
} as JourneyRun;

/**
 * Sessions the run-live bridge sees. Empty by default: the matrix tests assert
 * the chip grid, which comes from the run snapshot, not from graded rows.
 */
let sessionsFixture: unknown[] = [];
const hostsFixture = [{ hostId: "host-1", name: "MCPJam" }];

/** One graded session with a failing check — the finding rail's only input. */
const failedSessionFixture = {
  id: "thread-fail",
  chatSessionId: "synth_run-1_host-1_0",
  projectId: "proj-1",
  hostId: "host-1",
  journeyRunId: "run-1",
  startedAt: 1,
  goalScore: { reason: "never called the refund tool" },
  criteria: {
    status: "completed" as const,
    generation: 1,
    results: [{ criterionId: "crit-refund", passed: false }],
  },
};

/**
 * What the run query hands back. Swappable so a test can flip a wave off and
 * back onto terminal — `RunLiveBridge` keys its effect on run identity, so a
 * mutation of `runFixture` alone would never reach the snapshot.
 */
const runQueryState = {
  run: runFixture as JourneyRun | null,
  byRunId: undefined as Record<string, JourneyRun> | undefined,
};

/** `journeyRuns:cancelJourneyRun`, recorded so Stop run can be asserted. */
const cancelJourneyRun = vi.fn(async (_args: unknown) => ({ canceled: true }));
/** `runGroupLaunches:stop`, the launch's own stop. */
const stopLaunch = vi.fn(async (_args: unknown) => ({ ok: true }));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useMutation: (mutation: string | FunctionReference<"mutation">) => {
    const name =
      typeof mutation === "string" ? mutation : getFunctionName(mutation);
    return name === "journeyRuns:cancelJourneyRun"
      ? cancelJourneyRun
      : name === "runGroupLaunches:stop"
        ? stopLaunch
        : vi.fn();
  },
  useQuery: (name: string, args?: { runId?: string }) => {
    switch (name) {
      case "journeyRuns:getJourneyRun":
        return runQueryState.byRunId?.[args?.runId ?? ""] ?? runQueryState.run;
      case "hosts:listHosts":
        return hostsFixture;
      default:
        return undefined;
    }
  },
  usePaginatedQuery: () => ({
    results: sessionsFixture,
    status: "Exhausted",
    loadMore: vi.fn(),
    isLoading: false,
  }),
}));

import { toast } from "@/lib/toast";
import { SwarmLiveStreamPane } from "../journey-run-results";
import {
  NewSwarmRunningStep,
  swarmRunGoalLabel,
  swarmRunningTitle,
} from "../new-swarm-running-step";

describe("NewSwarmRunningStep — session stream pane", () => {
  beforeEach(() => {
    streamSubscriptions.clear();
    streamState.sessions = {};
    streamState.cellStatus = {
      "environment:env-1:0": "running",
      "environment:env-1:1": "pending",
    };
    streamState.connected = true;
    streamState.error = null;
    streamState.runComplete = false;
    sessionsFixture = [];
    runFixture.status = "running";
    runFixture.summary = { total: 2, succeeded: 0, failed: 0, rateLimited: 0 };
    runQueryState.run = runFixture;
    runQueryState.byRunId = undefined;
    runFixture.hostSummaries![0].targetId = "environment:env-1";
    runFixture.snapshot!.hosts[0].targetId = "environment:env-1";
    liveTraceState.trace = null;
    persistedState.trace = null;
    persistedState.loading = false;
    persistedState.error = null;
    persistedState.spanError = null;
    traceViewerProps.mockClear();
    vi.mocked(toast.success).mockClear();
    cancelJourneyRun.mockClear();
    stopLaunch.mockClear();
  });

  /** Render the wizard and open the pane on the first session chip. */
  const renderPaneAndSelectSession = async (
    options: Partial<Pick<React.ComponentProps<typeof NewSwarmRunningStep>,
      "chrome" | "launching" | "onOpenSession"
    >> = {},
  ) => {
    render(
      <div className="h-[40rem]">
        <NewSwarmRunningStep
          projectId="proj-1"
          runs={[
            {
              runId: "run-1",
              journeyId: "j-1",
              personaId: "p-1",
              personaName: "Async Documentation Writer",
              personaRole: "Writer",
              label: "Async Documentation Writer · Refund a charge",
              goalLabel: "Refund a charge",
            },
          ]}
          fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
          environments={[
            {
              environmentId: "env-1",
              projectId: "proj-1",
              name: "Prod-like",
              hostId: "host-1",
              revision: 1,
            },
          ]}
          onLeave={vi.fn()}
          onOpenSession={vi.fn()}
          {...options}
        />
      </div>,
    );
    const chips = await screen.findAllByTestId("new-swarm-running-session");
    fireEvent.click(chips[0]!);
    return chips;
  };

  it.each(["page", "wizard"] as const)(
    "offers working session navigation during startup on the %s surface",
    async (chrome) => {
      runFixture.status = "completed";
      streamState.cellStatus["environment:env-1:0"] = "succeeded";
      sessionsFixture = [{
        ...failedSessionFixture,
        chatSessionId: "synth_run-1_env_env-1_0",
        status: "completed",
      }];
      const onOpenSession = vi.fn();
      await renderPaneAndSelectSession({ chrome, launching: true, onOpenSession });
      const open = screen.queryByRole("button", { name: "Open full session detail" });
      if (chrome === "page") {
        expect(open).toBeInTheDocument();
        fireEvent.click(open!);
        expect(onOpenSession).toHaveBeenCalledWith("thread-fail");
      } else {
        expect(open).not.toBeInTheDocument();
      }
    },
  );

  it("keeps session report copy off the chip and the live pane", async () => {
    sessionsFixture = [
      {
        ...failedSessionFixture,
        chatSessionId: "synth_run-1_env_env-1_0",
        verdict: {
          lifecycle: "ran",
          verdict: "passed",
          grading: { state: "settled" },
        },
        observations: [
          {
            evaluatorId: "standard:noToolErrors",
            predicateType: "noToolErrors",
            role: "advisory",
            status: "passed",
          },
        ],
      },
    ];
    await renderPaneAndSelectSession();
    expect(screen.queryByText(/Goal result/)).not.toBeInTheDocument();
    expect(screen.queryByText("Goal failed")).not.toBeInTheDocument();
    expect(screen.queryByText(/User value chain/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Not established/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Execution:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No tool errors/)).not.toBeInTheDocument();
    expect(screen.queryByText(/advisory/)).not.toBeInTheDocument();
    expect(
      screen.getAllByTestId("new-swarm-running-session")[0],
    ).toHaveAttribute("data-goal-result", "passed");
  });

  it("shows the goal grade on a finished conversation rail", async () => {
    sessionsFixture = [
      {
        ...failedSessionFixture,
        chatSessionId: "synth_run-1_env_env-1_0",
        verdict: {
          lifecycle: "ran",
          verdict: "failed",
          grading: { state: "settled" },
        },
      },
    ];
    const [chip, ungradedChip] = await renderPaneAndSelectSession();
    expect(chip).toHaveTextContent("Attempt 1");
    expect(chip).not.toHaveTextContent("Finished");
    expect(chip).toHaveTextContent("Goal not met");
    expect(chip).not.toHaveClass("border-destructive/30");
    expect(screen.getAllByText("Refund a charge")).toHaveLength(1);
    expect(chip).toHaveAccessibleName(/Watch .* session 1\. Finished · Goal not met/);
    expect(ungradedChip).not.toHaveTextContent("Goal not met");
  });

  it("shows a shared goal once and opens each persona's own run", async () => {
    runQueryState.byRunId = {
      "run-1": runFixture,
      "run-2": { ...runFixture, _id: "run-2" },
    };
    render(
      <NewSwarmRunningStep
        projectId="proj-1"
        runs={["Maya", "Jordan"].map((personaName, index) => ({
          runId: `run-${index + 1}`,
          journeyId: `journey-${index + 1}`,
          personaId: `persona-${index + 1}`,
          personaName,
          personaRole: "Shopper",
          label: `${personaName} · Refund a charge`,
          goalLabel: "Refund a charge",
        }))}
        fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
        onLeave={vi.fn()}
        onOpenSession={vi.fn()}
      />,
    );

    const goal = screen.getByRole("region", { name: "Refund a charge" });
    expect(within(goal).getAllByRole("button", { name: /Watch (Maya|Jordan)/ })).toHaveLength(4);
    fireEvent.click(within(goal).getByRole("button", { name: /Watch Jordan.*session 2/ }));
    await waitFor(() => expect(streamSubscriptions.get("run-2")).toBe(true));
    expect(streamSubscriptions.get("run-1")).toBe(false);
  });

  it("keeps unnamed goals with a common opening separate while launching", () => {
    const opening = "Verify that the support tool can look up ";
    const goals = [`${opening}open tickets`, `${opening}resolved tickets`];
    const launchRows = swarmLaunchRows([{
      key: "persona-1",
      name: "Maya",
      role: "Support",
      avatarShape: 0,
      avatarPalette: 0,
      journeys: goals.map((goal) => ({ key: goal, goal })),
    }], [], null);
    render(
      <NewSwarmRunningStep
        projectId="proj-1"
        runs={[]}
        launchRows={launchRows}
        fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
        onLeave={vi.fn()}
        onOpenSession={vi.fn()}
      />,
    );

    for (const goal of goals) {
      expect(screen.getByRole("region", { name: goal, exact: true })).toBeVisible();
    }
  });

  it("subscribes only to the selected run in a ten-run wave", async () => {
    render(
      <NewSwarmRunningStep
        projectId="proj-1"
        runs={Array.from({ length: 10 }, (_, i) => ({
          runId: `run-${i + 1}`, journeyId: `j-${i}`, personaId: "p-1",
          personaName: "Tester", personaRole: "Tester", label: `Goal ${i}`,
        }))}
        fallbackColumns={[{ key: "environment:env-1", label: "Host" }]}
        onLeave={vi.fn()}
        onOpenSession={vi.fn()}
      />,
    );
    const enabledRuns = () => [...streamSubscriptions].filter(([, enabled]) => enabled).map(([id]) => id);
    const chips = await screen.findAllByTestId("new-swarm-running-session");
    expect(enabledRuns()).toEqual([]);
    fireEvent.click(chips[0]!);
    await waitFor(() => expect(enabledRuns()).toEqual(["run-1"]));
    fireEvent.click(chips.at(-1)!);
    await waitFor(() => expect(enabledRuns()).toEqual(["run-10"]));
  });

  it("shows an empty stream pane until a session is clicked", async () => {
    runFixture.hostSummaries![0].targetId = "opaque-target";
    runFixture.snapshot!.hosts[0].targetId = "opaque-target";
    streamState.cellStatus = {
      "opaque-target:0": "running",
      "opaque-target:1": "pending",
    };
    render(
      <div className="h-[40rem]">
        <NewSwarmRunningStep
          projectId="proj-1"
          runs={[
            {
              runId: "run-1",
              journeyId: "j-1",
              personaId: "p-1",
              personaName: "Async Documentation Writer",
              personaRole: "Writer",
              label: "Async Documentation Writer · Refund a charge",
              goalLabel: "Refund a charge",
            },
          ]}
          fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
          environments={[
            {
              environmentId: "env-1",
              projectId: "proj-1",
              name: "Prod-like",
              hostId: "host-1",
              revision: 1,
            },
          ]}
          hosts={[
            {
              hostId: "host-1",
              name: "MCPJam",
              displayName: "MCPJam #2",
              hostConfigId: "config-1",
              modelId: "model-1",
              serverCount: 0,
              createdAt: 1,
              updatedAt: 1,
            },
          ]}
          onLeave={vi.fn()}
          onOpenSession={vi.fn()}
        />
      </div>,
    );

    await screen.findByTestId("new-swarm-running-step");
    expect(screen.getByTestId("new-swarm-running-title")).toHaveTextContent(
      "Swarm running",
    );
    expect(
      screen.getByTestId("new-swarm-running-open-findings"),
    ).toHaveTextContent("Open findings");
    expect(
      screen.queryByTestId("new-swarm-running-done"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^stop$/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("new-swarm-running-progress")).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
    expect(screen.getByText("0 of 2 attempts finished · 0%")).toBeInTheDocument();
    expect(
      screen.queryByText(/select multiple environments/i),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("new-swarm-running-stream")).toBeInTheDocument();
    expect(screen.getByTestId("swarm-live-pane-empty")).toBeInTheDocument();
    expect(screen.getByTestId("swarm-running-hero")).toBeInTheDocument();
    const derivedLabels = await screen.findAllByText("MCPJam #2");
    expect(derivedLabels).toHaveLength(2);
    expect(derivedLabels[0].closest("button")?.querySelector("img")).not.toBeNull();
    expect(
      screen.getByTestId("swarm-running-hero").querySelectorAll("img"),
    ).toHaveLength(3);
    const chips = await screen.findAllByTestId("new-swarm-running-session");
    expect(chips).toHaveLength(2);
    expect(chips[0]).toHaveTextContent("Running");
  });

  it("drops wizard chrome on the run-detail page", async () => {
    render(
      <div className="h-[40rem]">
        <NewSwarmRunningStep
          projectId="proj-1"
          chrome="page"
          runs={[
            {
              runId: "run-1",
              journeyId: "j-1",
              personaId: "p-1",
              personaName: "Async Documentation Writer",
              personaRole: "Writer",
              label: "Async Documentation Writer · Refund a charge",
              goalLabel: "Refund a charge",
            },
          ]}
          fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
          hosts={[{ hostId: "host-1", name: "MCPJam" }]}
          onLeave={vi.fn()}
          onOpenSession={vi.fn()}
        />
      </div>,
    );

    await screen.findByTestId("new-swarm-running-step");
    expect(screen.getByTestId("new-swarm-running-stream")).toBeInTheDocument();
    expect(screen.queryByTestId("new-swarm-running-title")).toBeNull();
    expect(screen.queryByTestId("new-swarm-running-open-findings")).toBeNull();
    expect(screen.queryByTestId("new-swarm-running-progress")).toBeNull();
    expect(screen.queryByTestId("swarm-running-hero")).toBeNull();
    expect(screen.queryByText(/Clients:/)).toBeNull();
  });

  it("keeps the matrix at the top of the page column", async () => {
    render(
      <div className="h-[40rem]">
        <NewSwarmRunningStep
          projectId="proj-1"
          chrome="page"
          runs={Array.from({ length: 10 }, (_, i) => ({
            runId: `run-${i + 1}`,
            journeyId: `j-${i}`,
            personaId: "p-1",
            personaName: "Tester",
            personaRole: "Tester",
            label: `Goal ${i}`,
          }))}
          fallbackColumns={[{ key: "environment:env-1", label: "Host" }]}
          hosts={[{ hostId: "host-1", name: "MCPJam" }]}
          onLeave={vi.fn()}
          onOpenSession={vi.fn()}
        />
      </div>,
    );

    await screen.findAllByTestId("new-swarm-running-session");
    const matrix = screen.getByTestId("new-swarm-running-matrix");
    expect(matrix.parentElement?.firstElementChild).toBe(matrix);
    expect(within(matrix).getAllByText("MCPJam")).not.toHaveLength(0);
  });

  it("opens the live stream pane when a session chip is clicked", async () => {
    render(
      <div className="h-[40rem]">
        <NewSwarmRunningStep
          projectId="proj-1"
          runs={[
            {
              runId: "run-1",
              journeyId: "j-1",
              personaId: "p-1",
              personaName: "Async Documentation Writer",
              personaRole: "Writer",
              label: "Async Documentation Writer · Refund a charge",
              goalLabel: "Refund a charge",
            },
          ]}
          fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
          environments={[
            {
              environmentId: "env-1",
              projectId: "proj-1",
              name: "Prod-like",
              hostId: "host-1",
              revision: 1,
            },
          ]}
          onLeave={vi.fn()}
          onOpenSession={vi.fn()}
        />
      </div>,
    );

    const chips = await screen.findAllByTestId("new-swarm-running-session");
    fireEvent.click(chips[0]!);

    await waitFor(() => {
      expect(screen.getByTestId("swarm-live-pane")).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("swarm-live-pane-empty"),
    ).not.toBeInTheDocument();
    const pane = screen.getByTestId("swarm-live-pane");
    expect(pane).toHaveTextContent(/Session #1/i);
    expect(pane).not.toHaveTextContent(/synth_/);
    expect(pane).not.toHaveTextContent(/Readiness:/i);
    expect(chips[0]).toHaveAttribute("aria-pressed", "true");
  });

  it("names the client page the selected session's goal run recorded, from the run it already reads", async () => {
    runQueryState.run = {
      ...runFixture,
      runnerCapabilities: ["harness-execution", "client-page:1"],
    };
    await renderPaneAndSelectSession();
    const pane = await screen.findByTestId("swarm-live-pane");
    expect(within(pane).getByTestId("swarm-run-client-page")).toHaveTextContent(
      "Client page v1",
    );
  });

  it("adds nothing beside the session for a goal run with no record", async () => {
    runQueryState.run = { ...runFixture, runnerCapabilities: ["harness-execution"] };
    await renderPaneAndSelectSession();
    const pane = await screen.findByTestId("swarm-live-pane");
    expect(pane).toHaveTextContent(/Session #1/i);
    expect(within(pane).queryByTestId("swarm-run-client-page")).toBeNull();
  });

  /**
   * The window cubic found: a session whose run just ended is still in the SSE
   * buffer, so `fallbackTrace` wins the merge — and the swarm stream emits no
   * `trace_snapshot`, so it carries NO spans. The merge only overlaid browser
   * artifacts, so the Trace tab was empty and the BB-153 re-anchoring never
   * reached this pane until the buffer was gone.
   */
  it("overlays the persisted spans and clock onto a live trace that has none", async () => {
    liveTraceState.trace = { traceVersion: 1, messages: [] };
    persistedState.trace = {
      traceVersion: 1,
      messages: [],
      spans: [
        { id: "s1", name: "step", category: "step", startMs: 0, endMs: 10 },
      ],
      traceStartedAtMs: 1_000_000,
      traceEndedAtMs: 1_012_000,
    };

    await renderPaneAndSelectSession();

    await waitFor(() => expect(traceViewerProps).toHaveBeenCalled());
    const props = traceViewerProps.mock.calls.at(-1)![0] as {
      trace: { spans?: unknown[] };
      traceStartedAtMs: number | null;
    };
    expect(props.trace.spans).toHaveLength(1);
    expect(props.traceStartedAtMs).toBe(1_000_000);
  });

  it("shows saved messages when a completed session's live buffer is empty", async () => {
    liveTraceState.trace = { traceVersion: 1, messages: [] };
    const messages = [
      { role: "user", content: "Inspect the server" },
      { role: "assistant", content: "The server is reachable" },
    ];
    persistedState.trace = { traceVersion: 1, messages };
    await renderPaneAndSelectSession();
    await waitFor(() => expect(traceViewerProps).toHaveBeenCalled());
    expect(traceViewerProps.mock.calls.at(-1)![0].trace.messages).toEqual(messages);
  });

  it("explains a stale failure even when no session transcript was persisted", () => {
    render(
      <SwarmLiveStreamPane
        selection={{ targetKey: "environment:env-1", hostId: "host-1", sessionIndex: 0, chatSessionId: "missing-session" }}
        stream={{ ...streamState, sessions: {}, cellStatus: {}, connected: false } as never}
        convexSession={null}
        attempt={{ status: "failed", errorCode: "stale_runner", errorMessage: "Runner heartbeat went silent; run marked stale." }}
        fallbackTrace={null}
        runStatus="failed"
        onOpenCompleted={vi.fn()}
      />,
    );
    expect(screen.getByTestId("swarm-live-pane-failure")).toHaveTextContent("runner stopped reporting progress");
    expect(screen.getByTestId("swarm-live-pane")).toHaveTextContent("May not have run.");
  });

  it("describes a recorded unavailable app view without inferring a reload", () => {
    render(
      <SwarmLiveStreamPane
        selection={{
          targetKey: "environment:env-1",
          hostId: "host-1",
          sessionIndex: 0,
          chatSessionId: "unavailable-view",
        }}
        stream={streamState as never}
        convexSession={null}
        attempt={{ status: "failed", errorMessage: "Error: View is unavailable" }}
        fallbackTrace={null}
        runStatus="failed"
        onOpenCompleted={vi.fn()}
      />,
    );
    const error = screen.getByTestId("swarm-live-pane-failure");
    expect(error).toHaveTextContent("App view unavailable");
    expect(error).toHaveTextContent(
      "The session lost access to the MCP App view. Copy the error details for support.",
    );
    expect(error).not.toHaveTextContent("Open Replay");
    expect(screen.getByTestId("error-card-copy")).toBeInTheDocument();
    expect(screen.getByTestId("swarm-live-pane")).toHaveTextContent(
      "Execution failed · Not graded",
    );
  });

  it("labels a canceled attempt before a session verdict exists", () => {
    render(
      <SwarmLiveStreamPane
        selection={{
          targetKey: "environment:env-1",
          hostId: "host-1",
          sessionIndex: 0,
          chatSessionId: "canceled-session",
        }}
        stream={streamState as never}
        convexSession={null}
        attempt={{ status: "failed", errorCode: "canceled" }}
        fallbackTrace={null}
        runStatus="failed"
        onOpenCompleted={vi.fn()}
      />,
    );
    expect(screen.getByTestId("swarm-live-pane")).toHaveTextContent(
      "Canceled · Not graded",
    );
    expect(screen.queryByTestId("swarm-live-pane-failure")).toBeNull();
  });

  it("shows a retry reason for a sandbox capacity failure without a transcript", () => {
    render(
      <SwarmLiveStreamPane
        selection={{
          targetKey: "environment:env-1",
          hostId: "host-1",
          sessionIndex: 3,
          chatSessionId: "missing-session",
        }}
        stream={{ ...streamState, sessions: {}, cellStatus: {}, connected: false }}
        convexSession={null}
        attempt={{ status: "failed", errorCode: "sandbox_at_capacity" }}
        fallbackTrace={null}
        runStatus="partial"
        onOpenCompleted={vi.fn()}
      />,
    );
    expect(screen.getByTestId("swarm-live-pane-failure")).toHaveTextContent(
      /at capacity.*try the run again/i,
    );
  });

  it("does not reassure with Done when a completed attempt saved an empty transcript", () => {
    persistedState.trace = { traceVersion: 1, messages: [] };
    render(
      <SwarmLiveStreamPane
        selection={{
          targetKey: "environment:env-1",
          hostId: "host-1",
          sessionIndex: 0,
          chatSessionId: "empty-session",
        }}
        stream={
          {
            ...streamState,
            sessions: {},
            cellStatus: {},
            connected: false,
          } as never
        }
        convexSession={null}
        attempt={{ status: "succeeded" }}
        fallbackTrace={null}
        runStatus="completed"
        onOpenCompleted={vi.fn()}
      />
    );
    expect(
      screen.getByTestId("swarm-live-pane")
    ).toHaveTextContent("No transcript recorded");
    expect(screen.getByTestId("swarm-live-pane")).toHaveTextContent(
      "Finished · Not graded"
    );
    expect(screen.getByTestId("swarm-live-pane")).not.toHaveTextContent("Done");
  });

  it("keeps a live transcript that has progressed beyond the saved snapshot", async () => {
    const savedMessages = [{ role: "user", content: "Inspect the server" }];
    const liveMessages = [...savedMessages, { role: "assistant", content: "Checking…" }];
    liveTraceState.trace = { traceVersion: 1, messages: liveMessages };
    persistedState.trace = { traceVersion: 1, messages: savedMessages };
    await renderPaneAndSelectSession();
    await waitFor(() => expect(traceViewerProps).toHaveBeenCalled());
    expect(traceViewerProps.mock.calls.at(-1)![0].trace.messages).toEqual(liveMessages);
  });

  /**
   * The banner must describe what is ON SCREEN, not what one fetch did. Gating
   * it on `spanError` alone let it contradict a timeline drawing real spans
   * (cubic).
   */
  it("stays quiet when the displayed trace has spans despite a span-load failure", async () => {
    liveTraceState.trace = {
      traceVersion: 1,
      messages: [],
      spans: [
        { id: "s1", name: "step", category: "step", startMs: 0, endMs: 10 },
      ],
    };
    persistedState.trace = { traceVersion: 1, messages: [] };
    persistedState.spanError = "Could not load the recorded trace";

    await renderPaneAndSelectSession();

    await waitFor(() => expect(traceViewerProps).toHaveBeenCalled());
    expect(
      screen.queryByTestId("swarm-live-pane-span-error"),
    ).not.toBeInTheDocument();
  });

  it("warns when the displayed trace has no spans and the load failed", async () => {
    persistedState.trace = { traceVersion: 1, messages: [] };
    persistedState.spanError = "Could not load the recorded trace";

    await renderPaneAndSelectSession();

    expect(
      await screen.findByTestId("swarm-live-pane-span-error"),
    ).toHaveTextContent("not because none was recorded");
  });

  /**
   * BB-153's other half: re-anchored offsets tell you a prompt landed 8s in,
   * and only the wall-clock anchor tells you WHEN. `ShareUsageThreadDetail`
   * always passed one; this pane passed nothing, so the swarm view of a
   * session could say strictly less than the User Testing view of it.
   *
   * Read off the DISPLAYED trace, not off `persisted`, so a live stream's own
   * contiguously packed spans are never labelled with the persisted session's
   * clock.
   */
  it("hands the trace viewer the session's wall-clock anchor", async () => {
    persistedState.trace = {
      traceVersion: 1,
      messages: [],
      traceStartedAtMs: 1_000_000,
      traceEndedAtMs: 1_012_000,
    };

    render(
      <div className="h-[40rem]">
        <NewSwarmRunningStep
          projectId="proj-1"
          runs={[
            {
              runId: "run-1",
              journeyId: "j-1",
              personaId: "p-1",
              personaName: "Async Documentation Writer",
              personaRole: "Writer",
              label: "Async Documentation Writer · Refund a charge",
              goalLabel: "Refund a charge",
            },
          ]}
          fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
          environments={[
            {
              environmentId: "env-1",
              projectId: "proj-1",
              name: "Prod-like",
              hostId: "host-1",
              revision: 1,
            },
          ]}
          onLeave={vi.fn()}
          onOpenSession={vi.fn()}
        />
      </div>,
    );

    const chips = await screen.findAllByTestId("new-swarm-running-session");
    fireEvent.click(chips[0]!);

    await waitFor(() => expect(traceViewerProps).toHaveBeenCalled());
    expect(traceViewerProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        traceStartedAtMs: 1_000_000,
        traceEndedAtMs: 1_012_000,
      }),
    );
  });

  /**
   * BB-161 removed the first-finding ping: it advertised a finding and then
   * dropped the viewer somewhere broken. The fixture here HAS a failed
   * criterion, which is what makes the absence meaningful — the banner used to
   * render off exactly this data.
   */
  it("does not ping a first finding, even when a session has one", async () => {
    sessionsFixture = [failedSessionFixture];
    const onLeave = vi.fn();
    const onOpenSession = vi.fn();

    render(
      <div className="h-[40rem]">
        <NewSwarmRunningStep
          projectId="proj-1"
          runs={[
            {
              runId: "run-1",
              journeyId: "j-1",
              personaId: "p-1",
              personaName: "Async Documentation Writer",
              personaRole: "Writer",
              label: "Async Documentation Writer · Refund a charge",
              goalLabel: "Refund a charge",
            },
          ]}
          fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
          environments={[
            {
              environmentId: "env-1",
              projectId: "proj-1",
              name: "Prod-like",
              hostId: "host-1",
              revision: 1,
            },
          ]}
          onLeave={onLeave}
          onOpenSession={onOpenSession}
        />
      </div>,
    );

    await screen.findByTestId("new-swarm-running-step");
    expect(
      screen.queryByTestId("new-swarm-running-finding"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-running-finding-open"),
    ).not.toBeInTheDocument();

    // The one door out is still there, and still goes to Findings.
    fireEvent.click(screen.getByTestId("new-swarm-running-open-findings"));
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  /**
   * BB-195: two CTAs both called `onLeave`, so "Done" was a second control
   * that looked equal and went to the same place. BB-161: the finish is
   * announced and then walks the viewer to Findings on its own.
   */
  const cancellationProps = {
    projectId: "proj-1",
    runs: [
      {
        runId: "run-1",
        journeyId: "j-1",
        personaId: "p-1",
        personaName: "Writer",
        personaRole: "Writer",
        label: "Refund",
      },
    ],
    fallbackColumns: [{ key: "environment:env-1", label: "Prod-like" }],
    environments: [],
    onLeave: vi.fn(),
    onOpenSession: vi.fn(),
  };

  it("updates the live snapshot when only cancellation flags change", async () => {
    const view = render(<NewSwarmRunningStep {...cancellationProps} />);
    await screen.findByTestId("new-swarm-running-stop");
    runQueryState.run = { ...runFixture, cancelRequested: true };
    view.rerender(<NewSwarmRunningStep {...cancellationProps} />);
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-running-stop")).toBeDisabled(),
    );
    runQueryState.run = {
      ...runFixture,
      cancelRequested: true,
      cleanupPending: true,
    };
    view.rerender(<NewSwarmRunningStep {...cancellationProps} />);
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-running-title")).toHaveTextContent(
        "Stop requested",
      ),
    );
    runQueryState.run = {
      ...runFixture,
      cancelRequested: true,
      cleanupPending: false,
    };
    view.rerender(<NewSwarmRunningStep {...cancellationProps} />);
    await waitFor(() =>
      expect(
        screen.getByTestId("new-swarm-running-title"),
      ).not.toHaveTextContent("Stop requested"),
    );
  });

  it("keeps an uncanceled failure visible alongside a canceled goal", async () => {
    const failed = {
      ...runFixture,
      status: "failed" as const,
      summary: { total: 2, succeeded: 0, failed: 2, rateLimited: 0 },
      attempts: [
        {
          hostId: "host-1",
          targetId: "environment:env-1",
          sessionIdx: 0,
          chatSessionId: null,
          status: "failed" as const,
          errorCode: "host_worker_failed",
          errorMessage: "Error: View is unavailable",
        },
      ],
    };
    runQueryState.byRunId = {
      "run-1": failed,
      "run-2": {
        ...failed,
        id: "run-2",
        cancelRequested: true,
        cleanupPending: false,
      },
    };
    render(
      <NewSwarmRunningStep
        {...cancellationProps}
        runs={[
          ...cancellationProps.runs,
          { ...cancellationProps.runs[0], runId: "run-2", journeyId: "j-2" },
        ]}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-running-title")).toHaveTextContent(
        "Swarm failed",
      ),
    );
    expect(screen.getByTestId("new-swarm-running-failure")).toHaveTextContent(
      "Select a failed session to see its error details.",
    );
  });

  it.each(["provider", "account"] as const)(
    "clears the %s callout when a Stop receipt arrives after the last snapshot",
    async (kind) => {
      const limited = {
        ...runFixture,
        summary: { total: 2, succeeded: 0, failed: 0, rateLimited: 1 },
        attempts: [
          {
            hostId: "host-1",
            targetId: "environment:env-1",
            sessionIdx: 0,
            chatSessionId: null,
            status: "rate_limited" as const,
            errorCode:
              kind === "account" ? "spend_cap_exceeded" : "rate_limited",
            errorMessage: null,
          },
        ],
      };
      runQueryState.run = limited;
      let resolveCancel!: (value: { canceled: boolean }) => void;
      cancelJourneyRun.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCancel = resolve;
          }),
      );
      const view = render(<NewSwarmRunningStep {...cancellationProps} />);
      const callout =
        kind === "account"
          ? "new-swarm-running-account-limit"
          : "new-swarm-running-rate-limit";
      await screen.findByTestId(callout);
      fireEvent.click(screen.getByTestId("new-swarm-running-stop"));
      fireEvent.click(
        await screen.findByTestId("new-swarm-running-stop-confirm"),
      );
      runQueryState.run = { ...limited, status: "failed" };
      view.rerender(<NewSwarmRunningStep {...cancellationProps} />);
      expect(screen.getByTestId(callout)).toBeInTheDocument();
      resolveCancel({ canceled: true });
      await waitFor(() =>
        expect(screen.queryByTestId(callout)).not.toBeInTheDocument(),
      );
    },
  );

  it("counts a fully canceled goal as canceled", async () => {
    runQueryState.run = {
      ...runFixture,
      status: "failed",
      cancelRequested: true,
      summary: { total: 3, succeeded: 0, failed: 3, rateLimited: 0 },
      attempts: [0, 1, 2].map((sessionIdx) => ({
        hostId: "host-1",
        targetId: "environment:env-1",
        sessionIdx,
        chatSessionId: null,
        status: "failed" as const,
        errorCode: "canceled",
        errorMessage: null,
      })),
    };
    render(<NewSwarmRunningStep {...cancellationProps} />);
    expect(await screen.findByText("3/3 canceled")).toBeVisible();
  });

  it("excludes canceled failures from the account-limit breakdown", async () => {
    const failed = {
      ...runFixture,
      status: "failed" as const,
      summary: { total: 2, succeeded: 0, failed: 2, rateLimited: 0 },
    };
    runQueryState.byRunId = {
      "run-1": {
        ...failed,
        summary: { ...failed.summary, failed: 0, rateLimited: 1 },
        attempts: [
          {
            hostId: "host-1",
            targetId: "environment:env-1",
            sessionIdx: 0,
            chatSessionId: null,
            status: "rate_limited",
            errorCode: "spend_cap_exceeded",
            errorMessage: null,
          },
        ],
      },
      "run-2": { ...failed, cancelRequested: true },
    };
    render(
      <NewSwarmRunningStep
        {...cancellationProps}
        runs={[
          ...cancellationProps.runs,
          { ...cancellationProps.runs[0], runId: "run-2", journeyId: "j-2" },
        ]}
      />,
    );
    expect(
      await screen.findByTestId("new-swarm-running-account-limit"),
    ).toHaveTextContent("0 completed, 0 failed, 1 stopped at an organization usage limit");
  });

  it.each([true, false])(
    "restores cancellation in the wizard (cleanupPending=%s)",
    async (cleanupPending) => {
      runQueryState.run = {
        ...runFixture,
        status: cleanupPending ? "running" : "failed",
        cancelRequested: true,
        cleanupPending,
      };
      render(
        <NewSwarmRunningStep
          projectId="proj-1"
          runs={[
            {
              runId: "run-1",
              journeyId: "j-1",
              personaId: "p-1",
              personaName: "Writer",
              personaRole: "Writer",
              label: "Refund a charge",
            },
          ]}
          fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
          environments={[]}
          onLeave={vi.fn()}
          onOpenSession={vi.fn()}
        />,
      );
      await waitFor(() =>
        expect(
          screen.getByTestId("new-swarm-running-title").textContent,
        ).toContain(cleanupPending ? "Stop requested" : "Swarm stopped"),
      );
      expect(toast.success).not.toHaveBeenCalledWith("Swarm complete!");
    },
  );

  it("does not complete or leave while more goals are still launching", async () => {
    runFixture.status = "completed";
    runFixture.summary = { total: 2, succeeded: 2, failed: 0, rateLimited: 0 };
    const onLeave = vi.fn();
    const onRunsComplete = vi.fn();
    const props = {
      projectId: "proj-1",
      runs: [{ runId: "run-1", journeyId: "j-1", personaId: "p-1", personaName: "Writer", personaRole: "Writer", label: "Writer · Refund" }],
      fallbackColumns: [{ key: "environment:env-1", label: "Prod-like" }],
      onLeave,
      onOpenSession: vi.fn(),
      onRunsComplete,
    };
    const view = render(<NewSwarmRunningStep {...props} launching />);
    await screen.findByText("Starting swarm");
    expect(screen.getByTestId("new-swarm-running-open-findings")).toBeDisabled();
    expect(onRunsComplete).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalledWith("Swarm complete!");
    expect(onLeave).not.toHaveBeenCalled();

    view.rerender(<NewSwarmRunningStep {...props} launching={false} />);
    await waitFor(() => expect(onRunsComplete).toHaveBeenCalledTimes(1));
  });

  it("keeps starting while the server still has goals to start, but lets the viewer leave", async () => {
    runFixture.status = "completed";
    runFixture.summary = { total: 2, succeeded: 2, failed: 0, rateLimited: 0 };
    const onLeave = vi.fn();
    const onRunsComplete = vi.fn();
    const started = {
      key: "j-1",
      personaId: "p-1",
      personaName: "Writer",
      goal: "Refund",
      status: "starting" as const,
      runId: "run-1",
    };
    const queued = {
      key: "j-2",
      personaId: "p-2",
      personaName: "Ops",
      goal: "Page on-call",
      status: "queued" as const,
    };
    const props = {
      projectId: "proj-1",
      runs: [{ runId: "run-1", journeyId: "j-1", personaId: "p-1", personaName: "Writer", personaRole: "Writer", label: "Writer · Refund" }],
      fallbackColumns: [{ key: "environment:env-1", label: "Prod-like" }],
      onLeave,
      onOpenSession: vi.fn(),
      onRunsComplete,
    };
    const view = render(
      <NewSwarmRunningStep {...props} launchRows={[started, queued]} />,
    );
    await screen.findByText("Starting swarm");
    expect(screen.getByText("1 of 2 goals started")).toBeVisible();
    // The launch runs on the server, so leaving does not stop it.
    expect(
      screen.getByTestId("new-swarm-running-open-findings"),
    ).not.toBeDisabled();
    expect(onRunsComplete).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalledWith("Swarm complete!");

    view.rerender(
      <NewSwarmRunningStep
        {...props}
        launchRows={[started, { ...queued, status: "not_started" }]}
      />,
    );
    await waitFor(() => expect(onRunsComplete).toHaveBeenCalledTimes(1));
  });

  describe("stopping while the server still has goals to start", () => {
    const row = (key: string, extra: object) => ({
      key,
      personaId: `p-${key}`,
      personaName: "Writer",
      goal: "Refund",
      ...extra,
    });
    const props = {
      projectId: "proj-1",
      swarmRunId: "sr_1",
      runs: [
        {
          runId: "run-1",
          journeyId: "j-1",
          personaId: "p-1",
          personaName: "Writer",
          personaRole: "Writer",
          label: "Writer · Refund",
        },
      ],
      fallbackColumns: [{ key: "environment:env-1", label: "Prod-like" }],
      onLeave: vi.fn(),
      onOpenSession: vi.fn(),
    };
    const starting = [
      row("j-1", { status: "starting" as const, runId: "run-1" }),
      row("j-2", { status: "queued" as const }),
    ];

    it("stops the launch before the runs, so it starts no more", async () => {
      render(<NewSwarmRunningStep {...props} launchRows={starting} />);

      await screen.findByText("Starting swarm");
      fireEvent.click(screen.getByTestId("new-swarm-running-stop"));
      fireEvent.click(
        await screen.findByTestId("new-swarm-running-stop-confirm"),
      );

      await waitFor(() =>
        expect(cancelJourneyRun).toHaveBeenCalledWith({
          journeyRunId: "run-1",
        }),
      );
      expect(stopLaunch).toHaveBeenCalledWith({
        projectId: "proj-1",
        runGroupId: "sr_1",
      });
      expect(stopLaunch.mock.invocationCallOrder[0]).toBeLessThan(
        cancelJourneyRun.mock.invocationCallOrder[0],
      );
    });

    it("stops the launch even when every run it started has finished", async () => {
      runFixture.status = "completed";
      runFixture.summary = {
        total: 2,
        succeeded: 2,
        failed: 0,
        rateLimited: 0,
      };
      render(<NewSwarmRunningStep {...props} launchRows={starting} />);

      await screen.findByText("Starting swarm");
      fireEvent.click(screen.getByTestId("new-swarm-running-stop"));
      fireEvent.click(
        await screen.findByTestId("new-swarm-running-stop-confirm"),
      );

      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith("Launch stopped"),
      );
      expect(stopLaunch).toHaveBeenCalledTimes(1);
      expect(cancelJourneyRun).not.toHaveBeenCalled();
    });

    it("offers no stop before the launch has been answered", async () => {
      render(
        <NewSwarmRunningStep {...props} launching launchRows={starting} />,
      );

      await screen.findByText("Starting swarm");
      expect(screen.queryByTestId("new-swarm-running-stop")).toBeNull();
    });
  });

  it("announces a finished wave and goes to Findings by itself", async () => {
    runFixture.status = "completed";
    runFixture.summary = { total: 2, succeeded: 2, failed: 0, rateLimited: 0 };
    const onLeave = vi.fn();
    const onRunsComplete = vi.fn();

    render(
      <div className="h-[40rem]">
        <NewSwarmRunningStep
          projectId="proj-1"
          runs={[
            {
              runId: "run-1",
              journeyId: "j-1",
              personaId: "p-1",
              personaName: "Async Documentation Writer",
              personaRole: "Writer",
              label: "Async Documentation Writer · Refund a charge",
              goalLabel: "Refund a charge",
            },
          ]}
          fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
          environments={[
            {
              environmentId: "env-1",
              projectId: "proj-1",
              name: "Prod-like",
              hostId: "host-1",
              revision: 1,
            },
          ]}
          onLeave={onLeave}
          onOpenSession={vi.fn()}
          onRunsComplete={onRunsComplete}
        />
      </div>,
    );

    await screen.findByTestId("new-swarm-running-step");
    expect(screen.getByTestId("new-swarm-running-title")).toHaveTextContent(
      "Swarm finished",
    );
    // One primary, and no second button that looks equal to it.
    expect(
      screen.getByTestId("new-swarm-running-open-findings"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-running-done"),
    ).not.toBeInTheDocument();

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Swarm complete!"),
    );
    // The rail needs this to draw a checkmark on the last step, and it has to
    // arrive BEFORE the trip out or the checkmark is never on screen.
    expect(onRunsComplete).toHaveBeenCalledTimes(1);
    // Not yet: the dwell is what makes the finished frame observable at all.
    expect(onLeave).not.toHaveBeenCalled();

    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1), {
      timeout: 4000,
    });
    expect(onLeave).toHaveBeenCalledTimes(1);
    // The announcement is one-shot even though the terminal effect can set up
    // more than once.
    expect(onRunsComplete).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  /**
   * A wave that goes terminal, blips, and settles terminal again replays the
   * completion effect: the cleanup cancels the pending trip, and the second
   * setup has to schedule a new one. Guarding the timer behind the
   * announcement ref left that setup with nothing scheduled, stranding the
   * viewer on a finished run.
   */
  it("re-arms the trip when a settled wave blips back to running", async () => {
    runFixture.status = "completed";
    runFixture.summary = { total: 2, succeeded: 2, failed: 0, rateLimited: 0 };
    const onLeave = vi.fn();
    const onRunsComplete = vi.fn();

    const tree = () => (
      <div className="h-[40rem]">
        <NewSwarmRunningStep
          projectId="proj-1"
          runs={[
            {
              runId: "run-1",
              journeyId: "j-1",
              personaId: "p-1",
              personaName: "Async Documentation Writer",
              personaRole: "Writer",
              label: "Async Documentation Writer · Refund a charge",
              goalLabel: "Refund a charge",
            },
          ]}
          fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
          environments={[
            {
              environmentId: "env-1",
              projectId: "proj-1",
              name: "Prod-like",
              hostId: "host-1",
              revision: 1,
            },
          ]}
          onLeave={onLeave}
          onOpenSession={vi.fn()}
          onRunsComplete={onRunsComplete}
        />
      </div>
    );

    const { rerender } = render(tree());

    // Terminal: announced, and the trip is pending behind the dwell.
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Swarm complete!"),
    );
    expect(onLeave).not.toHaveBeenCalled();

    // Off terminal mid-dwell. A new object, or the bridge effect never re-runs.
    runQueryState.run = { ...runFixture, status: "running" } as JourneyRun;
    rerender(tree());
    // Back on, which is the setup that has to re-arm.
    runQueryState.run = { ...runFixture, status: "completed" } as JourneyRun;
    rerender(tree());

    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1), {
      timeout: 4000,
    });
    // The replay re-arms the trip without re-announcing it.
    expect(onRunsComplete).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  /**
   * "Open findings" leaves; it does not cancel. Without a stop here, the only
   * way to end a swarm from the screen that launched it was to leave first
   * and find "Stop run" on `/swarms/:id`.
   */
  it("stops the wave from the Run swarm step, and says stopped rather than complete", async () => {
    const onLeave = vi.fn();
    const tree = () => (
      <div className="h-[40rem]">
        <NewSwarmRunningStep
          projectId="proj-1"
          runs={[
            {
              runId: "run-1",
              journeyId: "j-1",
              personaId: "p-1",
              personaName: "Async Documentation Writer",
              personaRole: "Writer",
              label: "Async Documentation Writer · Refund a charge",
              goalLabel: "Refund a charge",
            },
          ]}
          fallbackColumns={[{ key: "environment:env-1", label: "Prod-like" }]}
          onLeave={onLeave}
          onOpenSession={vi.fn()}
        />
      </div>
    );
    const { rerender } = render(tree());

    await screen.findByTestId("new-swarm-running-step");
    // Confirmed first: opening the popover cancels nothing.
    fireEvent.click(screen.getByTestId("new-swarm-running-stop"));
    expect(cancelJourneyRun).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByTestId("new-swarm-running-stop-confirm"),
    );

    await waitFor(() =>
      expect(cancelJourneyRun).toHaveBeenCalledWith({ journeyRunId: "run-1" }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Run stopped"),
    );
    // Stopping is not leaving.
    expect(onLeave).not.toHaveBeenCalled();

    // The backend settles a canceled run as `failed`.
    runQueryState.run = {
      ...runFixture,
      status: "failed",
      error: "canceled",
      summary: { total: 2, succeeded: 0, failed: 2, rateLimited: 0 },
    } as JourneyRun;
    rerender(tree());

    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-running-title")).toHaveTextContent(
        /^Swarm stopped/,
      ),
    );
    expect(screen.queryByTestId("new-swarm-running-stop")).toBeNull();
    expect(screen.queryByTestId("new-swarm-running-failure")).toBeNull();
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1), {
      timeout: 4000,
    });
    expect(toast.success).not.toHaveBeenCalledWith("Swarm complete!");
  });

  it("leaves Stop run to the detail page's live strip on the page chrome", async () => {
    render(
      <NewSwarmRunningStep
        projectId="proj-1"
        chrome="page"
        runs={[
          {
            runId: "run-1",
            journeyId: "j-1",
            personaId: "p-1",
            personaName: "Tester",
            personaRole: "Tester",
            label: "Goal",
          },
        ]}
        fallbackColumns={[{ key: "environment:env-1", label: "Host" }]}
        onLeave={vi.fn()}
        onOpenSession={vi.fn()}
      />,
    );
    await screen.findByTestId("new-swarm-running-step");
    expect(screen.queryByTestId("new-swarm-running-stop")).toBeNull();
  });
});

describe("NewSwarmRunningStep — frame copy", () => {
  it("shows the wave state independently of the attempt count", () => {
    expect(swarmRunningTitle({ allTerminal: false, succeeded: 0, rateLimited: 0 }))
      .toBe("Swarm running");
    expect(swarmRunningTitle({ allTerminal: true, succeeded: 30, rateLimited: 0 }))
      .toBe("Swarm finished");
    expect(swarmRunningTitle({ allTerminal: true, succeeded: 0, rateLimited: 15 }))
      .toBe("Swarm could not run");
    expect(swarmRunningTitle({ allTerminal: true, succeeded: 0, rateLimited: 0 }))
      .toBe("Swarm failed");
    expect(swarmRunningTitle({ allTerminal: true, succeeded: 0, rateLimited: 0, stopped: true }))
      .toBe("Swarm stopped");
  });

  it("keeps the goal name in the cell", () => {
    expect(swarmRunGoalLabel({ label: "Ada · Refund a charge" }))
      .toBe("Refund a charge");
  });
});

vi.mock("@/hooks/use-host-snapshot", () => ({
  useHostSnapshotForSession: () => ({
    status: "ready", snapshot: { hostStyle: "mcpjam" },
  }),
  useHostSnapshotForHost: () => ({
    status: "ready", snapshot: { hostStyle: "mcpjam" },
  }),
}));
