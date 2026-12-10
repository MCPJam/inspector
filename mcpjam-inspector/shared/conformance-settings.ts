/**
 * What a conformance run executes for a saved server: the checks its saved
 * settings pick, the tools those checks may call, and the SDK config each
 * suite gets.
 *
 * The app and the hosted executor both build a run from a server's saved
 * settings through this module, so the same settings select the same checks
 * and send the same tool inputs from either place. Browser-safe: values come
 * from the SDK's browser entry, and the SDK config types are erased at build.
 */
import type {
  MCPConformanceConfig,
  MCPTasksConformanceConfig,
} from "@mcpjam/sdk";
import {
  CHECK_ERAS,
  checkRunsOnVersion,
  MCP_OAUTH_READINESS_IDS,
  MCP_READINESS_IDS,
  MCP_TASKS_READINESS_IDS,
  PROTOCOL_VERSION_ERAS,
  READINESS_ERAS,
  RENAMED_MCP_TASKS_CHECK_IDS,
  RETIRED_MCP_READINESS_IDS,
  taskCheckUsesInput,
  isTasksToolCheck,
  visibleMcpAppsCheckIds,
  visibleMcpCheckIds,
  visibleMcpTasksCheckIds,
  type MCPAppsCheckId,
  type MCPCheckId,
  type MCPLogLevel,
  type MCPOAuthReadinessId,
  type MCPReadinessId,
  type MCPTasksCheckId,
  type MCPTasksCheckOverrides,
  type MCPTasksReadinessId,
  type MCPTasksToolCheckId,
  type McpProtocolVersion,
} from "@mcpjam/sdk/browser";
import { uiToolResultCheckRuns } from "./conformance-apps-probe";
import {
  EVERY_TASKS_TOOL_CHECK_ID,
  shownTasksToolCheckIds,
} from "./conformance-new-checks";
import {
  INPUT_REQUEST_KEYS_CHECK,
  MISSING_NAME_HEADER_ERROR_CODE_CHECK,
  MISSING_NAME_HEADER_STATUS_CHECK,
  OWN_INPUT_PROBES,
  PARAM_HEADER_MISMATCH_REJECTED_CHECK,
  ownInputProbeFields,
  ownInputProbeKey,
  SERVER_REQUESTS_CHECK,
  type OwnInputProbeKey,
} from "./conformance-own-input-probes";
import {
  mergePromptOverridesAfterRun,
  promptOverridesForRun,
  type ConformancePromptOverrides,
} from "./conformance-prompt-overrides";
import { protocolProbeFields } from "./conformance-protocol-probe-fields";

export { promptSelectionInputStatus } from "./conformance-prompt-overrides";
export type { ConformancePromptOverride } from "./conformance-prompt-overrides";
export { protocolProbeFields };

/** "auto" ⇒ no pin: the run adopts whatever version the server negotiates. */
export type ProtocolVersionPin = "auto" | McpProtocolVersion;

/** A tool named as safe for a protocol check to call, with its arguments. */
export interface ConformanceProbe {
  toolName: string;
  arguments?: Record<string, unknown>;
  /**
   * Used by the log level filtering advice when it receives `logProbe` or
   * `logLevelOverride`. Absent means the SDK's default, `warning`.
   */
  level?: MCPLogLevel;
  /**
   * `tasksProbe` only: the answers `tasks/update` sends when the task asks
   * for input, keyed by `inputRequests` key. Absent means the update
   * acknowledgement check is not applicable.
   */
  inputResponses?: Record<string, unknown>;
}

/**
 * The tools the checks that must call one may use: `logProbe` for logging
 * checks and the log level filtering advice, `inputRequiredProbe` for the
 * checks that call a tool asking for input (undeclared capability, input
 * request kinds, server requests use MRTR, input request keys are unique),
 * `toolCallProbe` for the output-schema check, `progressProbe` for the
 * progress checks, `tasksProbe` for the Tasks checks that need a created
 * task.
 */
