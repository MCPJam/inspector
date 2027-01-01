import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * An evaluation report's checkpoint 2 and its retry (`report-launch.ts`):
 * the order of the launch, the keys each run starts under, and what the
 * report records when a step fails.
 */

const { reportRouteFailure } = vi.hoisted(() => ({
  reportRouteFailure: vi.fn(),
}));
vi.mock("../../../utils/route-error-report.js", () => ({ reportRouteFailure }));

import {
  continueReport,
  launchesRuns,
  type ContinueReportArgs,
  type LaunchOutcome,
  type ReportLaunchPorts,
  type ReportView,
} from "../report-launch.js";
import { ErrorCode, WebRouteError } from "../../web/errors.js";
import type { SwarmLaunchResult } from "../../../services/swarm-launch/launch-swarm-run.js";
import type { LaunchState } from "../../../../shared/swarm-launch.js";

const SWARM_KEY = "report:rep_1:swarm";
const CONFORMANCE_KEY = "report:rep_1:conformance";

function view(overrides: Partial<ReportView> = {}): ReportView {
  return {
    reportId: "rep_1",
    projectId: "prj_1",
    serverId: "srv_1",
    productName: "Acme Notes",
    website: "https://notes.example.com",
    step: "launching",
    stepStartedAt: 1,
    stepAttempt: 0,
    failure: null,
    latestVersion: null,
    createdBy: "usr_1",
    createdAt: 1,
    updatedAt: 1,
    checkpoint: null,
    history: [],
    approvals: [],
    cancellation: null,
    inventory: null,
    coverageSpend: null,
    waitingFor: null,
    runsSettledAt: null,
    selection: {
      personaIds: [],
      goalIds: ["goal_1", "goal_2"],
      environmentIds: ["env_1"],
      sessionsPerGoal: 2,
      judgeModel: null,
      testAccount: true,
    },
    launch: {
      launchedBy: "usr_1",
      swarmId: "swarm_1",
      swarmRunGroupId: "group_1",
      swarmIdempotencyKey: SWARM_KEY,
      conformanceIdempotencyKey: CONFORMANCE_KEY,
      conformanceRunId: null,
      launchRevisionId: null,
      launchedAt: null,
      error: null,
    },
    endRevisionId: null,
    ...overrides,
  };
}

function launched(
  overrides: Partial<{ swarmRunId: string; state: LaunchState }> = {},
): SwarmLaunchResult {
  const swarmRunId = overrides.swarmRunId ?? "group_1";
  return {
    status: 202,
    body: {
      swarmRunId,
      launch: {
        swarmRunId,
        swarmId: "swarm_1",
        sourceSwarmRunId: null,
        state: overrides.state ?? "launched",
        createdAt: 1,
        goals: [],
      },
    },
  };
}

const APPROVE: ContinueReportArgs = {
  reportId: "rep_1",
  step: "goals_review",
  action: "approve",
  goals: {
    personaIds: [],
    goalIds: ["goal_1", "goal_2"],
    environmentIds: ["env_1"],
    sessionsPerGoal: 2,
    testAccount: true,
  },
};
const RETRY: ContinueReportArgs = {
  reportId: "rep_1",
  step: "launching",
  action: "retry",
};

let ports: {
  [K in keyof ReportLaunchPorts]: ReturnType<typeof vi.fn> &
    ReportLaunchPorts[K];
};

function recorded(): LaunchOutcome {
  expect(ports.recordLaunch).toHaveBeenCalledTimes(1);
  const [{ reportId, outcome }] = ports.recordLaunch.mock.calls[0]!;
  expect(reportId).toBe("rep_1");
  return outcome;
}

beforeEach(() => {
  vi.clearAllMocks();
  ports = {
    continueReport: vi.fn(async () => view()),
    readReport: vi.fn(async () => view()),
    recordLaunch: vi.fn(async ({ outcome }: { outcome: LaunchOutcome }) =>
      view({ step: outcome.status === "launched" ? "running" : "launching" }),
    ),
    captureRevision: vi.fn(async () => "rev_1"),
    launchSwarm: vi.fn(async () => launched()),
    startConformance: vi.fn(async () => "conf_1"),
  } as typeof ports;
});

describe("launchesRuns", () => {
  it.each([
    ["goals_review", "approve", true],
    ["launching", "retry", true],
    ["inventory_review", "approve", false],
    ["report_review", "approve", false],
    ["goals_review", "cancel", false],
    ["launching", "cancel", false],
  ])("%s + %s launches: %s", (step, action, expected) => {
    expect(launchesRuns({ step, action })).toBe(expected);
  });
});

