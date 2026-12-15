import { extname } from "node:path";
import {
  type CreditRecovery,
  creditRecoveryOfRefusal,
} from "@mcpjam/sdk/contract";

/**
 * When MCPJam credits refuse a launch or stop a run partway, the one step the
 * refusal names is only useful if the agent can act on it without inventing a
 * command. These helpers turn the parsed launch options back into the exact
 * `mcpjam cloud eval run …` to run once the user has topped up. Whether a
 * refusal is a block at all is `isCreditBlock` in the SDK: a `wait` is not,
 * because steering an agent toward waiting is what the one-action rule removes.
 */

/**
 * The credit recovery a thrown launch refusal carried, read from the CLI
 * error's `details` (the refusal envelope the server sent). `undefined` for
 * anything that is not a credit refusal, so an ordinary failure stays ordinary.
 */
export function creditRecoveryOfCliError(
  error: unknown,
): CreditRecovery | undefined {
  const details = (error as { details?: unknown } | null)?.details;
  return creditRecoveryOfRefusal(details);
}

/** The launch options this module reconstructs a resume command from. */
export interface EvalRunLaunchOptions {
  suite?: string;
  file?: string;
  project?: string;
  server?: string[];
  account?: string[];
  environment?: string[];
  client?: string[];
  host?: string[];
  allTargets?: boolean;
  requireNoAttachments?: boolean;
  iterations?: number;
  repetitions?: number;
  case?: string[];
  excludeSkills?: boolean;
  refreshSnapshot?: boolean;
  notes?: string;
  minPassRate?: number;
  matchOptions?: string;
  idempotencyKey?: string;
  mode?: string;
  composeClient?: string;
  composeHost?: string;
  composeComputer?: string;
  composeModel?: string[];
  composeModelSelection?: string[];
  withClientDefault?: boolean;
  saveTargets?: boolean;
  composeServer?: string[];
  composeServerGroup?: string;
  composeSkill?: string[];
  composeSecret?: string[];
  allowApproximated?: string[];
  approvalReason?: string;
  wait?: boolean;
  waitTimeout?: string;
  reporter?: string;
  out?: string;
  resumeFrom?: string;
}

