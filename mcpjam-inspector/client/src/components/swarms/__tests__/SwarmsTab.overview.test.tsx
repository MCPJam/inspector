import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { UsageBreakdown } from "@/hooks/useUsageInsights";
import { AppRouteReactContext } from "@/lib/app-route-context";
import type {
  JourneySessionRow,
  SwarmOverview,
  SwarmOverviewRun,
  SwarmWaveSignals,
} from "@/lib/swarm-api";
import type {
  SwarmOverviewSwarmRun,
  SwarmRunLaunch,
  SwarmRunView,
} from "@/lib/swarm-run-view";
import { setFreeHistoryAccessState } from "@/components/billing/HistoryAccessNotice";
import { swarmWaveRunStateChipClass } from "../swarm-overview-panel";
import { describeSwarmIdentity } from "../swarm-run-header";
import {
  overviewSwarmRuns,
  swarmRunViewOf,
  waveOf,
} from "./swarm-run-fixtures";

/**
 * The Swarms OVERVIEW tab — the default landing view.
 *
 * Two things these tests are actually for:
 *
 *  1. The WIRE CONTRACT. The Overview read is string-keyed and cast through
 *     `as any`, so nothing type-checks the call. Every query dispatch is
 *     recorded and asserted by (name, args) — a renamed query or a renamed arg
 *     would otherwise only show up as a blank tab in production.
 *  2. The FIXTURE CONTRACT. The fixtures below are typed against the mirrored
 *     `SwarmOverview` interfaces, so a backend field rename that reaches the
 *     mirror forces an edit here. Untyped fixtures would keep rendering — as
 *     `NaN%` and "undefined of undefined sessions".
 *
 * The swarm runs come from the server: the Overview's `swarmRuns` and
 * `swarmRuns:getSwarmRun`. They are made from the runs below the way the server
 * groups them (`swarm-run-fixtures.ts`), unless a test sets its own.
 */

vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: [] }),
}));

vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  HOSTED_MODE: true,
}));

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => true,
}));

const NOW = Date.now();
const OLDER_CURSOR = { createdAt: 123, creationTime: 123.5 };

const persona = {
  _id: "persona-1",
  personaId: "p1",
  name: "Persona One",
  role: "tester",
  notes: "",
};

/**
 * What the Overview answers, before the swarm runs the server groups its runs
 * into: a test sets `swarmRuns` to say something the runs cannot.
 */
type OverviewFixture = Omit<SwarmOverview, "swarmRuns"> & {
  swarmRuns?: SwarmOverviewSwarmRun[];
};

/**
 * Two journey-runs launched together (the swarm run `sr_wave`), plus an older
 * solo re-run of the same journey and an archived journey far in the past,
 * neither with a swarm run id of its own.
 */
const overview: OverviewFixture = {
  // Newest-first — mirrors `getSwarmOverview`'s page order.
  runs: [
    {
      // Same wave as run-2 — landed a few seconds later in the fan-out.
      runId: "run-2b",
      swarmRunGroupId: "sr_wave",
      serverNames: ["Asana"],
      journeyRefId: "journey-2",
      journeyName: "Invoice lookup",
      journeyArchived: false,
      personaName: "Persona Two",
      createdAt: NOW - 55_000,
      status: "completed",
      summary: { total: 5, succeeded: 5, failed: 0, rateLimited: 0 },
      goalScoreSummary: {
        gradedCount: 4,
        passedCount: 4,
        avgScore: 1,
        pendingCount: 0,
        failedCount: 0,
      },
      findings: [],
      targets: [
        {
          hostName: "Claude",
          modelId: "anthropic/claude-haiku-4.5",
          environmentName: "Prod · Claude",
        },
      ],
    },
    {
      runId: "run-2",
      swarmRunGroupId: "sr_wave",
      journeyRefId: "journey-1",
      journeyName: "Refund flow",
      journeyArchived: false,
      personaName: "Persona One",
      createdAt: NOW - 60_000,
      status: "completed",
      summary: { total: 15, succeeded: 15, failed: 0, rateLimited: 0 },
      goalScoreSummary: {
        gradedCount: 6,
        passedCount: 3,
        avgScore: 0.62,
        pendingCount: 0,
        failedCount: 0,
      },
      findings: [
        {
          criterionId: "crit-quick",
          label: "Quick resolution",
          kind: "turnCountUnder",
          failCount: 4,
          pendingCount: 9,
          failedGradingCount: 0,
          sessionsGraded: 6,
          runStreak: 2,
        },
        {
          criterionId: "crit-search",
          kind: "toolCalledAtLeastOnce",
          failCount: 1,
          pendingCount: 0,
          failedGradingCount: 0,
          sessionsGraded: 6,
          runStreak: 1,
        },
      ],
      targets: [
        {
          hostName: "Cursor",
          modelId: "openai/gpt-4o-mini",
        },
      ],
    },
    {
      runId: "run-1",
      serverNames: ["Linear"],
      swarmName: "Review refund flow",
      journeyRefId: "journey-1",
      journeyName: "Refund flow",
      journeyArchived: false,
      personaName: "Persona One",
      createdAt: NOW - 7_200_000,
      status: "partial",
      summary: { total: 15, succeeded: 12, failed: 3, rateLimited: 0 },
      goalScoreSummary: {
        gradedCount: 10,
        passedCount: 4,
        avgScore: 0.4,
        pendingCount: 0,
        failedCount: 0,
      },
      findings: [],
      targets: [
        {
          hostName: "Claude",
          modelId: "anthropic/claude-haiku-4.5",
        },
      ],
    },
    {
      runId: "run-old",
      journeyRefId: "journey-archived",
      journeyName: "Retired flow",
      journeyArchived: true,
      personaName: "Persona One",
      createdAt: NOW - 90_000_000,
      status: "completed",
      summary: { total: 2, succeeded: 2, failed: 0, rateLimited: 0 },
      findings: [],
      targets: [],
    },
  ],
  runsConsidered: 4,
  goalCompletion: {
    gradedCount: 20,
    passedCount: 11,
    passRate: 11 / 20,
    runsWithGrades: 3,
    trend: [],
  },
};

/** Two graded sessions on run-2: one failed `crit-quick`, one passed it. */
const runSessions: JourneySessionRow[] = [
  {
    id: "thread-fail",
    chatSessionId: "synth_run-2_host-1_0",
    projectId: "proj-1",
    hostId: "host-1",
    personaRefId: "persona-1",
    journeyRunId: "run-2",
    journeyRefId: "journey-1",
    startedAt: 1,
    messageCount: 4,
    firstMessagePreview: "I want my money back",
    personaLabel: "Persona One",
    criteria: {
      status: "completed",
      generation: 1,
      results: [
        { criterionId: "crit-quick", passed: false },
        { criterionId: "crit-search", passed: true },
      ],
    },
  },
  {
    id: "thread-pass",
    chatSessionId: "synth_run-2_host-1_1",
    projectId: "proj-1",
    hostId: "host-1",
    personaRefId: "persona-1",
    journeyRunId: "run-2",
    journeyRefId: "journey-1",
    startedAt: 2,
    messageCount: 3,
    firstMessagePreview: "refund please",
    personaLabel: "Persona One",
    criteria: {
      status: "completed",
      generation: 1,
      results: [
        { criterionId: "crit-quick", passed: true },
        { criterionId: "crit-search", passed: true },
      ],
    },
  },
  {
    id: "thread-pending",
    chatSessionId: "synth_run-2_host-1_2",
    projectId: "proj-1",
    hostId: "host-1",
    journeyRunId: "run-2",
    journeyRefId: "journey-1",
    startedAt: 3,
    messageCount: 2,
    firstMessagePreview: "hello?",
    criteria: {
      status: "pending",
      generation: 1,
      criterionIds: ["crit-quick", "crit-search"],
    },
  },
];

const queryCalls: Array<{ name: string; args: unknown }> = [];
const paginatedCalls: Array<{ name: string; args: unknown }> = [];
const mutationCalls: Array<{ name: string; args: unknown }> = [];
/** Per-name mutation outcome; a test installs a rejection to exercise failure. */
let mutationResult: (name: string, args: unknown) => unknown = () => ({});

let overviewData: OverviewFixture | undefined = overview;
/** What the overview answers for an older page (`before` set). */
let olderOverviewData: OverviewFixture | undefined;
/** When set, the older page for `before`; undefined holds it loading. */
let olderOverviewFor: ((before: unknown) => OverviewFixture | undefined) | undefined;
/** The swarm run's launch, when a test gives it one. */
let launchData: SwarmRunLaunch | null = null;
/** The project's swarms, which name the swarm a swarm run was launched for. */
/** What `getSwarmRun` answers instead of the view made from the runs. */
let swarmRunOverride:
  | ((swarmRunId: string) => SwarmRunView | null | undefined)
  | undefined;
let personasData: unknown = [persona];
let overviewThrows = false;
let waveSignalsData: SwarmWaveSignals | undefined;
let usageBreakdown: UsageBreakdown | undefined;
/** What `getJourneyRun` answers for every goal run; undefined holds them loading. */
let goalRunRecord: unknown;

