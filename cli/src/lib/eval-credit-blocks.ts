import {
  creditRecoveryOfIterations,
  formatCreditRecovery,
  incompleteCasesOfRun,
  isCreditBlock,
  parseCreditRecovery,
  parseResumeSelection,
  readEvalRunCreditRecovery,
  readEvalRunIncompleteCases,
  RESUME_SOURCE_TOO_LARGE,
  resumeWithheldOf,
  type CreditRecovery,
  type IncompleteEvalCases,
} from "@mcpjam/sdk";
import {
  accountsChosenForRun,
  type PlatformApiClient,
  type PlatformEvalIteration,
  type PlatformEvalRun,
  type RunEvalSuiteResult,
} from "@mcpjam/sdk/platform";
import {
  approvesFileCases,
  buildResumeArgv,
  idempotencyKeyOfErrorDetails,
  pinnedSelectorsOfErrorDetails,
  pinnedTargetsOfErrorDetails,
  projectIdOfErrorDetails,
  quoteResumeArgv,
  requiresNoAttachmentsOfErrorDetails,
  resumeReadsStdin,
  suiteIdOfErrorDetails,
  type EvalRunLaunchOptions,
  type ResumeSource,
} from "./eval-resume.js";
import { EVAL_RUN_BLOCKED_EXIT_CODE, worstOf } from "./eval-run-exit-code.js";

/**
 * One target of an `eval run` that MCPJam credits blocked with a step a person
 * must take: refused before its run existed, or stopped partway. Each carries
 * the command that resumes it, so the agent never has to invent one. The
 * refused targets of one fan-out share one command, the replay of that launch.
 */
export interface CreditBlock {
  /** The target in the caller's words, for a fan-out's per-target lines. */
  target: string;
  /** Set for a run that stopped partway; absent for a refused launch. */
  runId?: string;
  recovery: CreditRecovery;
  resumeCommand: string;
  /**
   * The same command as an argv, for a caller that runs it without a shell:
   * no quoting covers every value in bash and PowerShell alike.
   */
  resumeArgv: string[];
  /** The cases the resume will run, for a stopped run. */
  incompleteCases?: IncompleteEvalCases;
  /** The resume reads the suite file from stdin, which must be piped again. */
  pipeAgain?: true;
}

/** A run's credit stop, read from the run record or its trials. */
export interface RunCreditStop {
  run: PlatformEvalRun;
  recovery: CreditRecovery;
  incompleteCases?: IncompleteEvalCases;
}

/** A resume's argv and the shell line it prints as. */
function resumeOf(
  options: EvalRunLaunchOptions,
  source: ResumeSource,
): Pick<CreditBlock, "resumeCommand" | "resumeArgv"> {
  const resumeArgv = buildResumeArgv(options, source);
  return { resumeCommand: quoteResumeArgv(resumeArgv), resumeArgv };
}

/**
 * True when the replay keeps the target flags the launch was typed with
 * instead of the ids it resolved to. No id replays a composed target. An
 * approved launch replays its file, and the file check reads a client the file
 * names with the servers the file gives it, but a `--client` id with that
 * client's saved ones. `--all-targets` is still pinned: replayed as typed, it
 * would launch targets attached since.
 */
function keepsTargetFlags(options: EvalRunLaunchOptions): boolean {
  return (
    Boolean(options.composeClient || options.composeHost) ||
    (approvesFileCases(options) && !options.allTargets)
  );
}

/**
 * The refused targets of a launch receipt that a person must unblock. They
 * share ONE resume: the same launch replayed under the same group key, which
 * the server turns into the same per-target run keys, so the targets that
 * started return their existing runs and only the refused ones launch. A
 * replay names the receipt's targets by id, and the project and suite the
 * launch resolved, unless it has to {@link keepsTargetFlags keep its flags}.
 */