export interface ConformanceProbes {
  logProbe?: ConformanceProbe;
  inputRequiredProbe?: ConformanceProbe;
  toolCallProbe?: ConformanceProbe;
  absentParamHeaderProbe?: ConformanceProbe;
  progressProbe?: ConformanceProbe;
  tasksProbe?: ConformanceProbe;
  /**
   * Each Tasks check's own tool, arguments and input answers, used instead of
   * `tasksProbe`. Kept on this browser; with the `conformance-new-checks`
   * flag, saved with the server in Convex instead.
   */
  tasksOverrides?: Partial<Record<MCPTasksToolCheckId, ConformanceProbe>>;
  /**
   * The log level filtering advice's own tool, used instead of `logProbe`.
   * Absent means the advice uses `logProbe`. Kept on this browser.
   */
  logLevelOverride?: ConformanceProbe;
  /** The logging-capability check's tool, used instead of `logProbe`. */
  loggingCapabilityProbe?: ConformanceProbe;
  /** The stream-notifications check's tool, used instead of `logProbe`. */
  streamNotificationsProbe?: ConformanceProbe;
  /** S501's own input tool, used instead of `inputRequiredProbe`. */
  serverRequestsProbe?: ConformanceProbe;
  /** S500's own input tool, used instead of `inputRequiredProbe`. */
  inputRequestKeysProbe?: ConformanceProbe;
  /** S128's own tool, used instead of `toolCallProbe`. */
  missingNameHeaderErrorCodeProbe?: ConformanceProbe;
  /** S129's own tool, used instead of `toolCallProbe`. */
  missingNameHeaderStatusProbe?: ConformanceProbe;
  /** S124's own tool, used instead of `toolCallProbe`. */
  paramHeaderMismatchRejectedProbe?: ConformanceProbe;
  /**
   * The prompt each prompt check renders, keyed by check id. Saved with the
   * server in Convex, never in browser storage.
   */
  promptOverrides?: ConformancePromptOverrides;
  /**
   * The OAuth check `oauth_insufficient_scope_403`: a tool that needs
   * `scope`, which the check leaves out of the token. Saved with the server,
   * like `loggingCapabilityProbe`.
   */
  insufficientScopeProbe?: InsufficientScopeProbe;
  /**
   * The UI tool the Apps check `ui-tool-result-content-present` calls. Saved
   * with the server.
   */
  uiToolResultProbe?: ConformanceProbe;
}

/** A tool, plus the scope to leave out of the token before calling it. */
export interface InsufficientScopeProbe extends ConformanceProbe {
  scope?: string;
}

/**
 * The checks a run covers. A missing list runs the whole suite, so a check
 * added later still runs; an empty one, or `oauth: false`, leaves the suite
 * out. OAuth runs as one flow, so it RUNS all or nothing; `oauthUnscored`
 * names steps that still run but do not count toward the score.
 */
export interface ConformanceSelection {
  protocol?: MCPCheckId[];
  /**
   * The protocol suite's advice, which costs no points. Missing runs all of
   * it; empty runs none. It runs only with the protocol suite, so only when
   * at least one protocol check is picked.
   */
  protocolAdvice?: MCPReadinessId[];
  apps?: MCPAppsCheckId[];
  tasks?: MCPTasksCheckId[];
  /** The Tasks suite's advice, read like `protocolAdvice`. */
  tasksAdvice?: MCPTasksReadinessId[];
  oauth?: boolean;
  /** The OAuth suite's advice, read like `protocolAdvice`. */
  oauthAdvice?: MCPOAuthReadinessId[];
  /** OAuth steps that run with the flow but are left out of the score. */
  oauthUnscored?: string[];
}

export const isSelected = (checkIds: readonly string[] | undefined) =>
  checkIds === undefined || checkIds.length > 0;

function knownIds<T extends string>(
  picked: readonly string[] | undefined,
  known: readonly T[],
): T[] | undefined {
  return picked === undefined
    ? undefined
    : known.filter((id) => picked.includes(id));
}

/** The checks that saved advice picks now stand for (`RETIRED_MCP_READINESS_IDS`). */
function retiredAdviceChecks(advice: readonly string[] | undefined): string[] {
  return (advice ?? []).flatMap((id) =>
    Object.hasOwn(RETIRED_MCP_READINESS_IDS, id)
      ? [
          RETIRED_MCP_READINESS_IDS[
            id as keyof typeof RETIRED_MCP_READINESS_IDS
          ],
        ]
      : [],
  );
}

/**
 * The selection with each suite list cut to ids this build knows: saved
 * defaults are plain strings, so an id renamed or removed since would get the
 * whole suite refused. A pinned version also drops protocol checks outside
 * its era, which would only run as skips. A check behind
 * `conformance-new-checks` is known only when `newChecks` is true, so a pick
 * saved while the flag was on never reaches a run with it off.
 */