vi.mock("convex/react", () => {
  const mock = {
  // The repair dialog's read of the launch plan: each goal of the swarm run,
  // nothing to repair.
  useConvex: () => ({
    query: async (
      _reference: unknown,
      { source }: { source: { swarmRunId: string } },
    ) => ({
      goals: (overviewData?.runs ?? [])
        .filter((run) => run.swarmRunGroupId === source.swarmRunId)
        .map((run) => ({
          goalId: run.journeyRefId,
          sourceRunId: run.runId,
          modelProblems: [],
        })),
    }),
  }),
  useQuery: (query: string | FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = typeof query === "string" ? query : getFunctionName(query);
    queryCalls.push({ name, args });
    switch (name) {
      case "personas:listPersonas":
        return personasData;
      case "hosts:listHosts":
        return [{ hostId: "host-1", name: "Host One" }];
      case "journeys:getJourney": {
        const { journeyRefId } = args as { journeyRefId: string };
        return { name: `Planned ${journeyRefId}`, goal: "Verify the tool", personaRefId: "p1" };
      }
      case "journeyRuns:getSwarmOverview":
        if (overviewThrows) {
          throw new Error("Could not find public function getSwarmOverview");
        }
        const { before } = args as { before?: unknown };
        if (before !== undefined) {
          const older = olderOverviewFor ? olderOverviewFor(before) : olderOverviewData;
          return (
            older && {
              swarmRuns: overviewSwarmRuns(older.runs),
              ...older,
            }
          );
        }
        return (
          overviewData && {
            swarmRuns: overviewSwarmRuns(overviewData.runs),
            ...overviewData,
          }
        );
      case "swarmRuns:getSwarmRun": {
        const { swarmRunId } = args as { swarmRunId: string };
        if (swarmRunOverride) return swarmRunOverride(swarmRunId);
        return overviewData
          ? swarmRunViewOf(overviewData.runs, swarmRunId, {
              launch: launchData,
            })
          : undefined;
      }
      case "journeyRuns:getJourneyRun":
        return goalRunRecord;
      case "swarmWaveInsights:getWaveSignals":
        return waveSignalsData;
      case "chatSessions:getSwarmUsageBreakdown":
        return usageBreakdown;
      default:
        return undefined;
    }
  },
  // Recorded by NAME so a test can assert what a control actually wrote. The
  // Swarms reads are string-keyed and cast through `as any`, so a renamed
  // mutation would otherwise surface only as a button that silently does
  // nothing.
  useMutation: (mutation: string | FunctionReference<"mutation">) => {
    const name =
      typeof mutation === "string" ? mutation : getFunctionName(mutation);
    const spy = vi.fn(async (args: unknown) => {
      mutationCalls.push({ name, args });
      return mutationResult(name, args);
    });
    return spy;
  },
  useAction: () => vi.fn(),
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  usePaginatedQuery: (query: string | FunctionReference<"query">, args: unknown) => {
    const name = typeof query === "string" ? query : getFunctionName(query);
    paginatedCalls.push({ name, args });
    if (
      name === "journeyRuns:listSessionsByJourneyRun" ||
      // The Sessions panel reads the PROJECT feed. Serving it here is what lets
      // a test see the focused-session viewer at all — without rows, the deep
      // link never applies and the panel renders an empty list.
      name === "journeyRuns:listSessionsByProject"
    ) {
      return {
        results: runSessions,
        status: "Exhausted",
        loadMore: vi.fn(),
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
  };
  return {
    ...mock,
    useQueries: (requests: Record<string, { query: string | FunctionReference<"query">; args: unknown }>) =>
      Object.fromEntries(
        Object.entries(requests).map(([key, { query, args }]) => {
          try {
            return [key, mock.useQuery(query, args)];
          } catch (error) {
            return [key, error];
          }
        }),
      ),
  };
});

const launchJourneyRunMock = vi.fn();
const launchSwarmRunMock = vi.fn();
const resumeSwarmRunMock = vi.fn();
vi.mock("@/lib/swarm-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/swarm-api")>();
  return {
    ...actual,
    launchJourneyRun: (...args: unknown[]) => launchJourneyRunMock(...args),
    launchSwarmRun: (...args: unknown[]) => launchSwarmRunMock(...args),
    resumeSwarmRun: (...args: unknown[]) => resumeSwarmRunMock(...args),
    streamJourneyRun: vi.fn(async () => undefined),
  };
});

vi.mock("@/components/connection/share-usage/ShareUsageThreadDetail", () => ({
  ShareUsageThreadDetail: ({ threadId }: { threadId: string }) => (
    <div data-testid="viewer" data-thread-id={threadId} />
  ),
}));
vi.mock("@/hooks/useViews", () => ({
  useProjectServerAttachments: () => ({
    serverAttachments: [],
    isLoading: false,
  }),
  useDbUserReady: () => true,
  useProjectServers: () => ({ servers: [], isLoading: false }),
}));
vi.mock("@/lib/scenario-session", () => ({
  getShareableAppOrigin: () => "https://app.test",
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { SwarmsTab } from "../SwarmsTab";
import { SwarmOverviewPanel } from "../swarm-overview-workspace";
import { toast } from "@/lib/toast";
import {
  LaunchJourneyRunError,
  LaunchSwarmRunError,
  type LaunchRecordView,
} from "@/lib/swarm-api";
import { activeViewLabel } from "./swarms-tab-test-helpers";

function withGroup(
  run: SwarmOverviewRun,
  swarmRunGroupId?: string
): SwarmOverviewRun {
  return swarmRunGroupId ? { ...run, swarmRunGroupId } : { ...run };
}

function renderTab(swarmId?: string) {
  return render(
    <SwarmsTab projectId="proj-1" isAuthenticated swarmId={swarmId ?? null} />,
  );
}

function waveRow(waveId: string): HTMLElement {
  const row = document.querySelector(`[data-wave-id="${waveId}"]`);
  if (!row) throw new Error(`no wave row for ${waveId}`);
  return row as HTMLElement;
}

beforeEach(() => {
  queryCalls.length = 0;
  paginatedCalls.length = 0;
  overviewData = overview;
  olderOverviewData = undefined;
  olderOverviewFor = undefined;
  launchData = null;
  swarmRunOverride = undefined;
  personasData = [persona];
  overviewThrows = false;
  waveSignalsData = undefined;
  usageBreakdown = undefined;
  goalRunRecord = undefined;
  launchJourneyRunMock.mockReset();
  launchSwarmRunMock.mockReset();
  resumeSwarmRunMock.mockReset();
  mutationCalls.length = 0;
  mutationResult = () => ({});
  window.history.replaceState({}, "", "/swarms");
});

afterEach(() => {
  vi.clearAllMocks();
});

/** A launch record as the server answers Run again with it. */
function launchRecord(
  state: LaunchRecordView["state"] = "launching",
  goals: LaunchRecordView["goals"] = [
    { goalId: "journey-2", launchKey: "k-2", status: "started", runId: "r-2" },
    { goalId: "journey-1", launchKey: "k-1", status: "pending" },
  ],
): LaunchRecordView {
  return {
    swarmRunId: "sr_next",
    swarmId: null,
    sourceSwarmRunId: "sr_wave",
    state,
    createdAt: NOW,
    goals,
  };
}

/** Clicks Run again and waits for the button to come back from busy. */
async function runAgain() {
  fireEvent.click(await screen.findByTestId("swarm-run-detail-run-again"));
  await waitFor(() =>
    expect(
      screen.getByTestId("swarm-run-detail-run-again").hasAttribute("disabled"),
    ).toBe(false),
  );
}

const lastToast = (kind: "success" | "error") =>
  (toast[kind] as unknown as { mock: { calls: unknown[][] } }).mock.calls.at(
    -1,
  );

const keyOfCall = (index: number) =>
  (launchSwarmRunMock.mock.calls[index]?.[0] as { idempotencyKey: string })
    .idempotencyKey;

describe("Run again — one launch on the server", () => {
  it("launches the whole swarm run with one call, and offers the new run", async () => {
        launchSwarmRunMock.mockResolvedValue({
      swarmRunId: "sr_next",
      launch: launchRecord(),
    });
    renderTab("sr_wave");
    await runAgain();

    expect(launchSwarmRunMock).toHaveBeenCalledTimes(1);
    expect(launchSwarmRunMock).toHaveBeenCalledWith({
      projectId: "proj-1",
      swarmRun: "sr_wave",
      idempotencyKey: expect.any(String),
    });
    expect(launchJourneyRunMock).not.toHaveBeenCalled();
    const [message, options] = lastToast("success") ?? [];
    // "Started 15 goals" reported a count and stranded the viewer on the run
    // they had relaunched FROM.
    expect(message).toBe("New swarm run started: 2 goals");
    const action = (options as { action?: { label: string; onClick: () => void } })
      ?.action;
    expect(action?.label).toBe("View run");
    action?.onClick();
    expect(window.location.pathname).toBe("/swarms/sr_next");
  });

  it("sends the goals of a swarm run from before swarm run ids, which has none to name", async () => {
    launchSwarmRunMock.mockResolvedValue({
      swarmRunId: "sr_next",
      launch: launchRecord(),
    });
    renderTab("run-1");
    await runAgain();

    expect(launchSwarmRunMock).toHaveBeenCalledWith({
      projectId: "proj-1",
      goals: [{ goalId: "journey-1" }],
      idempotencyKey: expect.any(String),
    });
  });

  it("keeps the key after a failure, so the retry replays the launch, and drops it once it lands", async () => {
        launchSwarmRunMock
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValue({ swarmRunId: "sr_next", launch: launchRecord() });
    renderTab("sr_wave");

    await runAgain();
    expect(lastToast("error")?.[0]).toBe("network down");
    await runAgain();
    await runAgain();

    expect(keyOfCall(1)).toBe(keyOfCall(0));
    expect(keyOfCall(2)).not.toBe(keyOfCall(1));
  });

  it("starts afresh after a launch that ended with nothing started", async () => {
        launchSwarmRunMock
      .mockRejectedValueOnce(
        new LaunchSwarmRunError(
          new LaunchJourneyRunError(400, "This journey has no pinned hosts to run"),
          launchRecord("failed"),
        ),
      )
      .mockResolvedValue({ swarmRunId: "sr_next", launch: launchRecord() });
    renderTab("sr_wave");

    await runAgain();
    expect(lastToast("error")?.[0]).toBe(
      "This journey has no pinned hosts to run",
    );
    await runAgain();
    expect(keyOfCall(1)).not.toBe(keyOfCall(0));
  });

  it("leaves a limit refusal to its dialog, with no toast of its own", async () => {
        launchSwarmRunMock.mockRejectedValue(
      new LaunchJourneyRunError(429, "Daily MCPJam model limit reached.", true),
    );
    renderTab("sr_wave");
    await runAgain();

    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says why when the launch it replayed had started nothing", async () => {
        launchSwarmRunMock.mockResolvedValue({
      swarmRunId: "sr_next",
      launch: launchRecord("failed", [
        {
          goalId: "journey-2",
          launchKey: "k-2",
          status: "failed",
          error: { status: 404, message: "This goal was not found." },
        },
      ]),
    });
    renderTab("sr_wave");
    await runAgain();

    expect(lastToast("error")?.[0]).toBe("This goal was not found.");
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("Overview — wire contract", () => {
  it("lands on Overview and subscribes getSwarmOverview with { projectId }", async () => {
    renderTab();
    expect(await screen.findByTestId("swarms-overview-panel")).toBeTruthy();
    expect(activeViewLabel()).toBe("Overview");

    const call = queryCalls.find(
      (c) => c.name === "journeyRuns:getSwarmOverview"
    );
    expect(call).toBeTruthy();
    expect(call!.args).toEqual({ projectId: "proj-1" });
  });

  it("list header has no project-wide Insights tab", async () => {
    renderTab();
    await screen.findByTestId("swarms-tab-header-chrome");
    const nav = screen.getByRole("navigation", { name: "Swarm view" });
    expect(within(nav).queryByRole("button", { name: "Insights" })).toBeNull();
    expect(within(nav).getByRole("button", { name: "Overview" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Personas" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Sessions" })).toBeTruthy();
  });
});

describe("swarm run state chips", () => {
  // No caller may paint a not-clean wave red any more: one badge, one neutral
  // treatment, which is the whole point of collapsing the two buckets.
  it("gives the not-clean outcome a neutral chip, not a red one", () => {
    expect(swarmWaveRunStateChipClass("issues")).not.toMatch(/red/);
  });
});

/** The wave of `runs`, in a list, as the Overview and the page build it. */
const wavesOf = (runs: SwarmOverviewRun[]) => [waveOf(runs)];

describe("describeSwarmIdentity", () => {
  it("titles a wave with the name its author gave the swarm", () => {
    const [newest, second] = overview.runs;
    const [wave] = wavesOf([
      withGroup({ ...newest!, swarmName: "Checkout regression" }, "wave-a"),
      withGroup({ ...second!, swarmName: "Checkout regression" }, "wave-a"),
    ]);
    expect(describeSwarmIdentity(wave!)).toMatchObject({
      heading: "Asana",
      title: "Checkout regression",
    });
  });

  it("falls back to Swarm and a date when server and name are missing", () => {
    // Runs launched outside a swarm, plus every row from a backend that
    // predates the field.
    const [newest] = overview.runs;
    const [wave] = wavesOf([
      withGroup({ ...newest!, serverNames: undefined }, "wave-a"),
    ]);
    expect(describeSwarmIdentity(wave!)).toMatchObject({
      heading: "Swarm",
      date: expect.any(String),
      title: undefined,
    });
  });

  it("names a mixed wave after its newest member's swarm", () => {
    // A reused journey carries its ORIGINAL swarm into another wave, so the
    // wave can hold two names — the newest run decides, as it does for the id.
    const [newest, second] = overview.runs;
    const [wave] = wavesOf([
      withGroup({ ...newest!, swarmName: "Checkout regression" }, "wave-a"),
      withGroup({ ...second!, swarmName: "Last quarter's swarm" }, "wave-a"),
    ]);
    expect(describeSwarmIdentity(wave!).title).toBe("Checkout regression");
  });

  it("keeps the server heading when only an older member is named", () => {
    // The case that separates "newest wins" from "first named wins": an ad-hoc
    // wave that reused ONE journey would otherwise be titled after the swarm
    // that journey was authored in.
    const [newest, second] = overview.runs;
    const [wave] = wavesOf([
      withGroup(newest!, "wave-a"),
      withGroup({ ...second!, swarmName: "Last quarter's swarm" }, "wave-a"),
    ]);
    expect(describeSwarmIdentity(wave!)).toMatchObject({
      heading: "Asana",
      title: undefined,
    });
  });

  it("treats an empty or whitespace-only name as no name at all", () => {
    // Legacy rows, and any writer that isn't the create flow — which trims.
    // Rendering these verbatim leaves the heading blank.
    const [newest] = overview.runs;
    for (const swarmName of ["", "   "]) {
      const [wave] = wavesOf([
        withGroup({ ...newest!, swarmName }, "wave-a"),
      ]);
      expect(describeSwarmIdentity(wave!).title).toBeUndefined();
    }
  });
});

describe("Overview — history and report", () => {
  it("uses content height and allows horizontal scrolling for column controls", async () => {
    usageBreakdown = {
      themes: [],
      userBreakdown: [],
      deviceBreakdown: [],
      languageBreakdown: [],
      modelBreakdown: [],
      outcomeBreakdown: [],
      frictionBreakdown: [],
      behaviorTagBreakdown: [],
      goalFacets: [],
      labeledOutcomeCount: 1,
      outcomeFeedbackCalibration: [],
      totalSessions: 1,
      sankey: {
        nodes: [
          {
            id: "goal:refund",
            stage: "goal",
            key: "refund",
            label: "Request a refund",
            count: 1,
            clickable: true,
          },
        ],
        links: [],
        foldedGoalCount: 0,
      },
    };
    renderTab();
    const report = within(await screen.findByTestId("swarm-overview-report"));
    expect(
      report.getByRole("group", { name: /Session flow from goal/ }),
    ).toBeInTheDocument();
    expect(
      report.queryByRole("button", { name: "About the session flow" }),
    ).not.toBeInTheDocument();
    expect(report.getByTestId("scenario-insights-sankey")).not.toHaveAttribute(
      "data-fill-remaining",
    );
    expect(report.getByTestId("sankey-chart-pane")).toHaveClass(
      "overflow-x-auto",
    );
  });

  it("groups co-launched runs and leads with the saved server and date", async () => {
    const [first, ...otherRuns] = overview.runs;
    overviewData = { ...overview, runs: [{ ...first!, swarmName: "Swarm · Nov 18" }, ...otherRuns] };
    renderTab();
    const rows = await screen.findAllByTestId("swarm-overview-run-row");
    expect(rows).toHaveLength(3);
    const newest = within(rows[0]!);
    expect(newest.getByText("Asana")).toBeTruthy();
    expect(newest.getAllByText("Nov 18")).toHaveLength(1);
    expect(newest.getByText("20/20 sessions completed")).toBeTruthy();
    expect(newest.getByText("Persona One")).toBeTruthy();
    expect(newest.getByText("Persona Two")).toBeTruthy();
    expect(newest.getByTitle("Claude, Cursor")).toBeTruthy();
    expect(newest.queryByText(/Swarm run-2b|2 goals|Completed with issues/)).toBeNull();
    expect(within(rows[1]!).getByText("Review refund flow")).toBeTruthy();

    const report = within(screen.getByTestId("swarm-overview-report"));
    expect(report.getByRole("heading", { name: "Asana" })).toBeTruthy();
    expect(report.getByText("20/20 completed")).toBeTruthy();
    expect(report.getByText("7/10 passed")).toBeTruthy();
    expect(report.queryByRole("heading", { name: "Findings" })).toBeNull();
    expect(report.queryByTestId("findings-summary-card")).toBeNull();
    expect(
      report.getByRole("heading", { name: "Persona sentiment" }),
    ).toBeVisible();
    const sentiment = within(
      report.getByRole("list", { name: "Persona sentiment" }),
    );
    expect(sentiment.getByText("Persona One")).toBeVisible();
    expect(sentiment.getByText("Persona Two")).toBeVisible();
    expect(report.getByRole("heading", { name: "Session flow" })).toBeTruthy();
    expect(report.queryByText("Choose a persona")).toBeNull();
    expect(report.queryByText("Server account")).toBeNull();
  });

  it("shows a completed session and a failed goal grade as separate counts", async () => {
    const deniedRun: SwarmOverviewRun = {
      ...overview.runs[2]!,
      status: "completed",
      summary: { total: 1, succeeded: 1, failed: 0, rateLimited: 0 },
      goalScoreSummary: { gradedCount: 1, passedCount: 0, avgScore: 0.72 },
    };
    overviewData = {
      ...overview,
      runs: [deniedRun],
      swarmRuns: overviewSwarmRuns([deniedRun]),
    };
    renderTab();

    const history = within(await screen.findByTestId("swarm-overview-run-row"));
    expect(history.getByText("1/1 sessions completed")).toBeTruthy();
    const report = within(screen.getByTestId("swarm-overview-report"));
    expect(report.getByText("Session execution")).toBeTruthy();
    expect(report.getByText("1/1 completed")).toBeTruthy();
    expect(report.getByText("Goal judge")).toBeTruthy();
    expect(report.getByText("0/1 passed")).toBeTruthy();
  });

  it("narrows by search and restores history when filters are cleared", async () => {
    renderTab();
    const search = await screen.findByRole("searchbox", { name: "Search runs" });
    const filters = screen.getByRole("button", { name: "Filters" });
    fireEvent.click(filters);
    expect(screen.getByRole("combobox", { name: "All servers" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "All clients" })).toBeTruthy();
    fireEvent.click(filters);
    fireEvent.change(search, { target: { value: "linear" } });
    expect(screen.getAllByTestId("swarm-overview-run-row")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Linear" })).toBeTruthy();
    fireEvent.change(search, { target: { value: "does not match" } });
    expect(screen.getByTestId("swarm-overview-filter-empty")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getAllByTestId("swarm-overview-run-row")).toHaveLength(3);
  });

  it("loads older swarm runs into Run history from the page cursor", async () => {
    const [first] = overview.runs;
    overviewData = { ...overview, continueBefore: OLDER_CURSOR };
    olderOverviewData = {
      ...overview,
      runs: [withGroup({ ...first!, runId: "run-older", createdAt: 1 }, "wave-older")],
      continueBefore: null,
    };
    renderTab();
    expect(await screen.findAllByTestId("swarm-overview-run-row")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Load older runs" }));
    expect(await screen.findAllByTestId("swarm-overview-run-row")).toHaveLength(4);
    expect(waveRow("wave-older")).toBeTruthy();
    expect(queryCalls).toContainEqual({
      name: "journeyRuns:getSwarmOverview",
      args: { projectId: "proj-1", before: OLDER_CURSOR },
    });
    expect(screen.queryByRole("button", { name: "Load older runs" })).toBeNull();
  });

  it("pages back to a selected older run when the overview mounts again", async () => {
    const [first] = overview.runs;
    overviewData = { ...overview, continueBefore: OLDER_CURSOR };
    olderOverviewData = {
      ...overview,
      runs: [withGroup({ ...first!, runId: "run-older", createdAt: 1 }, "wave-older")],
      continueBefore: null,
    };
    render(
      <SwarmOverviewPanel
        projectId="proj-1"
        personas={[persona]}
        selectedId="wave-older"
        onSelectRun={vi.fn()}
        onNewSwarm={vi.fn()}
        onOpenSwarm={vi.fn()}
      />,
    );
    expect(await screen.findAllByTestId("swarm-overview-run-row")).toHaveLength(4);
    expect(waveRow("wave-older")).toBeTruthy();
  });

  it("stops loading older runs when the history shrinks to one page", async () => {
    const [first] = overview.runs;
    overviewData = { ...overview, continueBefore: OLDER_CURSOR };
    olderOverviewData = {
      ...overview,
      runs: [withGroup({ ...first!, runId: "run-older", createdAt: 1 }, "wave-older")],
      continueBefore: null,
    };
    const { rerender } = renderTab();
    fireEvent.click(await screen.findByRole("button", { name: "Load older runs" }));
    expect(await screen.findAllByTestId("swarm-overview-run-row")).toHaveLength(4);

    overviewData = { ...overview, continueBefore: null };
    rerender(<SwarmsTab projectId="proj-1" isAuthenticated swarmId={null} />);

    expect(await screen.findAllByTestId("swarm-overview-run-row")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Load older runs" })).toBeNull();
  });

  it("keeps a selected row that a new run pushes onto the next page", async () => {
    const [first] = overview.runs;
    const boundary = withGroup(
      { ...first!, runId: "run-boundary", createdAt: 2 },
      "wave-boundary",
    );
    const olderRun = withGroup({ ...first!, runId: "run-older", createdAt: 1 }, "wave-older");
    const newRun = withGroup(
      { ...first!, runId: "run-new", createdAt: first!.createdAt + 1 },
      "wave-new",
    );
    const movedCursor = { createdAt: 456, creationTime: 456.5 };
    const older = (runs: SwarmOverviewRun[]): OverviewFixture => ({
      ...overview,
      runs,
      continueBefore: null,
    });
    overviewData = {
      ...overview,
      runs: [...overview.runs, boundary],
      continueBefore: OLDER_CURSOR,
    };
    olderOverviewFor = (before) =>
      JSON.stringify(before) === JSON.stringify(OLDER_CURSOR) ? older([olderRun]) : undefined;
    const panel = () => (
      <SwarmOverviewPanel
        projectId="proj-1"
        personas={[persona]}
        selectedId="wave-boundary"
        onSelectRun={vi.fn()}
        onNewSwarm={vi.fn()}
        onOpenSwarm={vi.fn()}
      />
    );
    const { rerender } = render(panel());
    fireEvent.click(await screen.findByRole("button", { name: "Load older runs" }));
    expect(await screen.findAllByTestId("swarm-overview-run-row")).toHaveLength(5);
    expect(waveRow("wave-boundary")).toHaveAttribute("aria-pressed", "true");

    overviewData = {
      ...overview,
      runs: [newRun, ...overview.runs],
      continueBefore: movedCursor,
    };
    rerender(panel());

    expect(queryCalls).toContainEqual({
      name: "journeyRuns:getSwarmOverview",
      args: { projectId: "proj-1", before: movedCursor },
    });
    expect(screen.getAllByTestId("swarm-overview-run-row")).toHaveLength(5);
    expect(document.querySelector('[data-wave-id="wave-new"]')).toBeNull();
    expect(waveRow("wave-boundary")).toHaveAttribute("aria-pressed", "true");

    olderOverviewFor = (before) =>
      JSON.stringify(before) === JSON.stringify(movedCursor)
        ? older([boundary, olderRun])
        : undefined;
    rerender(panel());

    expect(await screen.findAllByTestId("swarm-overview-run-row")).toHaveLength(6);
    expect(waveRow("wave-new")).toBeTruthy();
    expect(waveRow("wave-boundary")).toHaveAttribute("aria-pressed", "true");
  });

  it("places a saved descriptive name beside the report's server and date", async () => {
    const [first, ...otherRuns] = overview.runs;
    overviewData = {
      ...overview,
      runs: [{ ...first!, swarmName: "Swarm · Checkout v2" }, ...otherRuns],
    };
    renderTab();
    const report = within(await screen.findByTestId("swarm-overview-report"));
    const date = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(first!.createdAt);
    const identity = report.getByRole("heading", { name: "Asana" }).parentElement;
    expect(identity).toHaveClass("flex-wrap");
    expect(report.getByText(date).parentElement).toBe(identity);
    expect(report.getByText("Swarm · Checkout v2").parentElement).toBe(identity);
  });

  it("selects a legacy run and opens its existing detail route", async () => {
    renderTab();
    await screen.findByTestId("swarm-overview-runs");
    fireEvent.click(waveRow("run-1"));
    expect(window.location.pathname).toBe("/swarms");
    expect(screen.getByRole("heading", { name: "Linear" })).toBeTruthy();
    const report = within(screen.getByTestId("swarm-overview-report"));
    expect(report.getByText("12/15 completed")).toBeTruthy();
    const openSwarm = report.getByRole("button", { name: "Open full swarm" });
    expect(openSwarm.closest("header")).toContainElement(
      report.getByRole("heading", { name: "Linear" }),
    );
    fireEvent.click(openSwarm);
    expect(window.location.pathname).toBe("/swarms/run-1");
  });

  it("selects a run from the history sheet and closes the sheet", async () => {
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: "Run history" }));
    const sheet = await screen.findByRole("dialog", { name: "Run history" });
    fireEvent.click(within(sheet).getByRole("button", { name: /Linear/ }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Run history" })).toBeNull();
    });
    expect(screen.getByRole("heading", { name: "Linear" })).toBeTruthy();
  });

  it("uses the wave id when opening a grouped run", async () => {
    const [newest, second, ...rest] = overview.runs;
    overviewData = {
      ...overview,
      runs: [
        withGroup(newest!, "wave-nightly"),
        withGroup(second!, "wave-nightly"),
        ...rest,
      ],
    };
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: "Open full swarm" }));
    expect(window.location.pathname).toBe("/swarms/wave-nightly");
  });
});

describe("Swarm Run detail — /swarms/:swarmId", () => {
  beforeEach(() => {
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  it("names the client page its goal runs used beside the heading", async () => {
    goalRunRecord = { runnerCapabilities: ["harness-execution", "client-page:1"] };
    renderTab("run-2b");
    expect(await screen.findByTestId("swarm-run-client-page")).toHaveTextContent(
      "Client page v1",
    );
  });

  it("adds nothing beside the heading for goal runs with no record", async () => {
    goalRunRecord = { runnerCapabilities: ["harness-execution"] };
    renderTab("run-2b");
    expect(await screen.findByTestId("swarm-run-detail-title")).toBeTruthy();
    expect(screen.queryByTestId("swarm-run-client-page")).toBeNull();
  });

  it("renders title and detail tabs for a known wave", async () => {
    renderTab("run-2b");
    expect(await screen.findByTestId("swarm-run-detail")).toBeTruthy();
    const heading = screen.getByTestId("swarm-run-detail-title");
    expect(heading.textContent).toBe("Asana");
    // The heading truncates, and authored names run to SWARM_NAME_MAX — a
    // clipped one is unreadable without the tooltip.
    expect(heading.getAttribute("title")).toBe("Asana");
    expect(screen.getByText("Clients")).toBeTruthy();
    expect(screen.getByTitle("Claude, Cursor")).toBeTruthy();
    expect(screen.getByText("claude-haiku-4.5 +1")).toBeTruthy();
    expect(screen.getByText("Prod · Claude")).toBeTruthy();
    // BB-202: the tab strip no longer gives way, so the heading is the child
    // that has to shrink.
    expect(heading.className.split(/\s+/)).toContain("truncate");
    expect(await screen.findByTestId("swarm-findings-tab")).toBeTruthy();
    expect(screen.queryByTestId("swarm-insights-statline")).toBeNull();
    expect(screen.queryByRole("button", { name: "Overview" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Personas" })).toBeNull();
    expect(screen.getByRole("button", { name: "Run" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Findings" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Insights" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sessions" })).toBeTruthy();
    expect(screen.queryByTestId("swarm-run-detail-view-run")).toBeNull();
    expect(screen.queryByTestId("swarm-run-detail-score")).toBeNull();
    expect(screen.queryByTestId("swarms-tab-header-chrome")).toBeNull();
  });

  it.each([
    ["Swarm · Nov 18", "Nov 18", false],
    ["Swarm · Checkout v2", undefined, true],
  ])("shows the name field for %s only when it is descriptive", async (swarmName, date, showName) => {
    const [newest, ...rest] = overview.runs;
    overviewData = {
      ...overview,
      runs: [{ ...newest!, swarmName }, ...rest],
    };
    renderTab("run-2b");
    expect(await screen.findByRole("heading", { name: "Asana" })).toBeTruthy();
    if (date) expect(screen.getAllByText(date)).toHaveLength(1);
    if (showName) {
      const metadata = screen.getByText("Clients").closest("dl");
      expect(screen.getByText(swarmName).closest("dl")).toBe(metadata);
      expect(screen.getByText("Name").closest("dl")).toBe(metadata);
    } else {
      expect(screen.queryByText("Name")).toBeNull();
      expect(screen.queryByText(swarmName)).toBeNull();
    }
  });

  it("renders a known wave from a backend that answers without swarmRuns", async () => {
    overviewData = { ...overview, swarmRuns: undefined };
    renderTab("run-2b");
    expect(await screen.findByTestId("swarm-run-detail")).toBeTruthy();
  });

  it("does not render the retired launch-outcome strip", async () => {
    // The wave needs a durable group id, or the detail page dispatches
    // `getWaveSignals` with "skip" and this fixture never reaches the
    // component — the assertions below would pass with the strip re-added.
    const [newest, second, ...rest] = overview.runs;
    overviewData = {
      ...overview,
      runs: [
        withGroup(newest!, "wave-nightly"),
        withGroup(second!, "wave-nightly"),
        ...rest,
      ],
    };
    waveSignalsData = {
      candidates: [],
      targetHealth: [
        {
          subjectKind: "environment",
          subjectId: "env-1",
          subjectLabel: "Prod stack",
          attempted: 4,
          succeeded: 1,
          failed: 2,
          rateLimited: 1,
        },
      ],
      sessionCount: 0,
      unanalyzedSessionCount: 0,
      judgeCoverage: { graded: 0, total: 0 },
      truncated: false,
      lowConfidence: false,
      terminal: true,
    };

    renderTab("wave-nightly");

    expect(await screen.findByTestId("swarm-run-detail")).toBeTruthy();
    // The query really fired with this wave's args, so the target-health
    // fixture above did reach the component.
    const signalsCall = queryCalls.find(
      (c) => c.name === "swarmWaveInsights:getWaveSignals"
    );
    expect(signalsCall).toBeTruthy();
    expect(signalsCall!.args).toMatchObject({ swarmRunGroupId: "wave-nightly" });
    expect(screen.queryByTestId("swarm-target-health")).toBeNull();
    expect(screen.queryByText(/Some launches did not reach a session/i)).toBeNull();
  });

  it("shows wave-scoped Sankey on the Insights tab", async () => {
    renderTab("run-2b");
    await screen.findByTestId("swarm-run-detail");

    fireEvent.click(screen.getByRole("button", { name: "Insights" }));
    expect(await screen.findByTestId("swarm-insights-panel")).toBeTruthy();
    const sankeyCall = queryCalls.find(
      (c) => c.name === "chatSessions:getSwarmUsageBreakdown"
    );
    expect(sankeyCall).toBeTruthy();
    expect(sankeyCall!.args).toMatchObject({
      projectId: "proj-1",
      journeyRunIds: expect.arrayContaining(["run-2b", "run-2"]),
    });
    expect(screen.queryByTestId("swarm-insights-scorecard")).toBeNull();
    expect(screen.queryByTestId("swarm-insights-findings")).toBeNull();
    expect(screen.queryByTestId("swarm-overview-wave-findings")).toBeNull();
    expect(screen.queryByTestId("swarm-overview-finding")).toBeNull();
  });

  it("copies the share URL", async () => {
    const projectId = "projectsource1234";
    render(
      <AppRouteReactContext.Provider
        value={{
          activeProject: { sharedProjectId: projectId, name: "Test project" },
          isAuthenticated: true,
          workOsUser: { id: "user" },
        }}
      >
        <SwarmsTab projectId={projectId} isAuthenticated swarmId="run-2b" />
      </AppRouteReactContext.Provider>,
    );
    await screen.findByTestId("swarm-run-detail");

    fireEvent.click(screen.getByTestId("swarm-run-detail-share"));
    fireEvent.click(await screen.findByRole("button", { name: "Copy link" }));
    expect(
      await screen.findByRole("button", { name: "Link copied" }),
    ).toBeVisible();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      `${window.location.origin}/p/${projectId}/swarms/sr_wave?tab=findings`,
    );
  });

  it("shows a missing state for an unknown swarm id", async () => {
    renderTab("does-not-exist");
    expect(await screen.findByTestId("swarm-run-detail-missing")).toBeTruthy();
    expect(screen.getByText(/Swarm run not found/)).toBeTruthy();
  });

  /**
   * A finding followed out of the create wizard lands here, and the wizard's
   * Running step has no URL to go back to — so this page is the ONLY thing that
   * can say the run is still going and offer the way back to it. Asserted on the
   * deep-linked shape (`?tab=sessions&session=`) because that is what the
   * "Look now" link mints.
   */
  it("shows live progress and a way back to the run while the wave is running", async () => {
    const [newest, second, ...rest] = overview.runs;
    overviewData = {
      ...overview,
      runs: [
        {
          ...newest!,
          status: "running",
          summary: { total: 5, succeeded: 1, failed: 0, rateLimited: 0 },
        },
        {
          ...second!,
          status: "running",
          summary: { total: 15, succeeded: 3, failed: 1, rateLimited: 0 },
        },
        ...rest,
      ],
    };
    window.history.replaceState(
      {},
      "",
      "/swarms/run-2b?tab=sessions&session=thread-fail"
    );
    renderTab("run-2b");

    const live = await screen.findByTestId("swarm-run-detail-live");
    expect(within(live).getByText("Swarm running")).toBeVisible();
    // Terminal attempts, not just successes: 1 + 3 + 1 of 20.
    expect(within(live).getByText("5 of 20 sessions finished")).toBeVisible();
    expect(
      screen
        .getByTestId("swarm-run-detail-live-progress")
        .getAttribute("aria-valuenow")
    ).toBe("25");

    fireEvent.click(screen.getByTestId("swarm-run-detail-back-to-run"));
    // The live watch surface, not the Sessions list minus a thread.
    expect(window.location.pathname).toBe("/swarms/run-2b");
    expect(window.location.search).toBe("?tab=run");
  });

  it("opens the live matrix and stream on a running wave with no tab", async () => {
    const [newest, second, ...rest] = overview.runs;
    overviewData = {
      ...overview,
      runs: [
        { ...newest!, status: "running" },
        { ...second!, status: "running" },
        ...rest,
      ],
    };
    renderTab("run-2b");

    expect(await screen.findByTestId("new-swarm-running-step")).toBeTruthy();
    expect(screen.getByTestId("swarm-running-hero")).toBeInTheDocument();
    expect(screen.getByTestId("new-swarm-running-stream")).toBeTruthy();
    expect(screen.queryByTestId("swarm-findings-tab")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Run" }).getAttribute("aria-current")
    ).toBe("page");
  });

  /**
   * BB-76: a run whose attempts are ALL terminal but whose row still says
   * `running` (the state `cancelJourneyRun` and the stale sweep both recompute
   * defensively for). The strip must not claim work is in flight when the
   * count it prints says otherwise.
   */
  it("stops claiming the wave is running once every session is accounted for", async () => {
    const [newest, second, ...rest] = overview.runs;
    overviewData = {
      ...overview,
      runs: [
        {
          ...newest!,
          status: "completed",
          summary: { total: 5, succeeded: 5, failed: 0, rateLimited: 0 },
        },
        {
          ...second!,
          status: "running",
          summary: { total: 15, succeeded: 14, failed: 1, rateLimited: 0 },
        },
        ...rest,
      ],
    };
    renderTab("run-2b");

    const live = await screen.findByTestId("swarm-run-detail-live");
    expect(live.textContent).toMatch(/Finishing up/);
    expect(live.textContent).not.toMatch(/still running/i);
    // The count itself stays honest — every session IS accounted for.
    expect(live.textContent).toMatch(/20 of 20 sessions/);
  });

  /**
   * The `total > 0` guard carries this: a run that has not published its
   * fan-out yet reads 0 done of 0, which satisfies `done >= total` on its own.
   * Calling that "finishing" would announce the end of work never started.
   */
  it("still reads as running when the fan-out is not known yet", async () => {
    const [newest, second, ...rest] = overview.runs;
    const noFanOut = { total: 0, succeeded: 0, failed: 0, rateLimited: 0 };
    overviewData = {
      ...overview,
      runs: [
        { ...newest!, status: "running", summary: noFanOut },
        { ...second!, status: "running", summary: noFanOut },
        ...rest,
      ],
    };
    renderTab("run-2b");

    const live = await screen.findByTestId("swarm-run-detail-live");
    expect(within(live).getByText("Swarm running")).toBeVisible();
    expect(live.textContent).not.toMatch(/Finishing up/);
    // No fan-out to report, so the count is omitted rather than reading 0 of 0.
    expect(live.textContent).not.toMatch(/sessions/);
  });

  it("shows no live strip once every run in the wave is terminal", async () => {
    renderTab("run-2b");
    await screen.findByTestId("swarm-run-detail");
    expect(screen.queryByTestId("swarm-run-detail-live")).toBeNull();
  });

  it("opens the matrix from the Run tab on a finished wave", async () => {
    renderTab("run-2b");
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    expect(window.location.search).toBe("?tab=run");
    expect(await screen.findByTestId("new-swarm-running-step")).toBeTruthy();
    expect(screen.queryByTestId("swarm-running-hero")).toBeNull();
    expect(screen.getByTestId("new-swarm-running-stream")).toBeTruthy();
  });

  it("does not show rubric findings on the Insights tab", async () => {
    renderTab("run-2b");
    await screen.findByTestId("swarm-run-detail");
    fireEvent.click(screen.getByRole("button", { name: "Insights" }));
    expect(screen.queryByTestId("swarm-overview-wave-findings")).toBeNull();
    expect(screen.queryByTestId("swarm-overview-finding")).toBeNull();
  });
});

describe("Overview — empty and loading states", () => {
  it("renders the create-persona hero when the project has no personas", async () => {
    personasData = [];
    renderTab();
    expect(await screen.findByTestId("swarms-empty-hero")).toBeTruthy();
  });

  it("renders a distinct no-runs state when personas exist but nothing ran", async () => {
    overviewData = {
      runs: [],
      runsConsidered: 0,
      goalCompletion: {
        gradedCount: 0,
        passedCount: 0,
        passRate: null,
        runsWithGrades: 0,
        trend: [],
      },
    };
    renderTab();
    expect(await screen.findByTestId("swarm-overview-no-runs")).toBeTruthy();
    expect(screen.queryByTestId("swarms-empty-hero")).toBeNull();
    expect(screen.queryByTestId("swarm-overview-metric-cards")).toBeNull();
  });

  it("shows the loading shell — NOT the hero — while the persona list is loading", async () => {
    personasData = undefined;
    renderTab();
    expect(await screen.findByTestId("swarm-overview-loading")).toBeTruthy();
    expect(screen.queryByTestId("swarms-empty-hero")).toBeNull();
  });

  it("does not claim there were never runs when the plan hides older ones", async () => {
    overviewData = { ...overviewData!, runs: [], swarmRuns: [] };
    setFreeHistoryAccessState({ organizationId: "org-1", isLimited: true });
    try {
      renderTab();
      const empty = await screen.findByTestId("swarm-overview-no-runs");
      expect(empty).toHaveTextContent("No runs in the last 7 days");
      expect(empty).not.toHaveTextContent("No runs yet");
    } finally {
      setFreeHistoryAccessState({ organizationId: null, isLimited: false });
    }
  });

  it("reports a failed query as an error and recovers on retry", async () => {
    overviewThrows = true;
    renderTab();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't load your swarm runs",
    );
    expect(screen.queryByTestId("swarm-overview-no-runs")).toBeNull();

    overviewThrows = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.queryByTestId("swarm-overview-error")).toBeNull(),
    );
  });

  it("renders a loading shell — not a crash — while the query is undefined", async () => {
    overviewData = undefined;
    renderTab();
    expect(await screen.findByTestId("swarm-overview-loading")).toBeTruthy();
    expect(screen.getByTestId("swarms-overview-panel")).toBeTruthy();
  });
});

describe("Swarm header chrome", () => {
  const HEADLINE =
    "Design synthetic testing agents with unique personas and goals, then run automated user journeys to see how users actually interact with your MCP server.";

  it("keeps tabs inline and shows the headline on the empty state", async () => {
    personasData = [];
    renderTab();
    await screen.findByTestId("swarms-empty-hero");
    const header = screen.getByTestId("swarms-tab-header-chrome");
    const title = within(header).getByRole("heading", { name: "Swarm" });
    const row = within(header).getByTestId("swarms-tab-header-chrome-title-row");
    expect(row).toContainElement(title);
    expect(row).toContainElement(
      within(header).getByRole("button", { name: "Overview" }),
    );
    expect(screen.getByText(HEADLINE)).toBeTruthy();
  });

  it("keeps that chrome once the project has personas and runs", async () => {
    renderTab();
    await screen.findByTestId("swarm-overview-runs");
    expect(screen.queryByTestId("swarms-empty-hero")).toBeNull();
    expect(screen.getByText(HEADLINE)).toBeTruthy();
    expect(
      screen.queryByText("The library of user personas you send into swarms."),
    ).toBeNull();
  });
});

/**
 * BB-74 — run state and navigation.
 *
 * Four failures in one flow, all of them about losing the thread of a run:
 * following a live finding was a one-way trip, the way back did nothing
 * visible, a returning viewer could not tell a live run from a finished one and
 * could not stop one, and the launch confirmation reported an internal count
 * instead of taking anyone to the run.
 */
describe("Swarm run state and navigation", () => {
  /** The wave under `/swarms/run-2b`, with every run still going. */
  function runningOverview(): SwarmOverview {
    const [newest, second, ...rest] = overview.runs;
    return {
      ...overview,
      runs: [
        {
          ...newest!,
          status: "running",
          summary: { total: 5, succeeded: 1, failed: 0, rateLimited: 0 },
        },
        {
          ...second!,
          status: "running",
          summary: { total: 15, succeeded: 3, failed: 1, rateLimited: 0 },
        },
        ...rest,
      ],
    };
  }

  it("restores a pending Stop request after refresh", async () => {
    const current = runningOverview();
    overviewData = {
      ...current,
      runs: current.runs.map((run) => ({
        ...run,
        cancelRequested: true,
        cleanupPending: true,
      })),
    };
    renderTab("run-2b");
    expect(
      (await screen.findByTestId("swarm-run-detail-state-label")).textContent,
    ).toBe("Stop requested");
    expect(
      screen.getByTestId("swarm-run-detail-stop").hasAttribute("disabled"),
    ).toBe(true);
  });

  it("shows an uncanceled failure after another goal stops", async () => {
    const current = runningOverview();
    overviewData = {
      ...current,
      runs: current.runs.map((run, index) => ({
        ...run,
        status: "failed",
        cancelRequested: index === 0,
        cleanupPending: false,
      })),
    };
    renderTab("run-2b");
    expect(
      (await screen.findByTestId("swarm-run-detail-state-label")).textContent,
    ).toBe("Completed with issues");
  });

  it("restores Stopped after settlement without a local Stop click", async () => {
    overviewData = {
      ...overview,
      runs: overview.runs.map((run) => ({
        ...run,
        status: "failed",
        cancelRequested: true,
        cleanupPending: false,
      })),
    };
    renderTab("run-2b");
    expect(
      (await screen.findByTestId("swarm-run-detail-state-label")).textContent,
    ).toBe("Stopped");
  });

  it("reports Stop acceptance while background cleanup is pending", async () => {
    overviewData = runningOverview();
    mutationResult = (name) =>
      name === "journeyRuns:cancelJourneyRun"
        ? {
            canceled: true,
            cleanupPending: true,
            status: "running",
            finalized: 0,
          }
        : {};
    renderTab("run-2b");
    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));
    fireEvent.click(await screen.findByTestId("swarm-run-detail-stop-confirm"));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Stop requested"),
    );
  });

  it("omits the Complete badge and tally on a successful run", async () => {
    renderTab("run-2b");
    expect(await screen.findByTestId("swarm-run-detail-title")).toBeTruthy();
    expect(screen.queryByTestId("swarm-run-detail-state")).toBeNull();
    expect(screen.queryByTestId("swarm-run-detail-live")).toBeNull();
  });

  it("closes the focused session when the viewer goes back to the run", async () => {
    // THE reported bug: the button vanished and the session stayed on screen,
    // because the panel seeded its selection from the URL once and never
    // followed it again.
    window.history.replaceState(
      {},
      "",
      "/swarms/run-2b?tab=sessions&session=thread-fail"
    );
    renderTab("run-2b");

    expect(await screen.findByTestId("viewer")).toBeTruthy();

    fireEvent.click(screen.getByTestId("swarm-run-detail-back-to-run"));

    expect(window.location.search).toBe("?tab=sessions");
    await waitFor(() => expect(screen.queryByTestId("viewer")).toBeNull());
  });

  it("offers the way back out of a session on a run that has already finished", async () => {
    // The control existed only inside the live strip, so a finding followed
    // after the run settled was a dead end.
    window.history.replaceState(
      {},
      "",
      "/swarms/run-2b?tab=sessions&session=thread-fail"
    );
    renderTab("run-2b");

    const back = await screen.findByTestId("swarm-run-detail-back-to-run");
    expect(back.textContent).toMatch(/back to the run/i);
  });

  it("names the finding the viewer followed in on", async () => {
    window.history.replaceState(
      {},
      "",
      "/swarms/run-2b?tab=sessions&session=thread-fail&finding=crit-quick"
    );
    renderTab("run-2b");

    const banner = await screen.findByTestId(
      "swarm-run-detail-followed-finding"
    );
    expect(banner.getAttribute("data-criterion-id")).toBe("crit-quick");
    expect(banner.textContent).toMatch(/Quick resolution/);
    expect(banner).toHaveTextContent(
      "4 of 6 graded sessions did not meet this criterion.",
    );
  });

  it("shows no finding banner for a criterion this wave does not carry", async () => {
    // The URL carries an id, not a sentence, so an unknown or renamed criterion
    // degrades to silence rather than to a stale claim.
    window.history.replaceState(
      {},
      "",
      "/swarms/run-2b?tab=sessions&session=thread-fail&finding=crit-gone"
    );
    renderTab("run-2b");

    await screen.findByTestId("swarm-run-detail");
    expect(
      screen.queryByTestId("swarm-run-detail-followed-finding")
    ).toBeNull();
  });

  it("stops every running goal in the wave, once confirmed", async () => {
    overviewData = runningOverview();
    renderTab("run-2b");

    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));
    fireEvent.click(await screen.findByTestId("swarm-run-detail-stop-confirm"));

    await waitFor(() =>
      expect(
        mutationCalls.filter((c) => c.name === "journeyRuns:cancelJourneyRun")
      ).toHaveLength(2)
    );
    // Both goals in the wave, by run id — a wave is N runs and the backend
    // cancels one per call.
    expect(
      mutationCalls
        .filter((c) => c.name === "journeyRuns:cancelJourneyRun")
        .map((c) => (c.args as { journeyRunId: string }).journeyRunId)
        .sort()
    ).toEqual(["run-2", "run-2b"].sort());
    expect(toast.success).toHaveBeenCalledWith("Run stopped");
  });

  it("stops a swarm run's launch before its goal runs", async () => {
    overviewData = runningOverview();
    renderTab("sr_wave");

    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));
    fireEvent.click(await screen.findByTestId("swarm-run-detail-stop-confirm"));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Run stopped"));
    // The launch first: stopped after the runs, it could start another goal.
    expect(mutationCalls.map((c) => c.name)).toEqual([
      "runGroupLaunches:stop",
      "journeyRuns:cancelJourneyRun",
      "journeyRuns:cancelJourneyRun",
    ]);
    expect(mutationCalls[0]!.args).toEqual({
      projectId: "proj-1",
      runGroupId: "sr_wave",
    });
  });

  it("stops the goal runs of a swarm run with no launch to stop", async () => {
    overviewData = runningOverview();
    mutationResult = (name) => {
      if (name === "runGroupLaunches:stop") {
        throw Object.assign(new Error("[Request ID: abc123] Server Error"), {
          data: { code: "not_found", message: "This launch was not found." },
        });
      }
      return {};
    };
    renderTab("sr_wave");

    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));
    fireEvent.click(await screen.findByTestId("swarm-run-detail-stop-confirm"));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Run stopped"));
    expect(
      mutationCalls.filter((c) => c.name === "journeyRuns:cancelJourneyRun"),
    ).toHaveLength(2);
  });

  it("stops no goal run when the launch could not be stopped", async () => {
    overviewData = runningOverview();
    mutationResult = (name) => {
      if (name === "runGroupLaunches:stop") {
        throw Object.assign(new Error("[Request ID: def456] Server Error"), {
          data: { code: "FORBIDDEN", message: "Not a member of this project." },
        });
      }
      return {};
    };
    renderTab("sr_wave");

    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));
    fireEvent.click(await screen.findByTestId("swarm-run-detail-stop-confirm"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Not a member of this project."),
    );
    expect(
      mutationCalls.filter((c) => c.name === "journeyRuns:cancelJourneyRun"),
    ).toHaveLength(0);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("does not stop anything until the confirmation is taken", async () => {
    overviewData = runningOverview();
    renderTab("run-2b");

    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));

    // A stop cannot be undone — the queued sessions never run — so the trigger
    // opens a confirmation rather than firing.
    await screen.findByTestId("swarm-run-detail-stop-confirm");
    expect(
      mutationCalls.filter((c) => c.name === "journeyRuns:cancelJourneyRun")
    ).toHaveLength(0);
  });

  it("reports a stop it could not make instead of claiming the run stopped", async () => {
    overviewData = runningOverview();
    mutationResult = (name) => {
      if (name === "journeyRuns:cancelJourneyRun") {
        throw new Error("Run already completed; only a running run can be canceled.");
      }
      return {};
    };
    renderTab("run-2b");

    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));
    fireEvent.click(await screen.findByTestId("swarm-run-detail-stop-confirm"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Run already completed; only a running run can be canceled."
      )
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says Stopped, not Completed with issues, to the viewer who stopped the run", async () => {
    overviewData = runningOverview();
    renderTab("run-2b");

    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));
    fireEvent.click(await screen.findByTestId("swarm-run-detail-stop-confirm"));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    // The wave settles the way a canceled run settles: `failed`, and the
    // server records that a Stop was requested. The state is the server's, so
    // the person who just pressed Stop sees Stopped, not an issue their action
    // seems to have caused.
    overviewData = {
      ...overview,
      runs: overview.runs.map((run) =>
        run.runId === "run-2" || run.runId === "run-2b"
          ? { ...run, status: "failed", cancelRequested: true }
          : run
      ),
    };
    fireEvent.click(screen.getByRole("button", { name: "Sessions" }));

    const state = await screen.findByTestId("swarm-run-detail-state");
    expect(state.getAttribute("data-run-state")).toBe("stopped");
    expect(
      screen.getByTestId("swarm-run-detail-state-label").textContent
    ).toBe("Stopped");
  });

  it("does not call a run that finished on its own a failure to stop", async () => {
    overviewData = runningOverview();
    // The real shape: Convex redacts `message` for an application error and
    // puts the payload on `data`, so only the structured code is readable.
    mutationResult = (name) => {
      if (name === "journeyRuns:cancelJourneyRun") {
        throw Object.assign(new Error("[Request ID: abc123] Server Error"), {
          data: {
            code: "CONFLICT",
            message: "Run already completed; only a running run can be canceled.",
          },
        });
      }
      return {};
    };
    renderTab("run-2b");

    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));
    fireEvent.click(await screen.findByTestId("swarm-run-detail-stop-confirm"));

    await waitFor(() => expect(toast.info).toHaveBeenCalled());
    // Not an error — nothing is running, which is what was asked for. And not
    // a success either: this viewer did not stop it, so the strip must keep
    // reporting the run's own outcome.
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();

    overviewData = {
      ...overview,
      runs: overview.runs.map((run) =>
        run.runId === "run-2" || run.runId === "run-2b"
          ? { ...run, status: "failed" }
          : run
      ),
    };
    fireEvent.click(screen.getByRole("button", { name: "Sessions" }));
    const state = await screen.findByTestId("swarm-run-detail-state");
    expect(state.getAttribute("data-run-state")).not.toBe("stopped");
  });

  it("reports a refusal even when another goal settled on its own", async () => {
    overviewData = runningOverview();
    // A mixed wave: one goal finished between the click and the call, the
    // other genuinely refused. Reading the settled case first turned that
    // refusal into "Run had already finished".
    mutationResult = (name, args) => {
      if (name !== "journeyRuns:cancelJourneyRun") return {};
      const { journeyRunId } = args as { journeyRunId: string };
      if (journeyRunId === "run-2") {
        throw Object.assign(new Error("[Request ID: abc123] Server Error"), {
          data: {
            code: "CONFLICT",
            message: "Run already completed; only a running run can be canceled.",
          },
        });
      }
      throw Object.assign(new Error("[Request ID: def456] Server Error"), {
        data: { code: "FORBIDDEN", message: "Not a member of this project." },
      });
    };
    renderTab("run-2b");

    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));
    fireEvent.click(await screen.findByTestId("swarm-run-detail-stop-confirm"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Not a member of this project.")
    );
    // The goal that had already finished is not a goal that "could not be
    // stopped", but it must not swallow the one that really refused.
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("does not carry one wave's stop onto the next wave", async () => {
    overviewData = runningOverview();
    const { rerender } = renderTab("run-2b");

    await screen.findByTestId("swarm-run-detail-live");
    fireEvent.click(screen.getByTestId("swarm-run-detail-stop"));
    fireEvent.click(await screen.findByTestId("swarm-run-detail-stop-confirm"));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    // The route this PR builds: Run again, then "View run". Same component
    // instance, different wave — the stop belonged to the wave left behind.
    overviewData = {
      ...overview,
      runs: overview.runs.map((run) =>
        run.runId === "run-2" || run.runId === "run-2b"
          ? { ...run, status: "failed" }
          : run
      ),
    };
    rerender(
      <SwarmsTab projectId="proj-1" isAuthenticated swarmId="run-1" />
    );

    const state = await screen.findByTestId("swarm-run-detail-state");
    expect(state.getAttribute("data-run-state")).not.toBe("stopped");
  });

  it("labels live runs in history and only shows the completed count for settled runs", async () => {
    overviewData = runningOverview();
    renderTab();
    await screen.findByTestId("swarm-overview-runs");
    expect(within(waveRow("sr_wave")).getByText("Running")).toBeTruthy();
    expect(within(waveRow("run-1")).getByText("12/15 sessions completed")).toBeTruthy();
    expect(within(waveRow("run-1")).queryByText("Completed with issues")).toBeNull();
  });

  // The dot, not every round thing on the row — the targets pill is also
  // `rounded-full` and is staying.
  it("leaves no coloured status dot on the rows", async () => {
    renderTab();

    await screen.findByTestId("swarms-overview-panel");
    const row = waveRow("sr_wave");
    expect(row.querySelectorAll("span.size-2.rounded-full")).toHaveLength(0);
    expect(row.innerHTML).not.toMatch(/bg-(red|amber|emerald)-500\b/);
  });
});

