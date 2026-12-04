/**
 * How many iterations of one case a local Inspector runs at once.
 *
 * A case's iterations used to run strictly one after another. On a local
 * Inspector they may overlap, up to `MCPJAM_EVAL_ITERATION_CONCURRENCY`
 * (default 1, the old behaviour). The limit is per case; the run's own case
 * gates (Max concurrent cases, render checks, box slots) still sit in front.
 *
 * Iterations stay one at a time wherever overlapping would share something
 * that only one iteration may hold: a booted box (the run's box slots assume
 * one per case), a local harness (one workspace per case), a web client (one
 * signed-in browser), or a streamed single case (its events would interleave).
 */
import { isWebClientRuntimeId } from "@/shared/web-clients";
import { needsEphemeralEvalSandbox } from "./needs-ephemeral-sandbox.js";

const ENV_NAME = "MCPJAM_EVAL_ITERATION_CONCURRENCY";

/** The configured limit: a whole number of at least 1, else 1. */
export function configuredIterationConcurrency(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = Number(env[ENV_NAME]);
  return Number.isInteger(raw) && raw >= 1 ? raw : 1;
}

export function iterationConcurrencyFor(args: {
  hosted: boolean;
  streaming: boolean;
  harness: string | undefined;
  harnessRuntimeVenue?: "local" | "hosted";
  suiteHostConfig: Record<string, unknown> | null | undefined;
  environment: unknown;
  runId: string | null;
  env?: NodeJS.ProcessEnv;
}): number {
  if (args.hosted || args.streaming || isWebClientRuntimeId(args.harness)) return 1;
  if (args.harnessRuntimeVenue === "local") return 1;
  const host = args.suiteHostConfig ?? {};
  const bootsBox = needsEphemeralEvalSandbox({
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
  return bootsBox ? 1 : configuredIterationConcurrency(args.env);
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
