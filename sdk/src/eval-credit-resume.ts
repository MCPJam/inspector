import {
  parseCreditRecovery,
  type CreditRecovery,
} from "./contract/credit-recovery.js";
import type { PlatformApiClient } from "./platform/client.js";
import { accountsChosenForRun } from "./platform/eval-run-accounts.js";
import type {
  PlatformEvalIteration,
  PlatformEvalRun,
} from "./platform/types.js";

/**
 * What an agent needs after MCPJam credits block an eval: the exact call that
 * resumes it once a person has taken the one step, and which cases that call
 * will run. Shared by the MCP tools and the CLI so both name the same target,
 * key and case list.
 *
 * A `wait` recovery is not a block: steering an agent toward waiting is what
 * the one-action rule removes. Every other action needs a person, so it is a
 * block and gets a resume instruction.
 */

/** True when the recovery names a step a PERSON must take (anything but `wait`). */
export function isCreditBlock(
  recovery: CreditRecovery | undefined
): recovery is CreditRecovery {
  return recovery !== undefined && recovery.action !== "wait";
}

/** The MCP tool call that resumes a credit-blocked eval once a person acts. */
export interface EvalResumeInstruction {
  tool: "run_eval_suite";
  arguments: Record<string, unknown>;
}

/**
 * Resume a run credits stopped partway: the same suite with
 * `resumeFromRunId`, which reruns only the source run's unfinished cases on
 * the source run's own target. Cases and targets are left out because the
 * backend refuses cases beside a resume and inherits the target itself. The
 * accounts chosen for that run are not inherited, so they are named again;
 * one without an id is what the resume uses by default.
 *
 * The key is derived from the run so the call is safe to repeat: the backend
 * does not refuse a second resume of the same source run, so an agent that
 * re-read the stopped run and made the call again would otherwise start, and
 * pay for, the same cases twice.
 */
export function stoppedRunResumeInstruction(
  projectId: string,
  run: Pick<PlatformEvalRun, "id" | "suiteId" | "accounts">
): EvalResumeInstruction {
  const accounts = accountsChosenForRun(run).flatMap(
    ({ serverId, accountId }) => (accountId ? [{ serverId, accountId }] : [])
  );
  return {
    tool: "run_eval_suite",
    arguments: {
      project: projectId,
      suite: run.suiteId,
      resumeFromRunId: run.id,
      idempotencyKey: `resume:${run.id}`,
      ...(accounts.length > 0 ? { accounts } : {}),
    },
  };
}

/**
 * Re-run a launch credits refused before it created a run: the same call
 * again, with the suite and project by id and the same idempotency key. For
 * a fan-out the server derives each target's run key from the group key, so
 * the replay returns the targets that started as their existing runs and
 * launches only the ones that were refused. Every selector, compose recipe
 * and knob is kept, because changing any of them would be a different launch.
 * A refused resume keeps its `resumeFromRunId`: without it the replay would
 * run the whole suite, cases the stopped run already finished included.
 */
export function replayLaunchResumeInstruction(launch: {
  projectId: string;
  suiteId: string;
  input: object;
}): EvalResumeInstruction {
  const knobs = Object.fromEntries(
    Object.entries(launch.input).filter(
      ([key, value]) =>
        value !== undefined && key !== "project" && key !== "suite"
    )
  );
  return {
    tool: "run_eval_suite",
    arguments: { project: launch.projectId, suite: launch.suiteId, ...knobs },
  };
}

/**
 * The input, with an idempotency key minted when the caller gave none. A
 * fan-out needs one: without it the server picks a random group id and no
 * per-target keys, so a refused target's replay could not tell which siblings
 * already started. A single launch is sent as the caller keyed it, because a
 * minted key would turn off the backend's dedup of an unkeyed retry; only the
 * replay of its credit refusal is keyed, so repeating that replay cannot start
 * a second paid run once the dedup window has passed.
 */
export function withLaunchKey<T extends { idempotencyKey?: string }>(
  input: T
): T {
  return input.idempotencyKey
    ? input
    : { ...input, idempotencyKey: globalThis.crypto.randomUUID() };
}

/** One case a resume will run again. */
export interface IncompleteEvalCase {
  caseId?: string;
  testCaseId: string | null;
  title: string | null;
}

/** The cases a credit stop left unfinished, bounded. */
export interface IncompleteEvalCases {
  cases: IncompleteEvalCase[];
  /**
   * More unfinished cases may exist than are listed: past the limit, past the
   * one page read, or, without the backend's selection, cases that never got
   * a trial at all.
   */
  truncated: boolean;
}

/** Most cases listed; the rest are counted by `truncated` only. */
export const INCOMPLETE_CASES_LIMIT = 20;

/** Trial statuses that mean the trial never ran to an end. */
const UNFINISHED_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "running",
  "skipped",
  "cancelled",
]);

function trialUnfinished(
  iteration: Pick<PlatformEvalIteration, "status" | "infraError">
): boolean {
  return (
    UNFINISHED_STATUSES.has(iteration.status) ||
    parseCreditRecovery(iteration.infraError?.recovery) !== undefined
  );
}

/**
 * The distinct cases with a trial a credit stop interrupted or skipped, in
 * trial order. A case with one finished and one unfinished trial counts: the
 * resume reruns the whole case.
 */
