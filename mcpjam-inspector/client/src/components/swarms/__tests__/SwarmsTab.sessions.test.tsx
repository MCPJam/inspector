import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JourneySessionRow } from "@/lib/swarm-api";

// NewJourneyButton's Advanced → Judge section pulls the model catalog via
// useAvailableModels (AppStateProvider-coupled); these tests render SwarmsTab
// without providers, so stub it to an empty catalog.
vi.mock("@/hooks/use-host-snapshot", () => ({
  useHostSnapshotForHost: () => ({ status: "unavailable" }),
  useHostSnapshotForSession: () => ({ status: "unavailable" }),
}));

vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: [] }),
}));

/**
 * CONTRACT (finding 4): the sessions-by-run view must call the backend query
 * `journeyRuns:listSessionsByJourneyRun` with the arg name `journeyRunId` (NOT
 * `runId`), and consume the REAL `JourneySessionDto` — whose identifier is `id`
 * (not `_id`). A test that mocked the query away wouldn't catch the wrong arg
 * name (Convex would throw at runtime). Here we intercept `usePaginatedQuery`
 * and assert the actual (name, args) the component dispatches, then assert the
 * row's `id` is what the viewer opens.
 *
 * The top-level Journeys tab defaults to `journeyRuns:listSessionsByProject`
 * (`{ projectId }`) and narrows to `listSessionsByPersona`
 * when a persona filter is applied via the top bar — same `id`-keyed DTO.
 */

const persona = {
  _id: "persona-1",
  personaId: "p1",
  name: "Persona One",
  role: "tester",
  notes: "",
};
const journey = {
  _id: "journey-1",
  personaRefId: "persona-1",
  name: "Flight booking",
  goal: "Book a flight",
  hostIds: ["host-1", "host-2"],
  config: { sessionsPerTarget: 2, maxTurns: 6 },
};
const secondPersona = { ...persona, _id: "persona-2", name: "Persona Two" };
const secondJourney = {
  ...journey,
  _id: "journey-2",
  personaRefId: secondPersona._id,
  goal: "Reschedule a flight",
};
const host = { hostId: "host-1", name: "Host One" };
const hostTwo = { hostId: "host-2", name: "Host Two" };

const run = {
  _id: "run-1",
  status: "completed",
  summary: { total: 1, succeeded: 1, failed: 0, rateLimited: 0 },
  hostSummaries: [
    { hostId: "host-1", total: 1, succeeded: 1, failed: 0, rateLimited: 0 },
  ],
  createdAt: 1,
};

/** Partial run: Host Two failed both attempts with no persisted chatSessions. */
const runWithMissingFailures = {
  _id: "run-fail",
  status: "partial",
  summary: { total: 4, succeeded: 2, failed: 2, rateLimited: 0 },
  hostSummaries: [
    { hostId: "host-1", total: 2, succeeded: 2, failed: 0, rateLimited: 0 },
    { hostId: "host-2", total: 2, succeeded: 0, failed: 2, rateLimited: 0 },
  ],
  createdAt: 2,
};

// A real JourneySessionDto row — identifier is `id`.
// `status: "active"` is the chat-session lifecycle (often sticks after the
// journey run finishes) — UI must not show it as "journey still happening".
const session = {
  id: "thread-xyz",
  chatSessionId: "synth_run-1_host-1_0",
  projectId: "proj-1",
  hostId: "host-1",
  personaRefId: "persona-1",
  journeyRunId: "run-1",
  swarmRunGroupId: "shared-launch",
  journeyRefId: "journey-1",
  status: "active",
  modelId: "anthropic/claude-haiku-4.5",
  startedAt: 1,
  lastActivityAt: 2,
  messageCount: 4,
  firstMessagePreview: "hello",
  personaLabel: "Persona One",
  visitorDisplayName: "Persona One",
  synthetic: true,
  readiness: { status: "completed", verdict: "ready", issueCount: 0 },
};

// The strip's cohort follows `journeyRunIds`: with a wave it reports that
// wave, without one the whole project.
const swarmSessionMetrics = (sessionCount: number) => ({
  sessionCount,
  analyzedCount: sessionCount,
  truncated: false,
  toolCallCount: 100,
  toolErrorCount: 8,
  toolErrorRate: 0.08,
  sessionsWithToolErrors: 5,
  topFailingTool: { toolName: "search_web", errorCount: 4 },
  avgToolCallsPerSession: 8.3,
  latencyP50Ms: sessionCount * 1000,
  latencyP95Ms: 18500,
  avgTokensPerSession: 3200,
  tokenSampleCount: sessionCount,
  trend: [],
});

// Capture every paginated-query dispatch so we can assert the session query's
// arg NAME is `journeyRunId`.
const paginatedCalls: Array<{ name: string; args: unknown }> = [];
const linkedGoalReads = vi.fn();
let projectSessionsStatus:
  | "LoadingFirstPage"
  | "CanLoadMore"
  | "LoadingMore"
  | "Exhausted" = "Exhausted";
