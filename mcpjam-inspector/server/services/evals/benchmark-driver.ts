import { makeFunctionReference } from "convex/server";
import { isDeepStrictEqual } from "node:util";
import {
  writeSkillEvidence,
  type PreviewSkillTarget,
} from "./experiment-skill-evidence.js";
import { journeySkillBinding, signBenchmark } from "./benchmark-launch.js";
import { canonicalDigest } from "@mcpjam/sdk/contract";
import { benchmarkSkillConnection } from "./benchmark-skill-scope.js";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  hostedJourneyDriver,
  JourneyTurnFailure,
  runBoundedJourney,
} from "./bounded-journey.js";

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
  skills?: ReturnType<typeof journeySkillSession>;
  benchmark?: SuiteRunRecorder["benchmarkJourney"];
  recorder: SuiteRunRecorder;
  runId: string;
  iterationId: string;
  prompts: string[];
};

type Phase = "fixed" | "simulation";
type Prepared =
  import("../../utils/chat-v2-orchestration.js").PrepareChatV2Result;

async function readDispatch(
  benchmark: NonNullable<BenchmarkIteration["benchmark"]>,
  runId: string,
  iterationId: string,
  phase: Phase,
  turn: number,
) {
  const plan = await benchmark.dispatchClient.query(dispatch, {
    proof: signBenchmark(benchmark),
    runId,
    iterationId,
    phase,
    turn,
  });
  const { launch } = plan;
  if (
    launch.runId !== runId ||
    launch.iterationId !== iterationId ||
    launch.planHash !== benchmark.review.planHash ||
    launch.requestKey !== benchmark.review.requestKey ||
    (benchmark.review.request.skillScope &&
      launch.inputHash !==
        canonicalDigest({
          inputHash: benchmark.review.inputHash,
          cellIndex: benchmark.cellIndex,
        }))
  )
    throw new Error("Review the Journey before running again.");
  return plan;
}

export function journeySkillSession(
  recorder: SuiteRunRecorder,
  iterationId: string | undefined,
  prefixLength: number,
  manager: MCPClientManager,
  prepare: (target: PreviewSkillTarget) => Promise<Prepared>,
) {
  const {
    runId,
    benchmarkJourney: benchmark,
    journeySkillTarget: target,
  } = recorder;
  const approved = benchmark?.review.request.skillScope;
  const executionAttemptId =
    iterationId && recorder.executionAttemptIdFor?.(iterationId);
  if (
    !target ||
    !approved ||
    !benchmark ||
    !iterationId ||
    !executionAttemptId ||
    target.serverId !== approved.serverId
  )
    throw new Error("Start a new Journey with the reviewed skill server.");
  const binding = journeySkillBinding(benchmark);
  const scope = {
    runId,
    iterationId,
    executionAttemptId,
    serverId: approved.serverId,
    accountRef: approved.accountRef,
  };
  const slot = (index: number): [Phase, number] =>
    index < prefixLength
      ? ["fixed", index]
      : ["simulation", index - prefixLength];
  const access = (index: number) => ({
    target: binding,
    environmentId: approved.environmentId,
    async authorize() {
      await readDispatch(benchmark, runId, iterationId, ...slot(index));
      if (recorder.executionAttemptIdFor?.(iterationId) !== executionAttemptId)
        throw new Error("Review the Journey before running again.");
    },
  });
  return {
    check(index: number) {
      return benchmarkSkillConnection(manager, approved.serverId, access(index)).check();
    },
    async prepare(turnIndex: number) {
      const prepared = await prepare({
        ...target,
        turnIndex,
        benchmark: { approved, ...access(turnIndex) },
      });
      if (!prepared.previewSkillEvidence)
        throw new Error("Could not prepare the reviewed Journey skills.");
      return prepared;
    },
    async record(prepared: Prepared, index: number) {
      const evidence = prepared.previewSkillEvidence?.();
      if (!evidence || evidence.turnIndex !== index)
        throw new Error("Missing evidence for this Journey turn.");
      await writeSkillEvidence(scope, evidence);
    },
  };
}

export function reviewedJourneyProject(
  benchmark: NonNullable<BenchmarkIteration["benchmark"]>,
  ...targets: unknown[]
) {
  const { projectId } = benchmark.review.request;
  if (
    !projectId?.trim() ||
    targets.some((id) => id !== undefined && id !== projectId)
  )
    throw new Error("Review the Journey project before retrying.");
  return projectId;
}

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
  {
    benchmark,
    recorder,
    runId,
    iterationId,
    prompts,
    skills,
  }: BenchmarkIteration,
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
    if (result.reason === "replay")
      throw new Error("Resume the existing Experiment run.");
    return { kind: "completed" } as const;
  }
  if (!!benchmark.review.request.skillScope !== !!skills)
    throw new Error("Review the Journey skills before retrying.");
  const projectId = reviewedJourneyProject(
    benchmark,
    ctx.projectId,
    ctx.extraBodyFields?.projectId,
  );
  const read = (phase: Phase, turn: number) =>
    readDispatch(benchmark, runId, iterationId, phase, turn);
  const plan = await read(prompts.length ? "fixed" : "simulation", 0);
  const result = await runBoundedJourney({
    ...plan,
    ...hostedJourneyDriver(
      { ...ctx, reviewedProjectId: projectId },
      plan.snapshot,
      undefined,
      skills,
    ),
    signal: ctx.abortSignal ?? new AbortController().signal,
    prompts,
    authorizeTurn: async ({ phase, turn }) => {
      const { launch } = await read(phase, turn);
      return isDeepStrictEqual(launch, plan.launch) ? "claimed" : "denied";
    },
  });
  if (result.reason === "replay")
    throw new Error("Resume the existing Journey run.");
  return { kind: "completed" } as const;
}
