import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { ConvexError } from "convex/values";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ErrorCode } from "../../web/errors.js";
import { backendNamesIn, sourceFilesUnder } from "./agent-parity/scan.js";

/**
 * The swarm run writes: launch, plan, stop and resume. The launch module is
 * mocked for launch, plan and resume (its own tests cover what it does), and
 * Convex for stop, which composes backend calls itself. What is pinned here is
 * how each request reaches its module or function, and how answers and
 * refusals become v1 responses.
 */

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
  launchSwarmRun: vi.fn(),
  planSwarmRun: vi.fn(),
  resumeSwarmRun: vi.fn(),
  draining: false,
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: unknown[]) {
      return mocks.query(...args);
    }
    mutation(...args: unknown[]) {
      return mocks.mutation(...args);
    }
  },
}));

const runBearer = async () => "run-bearer";

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-jwt",
  getBackgroundRunBearerForRequest: async () => runBearer,
}));

vi.mock("../../../services/xaa-mint.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../services/xaa-mint.js")>()),
  resolveXaaIssuer: () => "https://issuer.test/api/web/xaa",
}));

vi.mock(
  "../../../services/swarm-launch/launch-swarm-run.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/swarm-launch/launch-swarm-run.js")
    >()),
    launchSwarmRun: (...args: unknown[]) => mocks.launchSwarmRun(...args),
    planSwarmRun: (...args: unknown[]) => mocks.planSwarmRun(...args),
    resumeSwarmRun: (...args: unknown[]) => mocks.resumeSwarmRun(...args),
  }),
);

vi.mock("../../../services/lifecycle/drain.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../services/lifecycle/drain.js")
    >();
  const real = actual.createDrainCoordinator();
  return {
    ...actual,
    serverDrain: { ...real, isDraining: () => mocks.draining },
  };
});

import swarmRunLaunch, {
  REACHED_THROUGH_LAUNCH_MODULE,
} from "../swarm-run-launch.js";
import { v1OnError } from "../envelope.js";

const PROJECT = "projaxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const BASE = `/api/v1/projects/${PROJECT}/swarm-runs`;