const projectSessionsLoadMore = vi.fn();
let additionalProjectSessions: JourneySessionRow[] = [];
let personaSessionsStatus: "CanLoadMore" | "LoadingMore" | "Exhausted" =
  "Exhausted";
const personaSessionsLoadMore = vi.fn();
let hasSessions = true;

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (reference: string | FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = typeof reference === "string" ? reference : getFunctionName(reference);
    switch (name) {
      case "journeyRuns:getJourneyRun": {
        const { runId } = args as { runId: string };
        return {
          ...(runId === "run-fail" ? runWithMissingFailures : run),
          _id: runId,
          journeyRefId: runId === "run-second" ? secondJourney._id : journey._id,
        };
      }
      case "personas:listPersonas":
        return [persona, secondPersona];
      case "journeys:listJourneysByPersona":
        return (args as { personaRefId: string }).personaRefId ===
          secondPersona._id
          ? [secondJourney]
          : [journey];
      case "journeys:getJourney": {
        linkedGoalReads(args);
        const { projectId, journeyRefId } = args as {
          projectId: string;
          journeyRefId: string;
        };
        if (projectId !== "proj-1") return null;
        return (
          [journey, secondJourney].find((item) => item._id === journeyRefId) ?? null
        );
      }
      case "hosts:listHosts":
        return [host, hostTwo];
      case "journeys:getJourneyRollup":
        return { journeyRefId: "journey-1", runCount: 2, hosts: [] };
      case "journeyRuns:getSwarmSessionMetrics":
        return swarmSessionMetrics(
          (args as { journeyRunIds?: readonly string[] }).journeyRunIds?.includes("run-other")
            ? 31
            : (args as { journeyRunIds?: readonly string[] }).journeyRunIds?.length
              ? 14
              : 653
        );
      default:
        return undefined;
    }
  },
  useMutation: () => vi.fn(),
  usePaginatedQuery: (reference: string | FunctionReference<"query">, args: unknown) => {
    const name = typeof reference === "string" ? reference : getFunctionName(reference);
    paginatedCalls.push({ name, args });
    if (name === "journeyRuns:listJourneyRuns") {
      return {
        results: [runWithMissingFailures, run],
        status: "Exhausted",
        loadMore: vi.fn(),
        isLoading: false,
      };
    }
    if (name === "journeyRuns:listSessionsByJourneyRun") {
      const journeyRunId =
        args && typeof args === "object" && "journeyRunId" in args
          ? (args as { journeyRunId: string }).journeyRunId
          : null;
      // Partial run: only Host One persisted sessions; Host Two failures have
      // no chatSession rows. Completed run: single session fixture.
      const results =
        journeyRunId === "run-fail"
          ? [
              {
                ...session,
                chatSessionId: "synth_run-fail_host-1_0",
              },
              {
                ...session,
                id: "thread-abc",
                hostId: "host-1",
                chatSessionId: "synth_run-fail_host-1_1",
              },
            ]
          : [session];
      return {
        results,
        status: "Exhausted",
        loadMore: vi.fn(),
        isLoading: false,
      };
    }
    if (name === "journeyRuns:listSessionsByProject") {
      return {
        results:
          projectSessionsStatus === "LoadingFirstPage" || !hasSessions
            ? []
            : [
                session,
                {
                  ...session,
                  id: "thread-h2",
                  hostId: "host-2",
                  chatSessionId: "synth_run-1_host-2_0",
                  firstMessagePreview: "hola",
                },
                ...additionalProjectSessions,
              ],
        status: projectSessionsStatus,
        loadMore: projectSessionsLoadMore,
        isLoading: false,
      };
    }
    if (name === "journeyRuns:listSessionsByPersona") {
      const { personaRefId, includeConversation } = args as {
        personaRefId: string;
        includeConversation?: boolean;
      };
      return {
        results: hasSessions ? [
          { ...session, conversation: includeConversation ? { goal: "Order support" } : undefined },
          ...additionalProjectSessions.filter((row) => row.personaRefId === personaRefId),
        ] : [],
        status: personaSessionsStatus,
        loadMore: personaSessionsLoadMore,
        isLoading: false,
      };
    }
    return {
      results: [],
      status: "Exhausted",
      loadMore: vi.fn(),
      isLoading: false,
    };
  },
}));