export function runnableSelection(
  selection: ConformanceSelection | undefined,
  versionPin: ProtocolVersionPin,
  newChecks = false,
): ConformanceSelection | undefined {
  if (!selection) return undefined;
  const pinnedEra =
    versionPin === "auto" ? undefined : PROTOCOL_VERSION_ERAS[versionPin];
  const protocolIds = visibleMcpCheckIds(newChecks).filter(
    (id) => versionPin === "auto" || checkRunsOnVersion(id, versionPin),
  );
  const adviceIds = MCP_READINESS_IDS.filter(
    (id) =>
      pinnedEra === undefined ||
      (READINESS_ERAS[id] as readonly string[]).includes(pinnedEra),
  );
  return {
    ...selection,
    // A picked advice that became a check now picks that check. An empty
    // list leaves the protocol suite out, so it stays empty.
    protocol: knownIds(
      selection.protocol?.length
        ? [
            ...selection.protocol,
            ...retiredAdviceChecks(selection.protocolAdvice),
          ]
        : selection.protocol,
      protocolIds,
    ),
    protocolAdvice: knownIds(selection.protocolAdvice, adviceIds),
    apps: knownIds(selection.apps, visibleMcpAppsCheckIds(newChecks)),
    tasks: knownIds(
      selection.tasks?.map((id) =>
        Object.hasOwn(RENAMED_MCP_TASKS_CHECK_IDS, id)
          ? RENAMED_MCP_TASKS_CHECK_IDS[
              id as keyof typeof RENAMED_MCP_TASKS_CHECK_IDS
            ]
          : id,
      ),
      visibleMcpTasksCheckIds(newChecks),
    ),
    tasksAdvice: knownIds(selection.tasksAdvice, MCP_TASKS_READINESS_IDS),
    oauthAdvice: knownIds(selection.oauthAdvice, MCP_OAUTH_READINESS_IDS),
  };
}

export type ConformanceProbeKey = Exclude<
  keyof ConformanceProbes,
  | "tasksOverrides"
  | "logLevelOverride"
  | "loggingCapabilityProbe"
  | "streamNotificationsProbe"
  | OwnInputProbeKey
  | "promptOverrides"
  | "insufficientScopeProbe"
  | "uiToolResultProbe"
>;

export const PROBE_KEYS = [
  "logProbe",
  "inputRequiredProbe",
  "toolCallProbe",
  "absentParamHeaderProbe",
  "progressProbe",
  "tasksProbe",
] as const;

type ProtocolProbeKey = Exclude<ConformanceProbeKey, "tasksProbe">;

const PROTOCOL_PROBE_CHECKS: Record<
  ProtocolProbeKey,
  readonly (MCPCheckId | MCPReadinessId)[]
> = {
  logProbe: [
    "logging-capability-declared",
    "modern-logs-require-log-level",
    "modern-stream-notifications-relate-to-request",
    "readiness-log-level-filtering",
  ],
  inputRequiredProbe: [
    "modern-undeclared-capability-error",
    "modern-input-requests-known-kinds",
    "modern-server-requests-use-mrtr",
    "modern-input-request-keys-unique",
  ],
  toolCallProbe: [
    "modern-tool-output-schema-conformant",
    MISSING_NAME_HEADER_ERROR_CODE_CHECK,
    MISSING_NAME_HEADER_STATUS_CHECK,
    PARAM_HEADER_MISMATCH_REJECTED_CHECK,
  ],
  absentParamHeaderProbe: ["modern-param-header-not-expected-when-absent"],
  progressProbe: [
    "progress-values-increase",
    "progress-token-from-active-request",
    "progress-only-while-in-progress",
  ],
};

/**
 * The Tasks checks that inspect the task the tool creates (or, for the two
 * creation checks, the call itself). The others never call it, and the Tasks
 * advice only reads what these checks already saw. Holds the checks behind
 * `conformance-new-checks` too: the picks it is read with are already cut to
 * what the user sees (`runnableSelection`).
 */
const TASKS_PROBE_CHECKS = EVERY_TASKS_TOOL_CHECK_ID;

/** The checks and advice each shared probe may call. */
export const PROBE_CHECKS: Record<ConformanceProbeKey, readonly string[]> = {
  ...PROTOCOL_PROBE_CHECKS,
  tasksProbe: TASKS_PROBE_CHECKS,
};

function isProtocolProbe(key: ConformanceProbeKey): key is ProtocolProbeKey {
  return key !== "tasksProbe";
}

/** The check that grades the tasks/update acknowledgment. */
export const TASK_ANSWERS_CHECK =
  "tasks-update-ack-shape" satisfies MCPTasksCheckId;

/**
 * The picks without the update check, which stays hidden until its answers get
 * a real form: today they are raw JSON keyed by questions the server has not
 * asked yet. Hosted runs always leave it out; the app keeps it only under
 * `conformance-tasks-update-check`. A saved pick under its old id goes too.
 */
