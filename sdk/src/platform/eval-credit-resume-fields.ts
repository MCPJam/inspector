import {
  parseCreditRecovery,
  type CreditRecovery,
} from "../contract/credit-recovery.js";
import {
  isCreditBlock,
  parseResumeSelection,
  readEvalRunIncompleteCases,
  replayLaunchResumeInstruction,
  resumeWithheldOf,
  stoppedRunResumeInstruction,
  type EvalResumeInstruction,
  type EvalResumeWithheld,
  type IncompleteEvalCases,
} from "../eval-credit-resume.js";
import type { PlatformApiClient } from "./client.js";
import { isPlatformApiError } from "./errors.js";
import type { PlatformEvalRun } from "./types.js";

/** The launch a credit refusal's resume replays. */
interface RefusedLaunch {
  projectId: string;
  suiteId: string;
  input: object;
}

/**
 * A failed fan-out target's error, with its credit recovery re-parsed (the
 * wire value is unvalidated) and, when a person must act on it, the call that
 * replays the whole launch under its group key, which launches only the
 * targets that did not start. `replayed` says the launch was that replay,
 * which any target the backend marks `idempotentReplay` or `deduped` shows
 * for the whole group: every credit block is then still blocked and gets no
 * call, a sibling's first refusal included.
 */
export function failedTargetCreditFields(
  error: { code: string; message: string; recovery?: unknown },
  launch: RefusedLaunch,
  replayed: boolean
): {
  error: { code: string; message: string; recovery?: CreditRecovery };
  resume?: EvalResumeInstruction;
  stillBlocked?: true;
} {
  const recovery = parseCreditRecovery(error.recovery);
  return {
    error: {
      code: error.code,
      message: error.message,
      ...(recovery ? { recovery } : {}),
    },
    ...(!isCreditBlock(recovery)
      ? {}
      : replayed
        ? { stillBlocked: true as const }
        : { resume: replayLaunchResumeInstruction(launch) }),
  };
}

/**
 * Run a single-target launch and, when credits refuse it with a step a person
 * must take, put the call that replays it on the thrown error's `details`, the
 * same `resume` a refused fan-out target carries. Every other error is
 * rethrown untouched.
 */
export async function withRefusalResume<T>(
  launch: RefusedLaunch,
  start: () => Promise<T>
): Promise<T> {
  try {
    return await start();
  } catch (error) {
    if (
      isPlatformApiError(error) &&
      error.details &&
      isCreditBlock(parseCreditRecovery(error.details.recovery))
    ) {
      error.details.resume = replayLaunchResumeInstruction(launch);
    }
    throw error;
  }
}

/**
 * True when a launch resumes a stopped run and names no target. The backend
 * then runs it on the source run's own target, which may be a composed or
 * since-detached environment no selector here could name, so target planning
 * is skipped and one run is launched with no target.
 */
export function resumesOnSourceTarget(input: {
  resumeFromRunId?: string;
  servers?: unknown;
  environment?: unknown;
  environments?: unknown;
  host?: unknown;
  hosts?: unknown;
  allAttached?: boolean;
  compose?: unknown;
}): boolean {
  return (
    input.resumeFromRunId !== undefined &&
    input.servers === undefined &&
    input.environment === undefined &&
    input.environments === undefined &&
    input.host === undefined &&
    input.hosts === undefined &&
    input.allAttached !== true &&
    input.compose === undefined
  );
}

/**
 * The launch a refusal's resume replays, with every target and case selector
 * replaced by the ids the launch resolved them to. Replaying a name would run
 * whatever carries that name by then, under the same key: a renamed
 * environment or case, a changed sole attachment, or a target attached after
 * the refusal, which `allAttached` would also launch and charge for. A launch
 * resolves to one axis, so the targets are all environments or all hosts. With
 * no target it ran its server override, which the replay names and which never
 * consulted the attachments, or the suite's saved selection, which the replay
 * runs only while the suite still has nothing attached: the backend runs a
 * sole attachment in place of the saved selection, so a replay after one is
 * attached would start on it. A resume
 * keeps naming no target, because the backend runs it on the source run's
 * own. A compose launch keeps its recipe: its targets are environments it
 * created, which the replay builds again.
 */
export function pinnedReplayInput<
  T extends {
    servers?: string[];
    environment?: string;
    environments?: string[];
    client?: string;
    clients?: string[];
    host?: string;
    hosts?: string[];
    allAttached?: boolean;
    cases?: string[];
    compose?: unknown;
    resumeFromRunId?: string;
  },
>(
  input: T,
  resolved: {
    targets: readonly { kind: "environment" | "host"; id: string }[];
    serverIds?: string[];
    caseIds?: string[];
  }
): Record<string, unknown> {
  const pinned: Record<string, unknown> = {
    ...input,
    ...(resolved.caseIds ? { cases: resolved.caseIds } : {}),
  };
  if (input.compose !== undefined) return pinned;
  for (const selector of [
    "servers",
    "environment",
    "environments",
    "client",
    "clients",
    "host",
    "hosts",
    "allAttached",
  ]) {
    delete pinned[selector];
  }
  const ids = resolved.targets.map((target) => target.id);
  if (ids.length === 0) {
    return {
      ...pinned,
      ...(resolved.serverIds ? { servers: resolved.serverIds } : {}),
      ...(input.resumeFromRunId === undefined && !resolved.serverIds
        ? { requireNoAttachments: true }
        : {}),
    };
  }
  return resolved.targets.some((target) => target.kind === "host")
    ? { ...pinned, hosts: ids }
    : { ...pinned, environments: ids };
}

/**
 * For a run credits stopped with a step a person must take: the call that
 * resumes it and the cases that call will run. When the server would refuse
 * that call, `resumeWithheld` says why in its place. Nothing for any other run.
 */
export async function creditStopResumeFields(
  client: Pick<PlatformApiClient, "listEvalRunIterations">,
  signal: AbortSignal | undefined,
  projectId: string,
  run: Pick<PlatformEvalRun, "id" | "suiteId" | "accounts"> &
    Parameters<typeof resumeWithheldOf>[0],
  recovery: CreditRecovery | undefined
): Promise<{
  resume?: EvalResumeInstruction;
  resumeWithheld?: EvalResumeWithheld;
  incompleteCases?: IncompleteEvalCases;
}> {
  if (!isCreditBlock(recovery)) return {};
  // The backend's own selection is empty once every unfinished case has been
  // deleted, and it refuses that resume with RESUME_NOTHING_TO_RESUME, so
  // there is no call to offer: the empty list says nothing is left to run.
  if (parseResumeSelection(run.resumeSelection)?.caseIds.length === 0) {
    return { incompleteCases: { cases: [], truncated: false } };
  }
  const incompleteCases = await readEvalRunIncompleteCases(
    client,
    signal,
    projectId,
    run
  );
  const resumeWithheld = resumeWithheldOf(run);
  return {
    ...(resumeWithheld
      ? { resumeWithheld }
      : { resume: stoppedRunResumeInstruction(projectId, run) }),
    ...(incompleteCases ? { incompleteCases } : {}),
  };
}
