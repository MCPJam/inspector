/**
 * The runner's three calls into an iteration's phases (EFTW-90): build the
 * context, run setup before the first turn, and grade and clean up after the
 * agent's box is gone. Kept out of `evals-runner.ts`, which may grow only 50
 * lines a change, so the runner holds no phase logic of its own.
 */
import type { EvaluatorContextV1 } from "@mcpjam/sdk/contract";
import { attachRunningSandbox } from "../../../utils/computers/attach-sandbox.js";
import type { CodeGradingResult } from "./code-score-family.js";
import { hasIterationPhases, type FrozenCodeGrading } from "./frozen-config.js";
import {
  collectGradingFiles,
  type CollectedGradingFiles,
} from "./grading-files.js";
import {
  GRADING_ARCHIVE_UPLOAD_TIMEOUT_MS,
  uploadGradingArchive,
} from "./grading-archive-upload.js";
import {
  describeSetupFailure,
  gradeIteration,
  PHASE_LIMITS_MS,
  runIterationCleanup,
  runIterationSetup,
  type IterationGrading,
  type IterationPhaseContext,
  type IterationScriptResult,
} from "./iteration-phases.js";

/**
 * The phase context for one hosted iteration, or `undefined` when its run
 * froze no iteration phases or the iteration has no run (a quick run).
 */
export function iterationPhaseContext(args: {
  config: FrozenCodeGrading | undefined;
  runId: string | null | undefined;
  iterationId: string | undefined;
  caseId?: string;
  bearer: () => string;
  deadlineAt: number;
  sandboxWait?: IterationPhaseContext["sandboxWait"];
  signal?: AbortSignal;
}): IterationPhaseContext | undefined {
  if (!args.config || !args.runId || !args.iterationId) return undefined;
  if (!hasIterationPhases(args.config)) return undefined;
  return {
    config: args.config,
    runId: String(args.runId),
    iterationId: String(args.iterationId),
    ...(args.caseId ? { caseId: args.caseId } : {}),
    bearer: args.bearer,
    deadlineAt: args.deadlineAt,
    sandboxWait: args.sandboxWait,
    ...(args.signal ? { signal: args.signal } : {}),
  };
}

type ScriptsMetadata = {
  iterationScripts?: {
    setup?: IterationScriptResult;
    cleanup?: IterationScriptResult;
  };
};

/**
 * Run iteration setup and record its result in `metadata`; throw the
 * Setup failed message when it didn't pass, so the runner's setup catch
 * records the iteration as it records any other setup failure.
 */
export async function runIterationSetupOrThrow(
  ctx: IterationPhaseContext | undefined,
  agentSandboxId: string | undefined,
  metadata: Record<string, unknown>,
): Promise<void> {
  if (!ctx?.config.scripts.iterationSetup) return;
  const agentBox = agentSandboxId
    ? await attachRunningSandbox(agentSandboxId)
    : undefined;
  const setup = await runIterationSetup(ctx, agentBox);
  if (!setup) return;
  const scripts = (metadata as ScriptsMetadata).iterationScripts ?? {};
  metadata.iterationScripts = { ...scripts, setup };
  if (setup.status !== "passed") throw new Error(describeSetupFailure(setup));
}

/** Run iteration cleanup and record its result in `metadata`. Never throws. */
export async function runIterationCleanupInto(
  ctx: IterationPhaseContext | undefined,
  metadata: Record<string, unknown>,
): Promise<void> {
  if (!ctx || ctx.cleanedUp) return;
  ctx.cleanedUp = true;
  const cleanup = await runIterationCleanup(ctx);
  if (!cleanup) return;
  const scripts = (metadata as ScriptsMetadata).iterationScripts ?? {};
  metadata.iterationScripts = { ...scripts, cleanup };
}

/**
 * Bring the files the suite declared for grading off the agent's box, just
 * before it is released (E7). `undefined` when there is nothing to bring:
 * no declared files, no evaluators to read them, no box, or no time left.
 */
