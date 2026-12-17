import { makeFunctionReference } from "convex/server";
import { signBenchmark, type BenchmarkLaunch } from "./benchmark-launch.js";
import { hostedJourneyDriver, runBoundedJourney } from "./bounded-journey.js";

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
  benchmark: BenchmarkLaunch;
  runId: string;
  iterationId: string;
  prompts: string[];
};

export async function driveBenchmark(
  ctx: Parameters<typeof hostedJourneyDriver>[0],
  { benchmark, runId, iterationId, prompts }: BenchmarkIteration,
) {
  const read = (phase: "fixed" | "simulation", turn: number) =>
    benchmark.admissionClient.query(dispatch, {
      proof: signBenchmark(benchmark),
      runId,
      iterationId,
      phase,
      turn,
    });
  const plan = await read("fixed", 0);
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
