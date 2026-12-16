import { evalExecutionBudgetsSchema } from "@mcpjam/sdk/contract";
import { createAdmissionLine } from "./admission-line";
import { bootsIterationBox, type IterationHost } from "./iteration-pool";
import {
  hasIterationPhases,
  type FrozenCodeGrading,
} from "./sandbox-phases/frozen-config.js";

// Suite files can contain more cases than the authoring ceiling. Bound
// first attempts even when the author hasn't set Max concurrent cases.
export function sandboxCaseLimiter(
  args: IterationHost & {
    cases: number;
    harnessRuntimeVenue: "local" | "hosted";
    codeGrading?: FrozenCodeGrading;
  },
) {
  const ceiling =
    evalExecutionBudgetsSchema.shape.maxConcurrentCases.unwrap().maxValue;
  if (!args.runId || ceiling === null || args.cases <= ceiling) return;
  const phaseBox = args.codeGrading && hasIterationPhases(args.codeGrading);
  if (
    phaseBox ||
    (args.harnessRuntimeVenue !== "local" && bootsIterationBox(args))
  ) {
    return createConcurrencyLimiter(ceiling);
  }
}

/**
 * Max render-check (`widget_probe`) cases that may execute at once. Each one
 * launches a headless Chromium (~hundreds of MB), so a monitoring suite full
 * of render checks would otherwise spawn one browser PER case in parallel and
 * exhaust the worker's memory. LLM-only cases are network-bound and run
 * unbounded. Override with MCPJAM_MAX_CONCURRENT_RENDER_CHECKS.
 */
export const MAX_CONCURRENT_RENDER_CHECKS = (() => {
  const raw = Number(process.env.MCPJAM_MAX_CONCURRENT_RENDER_CHECKS);
  return Number.isInteger(raw) && raw >= 1 ? raw : 4;
})();

/**
 * Async concurrency limiter: returns a function that runs at most `max`
 * thunks concurrently and queues the rest, first in, first out. A slot is
 * released when its thunk SETTLES (resolve or reject), including when the work
 * throws. Queued work never starts after its optional `signal` aborts.
 */
export function createConcurrencyLimiter(max: number) {
  const lane = createAdmissionLine(max).join();
  return <T>(thunk: () => Promise<T>, signal?: AbortSignal): Promise<T> =>
    lane.admit(thunk, signal);
}

const workspaceSlots = createAdmissionLine(MAX_CONCURRENT_RENDER_CHECKS).join();

export async function acquireRunWorkspaceSlot(signal?: AbortSignal): Promise<() => void> {
  const release = await workspaceSlots.acquire(signal);
  try {
    signal?.throwIfAborted();
  } catch (error) {
    release();
    throw error;
  }
  return release;
}
