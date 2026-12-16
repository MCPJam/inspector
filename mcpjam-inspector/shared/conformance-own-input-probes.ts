/**
 * The checks that share a tool group, and each check's own tool.
 *
 * Each group has a lead check that calls the group's shared key (the logs
 * check calls `logProbe`). Every other check in the group has its own key,
 * like S005's `loggingCapabilityProbe`. An own key has three states, the same
 * in the app, in Convex and in a run request:
 * - absent: the check calls the lead's tool (saved data from before each check
 *   had its own picker);
 * - `null`: "Not set", so the check needs input and never falls back;
 * - a tool: the check's own tool.
 */
import type { MCPCheckId, MCPReadinessId } from "@mcpjam/sdk/browser";

/** S501, which has its own input tool. */
export const SERVER_REQUESTS_CHECK: MCPCheckId =
  "modern-server-requests-use-mrtr";
/** S500, which has its own input tool. */
export const INPUT_REQUEST_KEYS_CHECK: MCPCheckId =
  "modern-input-request-keys-unique";
/** S132, which has its own input tool. */
export const INPUT_REQUEST_KINDS_CHECK: MCPCheckId =
  "modern-input-requests-known-kinds";
/** S128, which sends one tool call with no Mcp-Name header, with its own tool. */
export const MISSING_NAME_HEADER_ERROR_CODE_CHECK: MCPCheckId =
  "modern-missing-name-header-error-code";
/** S129, which sends one tool call with no Mcp-Name header, with its own tool. */
export const MISSING_NAME_HEADER_STATUS_CHECK: MCPCheckId =
  "modern-missing-name-header-status";
/** S124, which sends one tool call with a mismatched Mcp-Param header, with its own tool. */
export const PARAM_HEADER_MISMATCH_REJECTED_CHECK: MCPCheckId =
  "modern-param-header-mismatch-rejected";
/** The logging check that leads the log tool group. */
export const LOGS_CHECK: MCPCheckId = "modern-logs-require-log-level";
/** S005. */
export const LOGGING_CAPABILITY_CHECK: MCPCheckId =
  "logging-capability-declared";
/** S494: calls the log tool once. */
export const STREAM_NOTIFICATIONS_CHECK: MCPCheckId =
  "modern-stream-notifications-relate-to-request";
/** The advice that asks for a log level, so its row shows the level field. */
export const LOG_LEVEL_ADVICE: MCPReadinessId = "readiness-log-level-filtering";
export const PROGRESS_TOKEN_CHECK: MCPCheckId =
  "progress-token-from-active-request";
export const PROGRESS_WHILE_IN_PROGRESS_CHECK: MCPCheckId =
  "progress-only-while-in-progress";

/** The shared key of each group, and the check that calls it. */
export const GROUP_LEADS = {
  logProbe: LOGS_CHECK,
  inputRequiredProbe: "modern-undeclared-capability-error",
  toolCallProbe: "modern-tool-output-schema-conformant",
  progressProbe: "progress-values-increase",
} as const satisfies Record<string, MCPCheckId>;

export type ToolGroupKey = keyof typeof GROUP_LEADS;

/** Each check with its own tool, the key that holds it, and its group. */
export const OWN_INPUT_PROBES = [
  {
    checkId: LOGGING_CAPABILITY_CHECK,
    key: "loggingCapabilityProbe",
    group: "logProbe",
  },
  {
    checkId: STREAM_NOTIFICATIONS_CHECK,
    key: "streamNotificationsProbe",
    group: "logProbe",
  },
  { checkId: LOG_LEVEL_ADVICE, key: "logLevelOverride", group: "logProbe" },
  {
    checkId: INPUT_REQUEST_KINDS_CHECK,
    key: "inputRequestKindsProbe",
    group: "inputRequiredProbe",
  },
  {
    checkId: SERVER_REQUESTS_CHECK,
    key: "serverRequestsProbe",
    group: "inputRequiredProbe",
  },
  {
    checkId: INPUT_REQUEST_KEYS_CHECK,
    key: "inputRequestKeysProbe",
    group: "inputRequiredProbe",
  },
  {
    checkId: MISSING_NAME_HEADER_ERROR_CODE_CHECK,
    key: "missingNameHeaderErrorCodeProbe",
    group: "toolCallProbe",
  },
  {
    checkId: MISSING_NAME_HEADER_STATUS_CHECK,
    key: "missingNameHeaderStatusProbe",
    group: "toolCallProbe",
  },
  {
    checkId: PARAM_HEADER_MISMATCH_REJECTED_CHECK,
    key: "paramHeaderMismatchRejectedProbe",
    group: "toolCallProbe",
  },
  {
    checkId: PROGRESS_TOKEN_CHECK,
    key: "progressTokenFromActiveRequestProbe",
    group: "progressProbe",
  },
  {
    checkId: PROGRESS_WHILE_IN_PROGRESS_CHECK,
    key: "progressOnlyWhileInProgressProbe",
    group: "progressProbe",
  },
] as const satisfies readonly {
  checkId: MCPCheckId | MCPReadinessId;
  key: string;
  group: ToolGroupKey;
}[];

export type OwnInputProbeKey = (typeof OWN_INPUT_PROBES)[number]["key"];

/** The probe key of a check's own tool, if it has one. */
export function ownInputProbeKey(checkId: string): OwnInputProbeKey | undefined {
  return OWN_INPUT_PROBES.find((own) => own.checkId === checkId)?.key;
}

/** Absent ⇒ the lead's tool; `null` ⇒ none. */
export function ownOrShared<P>(
  own: P | null | undefined,
  shared: P | undefined,
): P | undefined {
  return own === undefined ? shared : (own ?? undefined);
}

/** The own tools that are set or "Not set" (`null`), under their keys. */
export function ownInputProbeFields<P>(
  probes: Partial<Record<OwnInputProbeKey, P | null>> | undefined,
): Partial<Record<OwnInputProbeKey, P | null>> {
  return Object.fromEntries(
    OWN_INPUT_PROBES.flatMap(({ key }) =>
      probes?.[key] !== undefined ? [[key, probes[key]]] : [],
    ),
  );
}
