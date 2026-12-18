import { createAdmissionLine } from "./admission-line";
import { bootsIterationBox, type IterationHost } from "./iteration-pool";

// An authored limit already applies across the launch via joinCaseJob.
// The fallback belongs to each sandbox run, not to the whole launch.
const DEFAULT_SANDBOX_CASES = 4;

export function sandboxCaseLimiter(
  args: IterationHost & {
    maxConcurrentCases?: number;
    harnessRuntimeVenue: "local" | "hosted";
  },
) {
  if (!args.runId || args.maxConcurrentCases !== undefined) return;
  if (args.harnessRuntimeVenue !== "local" && bootsIterationBox(args)) {
    return createConcurrencyLimiter(DEFAULT_SANDBOX_CASES);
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
