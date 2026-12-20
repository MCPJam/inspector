import { isDeepStrictEqual } from "node:util";
import { hostedJourneyDriver, runBoundedJourney } from "./bounded-journey.js";
import type { SuiteRunRecorder } from "./recorder.js";

type Round = NonNullable<SuiteRunRecorder["experiment"]>;
type Recorder = Pick<SuiteRunRecorder, "runId"> & {
  experiment?: Pick<
    Round,
    "number" | "kind" | "requestKey" | "mockServerId"
  > & {
    pair?: { planHash: string; controlRunId?: string };
  };
};

export type ExperimentCellReceipt = Pick<
  Parameters<typeof runBoundedJourney>[0],
  "launch" | "prompts" | "snapshot" | "caps"
> & {
  number: number;
  kind: Round["kind"];
  serverId: string;
  modelId: string;
};

type Options = {
  ownsExecution: boolean;
  recorder: Recorder;
  iterationId: string;
  ctx: Parameters<typeof hostedJourneyDriver>[0];
  signal: AbortSignal;
  // Fetch the held cell under the current member and registered target.
  preflight: (
    identity: { runId: string; iterationId: string },
    signal: AbortSignal,
  ) => Promise<ExperimentCellReceipt>;
};

function mismatch(): never {
  throw new Error("Review the Experiment round and target before retrying.");
}

export async function runBoundedExperimentCell({
  ownsExecution,
  recorder,
  iterationId,
  ctx,
  signal,
  preflight,
}: Options) {
  if (ownsExecution !== true) return { reason: "replay" } as const;
  signal.throwIfAborted();
  const { runId, experiment } = recorder;
  const pair = experiment?.pair;
  if (
    !experiment ||
    !pair ||
    !runId.trim() ||
    !iterationId.trim() ||
    (ctx.evalRunId !== undefined && ctx.evalRunId !== runId) ||
    (ctx.evalIterationId !== undefined &&
      ctx.evalIterationId !== iterationId) ||
    (experiment.kind === "change"
      ? !pair.controlRunId?.trim() || pair.controlRunId === runId
      : pair.controlRunId !== undefined)
  )
    mismatch();

  async function readCell() {
    signal.throwIfAborted();
    const cell = await preflight({ runId, iterationId }, signal);
    signal.throwIfAborted();
    return cell;
  }
  const cell = structuredClone(await readCell());
  const { launch, prompts, snapshot, caps } = cell;
  // recorder.experiment.serverId is the original server, not the active arm.
  if (
    launch.runId !== runId ||
    launch.iterationId !== iterationId ||
    launch.requestKey !== experiment.requestKey ||
    launch.planHash !== pair.planHash ||
    cell.number !== experiment.number ||
    cell.kind !== experiment.kind ||
    !cell.serverId.trim() ||
    cell.serverId !== experiment.mockServerId ||
    cell.modelId !== ctx.modelId ||
    !cell.modelId.trim()
  )
    mismatch();

  const recheck = async () => {
    if (!isDeepStrictEqual(cell, await readCell())) mismatch();
  };
  const driver = hostedJourneyDriver(
    { ...ctx, evalRunId: runId, evalIterationId: iterationId },
    snapshot,
    recheck,
  );
  const result = await runBoundedJourney({
    launch,
    prompts,
    snapshot,
    caps,
    signal,
    ...driver,
    // Recheck at the stream boundary, including tool-loop steps. Only the
    // backend claims a slot; the recorder owns iteration finalization.
    authorizeTurn: async () => "claimed",
  });
  await recheck();
  return result;
}