describe("continueReport", () => {
  it("records the revision, launches both runs under the report's keys and records them", async () => {
    const result = await continueReport(APPROVE, ports);

    expect(ports.continueReport).toHaveBeenCalledWith(APPROVE);
    expect(ports.captureRevision).toHaveBeenCalledWith("srv_1");
    expect(ports.launchSwarm).toHaveBeenCalledWith({
      swarm: "swarm_1",
      goals: [{ goalId: "goal_1" }, { goalId: "goal_2" }],
      iterations: 2,
      environmentIds: ["env_1"],
      idempotencyKey: SWARM_KEY,
    });
    expect(ports.startConformance).toHaveBeenCalledWith(
      "srv_1",
      CONFORMANCE_KEY,
    );
    expect(recorded()).toEqual({
      status: "launched",
      swarmRunGroupId: "group_1",
      conformanceRunId: "conf_1",
      launchRevisionId: "rev_1",
    });
    expect(result.step).toBe("running");
    expect(reportRouteFailure).not.toHaveBeenCalled();
  });

  it("launches with a null revision when none was captured", async () => {
    ports.captureRevision.mockResolvedValue(null);
    await continueReport(APPROVE, ports);
    expect(recorded()).toMatchObject({
      status: "launched",
      launchRevisionId: null,
    });
  });

  it.each<[string, ContinueReportArgs]>([
    [
      "approving the inventory",
      { reportId: "rep_1", step: "inventory_review", action: "approve" },
    ],
    [
      "cancelling at goals_review",
      { reportId: "rep_1", step: "goals_review", action: "cancel" },
    ],
  ])("launches nothing when %s", async (_label, args) => {
    ports.continueReport.mockResolvedValue(view({ step: "goals_review" }));
    const result = await continueReport(args, ports);
    expect(result.step).toBe("goals_review");
    expect(ports.captureRevision).not.toHaveBeenCalled();
    expect(ports.launchSwarm).not.toHaveBeenCalled();
    expect(ports.recordLaunch).not.toHaveBeenCalled();
  });

  it("launches nothing when the approval left the report outside launching", async () => {
    ports.continueReport.mockResolvedValue(view({ step: "running" }));
    const result = await continueReport(APPROVE, ports);
    expect(result.step).toBe("running");
    expect(ports.launchSwarm).not.toHaveBeenCalled();
    expect(ports.recordLaunch).not.toHaveBeenCalled();
  });

  it("launches nothing when the backend refuses the answer", async () => {
    const refusal = new WebRouteError(409, ErrorCode.CONFLICT, "Stale step.");
    ports.continueReport.mockRejectedValue(refusal);
    await expect(continueReport(APPROVE, ports)).rejects.toBe(refusal);
    expect(ports.captureRevision).not.toHaveBeenCalled();
    expect(ports.launchSwarm).not.toHaveBeenCalled();
    expect(ports.recordLaunch).not.toHaveBeenCalled();
  });

  it("records a swarm launch refusal in the backend's words, and starts no conformance run", async () => {
    ports.launchSwarm.mockResolvedValue({
      status: 402,
      body: {
        error: {
          code: ErrorCode.BILLING_LIMIT_REACHED,
          message:
            "Your organization is out of credits. Add credits and try again.",
        },
      },
    });

    const result = await continueReport(APPROVE, ports);

    expect(recorded()).toEqual({
      status: "failed",
      error: {
        code: "BILLING_LIMIT_REACHED",
        message:
          "Couldn't start the swarm run. Your organization is out of credits. Add credits and try again.",
      },
    });
    expect(ports.startConformance).not.toHaveBeenCalled();
    expect(result.step).toBe("launching");
  });

  it("records a refusal the swarm launch threw", async () => {
    ports.launchSwarm.mockRejectedValue(
      new WebRouteError(
        429,
        ErrorCode.RATE_LIMITED,
        "This server is restarting. Try again in a few seconds.",
      ),
    );
    await continueReport(APPROVE, ports);
    expect(recorded()).toEqual({
      status: "failed",
      error: {
        code: "RATE_LIMITED",
        message:
          "Couldn't start the swarm run. This server is restarting. Try again in a few seconds.",
      },
    });
    expect(reportRouteFailure).not.toHaveBeenCalled();
  });

  it("reports an unexpected swarm launch error and records ours instead of its text", async () => {
    ports.launchSwarm.mockRejectedValue(new TypeError("fetch failed"));
    await continueReport(APPROVE, ports);
    const outcome = recorded();
    expect(outcome).toEqual({
      status: "failed",
      error: {
        code: "INTERNAL_ERROR",
        message: "Couldn't start the swarm run. Try again in a minute.",
      },
    });
    expect(JSON.stringify(outcome)).not.toContain("fetch failed");
    expect(reportRouteFailure).toHaveBeenCalledWith(
      "[reports] launch step failed",
      expect.any(TypeError),
      expect.objectContaining({
        context: { reportId: "rep_1", projectId: "prj_1" },
      }),
    );
  });

  it("refuses a swarm launch none of whose goals started", async () => {
    ports.launchSwarm.mockResolvedValue(launched({ state: "failed" }));
    await continueReport(APPROVE, ports);
    expect(recorded()).toMatchObject({
      status: "failed",
      error: { code: "SWARM_RUN_FAILED" },
    });
    expect(ports.startConformance).not.toHaveBeenCalled();
  });

  it("refuses a swarm run under another run group than the report's", async () => {
    ports.launchSwarm.mockResolvedValue(launched({ swarmRunId: "group_2" }));
    await continueReport(APPROVE, ports);
    expect(recorded()).toMatchObject({
      status: "failed",
      error: { code: "SWARM_RUN_MISMATCH" },
    });
    expect(ports.startConformance).not.toHaveBeenCalled();
  });

  it("records a conformance start that failed after the swarm run started", async () => {
    ports.startConformance.mockRejectedValue(
      new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "Conformance grades HTTP connectors; this server uses a different transport.",
      ),
    );
    await continueReport(APPROVE, ports);
    expect(recorded()).toEqual({
      status: "failed",
      error: {
        code: "VALIDATION_ERROR",
        message:
          "The swarm run started, but the conformance run couldn't start. Conformance grades HTTP connectors; this server uses a different transport.",
      },
    });
    expect(ports.launchSwarm).toHaveBeenCalledTimes(1);
  });

  it("retries with the same keys, so each run is found rather than started again", async () => {
    ports.startConformance.mockRejectedValueOnce(
      new WebRouteError(
        503,
        ErrorCode.SERVER_UNREACHABLE,
        "The server didn't answer.",
      ),
    );
    await continueReport(APPROVE, ports);
    expect(recorded().status).toBe("failed");

    ports.recordLaunch.mockClear();
    await continueReport(RETRY, ports);

    expect(ports.continueReport).toHaveBeenLastCalledWith(RETRY);
    expect(recorded().status).toBe("launched");
    const [first, second] = ports.launchSwarm.mock.calls;
    expect(second).toEqual(first);
    expect(first![0]).toMatchObject({ idempotencyKey: SWARM_KEY });
    expect(ports.startConformance.mock.calls).toEqual([
      ["srv_1", CONFORMANCE_KEY],
      ["srv_1", CONFORMANCE_KEY],
    ]);
  });

  it("records missing launch settings without launching", async () => {
    ports.continueReport.mockResolvedValue(view({ launch: null }));
    await continueReport(APPROVE, ports);
    expect(recorded()).toMatchObject({
      status: "failed",
      error: { code: "LAUNCH_SETTINGS_MISSING" },
    });
    expect(ports.captureRevision).not.toHaveBeenCalled();
    expect(ports.launchSwarm).not.toHaveBeenCalled();
  });

  it("records a retryable failure when both runs started but their IDs could not be saved", async () => {
    ports.recordLaunch.mockRejectedValueOnce(new Error("write failed"));
    const result = await continueReport(APPROVE, ports);
    expect(result.step).toBe("launching");
    expect(ports.recordLaunch).toHaveBeenLastCalledWith({
      reportId: "rep_1",
      expectedAttempt: 0,
      outcome: {
        status: "failed",
        error: expect.objectContaining({ code: "LAUNCH_RECORD_FAILED" }),
      },
    });
    expect(ports.launchSwarm).toHaveBeenCalledTimes(1);
    expect(ports.startConformance).toHaveBeenCalledTimes(1);
  });

  it("preserves the completed write when the acknowledgement was lost", async () => {
    ports.recordLaunch.mockRejectedValueOnce(new Error("response lost"));
    ports.readReport.mockResolvedValue(view({ step: "running" }));
    const result = await continueReport(APPROVE, ports);
    expect(result.step).toBe("running");
    expect(ports.recordLaunch).toHaveBeenCalledTimes(1);
  });
});