function post(
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const app = new Hono();
  app.onError(v1OnError);
  app.route("/api/v1", swarmRunLaunch);
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** A launch record as the module answers it, in storage's names. */
const RECORD = {
  swarmRunId: "sr_new",
  swarmId: null,
  sourceSwarmRunId: "sr_old",
  state: "launching",
  createdAt: 10,
  goals: [
    {
      goalId: "goal_1",
      sessionsPerTarget: 2,
      launchKey: "k1",
      status: "started",
      runId: "run_1",
    },
  ],
};

/** The same record as the API returns it. */
const LAUNCH = {
  ...RECORD,
  goals: [
    {
      goalId: "goal_1",
      iterations: 2,
      launchKey: "k1",
      status: "started",
      runId: "run_1",
    },
  ],
};

const LAUNCHED = {
  status: 202,
  body: {
    swarmRunId: "sr_new",
    launch: RECORD,
    plan: {
      sessionTotal: 4,
      goals: [{ goalId: "goal_1", name: "Buy a thing", sessionCount: 4 }],
    },
    funding: { supported: true, sponsored: 1, credits: 3 },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.draining = false;
  mocks.launchSwarmRun.mockResolvedValue(LAUNCHED);
  mocks.resumeSwarmRun.mockResolvedValue({
    status: 202,
    body: { swarmRunId: "sr_new", launch: RECORD },
  });
  vi.stubEnv("CONVEX_URL", "https://test.convex.cloud");
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /projects/:projectId/swarm-runs", () => {
  it("launches with the bearers, issuer and caller resolved in the request, and answers 202", async () => {
    const res = await post(BASE, { swarmRun: "sr_old", iterations: 2 });

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ...LAUNCHED.body, launch: LAUNCH });
    const [input, deps] = mocks.launchSwarmRun.mock.calls[0]!;
    expect(input).toEqual({
      projectId: PROJECT,
      request: { swarmRun: "sr_old", iterations: 2 },
    });
    expect(deps).toMatchObject({
      bearerToken: "convex-jwt",
      getRunBearer: runBearer,
      xaaIssuer: "https://issuer.test/api/web/xaa",
      callerContext: expect.any(Object),
    });
  });

  it("takes the Idempotency-Key header over the body's key", async () => {
    await post(
      BASE,
      { swarmRun: "sr_old", idempotencyKey: "body-key" },
      { "Idempotency-Key": "header-key" },
    );
    await post(BASE, { swarmRun: "sr_old", idempotencyKey: "body-key" });

    const keys = mocks.launchSwarmRun.mock.calls.map(
      ([input]) =>
        (input as { request: { idempotencyKey?: string } }).request
          .idempotencyKey,
    );
    expect(keys).toEqual(["header-key", "body-key"]);
  });

  it.each([
    ["nothing to launch", {}],
    ["two things to launch", { swarmRun: "sr_1", swarm: "swarm_1" }],
    ["goalIds with goals", { goals: [{ goalId: "g" }], goalIds: ["g"] }],
    ["iterations out of range", { swarmRun: "sr_1", iterations: 6 }],
    ["a field it does not take", { swarmRun: "sr_1", dryRun: true }],
  ])("refuses a body with %s, launching nothing", async (_name, body) => {
    const res = await post(BASE, body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mocks.launchSwarmRun).not.toHaveBeenCalled();
  });

  it("refuses a header key longer than a body key may be", async () => {
    const res = await post(
      BASE,
      { swarmRun: "sr_1" },
      { "Idempotency-Key": "k".repeat(201) },
    );
    expect(res.status).toBe(400);
    expect(mocks.launchSwarmRun).not.toHaveBeenCalled();
  });

  it("answers a refusal in the v1 envelope, with the launch in details and Retry-After", async () => {
    mocks.launchSwarmRun.mockResolvedValue({
      status: 429,
      body: {
        error: {
          code: ErrorCode.RATE_LIMITED,
          message: "Your plan's daily swarm runs are used up.",
          details: { code: "billing_limit_reached" },
        },
        launch: { ...RECORD, state: "stopped" },
      },
      headers: { "Retry-After": "3600" },
    });

    const res = await post(BASE, { swarmRun: "sr_old" });

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3600");
    expect(await res.json()).toEqual({
      code: "RATE_LIMITED",
      message: "Your plan's daily swarm runs are used up.",
      details: {
        code: "billing_limit_reached",
        launch: { ...LAUNCH, state: "stopped" },
      },
    });
  });

  it("answers the plan's problems as a 400 that lists them", async () => {
    const problems = [
      { goalId: "goal_1", code: "archived", message: "Goal is archived." },
    ];
    mocks.launchSwarmRun.mockResolvedValue({
      status: 400,
      body: {
        error: {
          code: ErrorCode.VALIDATION_ERROR,
          message: "Goal is archived.",
          details: { problems },
        },
      },
    });

    const res = await post(BASE, { swarmRun: "sr_old" });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: "VALIDATION_ERROR",
      message: "Goal is archived.",
      details: { problems },
    });
  });

  it("refuses to start a launch while the server drains", async () => {
    mocks.draining = true;
    const res = await post(BASE, { swarmRun: "sr_old" });

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(await res.json()).toMatchObject({
      code: "RATE_LIMITED",
      details: { reason: "SERVER_DRAINING" },
    });
    expect(mocks.launchSwarmRun).not.toHaveBeenCalled();
  });
});

