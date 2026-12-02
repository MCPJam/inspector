/** New Swarm's launch request, its key, and how the launch reads back. */
import { describe, expect, it } from "vitest";
import { LaunchJourneyRunError, LaunchSwarmRunError } from "@/lib/swarm-api";
import type { LaunchTarget } from "../new-swarm-confirm-step";
import {
  fundingRefusalNotice,
  launchProblemsText,
  newSwarmLaunchKey,
  newSwarmLaunchRequest,
  startsAfresh,
} from "../new-swarm-launch";
import {
  launchedRunsOf,
  restoredLaunchRows,
  swarmLaunchNotice,
  withLaunchProgress,
} from "../swarm-launch-progress";
import { swarmLaunchRecord } from "./swarms-tab-test-helpers";

const target = (overrides: Partial<LaunchTarget> = {}): LaunchTarget => ({
  journeyId: "j-1",
  label: "Ana · Refund",
  goalLabel: "Refund",
  personaId: "p-1",
  personaName: "Ana",
  personaRole: "Ops",
  ...overrides,
});

const created = target({ journeyId: "j-new", launchProgressKey: "p:j" });
const reused = target({
  journeyId: "j-old",
  environmentIds: ["env-1"],
  sessionsPerTarget: 3,
});

const request = (shownSponsored: number | null = 2) =>
  newSwarmLaunchRequest({
    projectId: "proj-1",
    swarmId: "swarm-1",
    targets: [created, reused],
    environmentIds: ["env-1", "env-2"],
    shownSponsored,
  });

describe("newSwarmLaunchRequest", () => {
  it("sends each goal with the overrides it launches with, in order", () => {
    expect(request()).toEqual({
      projectId: "proj-1",
      swarm: "swarm-1",
      goals: [
        // Just created: born with the selection and its iterations.
        { goalId: "j-new" },
        // Reused: Confirm's iterations, and the selection its targets lack.
        { goalId: "j-old", iterations: 3, environmentIds: ["env-1", "env-2"] },
      ],
      expectedSponsored: 2,
    });
  });

  it("holds an unshown split as zero and leaves out a swarm it could not write", () => {
    const sent = newSwarmLaunchRequest({
      projectId: "proj-1",
      swarmId: null,
      targets: [created],
      environmentIds: null,
      shownSponsored: null,
    });
    expect(sent).toEqual({
      projectId: "proj-1",
      goals: [{ goalId: "j-new" }],
      expectedSponsored: 0,
    });
  });
});

describe("newSwarmLaunchKey", () => {
  it("is the same for the same launch, whatever split was shown", () => {
    expect(newSwarmLaunchKey("flow-1", 0, request(2))).toBe(
      newSwarmLaunchKey("flow-1", 0, request(0)),
    );
    expect(newSwarmLaunchKey("flow-1", 0, request())).toMatch(
      /^flow-1:launch:[0-9a-f]{16}$/,
    );
  });

  it("changes with the goals, the attempt and the flow", () => {
    const key = newSwarmLaunchKey("flow-1", 0, request());
    const fewer = { ...request(), goals: request().goals?.slice(0, 1) };
    expect(newSwarmLaunchKey("flow-1", 0, fewer)).not.toBe(key);
    expect(newSwarmLaunchKey("flow-1", 1, request())).not.toBe(key);
    expect(newSwarmLaunchKey("flow-2", 0, request())).not.toBe(key);
  });
});