describe("Swarm run page and Overview — read from the server", () => {
  /** Overview rows hold the run's own Running label and its session count. */
  const rows = () => screen.getAllByTestId("swarm-overview-run-row");

  it("subscribes getSwarmRun with the project and the route's id", async () => {
    renderTab("sr_wave");
    await screen.findByTestId("swarm-run-detail");

    const call = queryCalls.find((c) => c.name === "swarmRuns:getSwarmRun");
    expect(call?.args).toEqual({ projectId: "proj-1", swarmRunId: "sr_wave" });
  });

  it("shows the loading state while the swarm run loads", async () => {
    swarmRunOverride = () => undefined;
    renderTab("sr_wave");
    expect(await screen.findByTestId("swarm-run-detail-loading")).toBeTruthy();
    expect(screen.queryByTestId("swarm-run-detail")).toBeNull();
  });

  it("shows the missing state when the server has no such swarm run", async () => {
    swarmRunOverride = () => null;
    renderTab("sr_gone");
    expect(await screen.findByTestId("swarm-run-detail-missing")).toBeTruthy();
    expect(screen.getByText("Swarm run not found.")).toBeTruthy();
  });

  it.each([
    ["issues", "Completed with issues"],
    ["stopped", "Stopped"],
    ["stopping", "Stop requested"],
  ] as const)("says %s as the server does, whatever the runs read", async (state, label) => {
    // Every run in the fixture completed: only the server's state can say otherwise.
    swarmRunOverride = (id) => ({
      ...swarmRunViewOf(overview.runs, id)!,
      state,
    });
    renderTab("sr_wave");
    const chip = await screen.findByTestId("swarm-run-detail-state");
    expect(chip.getAttribute("data-run-state")).toBe(state);
    expect(screen.getByTestId("swarm-run-detail-state-label").textContent).toBe(
      label,
    );
  });

  it("takes the live count from the server's totals", async () => {
    swarmRunOverride = (id) => {
      const view = swarmRunViewOf(overview.runs, id)!;
      return {
        ...view,
        state: "running",
        runs: view.runs.map((run) => ({ ...run, status: "running" })),
        totals: {
          ...view.totals,
          sessions: {
            total: 40,
            succeeded: 8,
            errored: 1,
            rateLimited: 1,
            pending: 30,
          },
        },
      };
    };
    renderTab("sr_wave");
    const live = await screen.findByTestId("swarm-run-detail-live");
    expect(live.textContent).toMatch(/10 of 40 sessions/);
    expect(
      screen
        .getByTestId("swarm-run-detail-live-progress")
        .getAttribute("aria-valuenow"),
    ).toBe("25");
  });

  it("opens a swarm run whose launch has started no goal run yet", async () => {
    launchData = stoppedLaunch({
      state: "launching",
      canResume: false,
      goals: [
        { goalId: "journey-1", launchKey: "k-1", status: "starting" },
        { goalId: "journey-2", launchKey: "k-2", status: "pending" },
      ],
    });
    swarmRunOverride = (id) => ({
      ...swarmRunViewOf([], id, { launch: launchData })!,
      swarmRunId: "sr_wave",
    });
    renderTab("sr_wave");

    expect(await screen.findByTestId("swarm-run-detail")).toBeTruthy();
    expect(screen.queryByTestId("swarm-run-detail-missing")).toBeNull();
    // Still launching, so there is a launch to stop.
    const live = screen.getByTestId("swarm-run-detail-live");
    expect(live.textContent).toMatch(/Starting swarm/i);
    expect(within(live).getByTestId("swarm-running-hero")).toBeInTheDocument();
    const first = screen.getByRole("region", { name: "Planned journey-1" });
    const second = screen.getByRole("region", { name: "Planned journey-2" });
    expect(within(first).getByTestId("swarm-pending-launch-row")).toHaveTextContent("Starting");
    expect(within(second).getByTestId("swarm-pending-launch-row")).toHaveTextContent("Queued");
    expect(
      screen.getByTestId("swarm-run-detail-stop").hasAttribute("disabled"),
    ).toBe(false);
    expect(screen.queryByTestId("swarm-launch-notice")).toBeNull();
  });

  it.each([false, true])(
    "shows the history notice for a run outside the overview window (unstarted goal: %s)",
    async (hasUnstartedGoal) => {
      const launch = stoppedLaunch({
        state: hasUnstartedGoal ? "partial" : "launched",
        canResume: false,
      });
      if (!hasUnstartedGoal) {
        launch.goals = launch.goals.filter(({ status }) => status === "started");
      }
      overviewData = { ...overview, runs: [] };
      swarmRunOverride = (id) => swarmRunViewOf(overview.runs, id, {
        launch,
        state: hasUnstartedGoal ? "issues" : "complete",
      });
      window.history.replaceState({}, "", "/swarms/sr_wave?tab=run");
      renderTab("sr_wave");

      expect(await screen.findByTestId("swarm-run-window-notice")).toBeVisible();
      expect(screen.queryByText(/Waiting for client targets/)).toBeNull();
      if (hasUnstartedGoal) {
        expect(screen.getByRole("region", { name: "Planned journey-3" })).toBeVisible();
      } else {
        expect(screen.queryByTestId("new-swarm-running-step")).toBeNull();
      }
    },
  );

  it("still opens a swarm run by the id of one of its goal runs", async () => {
    // A link from before swarm run ids names a goal run; the server answers
    // with the swarm run it belongs to.
    renderTab("run-2");
    expect(await screen.findByTestId("swarm-run-detail")).toBeTruthy();
    expect(screen.getByTestId("swarm-run-detail").getAttribute("data-swarm-id")).toBe(
      "sr_wave",
    );
    const call = queryCalls.find((c) => c.name === "swarmRuns:getSwarmRun");
    expect(call?.args).toEqual({ projectId: "proj-1", swarmRunId: "run-2" });
  });

  it("opens a run from before swarm run ids as a swarm run of its own", async () => {
    renderTab("run-1");
    expect(await screen.findByTestId("swarm-run-detail")).toBeTruthy();
    expect(screen.getByTestId("swarm-run-detail").getAttribute("data-swarm-id")).toBe(
      "run-1",
    );
    expect(screen.getByTestId("swarm-run-detail-title").textContent).toBe(
      "Linear",
    );
  });

  it("pages the overview back to an older swarm run it opens", async () => {
    const [first] = overview.runs;
    const older = withGroup(
      { ...first!, runId: "run-older", createdAt: 1 },
      "wave-older",
    );
    overviewData = { ...overview, continueBefore: OLDER_CURSOR };
    olderOverviewData = { ...overview, runs: [older], continueBefore: null };
    swarmRunOverride = (id) => swarmRunViewOf([older], id);
    renderTab("wave-older");

    expect(await screen.findByTestId("swarm-run-detail")).toBeTruthy();
    expect(queryCalls).toContainEqual({
      name: "journeyRuns:getSwarmOverview",
      args: { projectId: "proj-1", before: OLDER_CURSOR },
    });
    expect(screen.queryByTestId("swarm-run-window-notice")).toBeNull();
  });

  it("keeps an older swarm run open while a new run moves the page cursor", async () => {
    const [first] = overview.runs;
    const older = withGroup(
      { ...first!, runId: "run-older", createdAt: 1 },
      "wave-older",
    );
    const newRun = withGroup(
      { ...first!, runId: "run-new", createdAt: first!.createdAt + 1 },
      "wave-new",
    );
    const movedCursor = { createdAt: 456, creationTime: 456.5 };
    const olderPage = { ...overview, runs: [older], continueBefore: null };
    overviewData = { ...overview, continueBefore: OLDER_CURSOR };
    olderOverviewFor = (before) =>
      JSON.stringify(before) === JSON.stringify(OLDER_CURSOR) ? olderPage : undefined;
    swarmRunOverride = (id) => swarmRunViewOf([older], id);
    const tab = () => (
      <SwarmsTab projectId="proj-1" isAuthenticated swarmId="wave-older" />
    );
    const { rerender } = render(tab());
    expect(await screen.findByTestId("swarm-run-detail")).toBeTruthy();

    overviewData = {
      ...overview,
      runs: [newRun, ...overview.runs],
      continueBefore: movedCursor,
    };
    rerender(tab());

    expect(queryCalls).toContainEqual({
      name: "journeyRuns:getSwarmOverview",
      args: { projectId: "proj-1", before: movedCursor },
    });
    expect(screen.getByTestId("swarm-run-detail")).toBeTruthy();
    expect(screen.queryByTestId("swarm-run-detail-loading")).toBeNull();

    olderOverviewFor = (before) =>
      JSON.stringify(before) === JSON.stringify(movedCursor) ? olderPage : undefined;
    rerender(tab());

    expect(await screen.findByTestId("swarm-run-detail")).toBeTruthy();
    expect(screen.queryByTestId("swarm-run-detail-loading")).toBeNull();
    expect(screen.queryByTestId("swarm-run-window-notice")).toBeNull();
  });

  it("names the page for the swarm the swarm run says it was launched for", async () => {
    swarmRunOverride = (id) => ({
      ...swarmRunViewOf(overview.runs, id)!,
      swarmName: "Weekly checkout",
    });
    renderTab("sr_wave");
    await screen.findByTestId("swarm-run-detail");
    expect(screen.getByText("Weekly checkout")).toBeTruthy();
  });

  it("lists the swarm runs the Overview names, in its order", async () => {
    overviewData = {
      ...overview,
      swarmRuns: [
        // A launch that has started no goal run yet.
        {
          swarmRunId: "sr_starting",
          swarmId: null,
          swarmName: null,
          state: "launching",
          settled: false,
          runIds: [],
          createdAt: NOW,
        },
        ...overviewSwarmRuns(overview.runs),
      ],
    };
    renderTab();
    await screen.findByTestId("swarm-overview-runs");

    expect(rows()).toHaveLength(4);
    const starting = within(rows()[0]!);
    expect(starting.getByText("Swarm")).toBeTruthy();
    expect(starting.getByText("Running")).toBeTruthy();
    expect(starting.queryByText(/sessions completed/)).toBeNull();
    fireEvent.click(rows()[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "Open full swarm" }));
    expect(window.location.pathname).toBe("/swarms/sr_starting");
  });

  it("groups the Overview's runs as the server's swarm runs do", async () => {
    // Not by the runs' own ids: the server says run-1 and run-old are one.
    overviewData = {
      ...overview,
      swarmRuns: [
        overviewSwarmRuns(overview.runs)[0]!,
        {
          swarmRunId: "sr_both",
          swarmId: null,
          swarmName: null,
          state: "issues",
          settled: true,
          runIds: ["run-old", "run-1"],
          createdAt: NOW - 90_000_000,
        },
      ],
    };
    renderTab();
    await screen.findByTestId("swarm-overview-runs");

    expect(rows()).toHaveLength(2);
    expect(within(waveRow("sr_both")).getByText("14/17 sessions completed")).toBeTruthy();
  });

  it("names an Overview swarm run for the swarm it was launched for", async () => {
    overviewData = {
      ...overview,
      swarmRuns: overviewSwarmRuns(overview.runs).map((swarmRun) =>
        swarmRun.swarmRunId === "run-1"
          ? { ...swarmRun, swarmId: "swarm-9", swarmName: "Nightly checkout" }
          : swarmRun,
      ),
    };
    renderTab();
    await screen.findByTestId("swarm-overview-runs");

    // Not "Review refund flow", the name its run carries.
    const row = within(waveRow("run-1"));
    expect(row.getByText("Nightly checkout")).toBeTruthy();
    expect(row.queryByText("Review refund flow")).toBeNull();
  });

  it("keeps the name its runs carry for a swarm run with no swarm to name", async () => {
    renderTab();
    await screen.findByTestId("swarm-overview-runs");
    expect(within(waveRow("run-1")).getByText("Review refund flow")).toBeTruthy();
  });
});