export function withoutTaskAnswersCheck(
  selection: ConformanceSelection | undefined,
  newChecks = false,
): ConformanceSelection {
  const renamed: Record<string, string> = RENAMED_MCP_TASKS_CHECK_IDS;
  return {
    ...selection,
    tasks: (selection?.tasks ?? visibleMcpTasksCheckIds(newChecks)).filter(
      (id) => (renamed[id] ?? id) !== TASK_ANSWERS_CHECK,
    ),
  };
}

/** The advice that asks for a log level, so its row shows the level field. */
export const LOG_LEVEL_ADVICE: MCPReadinessId = "readiness-log-level-filtering";

/** The logging check whose tool the log level filtering advice inherits. */
export const LOGS_CHECK: MCPCheckId = "modern-logs-require-log-level";
export const LOGGING_CAPABILITY_CHECK: MCPCheckId =
  "logging-capability-declared";
/** S494: calls the log tool once, with its own tool like S005. */
export const STREAM_NOTIFICATIONS_CHECK: MCPCheckId =
  "modern-stream-notifications-relate-to-request";
export {
  INPUT_REQUEST_KEYS_CHECK,
  MISSING_NAME_HEADER_ERROR_CODE_CHECK,
  MISSING_NAME_HEADER_STATUS_CHECK,
  PARAM_HEADER_MISMATCH_REJECTED_CHECK,
  SERVER_REQUESTS_CHECK,
};

function isAdvice(id: string): id is MCPReadinessId {
  return Object.hasOwn(READINESS_ERAS, id);
}

function erasOf(id: MCPCheckId | MCPReadinessId): readonly string[] {
  return isAdvice(id) ? READINESS_ERAS[id] : CHECK_ERAS[id];
}

/**
 * Whether a check or advice has anything to do on a run with this pin. An
 * unpinned run negotiates a 2025 revision, so "auto" is the legacy era. A
 * pinned check also has to be old enough for the version: the output schema
 * check does not run on 2025-03-26, which has no `outputSchema`.
 */
function runsOnPin(
  id: MCPCheckId | MCPReadinessId,
  pin: ProtocolVersionPin,
): boolean {
  if (pin === "auto") return erasOf(id).includes("legacy");
  return isAdvice(id)
    ? erasOf(id).includes(PROTOCOL_VERSION_ERAS[pin])
    : checkRunsOnVersion(id, pin);
}

/**
 * Whether the advice's own log tool counts: only while a logging check is
 * picked too. Alone, the advice row sets the shared log tool itself, so that
 * is the one it calls. `protocolCheckIds` absent means every check.
 */
export function logLevelOverrideApplies(
  protocolCheckIds?: readonly string[],
): boolean {
  return (
    protocolCheckIds === undefined ||
    protocolCheckIds.includes(LOGS_CHECK) ||
    protocolCheckIds.includes(LOGGING_CAPABILITY_CHECK) ||
    protocolCheckIds.includes(STREAM_NOTIFICATIONS_CHECK)
  );
}

/** The probes as the picked protocol checks use them. */
export function protocolProbesFor(
  probes: ConformanceProbes,
  protocolCheckIds?: readonly string[],
): ConformanceProbes {
  const capabilityProbeApplies =
    protocolCheckIds === undefined ||
    protocolCheckIds.includes(LOGGING_CAPABILITY_CHECK);
  const streamProbeApplies =
    protocolCheckIds === undefined ||
    protocolCheckIds.includes(STREAM_NOTIFICATIONS_CHECK);
  const adviceProbeApplies = logLevelOverrideApplies(protocolCheckIds);
  // A check's own input tool counts only while that check is picked.
  const unusedOwn = OWN_INPUT_PROBES.filter(
    ({ checkId, key }) =>
      probes[key] && protocolCheckIds && !protocolCheckIds.includes(checkId),
  );
  if (
    (!probes.loggingCapabilityProbe || capabilityProbeApplies) &&
    (!probes.streamNotificationsProbe || streamProbeApplies) &&
    unusedOwn.length === 0 &&
    (!probes.logLevelOverride || adviceProbeApplies)
  )
    return probes;
  const {
    loggingCapabilityProbe: _unusedCapabilityProbe,
    streamNotificationsProbe: _unusedStreamProbe,
    logLevelOverride: _unusedAdviceProbe,
    ...rest
  } = probes;
  for (const { key } of unusedOwn) delete rest[key];
  return {
    ...rest,
    ...(capabilityProbeApplies && probes.loggingCapabilityProbe
      ? { loggingCapabilityProbe: probes.loggingCapabilityProbe }
      : {}),
    ...(streamProbeApplies && probes.streamNotificationsProbe
      ? { streamNotificationsProbe: probes.streamNotificationsProbe }
      : {}),
    ...(adviceProbeApplies && probes.logLevelOverride
      ? { logLevelOverride: probes.logLevelOverride }
      : {}),
  };
}