/** A non-empty string field of a launch error's `details`, or `undefined`. */
function detailString(details: unknown, field: string): string | undefined {
  if (!details || typeof details !== "object") return undefined;
  const value = (details as Record<string, unknown>)[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The replay call's arguments the SDK put on a refusal's `details.resume`. */
function resumeArguments(details: unknown): unknown {
  return details && typeof details === "object"
    ? (details as { resume?: { arguments?: unknown } }).resume?.arguments
    : undefined;
}

/** A string field of the replay call the SDK put on a refusal's `details`. */
function resumeArgument(details: unknown, field: string): string | undefined {
  return detailString(resumeArguments(details), field);
}

/**
 * The idempotency key a launch error carried in its `details`, or `undefined`:
 * the one the file path minted and recorded there, else the one the SDK minted
 * for a keyless launch and put on the replay call. Lets a refused-launch
 * resume command reuse the key that launch used.
 */
export function idempotencyKeyOfErrorDetails(
  details: unknown,
): string | undefined {
  return (
    detailString(details, "idempotencyKey") ??
    resumeArgument(details, "idempotencyKey")
  );
}

/**
 * The targets a launch resolved to, as the SDK pinned them on the replay call
 * in a refusal's `details`, or `undefined` when it pinned none. Replaying a
 * name or `--all-targets` would resolve again, and launch and charge for a
 * target renamed or attached after the refusal.
 */
export function pinnedTargetsOfErrorDetails(
  details: unknown,
): { environment: string[]; client: string[] } | undefined {
  const args = resumeArguments(details);
  if (!args || typeof args !== "object") return undefined;
  const ids = (field: "environments" | "hosts") =>
    pinnedIds(args, field) ?? [];
  const environment = ids("environments");
  const client = ids("hosts");
  return environment.length > 0 || client.length > 0
    ? { environment, client }
    : undefined;
}

/** The string ids of one array field of the replay call, or `undefined`. */
function pinnedIds(args: object, field: string): string[] | undefined {
  const value = (args as Record<string, unknown>)[field];
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string")
    : undefined;
}

/**
 * The server and case ids the SDK pinned on the replay call, each `undefined`
 * when it pinned none. The launch's own `--server` and `--case` values are
 * names a rename or a second server taking the name would resolve elsewhere
 * under the same key. The SDK drops the server override from a replay that
 * names its targets, so only a replay call that carries `servers` keeps one.
 */
export function pinnedSelectorsOfErrorDetails(
  details: unknown,
): { server?: string[]; case?: string[] } | undefined {
  const args = resumeArguments(details);
  if (!args || typeof args !== "object") return undefined;
  return { server: pinnedIds(args, "servers"), case: pinnedIds(args, "cases") };
}

/**
 * True when the SDK's replay call requires the suite to still have nothing
 * attached: the refused launch ran its saved selection, and a replay after an
 * attachment would otherwise start on that new target.
 */
export function requiresNoAttachmentsOfErrorDetails(details: unknown): boolean {
  const args = resumeArguments(details);
  return (
    !!args &&
    typeof args === "object" &&
    (args as { requireNoAttachments?: unknown }).requireNoAttachments === true
  );
}

/**
 * The suite a refused launch resolved before credits refused it, from the
 * error's `details`: the suite a `--file` launch had already written, or the
 * one the replay call names. Its resume names the suite by id instead of
 * reading the file (or consumed stdin) or resolving a name again.
 */
export function suiteIdOfErrorDetails(details: unknown): string | undefined {
  return detailString(details, "suiteId") ?? resumeArgument(details, "suite");
}

/** The project a refused launch resolved, from the replay call in `details`. */
export function projectIdOfErrorDetails(details: unknown): string | undefined {
  return resumeArgument(details, "project");
}

/**
 * True when the resume command still reads the suite from stdin, which must be
 * piped again because the first launch consumed it: a `--file -` launch
 * whose suite id is unknown, or one that approved approximated cases.
 */
export function resumeReadsStdin(
  options: Pick<EvalRunLaunchOptions, "file" | "allowApproximated">,
  suiteId: string | undefined,
): boolean {
  if (options.file !== "-") return false;
  return suiteId === undefined || approvesFileCases(options);
}

/**
 * True when the launch approved approximated cases. Approvals name the file's
 * authored cases, so only a file run accepts them, and its resume, of a
 * refused launch or a stopped run, reads the file again to keep them.
 */
function approvesFileCases(
  options: Pick<EvalRunLaunchOptions, "file" | "allowApproximated">,
): boolean {
  return (
    options.file !== undefined && (options.allowApproximated?.length ?? 0) > 0
  );
}

/**
 * A token that POSIX shells and PowerShell both read as written. `,` and `@`
 * stay out: PowerShell reads them as array and splatting syntax.
 */
const SAFE_TOKEN = /^[A-Za-z0-9._:/=+-]+$/;

/** An apostrophe, including the typographic ones PowerShell also ends a quote on. */
const APOSTROPHE = /['\u2018\u2019\u201A\u201B]/;

/**
 * What a double-quoted string expands or ends on in a POSIX shell or
 * PowerShell, typographic double quotes included. A backslash counts only
 * where POSIX reads it as an escape: before `"`, `$`, a backtick or another
 * backslash, or last, where it would escape the closing quote.
 */
const EXPANDS_IN_DOUBLE_QUOTES = /["\u201C\u201D\u201E$`!]|\\(?=["$`\\]|$)/;

/**
 * Quote one argument so the printed command pastes into bash, zsh or
 * PowerShell. Single quotes read the same in all of them until the value holds
 * an apostrophe, which each escapes differently, so such a value is
 * double-quoted when nothing in it would expand. An apostrophe beside
 * something that expands has no form all three read alike: that value keeps
 * the POSIX escape, and the JSON output's `resumeArgv` carries it unquoted.
 */
export function shellQuoteArg(arg: string): string {
  if (SAFE_TOKEN.test(arg)) return arg;
  if (APOSTROPHE.test(arg) && !EXPANDS_IN_DOUBLE_QUOTES.test(arg)) {
    return `"${arg}"`;
  }
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

/** What a resume command is rebuilt from besides the launch options. */
export interface ResumeSource {
  sourceRunId?: string;
  idempotencyKey?: string;
  suiteId?: string;
  projectId?: string;
}

/**
 * The argv of the `mcpjam cloud eval run …` to run after the user tops up
 * credits.
 *
 * A refused launch created no run, so resuming is the same launch again with
 * the same `--idempotency-key` plus `--resume`, every selector and compose
 * flag included. For a fan-out the server derives each target's run key from
 * that group key, so targets that started come back as their existing runs
 * and only the refused ones launch. A refused `--file -` launch names its
 * suite by id when it is known, because stdin was consumed.
 *
 * A run that stopped partway is resumed on its suite with `--resume
 * --resume-from <runId>` and no target: the backend runs it on the source
 * run's own target, which a selector may not be able to name (a composed or
 * since-detached environment). It keeps the launch's grading flags; the
 * backend inherits grading settings from the source run, and a flag passed
 * explicitly wins over the inherited one. Its key is derived
 * from the stopped run, `resume:<runId>`: the launch's own key would return
 * the stopped run itself, and a fixed key makes running the printed command
 * twice return the resume it already started instead of a second paid run.
 *
 * A refused launch that was itself `--resume-from` replays as that resume: the
 * same key and source run, and no target or case, since the source run decides
 * both. Without the source run the replay would start a fresh run and rerun
 * the cases that already finished.
 *
 * Secrets never appear: `--api-key`, `--api-header` and `--api-url` are not
 * reconstructed. {@link buildResumeCommand} quotes the arguments so a value
 * with spaces or JSON survives a paste into a shell unchanged.
 */
export function buildResumeArgv(
  options: EvalRunLaunchOptions,
  resume: ResumeSource = {},
): string[] {
  const argv: string[] = ["mcpjam", "cloud", "eval", "run"];
  const push = (...tokens: string[]) => argv.push(...tokens);
  const pushEach = (flag: string, values: readonly string[] | undefined) => {
    for (const value of values ?? []) push(flag, value);
  };

  const stoppedResume = resume.sourceRunId !== undefined;
  const sourceRunId = resume.sourceRunId ?? options.resumeFrom;
  const resumesSource = sourceRunId !== undefined;

  // A stopped run already belongs to a suite, so its resume names that suite
  // by id: re-sending `--file` would re-upsert the cases first, and `--file -`
  // would wait on stdin that was consumed by the first launch. A `--suite`
  // launch names the suite and project it resolved, so funding the account
  // cannot switch which suite a name resolves to. A launch that approved
  // approximated cases keeps its file, the only route its approvals take.
  const bySuiteId =
    resume.suiteId !== undefined &&
    !approvesFileCases(options) &&
    (resumesSource || options.file === undefined || options.file === "-");
  if (bySuiteId) push("--suite", resume.suiteId!);
  else if (options.file) push("--file", options.file);
  else if (options.suite) push("--suite", options.suite);
  const project = resume.projectId ?? options.project;
  if (project) push("--project", project);

  // The server picks a stopped run's cases and target itself, and refuses
  // `--case` beside a resume, so a resume names neither.
  // Neither is inherited by a resume: without them a frozen run's resume
  // would call the model, and a run's chosen accounts would fall back to
  // each server's default.
  if (options.mode !== undefined) push("--mode", options.mode);
  pushEach("--account", options.account);

  if (!resumesSource) {
    pushEach("--server", options.server);
    pushEach("--environment", options.environment);
    // `--host` is the deprecated alias of `--client`; emit one canonical flag.
    pushEach("--client", [...(options.client ?? []), ...(options.host ?? [])]);
    if (options.allTargets) push("--all-targets");
    if (options.requireNoAttachments) push("--require-no-attachments");
    pushEach("--case", options.case);
  }

  const iterations = options.iterations ?? options.repetitions;
  if (iterations !== undefined) push("--iterations", String(iterations));
  if (options.notes !== undefined) push("--notes", options.notes);
  if (options.minPassRate !== undefined)
    push("--min-pass-rate", String(options.minPassRate));

  // A resume inherits grading settings from the source run, and a flag passed
  // explicitly wins over the inherited one. Replaying the launch's grading
  // flags grades the rerun cases the way the launch asked.
  if (options.excludeSkills) push("--exclude-skills");
  if (options.refreshSnapshot && !resumesSource) push("--refresh-snapshot");
  if (options.matchOptions !== undefined)
    push("--match-options", options.matchOptions);

  if (!resumesSource) {
    const composeClient = options.composeClient ?? options.composeHost;
    if (composeClient) push("--compose-client", composeClient);
    if (options.composeComputer)
      push("--compose-computer", options.composeComputer);
    pushEach("--compose-model", options.composeModel);
    pushEach("--compose-model-selection", options.composeModelSelection);
    if (options.withClientDefault) push("--with-client-default");
    if (options.saveTargets) push("--save-targets");
    pushEach("--compose-server", options.composeServer);
    if (options.composeServerGroup)
      push("--compose-server-group", options.composeServerGroup);
    pushEach("--compose-skill", options.composeSkill);
    pushEach("--compose-secret", options.composeSecret);
  }
  // A file resume sends only the approvals of the cases it reruns.
  if (approvesFileCases(options)) {
    pushEach("--allow-approximated", options.allowApproximated);
    if (options.approvalReason !== undefined)
      push("--approval-reason", options.approvalReason);
  }

  if (options.wait) push("--wait");
  if (options.waitTimeout !== undefined)
    push("--wait-timeout", options.waitTimeout);
  if (options.reporter !== undefined) push("--reporter", options.reporter);
  if (options.out !== undefined)
    push(
      "--out",
      stoppedResume
        ? resumeOutPath(options.out, resume.sourceRunId!)
        : options.out,
    );

  const key = stoppedResume
    ? `resume:${resume.sourceRunId}`
    : (resume.idempotencyKey ?? options.idempotencyKey);
  if (key) push("--idempotency-key", key);
  push("--resume");
  if (sourceRunId !== undefined) push("--resume-from", sourceRunId);

  return argv;
}

/**
 * Where a stopped run's resume writes its report: beside the stopped run's
 * `--out`, as `<name>.resume-<runId><ext>`. Replaying the same path would
 * replace the stopped run's report with one covering only the rerun cases.
 */
export function resumeOutPath(out: string, runId: string): string {
  const ext = extname(out);
  return `${out.slice(0, out.length - ext.length)}.resume-${runId}${ext}`;
}

/** A resume argv as one line to paste into a shell. */
export function quoteResumeArgv(argv: readonly string[]): string {
  return argv.map(shellQuoteArg).join(" ");
}

/** {@link buildResumeArgv} as one line to paste into a shell. */
export function buildResumeCommand(
  options: EvalRunLaunchOptions,
  resume: ResumeSource = {},
): string {
  return quoteResumeArgv(buildResumeArgv(options, resume));
}