export function incompleteCasesOfIterations(
  iterations: readonly Pick<
    PlatformEvalIteration,
    "status" | "infraError" | "caseId" | "testCaseId" | "title"
  >[],
  pageTruncated = false
): IncompleteEvalCases {
  const seen = new Set<string>();
  const cases: IncompleteEvalCase[] = [];
  let truncated = pageTruncated;
  for (const iteration of iterations) {
    if (!trialUnfinished(iteration)) continue;
    const key = iteration.testCaseId ?? iteration.caseId ?? iteration.title;
    if (key === null || seen.has(key)) continue;
    seen.add(key);
    if (cases.length === INCOMPLETE_CASES_LIMIT) {
      truncated = true;
      break;
    }
    cases.push({
      ...(iteration.caseId ? { caseId: iteration.caseId } : {}),
      testCaseId: iteration.testCaseId,
      title: iteration.title,
    });
  }
  return { cases, truncated };
}

/** The exact cases a resume of a stopped run will launch, as the backend chose them. */
export interface EvalResumeSelection {
  caseIds: string[];
  totalCaseCount: number;
}

/** The run read's `resumeSelection`, or `undefined` when absent or malformed. */
export function parseResumeSelection(
  value: unknown
): EvalResumeSelection | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { caseIds, totalCaseCount } = value as Record<string, unknown>;
  if (
    !Array.isArray(caseIds) ||
    !caseIds.every((id): id is string => typeof id === "string") ||
    typeof totalCaseCount !== "number"
  ) {
    return undefined;
  }
  return { caseIds, totalCaseCount };
}

/** The reason a run read gives when the run has too many cases to resume. */
export const RESUME_SOURCE_TOO_LARGE = "RESUME_SOURCE_TOO_LARGE";

/** Why a credit-stopped run has no ready resume call, and what to do instead. */
export type EvalResumeWithheld =
  | {
      reason: "approval_required";
      /** The unfinished approximated cases, each needing its own approval. */
      testCaseIds: string[];
      message: string;
    }
  | { reason: typeof RESUME_SOURCE_TOO_LARGE; message: string };

/**
 * Why the server would refuse a plain resume of this run, or `undefined` when
 * it can go ahead.
 *
 * The backend does not carry a run's approved approximations into a resume, so
 * each unfinished one needs approval again. It also refuses an approval for a
 * case the resume does not run, so a finished one is left out. Without the
 * backend's selection nothing says which approved cases finished, so all of
 * them count. A missing selection alone is not a size refusal, because an
 * older deployment omits it too.
 */
export function resumeWithheldOf(run: {
  resumeSelection?: unknown;
  resumeRefusal?: { reason?: unknown };
  importEligibility?: {
    approvedApproximationReceipts?: readonly { testCaseId: string }[];
  };
}): EvalResumeWithheld | undefined {
  if (run.resumeRefusal?.reason === RESUME_SOURCE_TOO_LARGE) {
    return {
      reason: RESUME_SOURCE_TOO_LARGE,
      message:
        "This run is too large to resume. Start a smaller run with the IDs of the cases you still need.",
    };
  }
  const selection = parseResumeSelection(run.resumeSelection);
  const testCaseIds = (
    run.importEligibility?.approvedApproximationReceipts ?? []
  )
    .map((receipt) => receipt.testCaseId)
    .filter((id) => selection?.caseIds.includes(id) ?? true);
  if (testCaseIds.length === 0) return undefined;
  return {
    reason: "approval_required",
    testCaseIds,
    message: `This run can't resume until the user approves these imported cases again, with a reason for each: ${testCaseIds.join(", ")}.`,
  };
}

/**
 * The cases a resume of this run will rerun. The backend's own selection wins
 * when the run read carries one, because it is the list the resume launches;
 * trials only supply titles then. Without it (an older deployment) the
 * preview falls back to the trials a credit stop left unfinished and is
 * always marked truncated: the resume also reruns snapshot cases that never
 * got a trial, and no trial read can list those.
 */
export function incompleteCasesOfRun(
  run: { resumeSelection?: unknown },
  iterations: Parameters<typeof incompleteCasesOfIterations>[0]
): IncompleteEvalCases {
  const selection = parseResumeSelection(run.resumeSelection);
  if (!selection) return incompleteCasesOfIterations(iterations, true);
  const titles = new Map<string, string | null>();
  for (const iteration of iterations) {
    if (iteration.testCaseId) titles.set(iteration.testCaseId, iteration.title);
  }
  return {
    cases: selection.caseIds.slice(0, INCOMPLETE_CASES_LIMIT).map((id) => ({
      testCaseId: id,
      title: titles.get(id) ?? null,
    })),
    truncated: selection.caseIds.length > INCOMPLETE_CASES_LIMIT,
  };
}

const INCOMPLETE_CASES_PAGE_LIMIT = 200;

/**
 * The unfinished cases of a credit-stopped run, from its resume selection and
 * one page of trials, or `undefined` when there is no selection and the read
 * fails: the list is advisory and must not fail the status read it rides on.
 */
export async function readEvalRunIncompleteCases(
  client: Pick<PlatformApiClient, "listEvalRunIterations">,
  signal: AbortSignal | undefined,
  projectId: string,
  run: { id: string; resumeSelection?: unknown }
): Promise<IncompleteEvalCases | undefined> {
  try {
    const page = await client.listEvalRunIterations(
      { projectId, runId: run.id, limit: INCOMPLETE_CASES_PAGE_LIMIT },
      { signal }
    );
    return incompleteCasesOfRun(run, page.items);
  } catch (error) {
    // A cancelled read cancels the status read it rides on too.
    if (signal?.aborted) throw error;
    // Safe to drop: the caller still has the recovery and the resume
    // instruction, which are what unblock the run. The selection, when the
    // run read carried one, still lists the cases, only without titles.
    return parseResumeSelection(run.resumeSelection)
      ? incompleteCasesOfRun(run, [])
      : undefined;
  }
}