/** The probe a check calls, if it calls one. */
export function probeKeyFor(checkId: string): ConformanceProbeKey | undefined {
  return PROBE_KEYS.find((key) =>
    (PROBE_CHECKS[key] as readonly string[]).includes(checkId),
  );
}

/**
 * Whether a protocol probe's tool is called on a run with this pin: one of
 * its checks or advice runs on the pin's version (and, with `checkIds` /
 * `readinessIds`, is picked). On "auto" an unpinned client does not offer
 * 2026-07-28, so the run stays in the legacy era: checks that run there call
 * their tools, including the logging declaration and output schema checks.
 */
function probeRuns(
  key: ProtocolProbeKey,
  pin: ProtocolVersionPin,
  checkIds?: readonly string[],
  readinessIds?: readonly string[],
  /** Leave out S128, S129 and S124 when they call their own tool, not the shared one. */
  probes?: ConformanceProbes,
): boolean {
  return PROTOCOL_PROBE_CHECKS[key].some(
    (id) =>
      runsWithPin(id, pin, checkIds, readinessIds) &&
      !(
        (id === MISSING_NAME_HEADER_ERROR_CODE_CHECK &&
          probes?.missingNameHeaderErrorCodeProbe) ||
        (id === MISSING_NAME_HEADER_STATUS_CHECK &&
          probes?.missingNameHeaderStatusProbe) ||
        (id === PARAM_HEADER_MISMATCH_REJECTED_CHECK &&
          probes?.paramHeaderMismatchRejectedProbe)
      ),
  );
}

/** Whether one protocol check or advice runs with this pin and these picks. */
function runsWithPin(
  id: MCPCheckId | MCPReadinessId,
  pin: ProtocolVersionPin,
  checkIds?: readonly string[],
  readinessIds?: readonly string[],
): boolean {
  const picked = isAdvice(id) ? readinessIds : checkIds;
  return (
    runsOnPin(id, pin) && (picked === undefined || picked.includes(id))
  );
}

/**
 * Whether a Tasks run with these picks (absent means all) calls the Tasks
 * probe. The Tasks suite runs its own client on every pin, so the picks alone
 * decide.
 */
export function tasksProbeRuns(checkIds?: readonly string[]): boolean {
  return TASKS_PROBE_CHECKS.some(
    (id) => checkIds === undefined || checkIds.includes(id),
  );
}

/**
 * Whether any protocol probe applies with this pin: the protocol fields show
 * only then.
 */
export function probesApply(pin: ProtocolVersionPin): boolean {
  return PROBE_KEYS.some((key) => isProtocolProbe(key) && probeRuns(key, pin));
}

/**
 * Whether a check that calls a tool has one: "missing" or "set". Nothing for
 * a check that calls none.
 */
export function probeInputStatus(
  checkId: string,
  probes: ConformanceProbes,
): "missing" | "set" | undefined {
  const key = probeKeyFor(checkId);
  if (!key) return undefined;
  const probe = isTasksToolCheck(checkId)
    ? (probes.tasksOverrides?.[checkId] ?? probes.tasksProbe)
    : checkId === LOG_LEVEL_ADVICE
      ? (probes.logLevelOverride ?? probes.logProbe)
      : checkId === LOGGING_CAPABILITY_CHECK
        ? (probes.loggingCapabilityProbe ?? probes.logProbe)
        : checkId === STREAM_NOTIFICATIONS_CHECK
          ? (probes.streamNotificationsProbe ?? probes.logProbe)
          : (probes[ownInputProbeKey(checkId) ?? key] ?? probes[key]);
  return probe?.toolName ? "set" : "missing";
}

/** A first run can expose inputs that the previous revision never offered. */
export function hasNewProtocolInputs(
  previous: McpProtocolVersion,
  next: McpProtocolVersion,
  selection: ConformanceSelection,
  probes: ConformanceProbes,
  newChecks = false,
): boolean {
  const { protocol, protocolAdvice } =
    runnableSelection(selection, next, newChecks) ?? {};
  // Advice runs only when at least one Protocol check will run.
  if (protocol?.length === 0) return false;
  const inputs = protocolProbesFor(probes, protocol);
  return PROBE_KEYS.some(
    (key) =>
      isProtocolProbe(key) &&
      PROTOCOL_PROBE_CHECKS[key].some(
        (id) =>
          !runsWithPin(id, previous, protocol, protocolAdvice) &&
          runsWithPin(id, next, protocol, protocolAdvice) &&
          probeInputStatus(id, inputs) === "missing",
      ),
  );
}

