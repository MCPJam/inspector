import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import {
  provisionEvalSandbox,
  releaseEvalSandbox,
  type ControlPlaneResult,
  type EvalSandbox,
} from "../../utils/computers/control-plane-client.js";
import { logger } from "../../utils/logger.js";
import { EVAL_SANDBOX_CAPACITY_POLICY } from "../../utils/run-supervisor/capacity-retry.js";
import {
  runWithDeadline,
  withDeadline,
  type DeadlineHandle,
} from "../../utils/run-supervisor/deadline.js";
import {
  createAdmissionLine,
  type AdmissionLane,
  type AdmissionLine,
} from "./admission-line.js";

const PARALLEL_RETRIES = 2;
type RetryRun = { lane: AdmissionLane; pending: number };
type RetryLine = { line: AdmissionLine; runs: Map<AdmissionLane, RetryRun> };
// Older runs without an organization share one bounded fallback line.
const retries = new Map<string | undefined, RetryLine>();
export const CASE_WAIT_MS = 30 * 60_000;
export const CAPACITY_TIMEOUT =
  "No sandbox became available within 30 minutes. Retry the run.";
const update = makeFunctionReference<"action">(
  "testSuites:updateTestIteration",
);
type Request = Parameters<typeof provisionEvalSandbox>[0];
type Result = ControlPlaneResult<EvalSandbox>;
type CaseAdmission = {
  lane: AdmissionLane;
  organizationId: string | undefined;
  /** Starts on the first grant and is shared by all subsequent boxes. */
  remainingMs?: number;
};

export function caseAdmission(
  lane: AdmissionLane,
  organizationId: string | undefined,
): CaseAdmission {
  return { lane, organizationId };
}

// All cases of a run share its case lane. Give that run one turn in the
// rotation regardless of how many cases are waiting for a box.
async function retrySandbox<T>(
  { lane, organizationId }: CaseAdmission,
  send: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  let org = retries.get(organizationId);
  if (!org) {
    org = { line: createAdmissionLine(PARALLEL_RETRIES), runs: new Map() };
    retries.set(organizationId, org);
  }
  let run = org.runs.get(lane);
  if (!run) {
    run = { lane: org.line.join(), pending: 0 };
    org.runs.set(lane, run);
  }
  run.pending++;
  try {
    return await run.lane.admit(send, signal);
  } finally {
    // Count sent requests until they drain, even if the caller cancelled.
    if (--run.pending === 0) {
      run.lane.leave();
      org.runs.delete(lane);
      if (!org.runs.size) retries.delete(organizationId);
    }
  }
}

export type SandboxWait = {
  admission: CaseAdmission;
  checkRun?: () => Promise<void>;
  clock: DeadlineHandle;
  client: ConvexHttpClient;
  attemptIdFor?: (id: string) => string | undefined;
  bearer: () => string;
};

// Harness provisioning requires a running row. Keep its lifecycle intact and
// report the wait separately, only on the transition into/out of contention.
async function markWaiting(
  wait: SandboxWait,
  iterationId: string,
  waitingForSandbox: boolean,
) {
  const attemptId = wait.attemptIdFor?.(iterationId);
  try {
    await wait.client.action(update, {
      iterationId,
      ...(attemptId ? { attemptId } : {}),
      status: "running",
      result: "pending",
      metadata: { waitingForSandbox },
    });
  } catch (error) {
    logger.warn("[evals] Could not display sandbox wait", {
      iterationId,
      error,
    });
  }
}

async function releaseLate(box: EvalSandbox) {
  const rows = box.browser ? [box, box.browser] : [box];
  await Promise.all(
    rows.map(async ({ sandboxRowId }) => {
      try {
        await releaseEvalSandbox({ sandboxRowId });
      } catch (error) {
        logger.warn("[evals] Late sandbox release failed", {
          sandboxRowId,
          error,
        });
      }
    }),
  );
}

function exhausted(): Result {
  return {
    ok: false,
    status: 503,
    code: "at_capacity",
    error: CAPACITY_TIMEOUT,
  };
}