// Stub the heavy session viewer but SURFACE the threadId it's opened with so we
// can assert the deep-link/viewer consumes the row's `id`.
vi.mock("@/components/connection/share-usage/ShareUsageThreadDetail", () => ({
  ShareUsageThreadDetail: ({
    threadId,
    shareTarget,
    promote,
    hideInternalScreenshotCalls,
    headerTitle,
    headerLeading,
    renderMetrics,
  }: {
    threadId: string;
    shareTarget?: { path: string };
    promote?: { projectId: string; canPromote: boolean };
    hideInternalScreenshotCalls?: boolean;
    headerTitle?: string;
    headerLeading?: ReactNode;
    renderMetrics?: (judge: ReactNode) => ReactNode;
  }) => (
    <div
      data-testid="viewer"
      data-thread-id={threadId}
      data-link={shareTarget?.path}
      data-promote-project={promote?.projectId ?? ""}
      data-can-promote={promote ? String(promote.canPromote) : ""}
      data-hide-internal-screenshot-calls={String(
        hideInternalScreenshotCalls ?? false,
      )}
    >
      {headerLeading}
      {headerTitle ? <h2>{headerTitle}</h2> : "viewer"}
      {renderMetrics?.(null)}
    </div>
  ),
}));
vi.mock("@/lib/scenario-session", () => ({
  getShareableAppOrigin: () => "https://app.test",
}));
vi.mock("@/hooks/useViews", () => ({
  useProjectServerAttachments: () => ({
    serverAttachments: [],
    isLoading: false,
  }),
  useProjectServers: () => ({ servers: [], isLoading: false }),
  useDbUserReady: () => true,
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { setFreeHistoryAccessState } from "@/components/billing/HistoryAccessNotice";
import { SwarmsTab } from "../SwarmsTab";
import { SwarmsSessionsPanel } from "../SwarmsSessionsPanel";
import { openPersonasTab } from "./swarms-tab-test-helpers";

beforeEach(() => {
  paginatedCalls.length = 0;
  projectSessionsStatus = "Exhausted";
  additionalProjectSessions = [];
  projectSessionsLoadMore.mockReset();
  personaSessionsStatus = "Exhausted";
  personaSessionsLoadMore.mockReset();
  hasSessions = true;
  setFreeHistoryAccessState({ organizationId: null, isLimited: false });
});

afterEach(() => {
  window.history.replaceState({}, "", "/");
  vi.clearAllMocks();
});

function openLinkedRun(runId = "run-1") {
  window.history.replaceState({}, "", `/swarms?persona=persona-1&run=${runId}`);
  render(<SwarmsTab projectId="proj-1" isAuthenticated />);
}

async function selectFirstDoneCell() {
  const matrix = await screen.findByTestId("swarm-sessions-matrix");
  const doneCell = within(matrix)
    .getAllByTestId("swarm-host-cell")
    .find((el) => el.getAttribute("data-outcome") === "succeeded");
  expect(doneCell).toBeTruthy();
  fireEvent.click(doneCell!);
}

function openSessionsTab() {
  fireEvent.click(
    within(screen.getByLabelText("Swarm view")).getByRole("button", {
      name: /^sessions$/i,
    })
  );
}

async function selectPersonaFilter(name: string) {
  const trigger = screen.getByRole("button", { name: /^Filters/i });
  if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
  const filter = await screen.findByTestId("swarms-sessions-persona-filter");
  fireEvent.click(filter);
  fireEvent.click(await screen.findByRole("option", { name }));
}

describe("SwarmsTab — sessions-by-run query contract", () => {
  it("queries listSessionsByJourneyRun with { journeyRunId } and opens the viewer on the row's `id`", async () => {
    openLinkedRun();

    // CONTRACT: the session query is dispatched with the arg name `journeyRunId`
    // (NOT `runId`) carrying the id of the linked run.
    await waitFor(() => {
      const call = [...paginatedCalls]
        .reverse()
        .find((c) => c.name === "journeyRuns:listSessionsByJourneyRun");
      expect(call).toBeTruthy();
      expect(call!.args).toEqual({ journeyRunId: "run-1" });
      // The wrong (old) arg name must not be present.
      expect((call!.args as Record<string, unknown>).runId).toBeUndefined();
    });

    await selectFirstDoneCell();
    fireEvent.click(
      await screen.findByRole("button", { name: /open full session detail/i })
    );

    // CONTRACT: the viewer + deep-link consume the row's `id` (thread-xyz).
    const viewer = await screen.findByTestId("viewer");
    expect(viewer.getAttribute("data-thread-id")).toBe("thread-xyz");
    expect(viewer).toHaveAttribute(
      "data-link",
      "/swarms/run-1?tab=sessions&session=thread-xyz",
    );
    expect(viewer.getAttribute("data-hide-internal-screenshot-calls")).toBe(
      "true",
    );
  });

  it("hands the selected session's promote capability to the detail pane", async () => {
    // The affordance itself lives in ShareUsageThreadDetail (shared with User
    // Testing); SwarmsTab's remaining job is supplying the project scope and
    // the member-tier verdict the thread row can't carry.
    openLinkedRun();

    await selectFirstDoneCell();
    fireEvent.click(
      await screen.findByRole("button", { name: /open full session detail/i })
    );

    await waitFor(() => {
      const viewer = screen.getByTestId("viewer");
      expect(viewer.getAttribute("data-thread-id")).toBe("thread-xyz");
      expect(viewer.getAttribute("data-promote-project")).toBe("proj-1");
      // Swarms is member-gated at the route, so being here is the check.
      expect(viewer.getAttribute("data-can-promote")).toBe("true");
    });
  });

  it("scopes session metrics to the run on a run Sessions tab", () => {
    render(
      <SwarmsSessionsPanel
        projectId="proj-1"
        personas={[persona]}
        personaRefId={null}
        onPersonaRefIdChange={() => {}}
        journeyRunIds={["run-1"]}
      />,
    );

    const panel = screen.getByTestId("swarms-sessions-panel");
    const conversations = within(panel).getByRole("region", { name: "Session history" });
    expect(within(panel).queryByTestId("swarm-sessions-metric-shell")).toBeNull();
    fireEvent.click(within(conversations).getByRole("button", { name: /hello/i }));
    const transcript = within(screen.getByTestId("viewer"));
    expect(transcript.getByRole("heading", { name: "Transcript" }).nextElementSibling)
      .toBe(transcript.getByTestId("swarm-sessions-metric-shell"));
    expect(transcript.getAllByText("P50")).toHaveLength(2);
    expect(transcript.getAllByText("P95")).toHaveLength(2);
    expect(within(conversations).queryByText("P50")).toBeNull();
    expect(within(panel).queryByRole("complementary", { name: "Session history" })).toBeNull();
    expect(transcript.getByText("14.0s")).toBeVisible();
    expect(transcript.getByText("18.5s")).toBeVisible();
    expect(transcript.queryByText(/sessions in scope/i)).toBeNull();
    expect(transcript.queryByTestId("swarm-sessions-metric-toggle")).toBeNull();
  });

  it("keeps sort next to the scoped filter button and puts both filters in its panel", () => {
    render(
      <SwarmsSessionsPanel
        projectId="proj-1"
        personas={[persona]}
        personaRefId={persona._id}
        onPersonaRefIdChange={() => {}}
        journeyRunIds={["run-1"]}
      />,
    );

    expect(screen.getByRole("button", { name: /sort: newest first/i })).toBeVisible();
    expect(screen.queryByRole("combobox", { name: /filter sessions/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Filters, 1 active" }));
    const filters = within(screen.getByRole("dialog"));
    expect(filters.getByRole("combobox", { name: "Filter sessions by persona" })).toBeVisible();
    expect(filters.getByRole("combobox", { name: "Filter sessions by client" })).toBeVisible();
  });

  it("shows the loading state until the run's sessions arrive or all pages are exhausted", () => {
    projectSessionsStatus = "LoadingFirstPage";
    const panel = (runId: string) => (
      <SwarmsSessionsPanel
        projectId="proj-1"
        personas={[persona]}
        personaRefId={null}
        onPersonaRefIdChange={() => {}}
        journeyRunIds={[runId]}
      />
    );
    const { rerender } = render(panel("run-1"));

    expect(screen.getByText("Loading sessions…")).toHaveAttribute(
      "role",
      "status",
    );
    expect(screen.queryByText("No sessions for this swarm run yet")).toBeNull();

    projectSessionsStatus = "CanLoadMore";
    projectSessionsLoadMore.mockImplementationOnce(() => {
      projectSessionsStatus = "LoadingMore";
    });
    rerender(panel("later-run"));
    expect(projectSessionsLoadMore).toHaveBeenCalled();
    expect(screen.getByText("Loading sessions…")).toBeInTheDocument();
    expect(screen.queryByText("No sessions for this swarm run yet")).toBeNull();

    projectSessionsStatus = "Exhausted";
    rerender(panel("later-run"));
    expect(screen.getByText("No sessions for this swarm run yet")).toBeInTheDocument();
    expect(screen.queryByText("Loading sessions…")).toBeNull();

    rerender(panel("run-1"));
    expect(within(screen.getByRole("region", { name: "Session history" })).getByText("hello")).toBeInTheDocument();
  });

  it.each([
    [null, false, "No swarm sessions yet"],
    [null, true, "No swarm sessions in the last 7 days"],
    ["persona-1", false, "No sessions for this persona yet"],
    ["persona-1", true, "No sessions for this persona in the last 7 days"],
  ])(
    "explains an empty list (persona %s, limited history %s)",
    (personaRefId, isLimited, copy) => {
      hasSessions = false;
      setFreeHistoryAccessState({ organizationId: "org-1", isLimited });
      render(
        <SwarmsSessionsPanel
          projectId="proj-1"
          personas={[persona]}
          personaRefId={personaRefId}
          onPersonaRefIdChange={() => {}}
        />,
      );
      expect(screen.getByText(copy)).toBeInTheDocument();
    },
  );

  it("searches the flat scoped session history and keeps the viewer mounted across selections", () => {
    additionalProjectSessions = [{
      ...session,
      id: "thread-second",
      journeyRunId: "run-second",
      journeyRefId: "journey-2",
      firstMessagePreview: "Reschedule my flight",
      startedAt: 2,
    }];
    render(
      <SwarmsSessionsPanel
        projectId="proj-1"
        personas={[persona]}
        personaRefId={null}
        onPersonaRefIdChange={() => {}}
        journeyRunIds={["run-1", "run-second"]}
        goalLabels={new Map([["journey-1", "Refund"], ["journey-2", "Reschedule"]])}
      />,
    );
    expect(screen.queryByTestId("viewer")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Group by goal" })).toBeNull();
    const history = within(screen.getByRole("region", { name: "Session history" }));
    expect(history.getByText("3 sessions")).toBeVisible();
    expect(history.getByRole("button", { name: /hello/i })).toBeVisible();
    const search = screen.getByRole("searchbox", { name: "Search sessions" });
    fireEvent.change(search, { target: { value: "hello" } });
    expect(history.getByRole("button", { name: /hello/i })).toBeVisible();
    expect(history.getByText("1 session")).toBeVisible();
    expect(history.queryByRole("button", { name: /Reschedule my flight/i })).toBeNull();
    fireEvent.change(search, { target: { value: "" } });

    fireEvent.click(screen.getByRole("button", { name: /Reschedule my flight/i }));
    const viewer = screen.getByTestId("viewer");
    expect(viewer).toHaveAttribute("data-thread-id", "thread-second");

    fireEvent.click(history.getByRole("button", { name: /hello/i }));
    expect(screen.getByTestId("viewer")).toBe(viewer);
    expect(viewer).toHaveAttribute("data-thread-id", "thread-xyz");
  });

  it("opens a new same-run deep link while a scoped search is active", () => {
    const panel = (initialThreadId?: string) => (
      <SwarmsSessionsPanel
        projectId="proj-1"
        personas={[persona]}
        personaRefId={null}
        onPersonaRefIdChange={() => {}}
        journeyRunIds={["run-1"]}
        initialThreadId={initialThreadId}
      />
    );
    const { rerender } = render(panel("thread-xyz"));
    const search = screen.getByRole("searchbox", { name: "Search sessions" });
    fireEvent.change(search, { target: { value: "hello" } });
    expect(screen.queryByRole("button", { name: /^hola/i })).toBeNull();

    rerender(panel("thread-h2"));
    expect(screen.getByTestId("viewer")).toHaveAttribute("data-thread-id", "thread-h2");
    fireEvent.click(screen.getByRole("button", { name: "Back to sessions" }));
    expect(search).toHaveValue("hello");
    expect(search).toHaveFocus();
    expect(screen.queryByRole("button", { name: /^hola/i })).toBeNull();
  });

  it("shows selected-run metrics on the top-level Sessions tab", () => {
    additionalProjectSessions = [{
      ...session,
      id: "thread-other-run",
      journeyRunId: "run-other",
      firstMessagePreview: "another opening message",
      conversation: { goal: "Review the other run" },
    }];
    render(
      <SwarmsSessionsPanel
        projectId="proj-1"
        personas={[persona]}
        personaRefId={null}
        onPersonaRefIdChange={() => {}}
      />,
    );

    const panel = screen.getByTestId("swarms-sessions-panel");
    expect(
      within(panel).getByTestId("swarm-sessions-metric-shell"),
    ).toBeInTheDocument();
    expect(within(panel).getByText("14.0s")).toBeInTheDocument();
    expect(within(panel).queryByText("653.0s")).toBeNull();
    const history = within(panel).getByRole("complementary", { name: "Session history" });
    const conversations = () => within(panel).getByRole("region", { name: "Sessions in this run" });
    expect(within(history).getByRole("button", { name: /hello/i })).toHaveAttribute("aria-pressed", "true");
    expect(within(conversations()).getByText("hello")).toBeInTheDocument();
    expect(within(conversations()).queryByText("another opening message")).toBeNull();

    const search = within(panel).getByRole("searchbox", { name: "Search session history" });
    fireEvent.change(search, { target: { value: "Review the other run" } });
    expect(within(history).queryByRole("button", { name: /hello/i })).toBeNull();
    expect(within(history).getByRole("button", { name: /Review the other run/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(conversations()).getByText("another opening message")).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "Nothing matches" } });
    expect(within(panel).getByText("No matches. Try a different search.")).toBeInTheDocument();
    expect(within(panel).queryByRole("region", { name: "Sessions in this run" })).toBeNull();
  });

  it("shows metrics from the opened session's run after changing grouping", async () => {
    additionalProjectSessions = [{
      ...session,
      id: "thread-other-run",
      journeyRunId: "run-other",
      firstMessagePreview: "another opening message",
      conversation: { goal: "Review the other run" },
    }];
    render(
      <SwarmsSessionsPanel
        projectId="proj-1"
        personas={[persona]}
        personaRefId={null}
        onPersonaRefIdChange={() => {}}
      />,
    );

    fireEvent.change(screen.getByRole("searchbox", { name: "Search session history" }), {
      target: { value: "Review the other run" },
    });
    fireEvent.click(screen.getByRole("combobox", { name: "Group sessions by" }));
    fireEvent.click(await screen.findByRole("option", { name: "By session" }));
    fireEvent.click(screen.getByRole("button", { name: /hello/i }));

    const transcript = screen.getByTestId("viewer");
    expect(transcript).toHaveAttribute("data-thread-id", "thread-xyz");
    expect(within(transcript).getByText("14.0s")).toBeInTheDocument();
    expect(within(transcript).queryByText("31.0s")).toBeNull();
  });

  it("keeps two runs under one launch and separates a repeated launch", async () => {
    additionalProjectSessions = [
      { ...session, id: "second", journeyRunId: "run-2" },
      { ...session, id: "third", journeyRunId: "run-3", swarmRunGroupId: "other" },
    ];
    render(<SwarmsSessionsPanel projectId="proj-1" personas={[persona]}
      personaRefId={null} onPersonaRefIdChange={() => {}} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Group sessions by" }));
    fireEvent.click(await screen.findByRole("option", { name: "By session" }));
    expect(screen.getByTestId("swarm-session-group-shared-launch")).toHaveTextContent("2 runs · 3 conversations");
    expect(screen.getByTestId("swarm-session-group-other")).toHaveTextContent("1 run · 1 conversation");
  });

  it("opens the specific run named in a run-only deep link", async () => {
    openLinkedRun();

    await waitFor(() => {
      const call = [...paginatedCalls]
        .reverse()
        .find((c) => c.name === "journeyRuns:listSessionsByJourneyRun");
      expect(call).toBeTruthy();
      expect(call!.args).toEqual({ journeyRunId: "run-1" });
    });
  });

  it("opens a run from another persona without changing the selected persona", async () => {
    window.history.replaceState({}, "", "/swarms?run=run-second");
    render(<SwarmsTab projectId="proj-1" isAuthenticated />);

    const sheet = await screen.findByRole("dialog", {
      name: secondJourney.goal,
    });
    expect(sheet).toBeVisible();
    expect(linkedGoalReads).toHaveBeenCalledWith({
      projectId: "proj-1",
      journeyRefId: secondJourney._id,
    });
    expect(paginatedCalls).toContainEqual({
      name: "journeyRuns:listSessionsByJourneyRun",
      args: { journeyRunId: "run-second" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(await screen.findByRole("heading", { name: persona.name })).toBeVisible();
  });

  it("leaves the run sheet closed when the linked goal is outside the active project", async () => {
    window.history.replaceState({}, "", "/swarms?run=run-second");
    render(<SwarmsTab projectId="another-project" isAuthenticated />);

    await waitFor(() =>
      expect(linkedGoalReads).toHaveBeenCalledWith({
        projectId: "another-project",
        journeyRefId: secondJourney._id,
      }),
    );
    expect(screen.queryByRole("dialog", { name: secondJourney.goal })).toBeNull();
  });

  it("opens an exact session link in Sessions without fetching the run's goal", async () => {
    window.history.replaceState(
      {},
      "",
      "/swarms?persona=persona-1&run=run-1&session=thread-xyz",
    );
    render(<SwarmsTab projectId="proj-1" isAuthenticated />);

    expect(await screen.findByTestId("swarms-sessions-panel")).toBeVisible();
    expect(await screen.findByTestId("viewer")).toHaveAttribute(
      "data-thread-id",
      session.id,
    );
    expect(linkedGoalReads).not.toHaveBeenCalled();
  });

  it("surfaces failed attempts that never persisted a session transcript", async () => {
    openLinkedRun("run-fail");

    const matrix = await screen.findByTestId("swarm-sessions-matrix");
    // Scoped to Host Two. The chips no longer PRINT the target name — the
    // column header above them already does — so this reads the accessible
    // name, which still carries it.
    expect(
      within(matrix).getAllByLabelText(/on Host Two/i).length
    ).toBeGreaterThan(0);
    // Host Two's unpersisted failures surface as Fail chips.
    const failCells = within(matrix)
      .getAllByTestId("swarm-host-cell")
      .filter((el) => el.getAttribute("data-outcome") === "failed");
    expect(failCells.length).toBeGreaterThanOrEqual(2);
  });

  it("maps sticky chat-session 'active' to 'done' once the run completed", async () => {
    openLinkedRun();

    const matrix = await screen.findByTestId("swarm-sessions-matrix");
    // Completed run + session.status=active must not pulse as Running.
    const running = within(matrix)
      .getAllByTestId("swarm-host-cell")
      .filter((el) => el.getAttribute("data-outcome") === "running");
    expect(running).toHaveLength(0);
    const done = within(matrix)
      .getAllByTestId("swarm-host-cell")
      .filter((el) => el.getAttribute("data-outcome") === "succeeded");
    expect(done.length).toBeGreaterThan(0);
    expect(within(done[0]!).getByText("Finished · Not graded")).toBeInTheDocument();
  });

  it("shows playground-style Trace / Chat / Raw tabs in the live pane", async () => {
    openLinkedRun();
    await selectFirstDoneCell();

    const tabs = await screen.findByTestId("swarm-live-trace-view-tabs");
    expect(
      within(tabs).getByRole("button", { name: /^trace$/i })
    ).toBeInTheDocument();
    expect(
      within(tabs).getByRole("button", { name: /^chat$/i })
    ).toBeInTheDocument();
    expect(
      within(tabs).getByRole("button", { name: /^raw$/i })
    ).toBeInTheDocument();
    // Playground parity: no Tool Calls / Steps / App tabs on this surface.
    expect(
      within(tabs).queryByRole("button", { name: /tool calls/i })
    ).toBeNull();
  });
});

describe("SwarmsTab — top-level Journeys view", () => {
  it("pages the project feed a bounded number of times, then hands over Load more", async () => {
    // Auto-paging exists to resolve a deep link and to fill the run-scoped
    // view — not to drain an unbounded project history on tab open.
    projectSessionsStatus = "CanLoadMore";
    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openPersonasTab();
    openSessionsTab();

    const panel = await screen.findByTestId("swarms-sessions-panel");
    await waitFor(() => {
      expect(projectSessionsLoadMore).toHaveBeenCalled();
    });

    const loadMore = await within(panel).findByTestId(
      "swarms-sessions-load-more"
    );
    // Auto-paging stopped on its own — the button only exists once it has.
    const autoCalls = projectSessionsLoadMore.mock.calls.length;
    fireEvent.click(loadMore);
    // Exactly one page per click. The click must not re-arm auto-paging and
    // drain the rest of the history the reader just took control of.
    expect(projectSessionsLoadMore.mock.calls.length).toBe(autoCalls + 1);
    await waitFor(() => {
      expect(
        within(panel).getByTestId("swarms-sessions-load-more")
      ).toBeInTheDocument();
    });
    expect(projectSessionsLoadMore.mock.calls.length).toBe(autoCalls + 1);
  });

  it("re-arms the auto-page budget when the persona filter swaps the feed", async () => {
    // The budget is per-feed. Spending it on the project feed must not strand
    // the persona feed — a different query, whose results start over — on its
    // first page.
    projectSessionsStatus = "CanLoadMore";
    personaSessionsStatus = "CanLoadMore";
    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openPersonasTab();
    openSessionsTab();

    const panel = await screen.findByTestId("swarms-sessions-panel");
    // Drain the project feed's budget until it hands over the button.
    await within(panel).findByTestId("swarms-sessions-load-more");
    expect(personaSessionsLoadMore).not.toHaveBeenCalled();

    await selectPersonaFilter("Persona One");

    // The fresh feed pages on its own rather than waiting on a click.
    await waitFor(() => {
      expect(personaSessionsLoadMore).toHaveBeenCalled();
    });
  });

  it("defaults to listSessionsByProject and opens the viewer on `id`", async () => {
    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openPersonasTab();
    openSessionsTab();

    await waitFor(() => {
      const call = paginatedCalls.find(
        (c) => c.name === "journeyRuns:listSessionsByProject"
      );
      expect(call).toBeTruthy();
      expect(call!.args).toEqual({ projectId: "proj-1" });
    });

    const panel = await screen.findByTestId("swarms-sessions-panel");
    const filters = within(panel).getByRole("button", { name: "Filters" });
    fireEvent.click(filters);
    expect(screen.getByTestId("swarms-sessions-persona-filter")).toHaveTextContent("All personas");
    fireEvent.click(filters);

    // The opening message leads the conversation row.
    fireEvent.click(within(within(panel).getByRole("region", { name: "Sessions in this run" })).getByText("hello"));

    const viewer = await screen.findByTestId("viewer");
    expect(viewer.getAttribute("data-thread-id")).toBe("thread-xyz");
    expect(viewer).toHaveAttribute(
      "data-link",
      "/swarms/run-1?tab=sessions&session=thread-xyz",
    );
    expect(viewer.getAttribute("data-hide-internal-screenshot-calls")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to sessions" }));
    const sessions = within(panel).getByRole("region", { name: "Sessions in this run" });
    expect(within(sessions).getByRole("button", { name: /^hello/i })).toHaveFocus();
    expect(screen.queryByTestId("viewer")).toBeNull();
  });

  it("uses the saved goal for a global session with no opening message", async () => {
    additionalProjectSessions = [{
      ...session,
      id: "thread-without-preview",
      firstMessagePreview: undefined,
    }];
    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openSessionsTab();

    const history = await screen.findByRole("region", { name: "Sessions in this run" });
    expect(within(history).getByRole("button", { name: /^Flight booking/i })).toBeVisible();
    expect(within(history).getByRole("button", { name: /^hello/i })).toBeVisible();
    expect(linkedGoalReads).toHaveBeenCalledWith({
      projectId: "proj-1", journeyRefId: "journey-1",
    });
  });

  it("filters the visible list by client (host) without changing the query", async () => {
    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openPersonasTab();
    openSessionsTab();

    // Both hosts' sessions are listed before filtering.
    const panel = await screen.findByTestId("swarms-sessions-panel");
    const conversations = () => within(panel).getByRole("region", { name: "Sessions in this run" });
    expect(within(conversations()).getByText("hello")).toBeInTheDocument();
    expect(within(conversations()).getByText("hola")).toBeInTheDocument();

    const filters = screen.getByRole("button", { name: "Filters" });
    fireEvent.click(filters);
    fireEvent.click(screen.getByTestId("swarms-sessions-host-filter"));
    fireEvent.click(await screen.findByRole("option", { name: "Host Two" }));

    await waitFor(() => {
      expect(within(conversations()).queryByText("hello")).toBeNull();
      expect(within(conversations()).getByText("hola")).toBeInTheDocument();
    });

    fireEvent.change(within(panel).getByRole("searchbox", { name: "Search session history" }), {
      target: { value: "hello" },
    });
    const history = within(panel).getByRole("complementary", { name: "Session history" });
    expect(within(history).getByRole("button", { name: /hello/i })).toBeVisible();
    expect(within(conversations()).getByText("hola")).toBeVisible();

    // Client filtering is client-side: still the project-level query, no new
    // query name.
    expect(
      paginatedCalls.every(
        (c) =>
          c.name !== "journeyRuns:listSessionsByHost" &&
          c.name !== "journeyRuns:listSessionsByClient"
      )
    ).toBe(true);

    if (filters.getAttribute("aria-expanded") !== "true") fireEvent.click(filters);
    fireEvent.click(screen.getByTestId("swarms-sessions-host-filter"));
    fireEvent.click(await screen.findByRole("option", { name: "All clients" }));
    await waitFor(() => {
      expect(within(conversations()).getByText("hello")).toBeInTheDocument();
    });
  });

  it("narrows to listSessionsByPersona when a persona is selected, and clears back to all", async () => {
    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openPersonasTab();
    openSessionsTab();
    await selectPersonaFilter("Persona One");

    await waitFor(() => {
      const call = paginatedCalls.find(
        (c) => c.name === "journeyRuns:listSessionsByPersona"
      );
      expect(call).toBeTruthy();
      expect(call!.args).toEqual({ personaRefId: "persona-1", includeConversation: true });
    });

    const history = screen.getByRole("complementary", { name: "Session history" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search session history" }), {
      target: { value: "Order support" },
    });
    expect(within(history).getByRole("button", { name: /Order support/ })).toBeVisible();

    await selectPersonaFilter("All personas");

    await waitFor(() => {
      const filter = screen.getByTestId("swarms-sessions-persona-filter");
      expect(filter).toHaveTextContent("All personas");
      const projectCalls = paginatedCalls.filter(
        (c) => c.name === "journeyRuns:listSessionsByProject"
      );
      expect(projectCalls.length).toBeGreaterThan(0);
    });
  });

  it("opens a linked run that arrives after a run search hides it", () => {
    const panel = () => (
      <SwarmsSessionsPanel
        projectId="proj-1"
        personas={[persona]}
        personaRefId={null}
        initialThreadId="thread-later"
        onPersonaRefIdChange={() => {}}
      />
    );
    const { rerender } = render(panel());
    const search = screen.getByRole("searchbox", { name: "Search session history" });
    fireEvent.change(search, { target: { value: "Order support" } });
    expect(screen.queryByTestId("viewer")).toBeNull();

    additionalProjectSessions = [{
      ...session,
      id: "thread-later",
      journeyRunId: "run-later",
      conversation: { goal: "Book a flight" },
    }];
    rerender(panel());
    expect(screen.getByTestId("viewer")).toHaveAttribute("data-thread-id", "thread-later");
    expect(search).toHaveValue("");
  });

  it("keeps a linked transcript and its metrics on the same run after a persona change", async () => {
    additionalProjectSessions = [{
      ...session,
      id: "thread-newer",
      journeyRunId: "run-other",
      lastActivityAt: 10,
      conversation: { goal: "Newer run" },
    }];
    const { rerender } = render(
      <SwarmsSessionsPanel projectId="proj-1" personas={[persona]} personaRefId={null}
        initialThreadId={session.id} onPersonaRefIdChange={() => {}} />,
    );
    expect(await screen.findByTestId("viewer")).toHaveAttribute("data-thread-id", session.id);

    rerender(
      <SwarmsSessionsPanel projectId="proj-1" personas={[persona]} personaRefId={persona._id}
        initialThreadId={session.id} onPersonaRefIdChange={() => {}} />,
    );
    const history = screen.getByRole("complementary", { name: "Session history" });
    expect(within(history).getByRole("button", { name: /Newer run/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("viewer")).toHaveAttribute("data-thread-id", session.id);
    expect(within(screen.getByTestId("viewer")).getByText("14.0s")).toBeInTheDocument();
  });
});
