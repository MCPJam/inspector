/**
 * How many iterations of one case a local Inspector runs at once.
 *
 * A case's iterations used to run strictly one after another. On a local
 * Inspector they may overlap, up to `MCPJAM_EVAL_ITERATION_CONCURRENCY`
 * (default 1, the old behaviour, and never more than 8). The limit is per
 * case; Max concurrent cases and render checks still sit in front.
 *
 * Iterations stay one at a time wherever overlapping would share something
 * that only one iteration may hold: a booted box, a local harness
 * (one workspace per case), a web client (one signed-in browser),
 * or a streamed single case (its events would interleave).
 */
import { isWebClientRuntimeId } from "@/shared/web-clients";
import { needsEphemeralEvalSandbox } from "./needs-ephemeral-sandbox.js";
import {
  hasIterationPhases,
  type FrozenCodeGrading,
} from "./sandbox-phases/frozen-config.js";

const ENV_NAME = "MCPJAM_EVAL_ITERATION_CONCURRENCY";
/**
 * Each iteration that draws an MCP App launches its own headless Chromium,
 * and a case's iterations share its MCP connections, so a large value would
 * exhaust the machine and pile requests onto each server. Whether a case
 * draws Apps isn't known here (its tools decide), so every case is held to
 * this.
 */
export const MAX_ITERATION_CONCURRENCY = 8;

/** The configured limit: a whole number from 1 to 8, else 1. */
export function configuredIterationConcurrency(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = Number(env[ENV_NAME]);
  return Number.isInteger(raw) && raw >= 1
    ? Math.min(raw, MAX_ITERATION_CONCURRENCY)
    : 1;
}

export type IterationHost = {
  harness: string | undefined;
  harnessRuntimeVenue?: "local" | "hosted";
  suiteHostConfig: Record<string, unknown> | null | undefined;
  environment: unknown;
  runId: string | null;
  codeGrading?: FrozenCodeGrading;
};

export function bootsIterationBox(args: IterationHost): boolean {
  // Even a local harness can use a hosted advisory grader.
  if (args.runId && args.codeGrading && hasIterationPhases(args.codeGrading)) {
    return true;
  }
  if (args.harnessRuntimeVenue === "local") return false;
  const host = args.suiteHostConfig ?? {};
  return needsEphemeralEvalSandbox({
    pinnedEnvironmentId: (
      args.environment as { computerEnvironmentId?: string } | undefined
    )?.computerEnvironmentId,
    harness: args.harness,
    builtInToolIds: Array.isArray(host.builtInToolIds)
      ? host.builtInToolIds.filter((id): id is string => typeof id === "string")
      : undefined,
    browserToolPolicy: host.browserToolPolicy,
    runId: args.runId,
  }).needed;
}

export function iterationConcurrencyFor(
  args: IterationHost & {
    hosted: boolean;
    streaming: boolean;
    env?: NodeJS.ProcessEnv;
  },
): number {
  if (args.hosted || args.streaming || isWebClientRuntimeId(args.harness)) return 1;
  if (args.harnessRuntimeVenue === "local") return 1;
  return bootsIterationBox(args) ? 1 : configuredIterationConcurrency(args.env);
}

/**
 * Runs `count` iterations, at most `limit` at once, and resolves with their
 * results in iteration order. `undefined` results (an iteration that did not
 * start) are dropped, as the old loop's `break` dropped them.
 *
 * An iteration that rejects stops new ones from starting; the ones already
 * running settle first, then the first rejection is thrown. The runner's
 * iterations only reject when the run is stopped, and the run's abort signal
 * stops the running ones too.
 */
export async function runIterationPool<T>(
  count: number,
  limit: number,
  runIteration: (runIndex: number) => Promise<T | undefined>,
): Promise<T[]> {
  const results: Array<T | undefined> = new Array(count);
  let next = 0;
  let failure: { error: unknown } | undefined;
  const worker = async () => {
    while (!failure && next < count) {
      const runIndex = next++;
      try {
        results[runIndex] = await runIteration(runIndex);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  const workers = Math.max(1, Math.min(Math.floor(limit) || 1, count));
  await Promise.all(Array.from({ length: workers }, worker));
  if (failure) throw failure.error;
  return results.filter((result): result is T => result !== undefined);
}