describe("POST /projects/:projectId/swarm-runs/plan", () => {
  const plan = {
    swarmId: "swarm_1",
    sourceSwarmRunId: "sr_old",
    goals: [
      {
        goalId: "goal_2",
        originalGoalId: "goal_1",
        sourceRunId: "run_1",
        name: "Buy a thing",
        updatedAt: 5,
        hostIds: ["host_1"],
        environmentIds: ["env_1", "env_2"],
        config: { personaModel: "m" },
        sessionsPerTarget: 3,
        targetCount: 2,
        sessionCount: 6,
        modelProblems: [
          { dependency: "persona", label: "Persona", reason: "Not allowed." },
        ],
      },
    ],
    problems: [
      {
        goalId: "goal_2",
        code: "model_policy",
        message: 'Goal "Buy a thing" can\'t run under this model policy.',
      },
    ],
    sessionTotal: 6,
  };

  it("plans the request with nothing written: the plan in public names, its problems and funding", async () => {
    mocks.planSwarmRun.mockResolvedValue({
      status: 200,
      body: {
        dryRun: true,
        plan,
        funding: { supported: false, sponsored: 0, credits: 6 },
      },
    });

    const res = await post(`${BASE}/plan`, {
      swarmRun: "sr_old",
      iterations: 3,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      swarmId: "swarm_1",
      sourceSwarmRunId: "sr_old",
      goals: [
        {
          goalId: "goal_2",
          originalGoalId: "goal_1",
          sourceRunId: "run_1",
          name: "Buy a thing",
          iterations: 3,
          environmentIds: ["env_1", "env_2"],
          targetCount: 2,
          sessionCount: 6,
        },
      ],
      problems: plan.problems,
      sessionTotal: 6,
      funding: { supported: false, sponsored: 0, credits: 6 },
    });
    expect(mocks.planSwarmRun).toHaveBeenCalledWith(
      { projectId: PROJECT, request: { swarmRun: "sr_old", iterations: 3 } },
      { bearerToken: "convex-jwt" },
    );
    expect(mocks.launchSwarmRun).not.toHaveBeenCalled();
  });

  it("refuses a key: a plan writes nothing to replay", async () => {
    const res = await post(`${BASE}/plan`, {
      swarmRun: "sr_old",
      idempotencyKey: "k",
    });
    expect(res.status).toBe(400);
    expect(mocks.planSwarmRun).not.toHaveBeenCalled();
  });

  it("answers a swarm run the project does not have with the module's 404", async () => {
    mocks.planSwarmRun.mockResolvedValue({
      status: 404,
      body: {
        error: {
          code: ErrorCode.NOT_FOUND,
          message: "This swarm run was not found in this project.",
          details: { code: "not_found" },
        },
      },
    });
    const res = await post(`${BASE}/plan`, { swarmRun: "sr_gone" });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("plans while the server drains: it starts nothing", async () => {
    mocks.draining = true;
    mocks.planSwarmRun.mockResolvedValue({
      status: 200,
      body: { dryRun: true, plan },
    });
    const res = await post(`${BASE}/plan`, { swarmRun: "sr_old" });
    expect(res.status).toBe(200);
  });
});

describe("POST /projects/:projectId/swarm-runs/:swarmRunId/stop", () => {
  const STOP = `${BASE}/sr_1/stop`;

  function goalRun(runId: string, status: string, cancelRequested = false) {
    return { runId, goalId: `goal_${runId}`, status, cancelRequested };
  }

  function view(launch: unknown, runs: ReturnType<typeof goalRun>[]) {
    return { swarmRunId: "sr_1", runs, launch };
  }

  it("stops the launch first, then every goal run still running", async () => {
    const calls: string[] = [];
    mocks.query.mockImplementation(async (name: string) => {
      calls.push(name);
      return view({ ...RECORD, swarmRunId: "sr_1", state: "stopped" }, [
        goalRun("run_1", "running"),
        goalRun("run_2", "pending"),
        goalRun("run_3", "completed"),
        goalRun("run_4", "running", true),
      ]);
    });
    mocks.mutation.mockImplementation(
      async (name: string, args: { journeyRunId?: string }) => {
        calls.push(args.journeyRunId ? `${name} ${args.journeyRunId}` : name);
        if (args.journeyRunId === "run_2") {
          throw new ConvexError({
            code: "CONFLICT",
            message: "Run already completed.",
          });
        }
        return name === "runGroupLaunches:stop"
          ? { ok: true, state: "stopped" }
          : { cleanupPending: true };
      },
    );

    const res = await post(STOP);

    expect(res.status).toBe(200);
    expect(calls).toEqual([
      "runGroupLaunches:stop",
      "swarmRuns:getSwarmRun",
      "journeyRuns:cancelJourneyRun run_1",
      "journeyRuns:cancelJourneyRun run_2",
    ]);
    expect(mocks.mutation).toHaveBeenCalledWith("runGroupLaunches:stop", {
      projectId: PROJECT,
      runGroupId: "sr_1",
    });
    expect(await res.json()).toEqual({
      swarmRunId: "sr_1",
      launch: { ...LAUNCH, swarmRunId: "sr_1", state: "stopped" },
      runs: [
        {
          runId: "run_1",
          goalId: "goal_run_1",
          outcome: "stopped",
          cleanupPending: true,
        },
        { runId: "run_2", goalId: "goal_run_2", outcome: "finished" },
      ],
    });
  });

  it("stops a swarm run started goal by goal, which has no launch to stop", async () => {
    mocks.mutation.mockImplementation(async (name: string) => {
      if (name === "runGroupLaunches:stop") {
        throw new ConvexError({
          code: "not_found",
          message: "This launch was not found in this project.",
        });
      }
      return {};
    });
    mocks.query.mockResolvedValue(view(null, [goalRun("run_1", "running")]));

    const res = await post(STOP);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      swarmRunId: "sr_1",
      launch: null,
      runs: [{ runId: "run_1", goalId: "goal_run_1", outcome: "stopped" }],
    });
  });

  it("reports a goal run the stop was refused for, and stops the rest", async () => {
    mocks.mutation.mockImplementation(
      async (_name: string, args: { journeyRunId?: string }) => {
        if (args.journeyRunId === "run_1") {
          throw new ConvexError({
            code: "VALIDATION",
            message: "This run cannot be stopped yet. Try again shortly.",
          });
        }
        return {};
      },
    );
    mocks.query.mockResolvedValue(
      view(null, [goalRun("run_1", "running"), goalRun("run_2", "running")]),
    );

    const res = await post(STOP);
    const body = (await res.json()) as { runs: unknown[] };

    expect(res.status).toBe(200);
    expect(body.runs).toEqual([
      {
        runId: "run_1",
        goalId: "goal_run_1",
        outcome: "failed",
        error: expect.objectContaining({
          status: expect.any(Number),
          message: expect.any(String),
        }),
      },
      { runId: "run_2", goalId: "goal_run_2", outcome: "stopped" },
    ]);
  });

  it("answers 404 when no launch and no goal run carry the id", async () => {
    mocks.mutation.mockRejectedValue(
      new ConvexError({ code: "not_found", message: "No launch." }),
    );
    mocks.query.mockResolvedValue(null);

    const res = await post(STOP);

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses a swarm run id longer than the backend stores, before any call", async () => {
    const res = await post(`${BASE}/${"s".repeat(65)}/stop`);
    expect(res.status).toBe(400);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
});

describe("POST /projects/:projectId/swarm-runs/:swarmRunId/resume", () => {
  const RESUME = `${BASE}/sr_new/resume`;

  it("resumes the swarm run named in the path, with the plumbing a launch has", async () => {
    const res = await post(RESUME);

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ swarmRunId: "sr_new", launch: LAUNCH });
    const [input, deps] = mocks.resumeSwarmRun.mock.calls[0]!;
    expect(input).toEqual({ projectId: PROJECT, swarmRunId: "sr_new" });
    expect(deps).toMatchObject({
      bearerToken: "convex-jwt",
      getRunBearer: runBearer,
      xaaIssuer: "https://issuer.test/api/web/xaa",
    });
  });

  it("answers the module's refusal of someone else's launch", async () => {
    mocks.resumeSwarmRun.mockResolvedValue({
      status: 404,
      body: { error: { code: ErrorCode.NOT_FOUND, message: "Not found" } },
    });
    const res = await post(RESUME);
    expect(res.status).toBe(404);
  });

  it("refuses to resume while the server drains", async () => {
    mocks.draining = true;
    const res = await post(RESUME);
    expect(res.status).toBe(429);
    expect(mocks.resumeSwarmRun).not.toHaveBeenCalled();
  });
});

describe("the backend functions these routes reach", () => {
  it("names every one the launch module calls, for the agent parity scan", () => {
    const services = join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "..",
      "services",
    );
    const reached = backendNamesIn(
      [
        ...sourceFilesUnder(join(services, "swarm-launch")),
        ...sourceFilesUnder(join(services, "run-group-launch")),
      ],
      services,
      new Set(),
    );
    expect([...reached.keys()].sort()).toEqual(
      [...REACHED_THROUGH_LAUNCH_MODULE].sort(),
    );
  });
});
