/**
 * Max concurrent cases for one launch (EFTW-105).
 *
 * A Run all launches one run per client and model under one `runGroupId`, and
 * every run executes in this process (`prepareEvalRun` → detached `execute`).
 * Each run joins the admission line for its launch, so a limit of 1 runs one
 * case at a time across every client and model, not one per run. A launch
 * with a single target has no group id and its line is its own.
 *
 * The line is in-process. That holds while one process runs a whole launch:
 * always for the local Inspector and the grouped v1 launch, and for hosted
 * Evaluate while hosted Inspector runs one instance (the same assumption the
 * v1 per-org run gate makes). Per-run platform gates (sandbox slots, render
 * checks, browser clients) stay inside the runner, under this line.
 */
import { logger } from "../../utils/logger.js";
import {
  createAdmissionLine,
  type AdmissionLane,
  type AdmissionLine,
} from "./admission-line.js";

type CaseJob = { line: AdmissionLine; runs: number; limit: number };

const jobs = new Map<string, CaseJob>();

/**
 * The key every run of one launch shares; quick runs (no run id) have none.
 * Scoped by project and suite, so a group id a caller chose can only ever
 * join runs of the same suite.
 */
export function caseJobKey(args: {
  projectId?: string | null;
  suiteId: string;
  runGroupId?: string | null;
  runId?: string | null;
}): string | undefined {
  const launch = args.runGroupId || args.runId;
  if (!launch) return undefined;
  return [args.projectId ?? "", args.suiteId, launch].join(":");
}

/**
 * Join the launch's line. `limit` is the run's frozen `maxConcurrentCases`;
 * absent means no limit. When runs of one launch froze different limits (an
 * edit landed while targets were starting), the line keeps the lowest.
 * Call `leave()` on the returned lane when the run finishes.
 */
export function joinCaseJob(args: {
  jobKey?: string;
  limit?: number;
}): AdmissionLane {
  const limit = args.limit ?? Number.POSITIVE_INFINITY;
  if (!args.jobKey) return createAdmissionLine(limit).join();
  const key = args.jobKey;
  let job = jobs.get(key);
  if (!job) {
    job = { line: createAdmissionLine(limit), runs: 0, limit };
    jobs.set(key, job);
  } else if (limit < job.limit) {
    job.line.lowerLimit(limit);
    job.limit = limit;
  }
  job.runs++;
  if (Number.isFinite(job.limit)) {
    logger.info("[evals] run joined a case limit", {
      jobKey: key,
      maxConcurrentCases: job.limit,
      runs: job.runs,
    });
  }
  const lane = job.line.join();
  const current = job;
  let left = false;
  return {
    ...lane,
    leave: () => {
      if (left) return;
      left = true;
      lane.leave();
      current.runs--;
      if (current.runs === 0 && jobs.get(key) === current) jobs.delete(key);
    },
  };
}

/**
 * A run's time limit that only counts while the run is not waiting for the
 * line: it pauses whenever every remaining case of the run is queued behind
 * other runs, and resumes when one is admitted. A lane that never waits (no
 * limit) runs the clock exactly like a plain timer. Returns a stop function.
 */
export function startRunDeadline(
  lane: AdmissionLane,
  ms: number,
  onExpire: () => void,
): () => void {
  let remaining = ms;
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const resume = () => {
    if (done || timer !== undefined) return;
    startedAt = Date.now();
    timer = setTimeout(() => {
      timer = undefined;
      done = true;
      onExpire();
    }, remaining);
  };
  const pause = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    remaining = Math.max(0, remaining - (Date.now() - startedAt));
  };
  if (!lane.isWaiting()) resume();
  const unsubscribe = lane.onWaitingChange((waiting) =>
    waiting ? pause() : resume(),
  );
  return () => {
    done = true;
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}