export function refusedTargetCreditBlocks(
  result: RunEvalSuiteResult,
  options: EvalRunLaunchOptions,
): CreditBlock[] {
  const refused = result.targets.flatMap((target) => {
    if (target.status !== "failed") return [];
    const recovery = parseCreditRecovery(target.error.recovery);
    return isCreditBlock(recovery) ? [{ target, recovery }] : [];
  });
  if (refused.length === 0) return [];
  // A name, `--all-targets` or the suite's default resolves again on replay,
  // so a target renamed, attached or detached since would launch, and be
  // charged, under the same group key. A composed target is rebuilt from its
  // compose flags instead.
  const environment = result.targets.flatMap((target) =>
    !target.host && target.environment ? [target.environment.id] : [],
  );
  const client = result.targets.flatMap((target) =>
    target.host ? [target.host.id] : [],
  );
  const replay: EvalRunLaunchOptions =
    !keepsTargetFlags(options) && (environment.length > 0 || client.length > 0)
      ? { ...options, allTargets: false, host: undefined, environment, client }
      : options;
  const resume = resumeOf(replay, {
    idempotencyKey: options.idempotencyKey ?? result.idempotencyKey,
    suiteId: result.suite.id,
    projectId: result.project.id,
  });
  const pipeAgain = resumeReadsStdin(options, result.suite.id);
  return refused.map(({ target, recovery }) => {
    const targetId = target.environment?.id ?? target.host?.id ?? "";
    const name = target.host?.name || target.environment?.name;
    return {
      target: name ? `${name} (${targetId})` : targetId,
      recovery,
      ...resume,
      ...(pipeAgain ? { pipeAgain: true as const } : {}),
    };
  });
}

/**
 * The block of a single launch credits refused before it created a run: the
 * same launch replayed with the key, the suite and project, and the targets
 * the thrown error's `details` recorded, unless the launch has to
 * {@link keepsTargetFlags keep its flags}. A launch replayed from its file
 * keeps its `--case` values too, which name the file's authored cases.
 * A launch that resolved to no target replays with `--require-no-attachments`
 * in place of `--all-targets`, so it runs the saved selection or nothing.
 */
export function refusedLaunchCreditBlock(
  details: unknown,
  recovery: CreditRecovery,
  options: EvalRunLaunchOptions,
): CreditBlock {
  const suiteId = suiteIdOfErrorDetails(details);
  const keepsFlags = keepsTargetFlags(options);
  const pinned = keepsFlags ? undefined : pinnedTargetsOfErrorDetails(details);
  const selectors = pinnedSelectorsOfErrorDetails(details);
  const launch: EvalRunLaunchOptions = selectors
    ? {
        ...options,
        ...(keepsFlags ? {} : { server: selectors.server }),
        case: approvesFileCases(options)
          ? options.case
          : (selectors.case ?? options.case),
      }
    : options;
  const replay: EvalRunLaunchOptions = pinned
    ? { ...launch, allTargets: false, host: undefined, ...pinned }
    : requiresNoAttachmentsOfErrorDetails(details)
      ? { ...launch, allTargets: false, requireNoAttachments: true }
      : launch;
  return {
    target: "",
    recovery,
    ...resumeOf(replay, {
      idempotencyKey: idempotencyKeyOfErrorDetails(details),
      suiteId,
      projectId: projectIdOfErrorDetails(details),
    }),
    ...(resumeReadsStdin(options, suiteId) ? { pipeAgain: true as const } : {}),
  };
}

/**
 * The receipt as printed beside its credit blocks. Under `--resume` a refused
 * target's own `resume` call is dropped, as its block's command is: the user
 * already took the step, and the CLI never offers the same replay twice.
 */
export function receiptWithoutRepeatResumes(
  result: RunEvalSuiteResult,
  resumed: boolean,
): RunEvalSuiteResult {
  if (!resumed) return result;
  return {
    ...result,
    targets: result.targets.map((target) => {
      if (target.status !== "failed" || !target.resume) return target;
      const { resume: _resume, ...rest } = target;
      return rest;
    }),
  };
}

/**
 * A refused launch's error details as printed under `--resume`, without the
 * `resume` call that would tell an agent to run the same replay again.
 */
export function detailsWithoutRepeatResume(details: unknown): unknown {
  if (!details || typeof details !== "object") return details;
  const { resume: _resume, ...rest } = details as { resume?: unknown };
  return rest;
}

/**
 * False when the backend would refuse any resume of a stopped run, so there is
 * no command to offer: its selection is empty because every unfinished case
 * was deleted, or the run is too large to resume.
 */
export function hasCasesToResume(run: PlatformEvalRun): boolean {
  return (
    !tooLargeToResume(run) &&
    parseResumeSelection(run.resumeSelection)?.caseIds.length !== 0
  );
}

function tooLargeToResume(run: PlatformEvalRun): string | undefined {
  const withheld = resumeWithheldOf(run);
  return withheld?.reason === RESUME_SOURCE_TOO_LARGE
    ? withheld.message
    : undefined;
}

/**
 * The human lines for stopped runs too large to resume, which get no command.
 * Without them the reader sees a recovery step and nothing to run after it.
 */
export function writeTooLargeToResume(
  format: string,
  runs: readonly PlatformEvalRun[],
  destination: Pick<NodeJS.WriteStream, "write"> = process.stdout,
): void {
  if (format !== "human") return;
  for (const run of runs) {
    const message = tooLargeToResume(run);
    if (message) destination.write(`Can't resume run ${run.id}: ${message}\n`);
  }
}

