import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

import { caseJobKey, joinCaseJob, startRunDeadline } from "../case-jobs";
import { createAdmissionLine } from "../admission-line";
import { createConcurrencyLimiter, sandboxCaseLimiter } from "../run-concurrency";

describe("sandbox case default", () => {
  const suite = {
    runId: "run",
    harness: "claude-code",
    harnessRuntimeVenue: "hosted",
    suiteHostConfig: {},
    environment: {},
  } as const;

  it("leaves quick runs, local harnesses and box-free cases alone", () => {
    expect(sandboxCaseLimiter({ ...suite, runId: null })).toBeUndefined();
    expect(
      sandboxCaseLimiter({ ...suite, harnessRuntimeVenue: "local" }),
    ).toBeUndefined();
    expect(sandboxCaseLimiter({ ...suite, harness: undefined })).toBeUndefined();
  });

  it("counts the advisory grading box even when the harness itself is local", () => {
    expect(
      sandboxCaseLimiter({
        ...suite,
        harnessRuntimeVenue: "local",
        codeGrading: {
          scripts: {},
          codeEvaluators: [
            { id: "report", fileName: "report.sh", script: "true", role: "advisory" },
          ],
          grading: {},
        },
      }),
    ).toBeDefined();
  });

  it.each([undefined, 2, 6])(
    "limits phase-only cases per run only when blank (%s)",
    async (maxConcurrentCases) => {
      const limit = sandboxCaseLimiter({
        ...suite,
        harness: undefined,
        maxConcurrentCases,
        codeGrading: {
          scripts: { iterationSetup: "true" },
          codeEvaluators: [],
          grading: {},
        },
      });
      const lane = joinCaseJob({ limit: maxConcurrentCases });
      const counter = { active: 0, peak: 0 };
      await Promise.all(
        Array.from({ length: 8 }, () => {
          const run = () => runCases(lane, 1, counter);
          return limit ? limit(run) : run();
        }),
      );
      expect(counter.peak).toBe(maxConcurrentCases ?? 4);
      lane.leave();
    },
  );
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Runs `cases` units of work on `lane`, tracking the peak across `counter`. */
function runCases(
  lane: ReturnType<typeof joinCaseJob>,
  cases: number,
  counter: { active: number; peak: number },
) {
  return Promise.all(
    Array.from({ length: cases }, () =>
      lane.admit(async () => {
        counter.active++;
        counter.peak = Math.max(counter.peak, counter.active);
        await flush();
        counter.active--;
      }),
    ),
  );
}

describe("caseJobKey", () => {
  it("groups runs of one launch and keeps single runs apart", () => {
    const groupA = caseJobKey({ projectId: "p", suiteId: "s", runGroupId: "g", runId: "r1" });
    const groupB = caseJobKey({ projectId: "p", suiteId: "s", runGroupId: "g", runId: "r2" });
    expect(groupA).toBe(groupB);
    expect(caseJobKey({ projectId: "p", suiteId: "s", runId: "r1" })).not.toBe(
      caseJobKey({ projectId: "p", suiteId: "s", runId: "r2" }),
    );
  });

  it("never lets a group id join another suite's or project's line", () => {
    const base = { runGroupId: "g", runId: "r" };
    expect(caseJobKey({ ...base, projectId: "p", suiteId: "s1" })).not.toBe(
      caseJobKey({ ...base, projectId: "p", suiteId: "s2" }),
    );
    expect(caseJobKey({ ...base, projectId: "p1", suiteId: "s" })).not.toBe(
      caseJobKey({ ...base, projectId: "p2", suiteId: "s" }),
    );
  });

  it("has no key for a quick run", () => {
    expect(caseJobKey({ projectId: "p", suiteId: "s", runId: null })).toBeUndefined();
  });
});

describe("joinCaseJob", () => {
  const lanes: Array<ReturnType<typeof joinCaseJob>> = [];
  const join = (args: Parameters<typeof joinCaseJob>[0]) => {
    const lane = joinCaseJob(args);
    lanes.push(lane);
    return lane;
  };
  afterEach(() => {
    for (const lane of lanes.splice(0)) lane.leave();
  });

  it("holds one limit across every run of a launch", async () => {
    const counter = { active: 0, peak: 0 };
    const a = join({ jobKey: "launch-1", limit: 1 });
    const b = join({ jobKey: "launch-1", limit: 1 });
    await Promise.all([runCases(a, 3, counter), runCases(b, 3, counter)]);
    expect(counter.peak).toBe(1);
  });

  it("keeps separate launches independent", async () => {
    const counter = { active: 0, peak: 0 };
    const a = join({ jobKey: "launch-2", limit: 1 });
    const b = join({ jobKey: "launch-3", limit: 1 });
    await Promise.all([runCases(a, 3, counter), runCases(b, 3, counter)]);
    expect(counter.peak).toBe(2);
  });

  it("runs everything at once without a limit", async () => {
    const counter = { active: 0, peak: 0 };
    const a = join({ jobKey: "launch-4" });
    const b = join({ jobKey: "launch-4" });
    await Promise.all([runCases(a, 3, counter), runCases(b, 3, counter)]);
    expect(counter.peak).toBe(6);
  });

  it("uses the lowest limit when runs of one launch disagree", async () => {
    const counter = { active: 0, peak: 0 };
    const a = join({ jobKey: "launch-5", limit: 3 });
    const b = join({ jobKey: "launch-5", limit: 1 });
    const c = join({ jobKey: "launch-5" });
    await Promise.all([
      runCases(a, 2, counter),
      runCases(b, 2, counter),
      runCases(c, 2, counter),
    ]);
    expect(counter.peak).toBe(1);
  });

  it("lets a run blocked by its own gate leave launch slots to the others", async () => {
    // A web-client run takes one case at a time; with the launch slot taken
    // inside that gate, its waiting cases hold no launch slot, so the other
    // run fills the remaining three.
    const gateA = createConcurrencyLimiter(1);
    const a = join({ jobKey: "launch-7", limit: 4 });
    const b = join({ jobKey: "launch-7", limit: 4 });
    const counterA = { active: 0, peak: 0 };
    const counterB = { active: 0, peak: 0 };
    const work = (counter: { active: number; peak: number }) => async () => {
      counter.active++;
      counter.peak = Math.max(counter.peak, counter.active);
      await flush();
      await flush();
      counter.active--;
    };
    await Promise.all([
      ...[0, 1, 2].map(() => gateA(() => a.admit(work(counterA)))),
      ...[0, 1, 2].map(() => b.admit(work(counterB))),
    ]);
    expect(counterA.peak).toBe(1);
    expect(counterB.peak).toBe(3);
  });

  it("drops the line once every run leaves", async () => {
    const first = joinCaseJob({ jobKey: "launch-6", limit: 1 });
    first.leave();
    const counter = { active: 0, peak: 0 };
    const next = join({ jobKey: "launch-6", limit: 2 });
    await runCases(next, 3, counter);
    expect(counter.peak).toBe(2);
  });
});

describe("startRunDeadline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not count time a run spends waiting behind other runs", async () => {
    vi.useFakeTimers();
    const microtasks = async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    const line = createAdmissionLine(1);
    const other = line.join();
    const run = line.join();
    let releaseOther!: () => void;
    void other.admit(
      () =>
        new Promise<void>((resolve) => {
          releaseOther = resolve;
        }),
    );
    let releaseRun!: () => void;
    void run.admit(
      () =>
        new Promise<void>((resolve) => {
          releaseRun = resolve;
        }),
    );
    const onExpire = vi.fn();
    const stop = startRunDeadline(run, 1_000, onExpire);

    // Waiting for the other run's case: the clock is paused.
    vi.advanceTimersByTime(5_000);
    expect(onExpire).not.toHaveBeenCalled();

    releaseOther();
    await microtasks();
    expect(run.isWaiting()).toBe(false);
    vi.advanceTimersByTime(999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
    releaseRun();
    stop();
  });

  it("runs like a plain timer when the run never waits", () => {
    vi.useFakeTimers();
    const lane = createAdmissionLine(Number.POSITIVE_INFINITY).join();
    const onExpire = vi.fn();
    startRunDeadline(lane, 1_000, onExpire);
    vi.advanceTimersByTime(1_000);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("never fires after it is stopped", () => {
    vi.useFakeTimers();
    const lane = createAdmissionLine(1).join();
    const onExpire = vi.fn();
    const stop = startRunDeadline(lane, 1_000, onExpire);
    stop();
    vi.advanceTimersByTime(5_000);
    expect(onExpire).not.toHaveBeenCalled();
  });
});
