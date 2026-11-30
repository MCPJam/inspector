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

async function launch(mode?: "live" | "frozen") {
  const prepared = await prepareEvalRun(manager as any, {
    suiteId: "suite-1",
    suiteRerun: true,
    serverIds: ["s1"],
    tests: [],
    convexAuthToken: "token",
    orgModelConfig: { providers: [] },
    ...(mode ? { mode } : {}),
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
});