/** The suite file `eval status` cannot know, in a resume from that file. */
export const SUITE_FILE_PLACEHOLDER = "<suite-file>";
const CASE_PLACEHOLDER = "<case-id>";
const REASON_PLACEHOLDER = "<reason>";

/** What a person must replace in a status resume that reads the suite file. */
export const SUITE_FILE_RESUME_PLACEHOLDERS = [
  SUITE_FILE_PLACEHOLDER,
  CASE_PLACEHOLDER,
  REASON_PLACEHOLDER,
];

/**
 * What `eval status` resumes a stopped run with. The backend does not carry a
 * run's approved approximations into a resume and refuses an unapproved one,
 * so a run whose resume reruns an approved approximation resumes from its
 * suite file with the approvals sent again. The run record names neither the
 * file nor the authored case ids, so the command leaves both for the user. The
 * reason is left to them too: a recorded reason is another member's free text,
 * and no quoting makes it safe to paste into every shell.
 *
 * The accounts chosen for that run only are named again, or the resume would
 * use each server's configured account. One recorded without an id is the
 * server's default or an XAA identity, which no `--account` value names and
 * the resume uses anyway.
 */
export function statusResumeOptions(
  run: PlatformEvalRun,
  projectId: string,
): EvalRunLaunchOptions {
  const selection = parseResumeSelection(run.resumeSelection);
  // Without the backend's selection, any approved case may be rerun.
  const approved = run.importEligibility?.approvedApproximationReceipts ?? [];
  const reruns = approved.filter(
    (receipt) => selection?.caseIds.includes(receipt.testCaseId) ?? true,
  );
  const account = accountsChosenForRun(run).flatMap((chosen) =>
    chosen.accountId ? [`${chosen.serverId}=${chosen.accountId}`] : [],
  );
  const launch = { project: projectId, account };
  if (reruns.length === 0) return launch;
  return {
    ...launch,
    file: SUITE_FILE_PLACEHOLDER,
    allowApproximated: [CASE_PLACEHOLDER],
    approvalReason: REASON_PLACEHOLDER,
  };
}

/** A stopped run's block, resumed with `--resume-from` on its own suite. */
export function stoppedRunCreditBlock(
  stop: RunCreditStop,
  options: EvalRunLaunchOptions,
): CreditBlock {
  const { run } = stop;
  const name = run.client?.name || run.environment?.name;
  return {
    target: name ? `${name} (run ${run.id})` : `run ${run.id}`,
    runId: run.id,
    recovery: stop.recovery,
    ...resumeOf(options, {
      sourceRunId: run.id,
      ...(run.suiteId ? { suiteId: run.suiteId } : {}),
    }),
    ...(resumeReadsStdin(options, run.suiteId)
      ? { pipeAgain: true as const }
      : {}),
    ...(stop.incompleteCases ? { incompleteCases: stop.incompleteCases } : {}),
  };
}

/**
 * Each waited run's credit stop, from the run record first, then the trials
 * the report walk already read, then one bounded read. Unfinished cases are
 * read only for a block, the one case where they say what the resume reruns.
 */
export async function readRunCreditStops(
  client: Pick<PlatformApiClient, "listEvalRunIterations">,
  signal: AbortSignal | undefined,
  projectId: string,
  runs: readonly PlatformEvalRun[],
  walked: ReadonlyMap<
    string,
    {
      iterations: readonly Pick<
        PlatformEvalIteration,
        "status" | "infraError" | "caseId" | "testCaseId" | "title"
      >[];
    }
  > = new Map(),
): Promise<RunCreditStop[]> {
  const stops = await Promise.all(
    runs.map(async (run): Promise<RunCreditStop | undefined> => {
      const trials = walked.get(run.id);
      const recovery =
        parseCreditRecovery(run.creditRecovery) ??
        (trials
          ? creditRecoveryOfIterations(trials.iterations)
          : await readEvalRunCreditRecovery(client, signal, projectId, run));
      if (!recovery) return undefined;
      if (!isCreditBlock(recovery)) return { run, recovery };
      const incompleteCases = trials
        ? incompleteCasesOfRun(run, trials.iterations)
        : await readEvalRunIncompleteCases(client, signal, projectId, run);
      return { run, recovery, ...(incompleteCases ? { incompleteCases } : {}) };
    }),
  );
  return stops.filter((stop): stop is RunCreditStop => stop !== undefined);
}