/** A launch that stopped with a goal unstarted, as `getSwarmRun` reports it. */
function stoppedLaunch(overrides: Partial<SwarmRunLaunch> = {}): SwarmRunLaunch {
  return {
    swarmRunId: "sr_wave",
    swarmId: null,
    sourceSwarmRunId: null,
    state: "stopped",
    createdAt: NOW - 3_600_000,
    finishedAt: NOW - 3_000_000,
    goals: [
      { goalId: "journey-2", launchKey: "k-2", status: "started", runId: "run-2b" },
      { goalId: "journey-1", launchKey: "k-1", status: "started", runId: "run-2" },
      { goalId: "journey-3", launchKey: "k-3", status: "not_started", reason: "stopped" },
    ],
    canResume: true,
    ...overrides,
  };
}

describe("Swarm run page — Resume launch", () => {
  const notice = () => screen.getByTestId("swarm-launch-notice");
  const resumeButton = () => screen.queryByTestId("swarm-launch-resume");
  /** The started goals' runs, partway through their sessions. */
  const midway = (): OverviewFixture => ({
    ...overview,
    runs: overview.runs.map((run) =>
      run.swarmRunGroupId === "sr_wave"
        ? {
            ...run,
            status: "running",
            summary: { total: 10, succeeded: 2, failed: 0, rateLimited: 0 },
          }
        : run,
    ),
  });

  it("says how many goals did not start, why, and offers Resume launch", async () => {
    launchData = stoppedLaunch({ state: "interrupted" });
    renderTab("sr_wave");
    await screen.findByTestId("swarm-run-detail");

    expect(notice().textContent).toContain("1 of 3 goals did not start");
    expect(notice().textContent).toContain(
      "MCPJam's server stopped responding while launching this swarm run.",
    );
    expect(resumeButton()?.textContent).toBe("Resume launch");
  });

  it("resumes the launch once, keeps the button busy until the call answers, and needs no toast", async () => {
    launchData = stoppedLaunch();
    let answer: (reply: unknown) => void = () => {};
    resumeSwarmRunMock.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    renderTab("sr_wave");
    await screen.findByTestId("swarm-run-detail");

    fireEvent.click(resumeButton()!);
    await waitFor(() => expect(resumeButton()!.hasAttribute("disabled")).toBe(true));
    fireEvent.click(resumeButton()!);

    expect(resumeSwarmRunMock).toHaveBeenCalledTimes(1);
    expect(resumeSwarmRunMock).toHaveBeenCalledWith({
      projectId: "proj-1",
      swarmRunId: "sr_wave",
    });
    answer({ swarmRunId: "sr_wave", launch: launchRecord() });
    await waitFor(() => expect(resumeButton()!.hasAttribute("disabled")).toBe(false));
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows a failure under the reason, never the refusal's own words, and clears it on the next click", async () => {
    launchData = stoppedLaunch();
    resumeSwarmRunMock
      .mockRejectedValueOnce(
        new LaunchSwarmRunError(
          new LaunchJourneyRunError(
            403,
            "Only the person who started this launch can resume it.",
          ),
        ),
      )
      .mockReturnValue(new Promise(() => {}));
    renderTab("sr_wave");
    await screen.findByTestId("swarm-run-detail");

    fireEvent.click(resumeButton()!);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't resume the launch. Try again.",
    );
    expect(resumeButton()!.hasAttribute("disabled")).toBe(false);

    fireEvent.click(resumeButton()!);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("says the same when the call never answered", async () => {
    launchData = stoppedLaunch();
    resumeSwarmRunMock.mockRejectedValue(new TypeError("Failed to fetch"));
    renderTab("sr_wave");
    await screen.findByTestId("swarm-run-detail");

    fireEvent.click(resumeButton()!);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't resume the launch. Try again.",
    );
  });

  it("offers no Resume for a stop that a funding change caused, and says what to do", async () => {
    launchData = stoppedLaunch({
      stopReason: {
        status: 409,
        code: "swarm_funding_changed",
        message: "Sponsored conversations changed while you were reviewing this launch.",
      },
    });
    renderTab("sr_wave");
    await screen.findByTestId("swarm-run-detail");

    expect(resumeButton()).toBeNull();
    expect(notice().textContent).toContain("Review the split in New swarm");
  });

  it("tells a viewer who did not start the launch who can resume it", async () => {
    launchData = stoppedLaunch({ canResume: false });
    renderTab("sr_wave");
    await screen.findByTestId("swarm-run-detail");

    expect(resumeButton()).toBeNull();
    expect(notice().textContent).toContain(
      "Only the person who started this launch can resume it.",
    );
  });

  it("shows no notice while the launch is still launching, only the live strip", async () => {
    launchData = stoppedLaunch({ state: "launching", canResume: false });
    overviewData = midway();
    renderTab("sr_wave");
    await screen.findByTestId("swarm-run-detail");

    expect(screen.queryByTestId("swarm-launch-notice")).toBeNull();
    expect(screen.getByTestId("swarm-run-detail-live").textContent).toMatch(
      /Starting swarm/i,
    );
  });

  it("shows the notice and the live strip together while started goals still run", async () => {
    launchData = stoppedLaunch();
    overviewData = midway();
    renderTab("sr_wave");
    await screen.findByTestId("swarm-run-detail");

    const live = screen.getByTestId("swarm-run-detail-live");
    expect(within(live).getByText("Swarm running")).toBeVisible();
    expect(notice().textContent).toContain("1 of 3 goals did not start");
    expect(resumeButton()).toBeTruthy();
    // The strip is the work in flight, so it comes first.
    expect(
      live.compareDocumentPosition(notice()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
