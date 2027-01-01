/**
 * What the eval runner reads from and writes to its backend, apart from the
 * iteration rows a `SuiteRunRecorder` writes.
 *
 * The app's runs use {@link convexRunBackend}: the same Convex functions the
 * runner called directly before this port existed, with the same arguments.
 * A run on the member's machine with no backend run row (`mcpjam test`) passes
 * its own implementation, so the runner that grades it is the app's runner,
 * not a copy of it.
 */

import type { ConvexHttpClient } from "convex/browser";

/** The run row the runner reads: its status (cancel, timeout) and organization. */
export type EvalRunRow = Record<string, unknown> & {
  status?: unknown;
  organizationId?: unknown;
};

/** One iteration row, as the runner matches pre-created rows. */
export type EvalRunIterationRow = Record<string, unknown>;

export type EvalRunBackend = {
  /**
   * The run row. Rejects when the read fails, as the Convex query does; a
   * deleted run's read error is how the runner learns the run is gone.
   */
  readRun(args: { runId: string; suiteId?: string }): Promise<EvalRunRow | null>;
  /** Every iteration row of the run, for finding a case's pre-created rows. */
  readRunIterations(args: { runId: string }): Promise<EvalRunIterationRow[]>;
  /** Liveness, so the run isn't reaped as stalled while it works. */
  heartbeat(args: { runId: string }): Promise<void>;
  /** Overwrites one iteration row: a timeout, a stop or a credit skip. */
  updateIteration(args: Record<string, unknown>): Promise<void>;
  /** Fails every row still pending after a run-level setup failure. */
  markSetupPendingIterationsFailed(args: {
    runId: string;
    error: string;
  }): Promise<void>;
  /**
   * Records a quick run's iteration, which no backend pre-created. A quick run
   * has no recorder, and finishes its row through Convex
   * (`finalizeEvalIteration`), so only the Convex backend can serve one. A
   * backend without Convex rows refuses this, as the local run does.
   */
  startQuickRunIteration(
    args: Record<string, unknown>,
  ): Promise<{ iterationId?: unknown } | null | undefined>;
};

/** The app's backend: the Convex functions the runner has always called. */
export function convexRunBackend(convexClient: ConvexHttpClient): EvalRunBackend {
  return {
    readRun: (args) =>
      convexClient.query("testSuites:getTestSuiteRun" as any, args),
    readRunIterations: async ({ runId }) => {
      const details = (await convexClient.query(
        "testSuites:getTestSuiteRunDetails" as any,
        { runId },
      )) as { iterations?: EvalRunIterationRow[] } | null;
      return details?.iterations ?? [];
    },
    heartbeat: async ({ runId }) => {
      await convexClient.mutation("testSuites:heartbeatTestSuiteRun" as any, {
        runId,
      });
    },
    updateIteration: async (args) => {
      await convexClient.action("testSuites:updateTestIteration" as any, args);
    },
    markSetupPendingIterationsFailed: async (args) => {
      await convexClient.mutation(
        "testSuites:markSetupPendingIterationsFailed" as any,
        args,
      );
    },
    // ACTION, not the mutation: the starter pool retries server-side.
    startQuickRunIteration: (args) =>
      convexClient.action("testSuites:startQuickRunIteration" as any, args),
  };
}
