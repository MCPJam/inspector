/**
 * A run kept in this process's memory: the recorder and backend a run on the
 * member's own machine (`mcpjam test`) hands the app's eval runner in place
 * of Convex.
 *
 * The runner grades the run exactly as it grades a run in the app. Only where
 * the rows go differs: here they stay in memory, and the caller reads them
 * back with {@link LocalRun.iterations} once the run ends. Nothing is
 * uploaded.
 *
 * Iteration rows are pre-created per case and iteration number, as the
 * backend's `precreateIterationsForRun` does, so the runner's paths that look
 * up "this case's pending rows" (a refused case, a run whose setup failed, a
 * timeout before the row was claimed) find them here too.
 */

import type { SuiteRunRecorder } from "../recorder.js";
import { headlessLocalHarness } from "../../../utils/harness/local/headless.js";
import type { EvalRunBackend, EvalRunIterationRow } from "../run-backend.js";

/** What the runner finished an iteration with, as its recorder received it. */
export type LocalIterationFinish = Parameters<
  SuiteRunRecorder["finishIteration"]
>[0];

export type LocalIterationRow = {
  _id: string;
  testCaseId: string;
  iterationNumber: number;
  /** The row's lifecycle, as the runner last wrote it. */
  status: string;
  startedAt?: number;
  /** When the runner last wrote the row's outcome. */
  endedAt?: number;
  /** Set when the runner finished the iteration through the recorder. */
  finish?: LocalIterationFinish;
  /**
   * Set when the runner overwrote the row directly: a timeout, a stop, a
   * credit skip or a run-level setup failure.
   */
  update?: Record<string, unknown>;
};

export type LocalRunCase = {
  testCaseId: string;
  iterations: number;
  /** Matches what the backend stores on a pre-created row. */
  snapshot: { title: string; query: string; model: string; provider: string };
};

export type LocalRun = {
  recorder: SuiteRunRecorder;
  runBackend: EvalRunBackend;
  /** Every row, in case order then iteration order. */
  iterations(): LocalIterationRow[];
  /** How the runner finalized the run, once it has. */
  finalStatus(): Parameters<SuiteRunRecorder["finalize"]>[0] | undefined;
  /** Why `beforeIteration` refused an iteration, once it has. */
  refusal(): string | undefined;
};

export type CreateLocalRunOptions = {
  runId: string;
  suiteId: string;
  cases: readonly LocalRunCase[];
  /** Cancels the run: the runner reads it as the run's `cancelled` status. */
  signal?: AbortSignal;
  /**
   * Runs as each iteration starts, before any model call. A throw refuses
   * that iteration (the CLI's metering refusal, for example): its row is
   * `skipped`, with the refusal as its error, as the app skips an iteration
   * it has no credits for.
   */
  beforeIteration?: (row: { testCaseId: string; iterationNumber: number }) => Promise<void>;
};

const OPEN = new Set(["pending", "running"]);

export function createLocalRun(options: CreateLocalRunOptions): LocalRun {
  const rows: LocalIterationRow[] = options.cases.flatMap((testCase) =>
    Array.from({ length: Math.max(1, testCase.iterations) }, (_, index) => ({
      _id: `${options.runId}:${testCase.testCaseId}:${index + 1}`,
      testCaseId: testCase.testCaseId,
      iterationNumber: index + 1,
      status: "pending",
    })),
  );
  const snapshots = new Map(
    options.cases.map((testCase) => [testCase.testCaseId, testCase.snapshot]),
  );
  const byId = new Map(rows.map((row) => [row._id, row]));
  let finalized: Parameters<SuiteRunRecorder["finalize"]>[0] | undefined;
  let refusal: string | undefined;

  const rowFor = (testCaseId: string | undefined, iterationNumber: number) => {
    const row = rows.find(
      (candidate) =>
        candidate.testCaseId === testCaseId &&
        candidate.iterationNumber === iterationNumber,
    );
    if (!row) {
      throw new Error(
        `This run has no iteration ${iterationNumber} of case "${testCaseId ?? "(none)"}".`,
      );
    }
    return row;
  };

  const recorder: SuiteRunRecorder = {
    runId: options.runId,
    suiteId: options.suiteId,
    // A real client's turns are keyed by the iteration's attempt and client,
    // which a hosted run's backend names; a headless run names its own.
    executionAttemptIdFor: (iterationId) =>
      headlessLocalHarness() && byId.has(iterationId) ? `${iterationId}:attempt-1` : undefined,
    hostConfigIdFor: (iterationId) =>
      headlessLocalHarness() && byId.has(iterationId) ? "local-client" : undefined,
    async startIteration(args) {
      const row = rowFor(args.testCaseId, args.iterationNumber);
      row.startedAt = args.startedAt;
      try {
        await options.beforeIteration?.({
          testCaseId: row.testCaseId,
          iterationNumber: row.iterationNumber,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        refusal ??= message;
        row.status = "skipped";
        row.update = { status: "skipped", error: message };
        row.endedAt = Date.now();
        // Headless case failures trigger a run-wide setup failure sweep.
        // Settle only this case's unstarted tail before that sweep runs.
        if (headlessLocalHarness()) {
          for (const later of rows) {
            if (
              later.testCaseId === row.testCaseId &&
              later.iterationNumber > row.iterationNumber &&
              later.status === "pending" &&
              later.startedAt === undefined
            ) {
              later.status = "skipped";
              later.update = { status: "skipped", error: message };
              later.endedAt = row.endedAt;
            }
          }
        }
        throw error;
      }
      row.status = "running";
      return row._id;
    },
    async finishIteration(args) {
      const row = args.iterationId ? byId.get(args.iterationId) : undefined;
      if (!row) {
        throw new Error(
          `The runner finished an iteration this run never started (${args.iterationId ?? "no id"}).`,
        );
      }
      row.status = args.status;
      row.finish = args;
      row.endedAt = Date.now();
    },
    isRunDeleted: () => false,
    async finalize(args) {
      finalized = args;
    },
  };

  const runBackend: EvalRunBackend = {
    async readRun() {
      return { status: options.signal?.aborted ? "cancelled" : "running" };
    },
    async readRunIterations() {
      return rows.map(
        (row): EvalRunIterationRow => ({
          _id: row._id,
          testCaseId: row.testCaseId,
          iterationNumber: row.iterationNumber,
          status: row.status,
          testCaseSnapshot: snapshots.get(row.testCaseId),
        }),
      );
    },
    async heartbeat() {},
    async updateIteration(args) {
      const row =
        typeof args.iterationId === "string"
          ? byId.get(args.iterationId)
          : undefined;
      if (!row) return;
      if (typeof args.status === "string") row.status = args.status;
      row.update = args;
      row.endedAt = Date.now();
    },
    async markSetupPendingIterationsFailed({ error }) {
      for (const row of rows) {
        if (!OPEN.has(row.status)) continue;
        row.status = "setup_failed";
        row.update = { status: "setup_failed", error };
        row.endedAt = Date.now();
      }
    },
    startQuickRunIteration() {
      return Promise.reject(
        new Error(
          "A local run records its iterations through its recorder; it has no quick-run rows.",
        ),
      );
    },
  };

  return {
    recorder,
    runBackend,
    iterations: () => [...rows],
    finalStatus: () => finalized,
    refusal: () => refusal,
  };
}