/**
 * Only the probes a run's protocol checks and advice call. A tool is called
 * only for one that runs, so one named for checks left out is not sent at
 * all. `checkIds` / `readinessIds` absent means every check / every advice.
 */
export function probesForRun(
  probes: ConformanceProbes,
  checkIds: readonly string[] | undefined,
  pin: ProtocolVersionPin,
  readinessIds?: readonly string[],
): ConformanceProbes {
  const sent = Object.fromEntries(
    PROBE_KEYS.filter(
      (key) =>
        isProtocolProbe(key) &&
        probes[key] &&
        probeRuns(key, pin, checkIds, readinessIds, probes),
    ).map((key) => [key, probes[key]]),
  ) as ConformanceProbes;
  const capabilityProbe = protocolProbesFor(probes, checkIds)
    .loggingCapabilityProbe;
  if (
    capabilityProbe &&
    runsWithPin(LOGGING_CAPABILITY_CHECK, pin, checkIds, readinessIds)
  )
    sent.loggingCapabilityProbe = capabilityProbe;
  const streamProbe = protocolProbesFor(probes, checkIds)
    .streamNotificationsProbe;
  if (
    streamProbe &&
    runsWithPin(STREAM_NOTIFICATIONS_CHECK, pin, checkIds, readinessIds)
  )
    sent.streamNotificationsProbe = streamProbe;
  for (const { checkId, key } of OWN_INPUT_PROBES) {
    const own = protocolProbesFor(probes, checkIds)[key];
    if (own && runsWithPin(checkId, pin, checkIds, readinessIds))
      sent[key] = own;
  }
  const override = protocolProbesFor(probes, checkIds).logLevelOverride;
  if (
    override?.toolName.trim() &&
    runsWithPin(LOG_LEVEL_ADVICE, pin, checkIds, readinessIds)
  )
    sent.logLevelOverride = override;
  return sent;
}

/**
 * What a protocol run sends for the picked checks and advice: those lists,
 * and only the tools they call, so a tool named for one left out is never
 * executed.
 */
export function protocolRunOptions(
  probes: ConformanceProbes,
  picked: ConformanceSelection | undefined,
  pin: ProtocolVersionPin,
  newChecks = false,
) {
  const checkIds = picked?.protocol;
  // An unfinished choice of the advice's own tool must not fall back to the
  // shared one, so the advice sits this run out.
  const override = protocolProbesFor(probes, checkIds).logLevelOverride;
  const readinessIds =
    override && !override.toolName.trim()
      ? (picked?.protocolAdvice ?? MCP_READINESS_IDS).filter(
          (id) => id !== LOG_LEVEL_ADVICE,
        )
      : picked?.protocolAdvice;
  const sent = probesForRun(probes, checkIds, pin, readinessIds);
  const promptOverrides = promptOverridesForRun(
    probes.promptOverrides,
    checkIds,
    newChecks,
  );
  return {
    protocolVersion: pin === "auto" ? undefined : pin,
    ...(checkIds ? { checkIds } : {}),
    ...(readinessIds ? { readinessIds } : {}),
    ...(Object.keys(sent).length > 0 ? { probes: sent } : {}),
    ...(Object.keys(promptOverrides).length > 0 ? { promptOverrides } : {}),
  };
}

/**
 * What a Tasks run sends for the picked checks and advice: those lists, the
 * tool that creates the task (and its arguments) only when a picked check
 * calls it, and the prefilled answers for each selected polling check.
 */
export function tasksRunOptions(
  probes: ConformanceProbes,
  picked: ConformanceSelection | undefined,
  newChecks = false,
) {
  const checkIds = picked?.tasks;
  const toolChecks = shownTasksToolCheckIds(newChecks);
  const readinessIds = picked?.tasksAdvice;
  const probe = tasksProbeRuns(checkIds) ? probes.tasksProbe : undefined;
  const checkOverrides: MCPTasksCheckOverrides = {};
  for (const id of toolChecks) {
    const override = probes.tasksOverrides?.[id];
    if (override && (!checkIds || checkIds.includes(id)))
      checkOverrides[id] = {
        toolName: override.toolName,
        ...(taskCheckUsesInput(id) && override.inputResponses
          ? { inputResponses: override.inputResponses }
          : {}),
        ...(override.arguments ? { toolArguments: override.arguments } : {}),
      };
  }
  const sendsAnswers = toolChecks.some(
    (id) => taskCheckUsesInput(id) && (!checkIds || checkIds.includes(id)) && !checkOverrides[id],
  );
  return {
    ...(checkIds ? { checkIds } : {}),
    ...(readinessIds ? { readinessIds } : {}),
    ...(probe
      ? {
          toolName: probe.toolName,
          ...(probe.arguments ? { toolArguments: probe.arguments } : {}),
        }
      : {}),
    ...(Object.keys(checkOverrides).length ? { checkOverrides } : {}),
    ...(sendsAnswers && probe?.inputResponses
      ? { inputResponses: probe.inputResponses }
      : {}),
    ...(newChecks ? { newChecks } : {}),
  };
}

