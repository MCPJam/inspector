// A run's mode from the launch request to the two places that act on it: the
// backend run start, which stores it, and the runner, which executes it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
  action: vi.fn(),
  run: vi.fn(),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query = mocks.query;
    mutation = mocks.mutation;
    action = mocks.action;
  },
}));
vi.mock("../../../services/evals-runner.js", async (original) => ({
  ...(await original<typeof import("../../../services/evals-runner.js")>()),
  runEvalSuiteWithAiSdk: mocks.run,
}));
vi.mock("../../../services/evals/route-helpers.js", async (original) => ({
  ...(await original<typeof import("../../../services/evals/route-helpers.js")>()),
  captureToolSnapshotForEvalAuthoring: async () => ({
    toolSnapshot: { servers: [] },
    toolSnapshotDebug: {},
  }),
  storeReplayConfig: async () => {},
}));
import { prepareEvalRun } from "../evals";

const manager = {
  listServers: () => ["s1"],
  hasServer: () => true,
  getConnectionStatus: () => "connected",
  getServerNames: () => ({ s1: "s1" }),
  getServerReplayConfigs: () => [],
  listTools: async () => ({ tools: [] }),
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CONVEX_URL = "https://test.convex.cloud";
  process.env.CONVEX_HTTP_URL = "https://test.convex.site";
  mocks.query.mockImplementation(async (name: string) => {
    if (name === "hostConfigsV2:getSuiteConfig") return { serverIds: ["s1"] };
    if (name === "testSuites:getTestSuite") return { projectId: "project-1" };
    if (name === "testSuites:getRunPinnedSkills") return [];
    if (name === "testSuites:resolveRunPluginServersForExecution") {
      return { servers: [], unavailable: [], droppedSnapshotServerIds: [] };
    }
    return null;
  });
  mocks.mutation.mockImplementation(async (name: string) =>
    name === "testSuites:startTestSuiteRun"
      ? {
          runId: "run-1",
          testCases: [],
          status: "running",
          deduped: false,
          configSnapshot: { environment: { servers: ["s1"] } },
        }
      : undefined,
  );
});

async function launch(
  mode?: "live" | "frozen",
  request: Record<string, unknown> = {},
) {
  const prepared = await prepareEvalRun(manager as any, {
    suiteId: "suite-1",
    suiteRerun: true,
    serverIds: ["s1"],
    tests: [],
    convexAuthToken: "token",
    orgModelConfig: { providers: [] },
    ...(mode ? { mode } : {}),
    ...request,
  } as any);
  await prepared.execute();
  const start = mocks.mutation.mock.calls.find(
    ([name]) => name === "testSuites:startTestSuiteRun",
  )![1];
  return { start, runner: mocks.run.mock.calls[0]![0] };
}

describe("run mode", () => {
  it("stores a frozen run's mode on the run and runs it frozen", async () => {
    const { start, runner } = await launch("frozen");
    expect(start).toMatchObject({ mode: "frozen" });
    expect(runner).toMatchObject({ mode: "frozen" });
  });

  it.each([undefined, "live"] as const)(
    "sends no mode for a live run (%s), which the backend reads as live",
    async (mode) => {
      const { start, runner } = await launch(mode);
      expect("mode" in start).toBe(false);
      expect("mode" in runner).toBe(false);
    },
  );

  it("runs a replay in the mode its run row records, not the one it asked for", async () => {
    // A replay that names no mode keeps its source run's. Run live, a replay
    // of a frozen run would join the frozen baseline chain.
    const started = mocks.mutation.getMockImplementation()!;
    mocks.mutation.mockImplementation(async (name: string, args: unknown) => {
      const response = await started(name, args);
      return response ? { ...response, mode: "frozen" } : response;
    });
    const { start, runner } = await launch(undefined, {
      replayedFromRunId: "source-run",
    });
    expect("mode" in start).toBe(false);
    expect(runner).toMatchObject({ mode: "frozen" });
  });

  it("sends a named live mode on a replay, where absent means the source's mode", async () => {
    const { start, runner } = await launch("live", {
      replayedFromRunId: "source-run",
    });
    expect(start).toMatchObject({ mode: "live" });
    expect("mode" in runner).toBe(false);
  });
});

describe("launch case limit key", () => {
  it("keys a launch by its resolved project, whether or not the request named it", async () => {
    // One Run all must share one admission line even if only some of its
    // requests carry the project.
    const { runner: named } = await launch(undefined, {
      projectId: "project-1",
      runGroupId: "group-1",
    });
    vi.clearAllMocks();
    const { runner: omitted } = await launch(undefined, {
      runGroupId: "group-1",
    });
    expect(named.caseJobKey).toBe("project-1:suite-1:group-1");
    expect(omitted.caseJobKey).toBe(named.caseJobKey);
  });
});