describe("refusals", () => {
  const refused = (
    status: number,
    code?: string,
    details?: unknown,
    launch?: ReturnType<typeof swarmLaunchRecord>,
  ) =>
    new LaunchSwarmRunError(
      new LaunchJourneyRunError(status, "Refused.", false, code, details),
      launch,
    );
  const counts = {
    code: "swarm_funding_changed",
    expectedSponsored: 3,
    actualSponsored: 1,
    totalConversations: 4,
  };

  it("words a funding refusal by where it stopped", () => {
    expect(
      fundingRefusalNotice(refused(409, "swarm_funding_changed", counts)),
    ).toMatch(/^3 conversations will now use org credits/);
    expect(
      fundingRefusalNotice(
        refused(
          409,
          "swarm_funding_changed",
          counts,
          swarmLaunchRecord([{ goalId: "j-1", status: "not_started" }], "stopped"),
        ),
      ),
    ).toMatch(/A run now has 1 of its 4 conversations sponsored/);
    expect(
      fundingRefusalNotice(refused(409, "swarm_funding_changed", {})),
    ).toMatch(/couldn't confirm how many conversations MCPJam covers/);
    expect(fundingRefusalNotice(refused(409, "CONFLICT"))).toBeNull();
  });

  it("reads the plan's problems as one paragraph", () => {
    const problems = [
      { goalId: "j-1", code: "archived", message: "Goal A is archived." },
      { code: "bounds", message: " Choose fewer goals. " },
      { code: "empty" },
    ];
    expect(launchProblemsText(refused(400, "VALIDATION_ERROR", { problems }))).toBe(
      "Goal A is archived. Choose fewer goals.",
    );
    expect(launchProblemsText(refused(409, "CONFLICT", { problems }))).toBeNull();
  });

  it("starts afresh only when the same key could not launch anything new", () => {
    const failed = swarmLaunchRecord([{ goalId: "j-1", status: "failed" }], "failed");
    expect(startsAfresh(refused(422, undefined, undefined, failed), null)).toBe(true);
    expect(startsAfresh(refused(409, "IDEMPOTENCY_KEY_REUSED"), null)).toBe(true);
    expect(startsAfresh(refused(409, "swarm_funding_changed", counts), null)).toBe(true);
    // A stop or a lost answer is replayed, and resumes where it stopped.
    expect(startsAfresh(refused(402, "billing_limit_reached"), null)).toBe(false);
    expect(startsAfresh(new Error("Failed to fetch"), null)).toBe(false);
    expect(startsAfresh(null, { swarmRunId: "sr", launch: failed })).toBe(true);
  });
});

describe("launch progress", () => {
  const targets = [
    target({ journeyId: "j-1", launchProgressKey: "p:1", label: "Ana · One" }),
    target({ journeyId: "j-2", launchProgressKey: "p:2", label: "Ana · Two" }),
    target({ journeyId: "j-3", launchProgressKey: "p:3", label: "Ana · Three" }),
  ];
  const rows = restoredLaunchRows(targets, []);

  it("reads each row's goal from the launch", () => {
    const launch = swarmLaunchRecord(
      [
        { goalId: "j-1", status: "started", runId: "run-1" },
        { goalId: "j-2", status: "failed", error: "Network down" },
        { goalId: "j-3", status: "pending" },
      ],
      "launching",
    );
    expect(
      withLaunchProgress(rows, targets, launch).map((row) => [
        row.status,
        row.runId,
        row.error,
      ]),
    ).toEqual([
      ["queued", "run-1", undefined],
      ["failed", undefined, "Network down"],
      ["queued", undefined, undefined],
    ]);
    expect(launchedRunsOf(targets, launch).map((run) => run.runId)).toEqual([
      "run-1",
    ]);
  });

  it("keeps a restored launch's known runs until its record loads", () => {
    const restored = restoredLaunchRows(targets, [
      {
        runId: "run-2",
        journeyId: "j-2",
        personaId: "p-1",
        personaName: "Ana",
        personaRole: "Ops",
        label: "Ana · Two",
      },
    ]);
    expect(restored.map((row) => row.runId)).toEqual([undefined, "run-2", undefined]);
  });

  it("says why a launch ended without every goal, and nothing when it did not", () => {
    const stopped = swarmLaunchRecord(
      [
        { goalId: "j-1", status: "started", runId: "run-1" },
        { goalId: "j-2", status: "not_started" },
        { goalId: "j-3", status: "not_started" },
      ],
      "stopped",
      { status: 402, message: "Your organization's credit limit was reached." },
    );
    expect(swarmLaunchNotice({ launch: stopped, targets, creationIssue: null })).toBe(
      "Launched 1 of 3 runs. Part of this launch failed: Your organization's credit limit was reached.",
    );
    const funding = {
      ...stopped,
      stopReason: { status: 409, code: "swarm_funding_changed", message: "x" },
    };
    expect(
      swarmLaunchNotice({ launch: funding, targets, creationIssue: null }),
    ).toMatch(/Not started: Ana · Two; Ana · Three\./);
    const interrupted = { ...stopped, state: "interrupted" as const };
    expect(
      swarmLaunchNotice({ launch: interrupted, targets, creationIssue: null }),
    ).toBe(
      "Swarm startup was interrupted. Open findings to review the runs that started.",
    );
    const launched = swarmLaunchRecord([
      { goalId: "j-1", status: "started", runId: "run-1" },
    ]);
    expect(
      swarmLaunchNotice({ launch: launched, targets, creationIssue: null }),
    ).toBeNull();
    expect(
      swarmLaunchNotice({
        launch: launched,
        targets,
        creationIssue: "A goal could not be created.",
      }),
    ).toBe("Launched 1 run. Part of this launch failed: A goal could not be created.");
    expect(
      swarmLaunchNotice({
        launch: { ...launched, state: "launching" },
        targets,
        creationIssue: "A goal could not be created.",
      }),
    ).toBeNull();
  });
});