/**
 * Keep the default for each probe whose checks ran and preserve every Tasks
 * override and the advice's own log tool. Execution filters unselected
 * overrides without deleting settings.
 * `picked` holds each suite's picks; a list absent means all of it.
 */
export function probesAfterRun(
  saved: ConformanceProbes,
  draft: ConformanceProbes,
  picked: ConformanceSelection | undefined,
  pin: ProtocolVersionPin,
): ConformanceProbes {
  const promptOverrides = mergePromptOverridesAfterRun(
    saved.promptOverrides,
    draft.promptOverrides,
    (checkId) => runsWithPin(checkId, pin, picked?.protocol),
  );
  const capabilityProbeRan = runsWithPin(
    LOGGING_CAPABILITY_CHECK,
    pin,
    picked?.protocol,
  );
  const capabilityProbe = capabilityProbeRan
    ? draft.loggingCapabilityProbe
    : saved.loggingCapabilityProbe;
  const streamProbe = runsWithPin(
    STREAM_NOTIFICATIONS_CHECK,
    pin,
    picked?.protocol,
  )
    ? draft.streamNotificationsProbe
    : saved.streamNotificationsProbe;
  const ownInputProbes = Object.fromEntries(
    OWN_INPUT_PROBES.map(({ checkId, key }) => [
      key,
      (runsWithPin(checkId, pin, picked?.protocol) ? draft : saved)[key],
    ]),
  );
  // OAuth runs every check as one flow: the suite's choice is kept if it ran.
  const scopeProbe = (picked?.oauth === false ? saved : draft)
    .insufficientScopeProbe;
  const uiToolProbe = (uiToolResultCheckRuns(picked?.apps) ? draft : saved)
    .uiToolResultProbe;
  return {
    ...Object.fromEntries(
      PROBE_KEYS.flatMap((key) => {
        const ran = isProtocolProbe(key)
          ? probeRuns(key, pin, picked?.protocol, picked?.protocolAdvice, draft)
          : tasksProbeRuns(picked?.tasks);
        const probe = ran ? draft[key] : saved[key];
        return probe ? [[key, probe]] : [];
      }),
    ),
    ...(draft.tasksOverrides ? { tasksOverrides: draft.tasksOverrides } : {}),
    ...(draft.logLevelOverride
      ? { logLevelOverride: draft.logLevelOverride }
      : {}),
    ...(capabilityProbe ? { loggingCapabilityProbe: capabilityProbe } : {}),
    ...(streamProbe ? { streamNotificationsProbe: streamProbe } : {}),
    ...ownInputProbeFields(ownInputProbes),
    ...(Object.keys(promptOverrides).length > 0
      ? { promptOverrides }
      : {}),
    ...(scopeProbe ? { insufficientScopeProbe: scopeProbe } : {}),
    ...(uiToolProbe ? { uiToolResultProbe: uiToolProbe } : {}),
  } as ConformanceProbes;
}

/** The saved checks and advice of one server, as the backend returns them. */
export interface StoredConformanceSettings {
  defaultChecks?: ConformanceSelection;
  defaultAdvice?: Pick<
    ConformanceSelection,
    "protocolAdvice" | "tasksAdvice" | "oauthAdvice"
  >;
}

/**
 * A server's saved checks and advice as a selection this build can run. No
 * saved row selects every check of every suite.
 */
export function storedSelection(
  row: StoredConformanceSettings | null | undefined,
  newChecks = false,
): ConformanceSelection {
  return (
    runnableSelection(
      { ...row?.defaultChecks, ...row?.defaultAdvice },
      "auto",
      newChecks,
    ) ?? {}
  );
}