export async function admitSandbox(
  wait: SandboxWait | undefined,
  request: Request,
  phases?: { deadlineAt: number },
  onCapacityWait?: (ms: number) => void,
): Promise<Result> {
  if (!wait) return provisionEvalSandbox(request);
  const { admission, clock } = wait;
  clock.signal.throwIfAborted();
  // First-box waits use the run signal alone. Never suspend their case
  // lane: if every case is waiting, that would also pause the run timer.
  const firstBox = admission.remainingMs === undefined;
  const budgetMs = admission.remainingMs ?? Infinity;
  if (budgetMs <= 0) return exhausted();
  const started = Date.now();
  const deadline = withDeadline(clock.signal, budgetMs, "sandboxCapacity");
  const resumeIteration = clock.pause();
  let waiting = false;
  let resumeCase: (() => void) | undefined;
  // The status write is not abortable. Bound the whole operation and retain
  // ownership of a grant that arrives after the runner stopped waiting.
  async function provision(wait: SandboxWait): Promise<Result> {
    let queuedAt: number | undefined;
    const result = await provisionEvalSandbox({
      ...request,
      signal: deadline.signal,
      timeoutMs: budgetMs,
      admission: {
        bearer: wait.bearer,
        async attempt(work, signal, retry) {
          const send = () => {
            signal.throwIfAborted();
            if (queuedAt !== undefined) {
              onCapacityWait?.(Date.now() - queuedAt);
              queuedAt = undefined;
            }
            // Once sent, drain the bounded response even on cancellation:
            // aborting fetch would discard the row ID needed for release.
            return runWithDeadline(
              undefined,
              EVAL_SANDBOX_CAPACITY_POLICY.attemptTimeoutMs,
              "sandboxCapacity",
              ({ signal }) => work(signal),
            );
          };
          const response = await (retry
            ? retrySandbox(admission, send, signal)
            : send());
          if (
            !response.ok &&
            response.status === 503 &&
            response.code === "at_capacity" &&
            !signal.aborted
          ) {
            queuedAt = Date.now();
            if (!waiting) {
              waiting = true;
              if (!firstBox) resumeCase = admission.lane.suspend();
              if (request.iterationId)
                await markWaiting(wait, request.iterationId, true);
            }
          }
          return response;
        },
      },
    });
    if (deadline.signal.aborted || deadline.remainingMs() === 0) {
      if (result.ok) await releaseLate(result.value);
      return exhausted();
    }
    if (!result.ok && result.status === 503 && result.code === "at_capacity") {
      if (!firstBox) admission.remainingMs = 0;
      return exhausted();
    }
    return result;
  }
  async function acquire(wait: SandboxWait): Promise<Result> {
    try {
      const stopped = new Promise<Result>((resolve) => {
        deadline.signal.addEventListener("abort", () => resolve(exhausted()), {
          once: true,
        });
      });
      return await Promise.race([provision(wait), stopped]);
    } catch (error) {
      clock.signal.throwIfAborted();
      if (deadline.remainingMs() === 0) return exhausted();
      throw error;
    } finally {
      deadline.dispose();
      if (!firstBox && admission.remainingMs !== 0) {
        admission.remainingMs = deadline.remainingMs();
      }
    }
  }
  let result: Result | undefined;
  try {
    try {
      result = await acquire(wait);
      clock.signal.throwIfAborted();
      // Clear Queued before terminal writes without charging iteration time.
      if (result.ok && firstBox) admission.remainingMs = CASE_WAIT_MS;
      if (result.ok && waiting && request.iterationId) {
        let onAbort: (() => void) | undefined;
        const stopped = new Promise<void>((resolve) => {
          onAbort = resolve;
          clock.signal.addEventListener("abort", onAbort, { once: true });
        });
        try {
          await Promise.race([
            markWaiting(wait, request.iterationId, false),
            stopped,
          ]);
        } finally {
          if (onAbort) clock.signal.removeEventListener("abort", onAbort);
        }
      }
    } finally {
      if (phases) phases.deadlineAt += Date.now() - started;
      resumeCase?.();
      resumeIteration();
    }
    clock.signal.throwIfAborted();
    // A grant can beat the next cancellation poll.
    if (result.ok) await wait.checkRun?.();
    clock.signal.throwIfAborted();
  } catch (error) {
    if (result?.ok) await releaseLate(result.value);
    throw error;
  }
  return result;
}
