import { makeFunctionReference } from "convex/server";
import { signBenchmark } from "./benchmark-launch.js";
import { hostedJourneyDriver, JourneyTurnFailure, runBoundedJourney } from "./bounded-journey.js";

import { runBoundedExperimentCell } from "./experiment-journey.js";
import type { SuiteRunRecorder } from "./recorder.js";

type Options = Parameters<typeof runBoundedJourney>[0];
type Dispatch = Pick<Options, "launch" | "snapshot" | "caps">;
const dispatch = makeFunctionReference<
  "query",
  {
    proof: ReturnType<typeof signBenchmark>;
    runId: string;
    iterationId: string;
    phase: "fixed" | "simulation";
    turn: number;
  },
  Dispatch
>("testSuites:benchmarkDispatch");

export type BenchmarkIteration = {
  benchmark?: SuiteRunRecorder["benchmarkJourney"];
  recorder: SuiteRunRecorder;
  runId: string;
  iterationId: string;
  prompts: string[];
};

export async function driveBenchmark(
  ctx: Parameters<typeof hostedJourneyDriver>[0],
  iteration: BenchmarkIteration,
) {
  try {
    return await executeBenchmark(ctx, iteration);
  } catch (error) {
    if (error instanceof JourneyTurnFailure) return error.outcome;
    throw error;
  }
}

async function executeBenchmark(
  ctx: Parameters<typeof hostedJourneyDriver>[0],
  { benchmark, recorder, runId, iterationId, prompts }: BenchmarkIteration,
) {
  if (!benchmark) {
    const arm = recorder.armExecution;
    if (!arm?.ownsExecution || !arm.preflight)
      throw new Error("Review the Experiment round before retrying.");
    const result = await runBoundedExperimentCell({
      ownsExecution: arm.ownsExecution,
      preflight: arm.preflight,
      recorder,
      iterationId,
      ctx,
      signal: ctx.abortSignal ?? new AbortController().signal,
    });
    if (result.reason === "replay") throw new Error("Resume the existing Experiment run.");
    return { kind: "completed" } as const;
  }
  const read = (phase: "fixed" | "simulation", turn: number) =>
    benchmark.dispatchClient.query(dispatch, {
      proof: signBenchmark(benchmark),
      runId,
      iterationId,
      phase,
      turn,
    });
  const plan = await read(prompts.length ? "fixed" : "simulation", 0);
  const result = await runBoundedJourney({
    ...plan,
    ...hostedJourneyDriver(ctx, plan.snapshot),
    signal: ctx.abortSignal ?? new AbortController().signal,
    prompts,
    authorizeTurn: async ({ phase, turn }) => {
      const { launch } = await read(phase, turn);
      return launch.runId === runId &&
        launch.iterationId === iterationId &&
        launch.planHash === benchmark.review.planHash &&
        launch.requestKey === benchmark.review.requestKey &&
        launch.inputHash === plan.launch.inputHash &&
        launch.cellIndex === plan.launch.cellIndex
        ? "claimed"
        : "denied";
    },
  });
  if (result.reason === "replay")
    throw new Error("Resume the existing Journey run.");
  return { kind: "completed" } as const;
}