/** The protocol suite's checks, advice and probes, as a run request carries them. */
export type ProtocolSuiteRequest = Pick<
  MCPConformanceConfig,
  | "checkIds"
  | "readinessIds"
  | "logProbe"
  | "loggingCapabilityProbe"
  | "streamNotificationsProbe"
  | "logLevelFilteringProbe"
  | "inputRequiredProbe"
  | "absentParamHeaderProbe"
  | "progressProbe"
  | OwnInputProbeKey
  | "promptOverrides"
> & { toolCallProbe?: MCPConformanceConfig["inputRequiredProbe"] };

/**
 * The protocol suite's SDK config for a run request. The output-schema check's
 * tool is a fixture to the SDK, so `toolCallProbe` becomes `fixtures.toolCalls`.
 */
export function protocolSdkFields(
  request: ProtocolSuiteRequest,
): Pick<
  MCPConformanceConfig,
  | "checkIds"
  | "readinessIds"
  | "logProbe"
  | "loggingCapabilityProbe"
  | "streamNotificationsProbe"
  | "logLevelFilteringProbe"
  | "inputRequiredProbe"
  | "absentParamHeaderProbe"
  | "progressProbe"
  | OwnInputProbeKey
  | "fixtures"
  | "promptOverrides"
> {
  return {
    ...(request.checkIds ? { checkIds: request.checkIds } : {}),
    ...(request.readinessIds ? { readinessIds: request.readinessIds } : {}),
    ...(request.logProbe ? { logProbe: request.logProbe } : {}),
    ...(request.loggingCapabilityProbe
      ? { loggingCapabilityProbe: request.loggingCapabilityProbe }
      : {}),
    ...(request.streamNotificationsProbe
      ? { streamNotificationsProbe: request.streamNotificationsProbe }
      : {}),
    ...(request.logLevelFilteringProbe
      ? { logLevelFilteringProbe: request.logLevelFilteringProbe }
      : {}),
    ...(request.inputRequiredProbe
      ? { inputRequiredProbe: request.inputRequiredProbe }
      : {}),
    ...(request.absentParamHeaderProbe
      ? { absentParamHeaderProbe: request.absentParamHeaderProbe }
      : request.toolCallProbe && (request.checkIds === undefined ||
          request.checkIds.includes("modern-param-header-not-expected-when-absent"))
        ? { absentParamHeaderProbe: null }
        : {}),
    ...(request.progressProbe ? { progressProbe: request.progressProbe } : {}),
    ...ownInputProbeFields(request),
    ...(request.promptOverrides
      ? { promptOverrides: request.promptOverrides }
      : {}),
    ...(request.toolCallProbe
      ? { fixtures: { toolCalls: [request.toolCallProbe] } }
      : {}),
  };
}

/** The Tasks suite's checks, advice and tool inputs, as a run request carries them. */
export type TasksSuiteRequest = Pick<
  MCPTasksConformanceConfig,
  | "checkIds"
  | "readinessIds"
  | "checkOverrides"
  | "toolName"
  | "toolArguments"
  | "inputResponses"
>;

/** The Tasks suite's SDK config for a run request, without the unset fields. */
export function tasksSdkFields(request: TasksSuiteRequest): TasksSuiteRequest {
  return {
    ...(request.checkIds ? { checkIds: request.checkIds } : {}),
    ...(request.readinessIds ? { readinessIds: request.readinessIds } : {}),
    ...(request.checkOverrides
      ? { checkOverrides: request.checkOverrides }
      : {}),
    ...(request.toolName ? { toolName: request.toolName } : {}),
    ...(request.toolArguments ? { toolArguments: request.toolArguments } : {}),
    ...(request.inputResponses
      ? { inputResponses: request.inputResponses }
      : {}),
  };
}

/**
 * Each suite's SDK config for a run of these settings at this pin, built the
 * way the app builds its suite requests. `selection` is what runs: a suite it
 * leaves out (an empty list, or `oauth: false`) is not part of the run.
 */
export function conformanceSuiteConfigs(
  settings: { selection?: ConformanceSelection; probes: ConformanceProbes },
  pin: ProtocolVersionPin,
  newChecks = false,
) {
  const selection = runnableSelection(
    withoutTaskAnswersCheck(settings.selection, newChecks),
    pin,
    newChecks,
  );
  const { checkIds, readinessIds, probes, promptOverrides } =
    protocolRunOptions(settings.probes, selection, pin, newChecks);
  return {
    selection,
    protocol: protocolSdkFields({
      checkIds,
      readinessIds,
      promptOverrides,
      ...protocolProbeFields(probes),
    }),
    apps: selection?.apps ? { checkIds: selection.apps } : {},
    tasks: tasksSdkFields(
      tasksRunOptions(settings.probes, selection, newChecks),
    ),
  };
}
