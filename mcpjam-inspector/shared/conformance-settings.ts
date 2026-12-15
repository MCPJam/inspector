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
  MCP_APPS_CHECK_IDS,
  MCP_CHECK_IDS,
  MCP_OAUTH_READINESS_IDS,
  MCP_READINESS_IDS,
  MCP_TASKS_CHECK_IDS,
  MCP_TASKS_READINESS_IDS,
  MCP_TASKS_TOOL_CHECK_IDS,
  PROTOCOL_VERSION_ERAS,
  READINESS_ERAS,
  RENAMED_MCP_TASKS_CHECK_IDS,
  RETIRED_MCP_READINESS_IDS,
  taskCheckUsesInput,
  isTasksToolCheck,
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
import {
  appsRunOptions,
  uiToolResultCheckRuns,
} from "./conformance-apps-probe";
import {
  GROUP_LEADS,
  INPUT_REQUEST_KEYS_CHECK,
  INPUT_REQUEST_KINDS_CHECK,
  LOG_LEVEL_ADVICE,
  LOGGING_CAPABILITY_CHECK,
  LOGS_CHECK,
  MISSING_NAME_HEADER_ERROR_CODE_CHECK,
  MISSING_NAME_HEADER_STATUS_CHECK,
  OWN_INPUT_PROBES,
  PARAM_HEADER_MISMATCH_REJECTED_CHECK,
  PROGRESS_TOKEN_CHECK,
  PROGRESS_WHILE_IN_PROGRESS_CHECK,
  ownInputProbeFields,
  ownInputProbeKey,
  ownOrShared,
  SERVER_REQUESTS_CHECK,
  STREAM_NOTIFICATIONS_CHECK,
  type OwnInputProbeKey,
  type ToolGroupKey,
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
  /**
   * The output check's tool. `null` is "Not set": setup does not fill it again.
   */
  toolCallProbe?: ConformanceProbe | null;
  /**
   * S488's tool. `null` is "Not set": setup does not fill it again.
   */
  absentParamHeaderProbe?: ConformanceProbe | null;
  progressProbe?: ConformanceProbe;
  tasksProbe?: ConformanceProbe;
  /**
   * Each Tasks check's own tool, arguments and input answers, used instead of
   * `tasksProbe`. Saved with the server in Convex. Picks an older build kept
   * in this browser are still read, until a save moves them to Convex.
   * Present, even empty, once Convex holds a map or the user changed a pick;
   * absent means none were ever saved.
   */
  tasksOverrides?: Partial<Record<MCPTasksToolCheckId, ConformanceProbe>>;
  /*
   * Each check's own tool next to its group's shared one (see
   * `OWN_INPUT_PROBES`). Absent: the check calls the shared tool. `null`:
   * "Not set", so the check needs input. Saved with the server in Convex.
   */
  /** The log level filtering advice's own tool and level, instead of `logProbe`. */
  logLevelOverride?: ConformanceProbe | null;
  /** S005's own tool, instead of `logProbe`. */
  loggingCapabilityProbe?: ConformanceProbe | null;
  /** S494's own tool, instead of `logProbe`. */
  streamNotificationsProbe?: ConformanceProbe | null;
  /** S132's own input tool, instead of `inputRequiredProbe`. */
  inputRequestKindsProbe?: ConformanceProbe | null;
  /** S501's own input tool, instead of `inputRequiredProbe`. */
  serverRequestsProbe?: ConformanceProbe | null;
  /** S500's own input tool, instead of `inputRequiredProbe`. */
  inputRequestKeysProbe?: ConformanceProbe | null;
  /** S128's own tool, instead of `toolCallProbe`. */
  missingNameHeaderErrorCodeProbe?: ConformanceProbe | null;
  /** S129's own tool, instead of `toolCallProbe`. */
  missingNameHeaderStatusProbe?: ConformanceProbe | null;
  /** S124's own tool, instead of `toolCallProbe`. */
  paramHeaderMismatchRejectedProbe?: ConformanceProbe | null;
  /** The progress token check's own tool, instead of `progressProbe`. */
  progressTokenFromActiveRequestProbe?: ConformanceProbe | null;
  /** The progress-while-in-progress check's own tool, instead of `progressProbe`. */
  progressOnlyWhileInProgressProbe?: ConformanceProbe | null;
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
   * with the server. `null` is "Not set": setup does not fill it again.
   */
  uiToolResultProbe?: ConformanceProbe | null;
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
 * its era, which would only run as skips.
 */
export function runnableSelection(
  selection: ConformanceSelection | undefined,
  versionPin: ProtocolVersionPin,
): ConformanceSelection | undefined {
  if (!selection) return undefined;
  const pinnedEra =
    versionPin === "auto" ? undefined : PROTOCOL_VERSION_ERAS[versionPin];
  const protocolIds = MCP_CHECK_IDS.filter(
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
    apps: knownIds(selection.apps, MCP_APPS_CHECK_IDS),
    tasks: knownIds(
      selection.tasks?.map((id) =>
        Object.hasOwn(RENAMED_MCP_TASKS_CHECK_IDS, id)
          ? RENAMED_MCP_TASKS_CHECK_IDS[
              id as keyof typeof RENAMED_MCP_TASKS_CHECK_IDS
            ]
          : id,
      ),
      MCP_TASKS_CHECK_IDS,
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
 * advice only reads what these checks already saw.
 */
const TASKS_PROBE_CHECKS = MCP_TASKS_TOOL_CHECK_IDS;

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
): ConformanceSelection {
  const renamed: Record<string, string> = RENAMED_MCP_TASKS_CHECK_IDS;
  return {
    ...selection,
    tasks: (selection?.tasks ?? MCP_TASKS_CHECK_IDS).filter(
      (id) => (renamed[id] ?? id) !== TASK_ANSWERS_CHECK,
    ),
  };
}

export {
  GROUP_LEADS,
  INPUT_REQUEST_KEYS_CHECK,
  INPUT_REQUEST_KINDS_CHECK,
  LOG_LEVEL_ADVICE,
  LOGGING_CAPABILITY_CHECK,
  LOGS_CHECK,
  MISSING_NAME_HEADER_ERROR_CODE_CHECK,
  MISSING_NAME_HEADER_STATUS_CHECK,
  OWN_INPUT_PROBES,
  PARAM_HEADER_MISMATCH_REJECTED_CHECK,
  PROGRESS_TOKEN_CHECK,
  PROGRESS_WHILE_IN_PROGRESS_CHECK,
  SERVER_REQUESTS_CHECK,
  STREAM_NOTIFICATIONS_CHECK,
};
export type { OwnInputProbeKey, ToolGroupKey };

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
 * The probes as the picked protocol checks use them: a check's own tool
 * counts only while that check is picked. The advice is picked apart from the
 * checks, so its own tool always counts.
 */
export function protocolProbesFor(
  probes: ConformanceProbes,
  protocolCheckIds?: readonly string[],
): ConformanceProbes {
  const unused = OWN_INPUT_PROBES.filter(
    ({ checkId, key }) =>
      probes[key] !== undefined &&
      protocolCheckIds !== undefined &&
      !isAdvice(checkId) &&
      !protocolCheckIds.includes(checkId),
  );
  if (unused.length === 0) return probes;
  const rest = { ...probes };
  for (const { key } of unused) delete rest[key];
  return rest;
}

/**
 * The tool a protocol check or advice calls: its own, else its group's
 * shared one. Nothing for a check that calls none, or "Not set".
 */
export function checkToolProbe(
  probes: ConformanceProbes,
  checkId: string,
): ConformanceProbe | undefined {
  const key = probeKeyFor(checkId);
  if (!key || key === "tasksProbe") return undefined;
  const own = ownInputProbeKey(checkId);
  // `null` is "Not set": the check calls no tool.
  const shared = probes[key] ?? undefined;
  return own ? ownOrShared(probes[own], shared) : shared;
}

/** The checks of a tool group, its lead first. */
export function toolGroupChecks(group: ToolGroupKey): string[] {
  return [
    GROUP_LEADS[group],
    ...OWN_INPUT_PROBES.filter((own) => own.group === group).map(
      (own) => own.checkId,
    ),
  ];
}

/** The tool group a check belongs to, if it shares one. */
export function toolGroupOf(checkId: string): ToolGroupKey | undefined {
  const own = OWN_INPUT_PROBES.find((entry) => entry.checkId === checkId);
  if (own) return own.group;
  return (Object.keys(GROUP_LEADS) as ToolGroupKey[]).find(
    (group) => GROUP_LEADS[group] === checkId,
  );
}

/** A copy of a tool for another check: its name and arguments. */
function copyTool(probe: ConformanceProbe): ConformanceProbe {
  return {
    toolName: probe.toolName,
    ...(probe.arguments !== undefined ? { arguments: probe.arguments } : {}),
  };
}

/**
 * `probes` with every check of `group` that calls the lead's tool (its own
 * key absent) given its own copy of it, so changing the lead changes no other
 * check. The advice keeps the lead's level too, as it used it.
 */
export function pinToLead(
  probes: ConformanceProbes,
  group: ToolGroupKey,
  lead: ConformanceProbe | undefined = probes[group],
): ConformanceProbes {
  if (!lead) return probes;
  const next = { ...probes };
  for (const own of OWN_INPUT_PROBES) {
    if (own.group === group && next[own.key] === undefined)
      next[own.key] = leadCopy(own.key, lead);
  }
  return next;
}

function leadCopy(key: OwnInputProbeKey, lead: ConformanceProbe) {
  return key === "logLevelOverride" && lead.level
    ? { ...copyTool(lead), level: lead.level }
    : copyTool(lead);
}

/**
 * A cleared output tool, and a cleared no-name-header check, stay cleared: the
 * next pick must not fill them. Other groups still treat an empty "Not set" as
 * open, so the next pick fills it.
 */
function openForCopy(
  key: string,
  value: ConformanceProbe | null | undefined,
): boolean {
  return key === "toolCallProbe" ||
    key === "missingNameHeaderErrorCodeProbe" ||
    key === "missingNameHeaderStatusProbe"
    ? value === undefined
    : !value;
}

/**
 * Sets one check's tool (`undefined` for "Not set"). The other checks of its
 * group keep theirs; those with no tool yet get a copy of the new one, when
 * it `fits` them (the output check grades only a tool with an output schema).
 * "Not set" on the output check is saved as `null`, so setup does not fill it.
 */
export function pickCheckTool(
  probes: ConformanceProbes,
  checkId: string,
  tool: ConformanceProbe | undefined,
  fits: (checkId: string) => boolean = () => true,
): ConformanceProbes {
  const group = toolGroupOf(checkId);
  if (!group) return probes;
  // A new object, even when nothing is pinned, so the caller sees a change.
  const next = { ...pinToLead(probes, group) };
  const own = ownInputProbeKey(checkId);
  if (own) next[own] = tool ?? null;
  else if (tool) next[group] = tool;
  else if (group === "toolCallProbe") next.toolCallProbe = null;
  else delete next[group];
  if (!tool) return next;
  if (openForCopy(group, next[group]) && fits(GROUP_LEADS[group]))
    next[group] = copyTool(tool);
  for (const entry of OWN_INPUT_PROBES) {
    if (
      entry.group === group &&
      entry.checkId !== checkId &&
      openForCopy(entry.key, next[entry.key]) &&
      fits(entry.checkId)
    )
      next[entry.key] = copyTool(tool);
  }
  return next;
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
  /** Leave out the checks that call their own tool (or have "Not set"). */
  probes?: ConformanceProbes,
): boolean {
  return PROTOCOL_PROBE_CHECKS[key].some((id) => {
    if (!runsWithPin(id, pin, checkIds, readinessIds)) return false;
    const own = ownInputProbeKey(id);
    return !own || !probes || probes[own] === undefined;
  });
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
    : checkToolProbe(probes, checkId);
  return probe?.toolName ? "set" : "missing";
}

/** A first run can expose inputs that the previous revision never offered. */
export function hasNewProtocolInputs(
  previous: McpProtocolVersion,
  next: McpProtocolVersion,
  selection: ConformanceSelection,
  probes: ConformanceProbes,
): boolean {
  const { protocol, protocolAdvice } = runnableSelection(selection, next) ?? {};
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
  // Each picked check's own tool, or `null` so it does not fall back.
  const picked = protocolProbesFor(probes, checkIds);
  for (const { checkId, key } of OWN_INPUT_PROBES) {
    const own = picked[key];
    if (own !== undefined && runsWithPin(checkId, pin, checkIds, readinessIds))
      sent[key] = own;
  }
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
) {
  const checkIds = picked?.protocol;
  const readinessIds = picked?.protocolAdvice;
  const sent = probesForRun(probes, checkIds, pin, readinessIds);
  const promptOverrides = promptOverridesForRun(probes.promptOverrides, checkIds);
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
) {
  const checkIds = picked?.tasks;
  const readinessIds = picked?.tasksAdvice;
  const probe = tasksProbeRuns(checkIds) ? probes.tasksProbe : undefined;
  const checkOverrides: MCPTasksCheckOverrides = {};
  for (const id of MCP_TASKS_TOOL_CHECK_IDS) {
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
  const sendsAnswers = MCP_TASKS_TOOL_CHECK_IDS.some(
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
  };
}

/**
 * Keep the default for each probe whose checks ran and preserve every Tasks
 * override. Execution filters unselected overrides without deleting settings.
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
  const shared = Object.fromEntries(
    PROBE_KEYS.flatMap((key) => {
      const ran = isProtocolProbe(key)
        ? probeRuns(key, pin, picked?.protocol, picked?.protocolAdvice, draft)
        : tasksProbeRuns(picked?.tasks);
      const probe = ran ? draft[key] : saved[key];
      // `null` is "Not set" and has to survive the run, or setup fills it again.
      return probe !== undefined ? [[key, probe]] : [];
    }),
  ) as ConformanceProbes;
  // Each check's own tool from the run if the check ran, else the saved one.
  // A saved check that called the saved lead's tool keeps calling it when the
  // run changed the lead.
  const ownInputProbes: Partial<
    Record<OwnInputProbeKey, ConformanceProbe | null>
  > = {};
  for (const { checkId, key, group } of OWN_INPUT_PROBES) {
    const ran = runsWithPin(checkId, pin, picked?.protocol, picked?.protocolAdvice);
    const savedLead = saved[group];
    const leadChanged =
      JSON.stringify(shared[group]) !== JSON.stringify(savedLead);
    ownInputProbes[key] = ran
      ? draft[key]
      : saved[key] === undefined && savedLead && leadChanged
        ? leadCopy(key, savedLead)
        : saved[key];
  }
  // OAuth runs every check as one flow: the suite's choice is kept if it ran.
  const scopeProbe = (picked?.oauth === false ? saved : draft)
    .insufficientScopeProbe;
  const uiToolProbe = (uiToolResultCheckRuns(picked?.apps) ? draft : saved)
    .uiToolResultProbe;
  return {
    ...shared,
    ...(draft.tasksOverrides ? { tasksOverrides: draft.tasksOverrides } : {}),
    ...ownInputProbeFields(ownInputProbes),
    ...(Object.keys(promptOverrides).length > 0
      ? { promptOverrides }
      : {}),
    ...(scopeProbe ? { insufficientScopeProbe: scopeProbe } : {}),
    ...(uiToolProbe !== undefined ? { uiToolResultProbe: uiToolProbe } : {}),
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
): ConformanceSelection {
  return (
    runnableSelection(
      { ...row?.defaultChecks, ...row?.defaultAdvice },
      "auto",
    ) ?? {}
  );
}

/** The protocol suite's checks, advice and probes, as a run request carries them. */
/** The own tools under the SDK's names: the advice's is `logLevelFilteringProbe`. */
type SdkOwnProbeKey = Exclude<OwnInputProbeKey, "logLevelOverride">;

export type ProtocolSuiteRequest = Pick<
  MCPConformanceConfig,
  | "checkIds"
  | "readinessIds"
  | "logProbe"
  | "logLevelFilteringProbe"
  | "inputRequiredProbe"
  | "absentParamHeaderProbe"
  | "progressProbe"
  | SdkOwnProbeKey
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
  | "logLevelFilteringProbe"
  | "inputRequiredProbe"
  | "absentParamHeaderProbe"
  | "progressProbe"
  | SdkOwnProbeKey
  | "fixtures"
  | "promptOverrides"
> {
  return {
    ...(request.checkIds ? { checkIds: request.checkIds } : {}),
    ...(request.readinessIds ? { readinessIds: request.readinessIds } : {}),
    ...(request.logProbe ? { logProbe: request.logProbe } : {}),
    // `null` stays: the check has no tool and must not fall back.
    ...(request.logLevelFilteringProbe !== undefined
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
) {
  const selection = runnableSelection(
    withoutTaskAnswersCheck(settings.selection),
    pin,
  );
  const { checkIds, readinessIds, probes, promptOverrides } =
    protocolRunOptions(settings.probes, selection, pin);
  const apps = appsRunOptions(
    settings.probes.uiToolResultProbe,
    selection?.apps,
    pin,
  );
  return {
    selection,
    protocol: protocolSdkFields({
      checkIds,
      readinessIds,
      promptOverrides,
      ...protocolProbeFields(probes),
    }),
    // The UI tool is a fixture to the SDK, as an Apps run request makes it.
    apps: {
      ...(apps.checkIds ? { checkIds: apps.checkIds } : {}),
      ...(apps.uiToolResultProbe
        ? { fixtures: { toolCalls: [apps.uiToolResultProbe] } }
        : {}),
    },
    tasks: tasksSdkFields(tasksRunOptions(settings.probes, selection)),
  };
}