function incompleteCasesLine(cases: IncompleteEvalCases): string | undefined {
  if (cases.cases.length === 0) return undefined;
  const names = cases.cases.map((entry) =>
    JSON.stringify(entry.title ?? entry.caseId ?? entry.testCaseId),
  );
  return (
    `Incomplete (the resume reruns these): ${names.join(", ")}` +
    (cases.truncated ? ", and more" : "") +
    "\n"
  );
}

/**
 * The human lines for credit blocks. Each distinct step is printed once (a
 * fan-out refused for one reason says it once), then each distinct `Resume:`
 * command once, named by the targets it resumes when there are several, and
 * what each stopped run left unfinished. Under `--resume` the user already
 * said they took the step, so a refused launch prints `Still blocked:` and no
 * command: the CLI never retries on its own. A run this resume started that
 * later stopped is new work, and keeps its recovery and resume command.
 */
export function writeCreditBlocks(
  format: string,
  blocks: readonly CreditBlock[],
  resumed: boolean,
  destination: Pick<NodeJS.WriteStream, "write"> = process.stdout,
): void {
  if (format !== "human" || blocks.length === 0) return;
  const lines = new Set(
    blocks.map(
      (block) =>
        `${stillBlocked(block, resumed) ? "Still blocked" : "Recovery"}: ${formatCreditRecovery(block.recovery)}`,
    ),
  );
  for (const line of lines) destination.write(`${line}\n`);
  const targetsByCommand = new Map<string, string[]>();
  for (const block of blocks) {
    const targets = targetsByCommand.get(block.resumeCommand) ?? [];
    targetsByCommand.set(block.resumeCommand, [...targets, block.target]);
  }
  const printed = new Set<string>();
  for (const block of blocks) {
    if (!stillBlocked(block, resumed) && !printed.has(block.resumeCommand)) {
      printed.add(block.resumeCommand);
      const targets = targetsByCommand.get(block.resumeCommand)!;
      const label = targetsByCommand.size > 1 ? ` ${targets.join(", ")}` : "";
      destination.write(`Resume${label}: ${block.resumeCommand}\n`);
      if (block.pipeAgain) {
        destination.write(
          "Pipe the same suite file to it again: the first launch read stdin.\n",
        );
      }
    }
    const incomplete = block.incompleteCases
      ? incompleteCasesLine(block.incompleteCases)
      : undefined;
    if (incomplete) destination.write(incomplete);
  }
}

/** True for a launch refused again under `--resume`, which gets no command. */
function stillBlocked(block: CreditBlock, resumed: boolean): boolean {
  return resumed && block.runId === undefined;
}

/** One block's JSON: the same fields for a solo launch and a fan-out target. */
function creditBlockJson(block: CreditBlock, resumed: boolean) {
  const repeat = stillBlocked(block, resumed);
  return {
    ...(repeat
      ? { stillBlocked: true as const }
      : { resumeCommand: block.resumeCommand, resumeArgv: block.resumeArgv }),
    ...(block.pipeAgain && !repeat ? { resumeReadsStdin: true as const } : {}),
    ...(block.incompleteCases
      ? { incompleteCases: block.incompleteCases }
      : {}),
  };
}

/**
 * The JSON a launch's credit blocks add. A single-target launch puts its one
 * block's fields at the top level, beside its `creditRecovery`; a fan-out
 * lists every blocked target under `creditBlocks` with its own recovery.
 */
export function creditBlocksJsonFields(
  blocks: readonly CreditBlock[],
  resumed: boolean,
  solo: boolean,
) {
  if (blocks.length === 0) return {};
  if (solo && blocks.length === 1) return creditBlockJson(blocks[0]!, resumed);
  return {
    creditBlocks: blocks.map((block) => ({
      target: block.target,
      ...(block.runId ? { runId: block.runId } : {}),
      creditRecovery: block.recovery,
      ...creditBlockJson(block, resumed),
    })),
  };
}

/**
 * The exit code of a launch that did not wait. Without a credit block, a
 * target that failed for any reason exits 1 (a partial launch is not a
 * success). With one, each other failure is classified first, as the `--wait`
 * path does: no run exists, so it is a setup failure (4), never a verdict, and
 * the block a person must clear (6) outranks it. 0 when nothing failed.
 */
export function launchCreditExitCode(
  result: Pick<RunEvalSuiteResult, "failedCount">,
  refusedBlocks: readonly CreditBlock[],
): number {
  const otherFailures = result.failedCount > refusedBlocks.length;
  if (refusedBlocks.length === 0) return otherFailures ? 1 : 0;
  return worstOf([otherFailures ? 4 : 0, EVAL_RUN_BLOCKED_EXIT_CODE]);
}