export async function collectDeclaredGradingFiles(
  ctx: IterationPhaseContext | undefined,
  agentSandboxId: string | undefined,
): Promise<CollectedGradingFiles | undefined> {
  const declared = ctx?.config.grading.files;
  if (!ctx || !declared?.length || !ctx.config.codeEvaluators.length) {
    return undefined;
  }
  const timeoutMs = Math.min(
    PHASE_LIMITS_MS.collect,
    ctx.deadlineAt - Date.now(),
  );
  if (!agentSandboxId || timeoutMs <= 0) return undefined;
  try {
    const agentBox = await attachRunningSandbox(agentSandboxId);
    return await collectGradingFiles(agentBox, declared, {
      timeoutMs,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
  } catch (error) {
    return {
      ok: false,
      problem: `The declared files couldn't be copied from the agent's box: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * The own-key runner's end of an iteration, in E3's order: bring the declared
 * files off the agent's box, release it (so an iteration never holds two of
 * the run's boxes), then grade or declare Not run, then clean up.
 */
export async function finishLocalIterationPhases(
  ctx: IterationPhaseContext | undefined,
  args: {
    notRun?: string;
    input?: () => EvaluatorContextV1;
    agentSandboxId?: string;
    releaseAgentBox: () => Promise<void>;
  },
  metadata: Record<string, unknown>,
): Promise<CodeGradingResult | undefined> {
  if (!ctx) return undefined;
  const files = args.notRun
    ? undefined
    : await collectDeclaredGradingFiles(ctx, args.agentSandboxId);
  await args.releaseAgentBox();
  return await finishIterationPhases(
    ctx,
    {
      ...(args.input ? { input: args.input } : {}),
      ...(args.notRun ? { notRun: args.notRun } : {}),
      ...(files ? { files } : {}),
    },
    metadata,
  );
}

/** Whether the iteration's setup script ran and didn't pass. */
export function iterationSetupFailed(
  metadata: Record<string, unknown>,
): boolean {
  const setup = (metadata as ScriptsMetadata).iterationScripts?.setup;
  return setup !== undefined && setup.status !== "passed";
}

/**
 * Store what a graded iteration's box was given, when grading ran in one.
 * Bounded by the iteration's clock too: the terminal write waits for it.
 */
function storeGradingArchive(
  ctx: IterationPhaseContext,
  grading: IterationGrading | undefined,
): Promise<string | undefined> {
  if (!grading?.boxInput) return Promise.resolve(undefined);
  return uploadGradingArchive({
    runId: ctx.runId,
    iterationId: ctx.iterationId,
    bearer: ctx.bearer,
    input: grading.boxInput,
    timeoutMs: Math.min(
      GRADING_ARCHIVE_UPLOAD_TIMEOUT_MS,
      ctx.deadlineAt - Date.now(),
    ),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  });
}

/**
 * After the agent's box is gone: grade when the agent finished, then clean
 * up while the grading archive uploads. The result declares every frozen
 * evaluator, graded or not, so each iteration of a case carries the same
 * score definitions.
 */
export async function finishIterationPhases(
  ctx: IterationPhaseContext | undefined,
  args: {
    /** Why grading doesn't run (the agent failed, the server never came up). */
    notRun?: string;
    /** The grader's input; without it grading doesn't run. */
    input?: () => EvaluatorContextV1;
    /** What {@link collectDeclaredGradingFiles} brought off the agent's box. */
    files?: CollectedGradingFiles;
  },
  metadata: Record<string, unknown>,
): Promise<CodeGradingResult | undefined> {
  if (!ctx) return undefined;
  const evaluators = ctx.config.codeEvaluators;
  let grading: IterationGrading;
  let stored: Promise<string | undefined>;
  try {
    if (evaluators.length === 0) return undefined;
    if (args.notRun || !args.input) {
      return { evaluators, outcomes: {}, notRun: args.notRun ?? "Not run." };
    }
    grading = await gradeIteration(ctx, args.input(), args.files);
    stored = storeGradingArchive(ctx, grading);
  } finally {
    await runIterationCleanupInto(ctx, metadata);
  }
  const gradingFilesStorageId = await stored;
  // The box's input is dropped here: the files can be megabytes, and nothing
  // past this point reads them.
  const { boxInput: _boxInput, ...result } = grading;
  return gradingFilesStorageId ? { ...result, gradingFilesStorageId } : result;
}
