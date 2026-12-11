/**
 * The checks that have their own tool next to a shared one, like S005's
 * `loggingCapabilityProbe` next to `logProbe`: S501 and S500 next to the
 * shared `inputRequiredProbe`, S128, S129 and S124 next to the output check's
 * `toolCallProbe`. Each own tool is saved with the server in Convex; without
 * one, the check calls the shared tool.
 */
import type { MCPCheckId } from "@mcpjam/sdk/browser";

/** S501, which has its own input tool next to the shared one. */
export const SERVER_REQUESTS_CHECK: MCPCheckId =
  "modern-server-requests-use-mrtr";
/** S500, which has its own input tool next to the shared one. */
export const INPUT_REQUEST_KEYS_CHECK: MCPCheckId =
  "modern-input-request-keys-unique";
/** S128, which sends one tool call with no Mcp-Name header, with its own tool. */
export const MISSING_NAME_HEADER_ERROR_CODE_CHECK: MCPCheckId =
  "modern-missing-name-header-error-code";
/** S129, which sends one tool call with no Mcp-Name header, with its own tool. */
export const MISSING_NAME_HEADER_STATUS_CHECK: MCPCheckId =
  "modern-missing-name-header-status";
/** S124, which sends one tool call with a mismatched Mcp-Param header, with its own tool. */
export const PARAM_HEADER_MISMATCH_REJECTED_CHECK: MCPCheckId =
  "modern-param-header-mismatch-rejected";

/** Each check with its own tool, and the probe key that holds it. */
export const OWN_INPUT_PROBES = [
  { checkId: SERVER_REQUESTS_CHECK, key: "serverRequestsProbe" },
  { checkId: INPUT_REQUEST_KEYS_CHECK, key: "inputRequestKeysProbe" },
  {
    checkId: MISSING_NAME_HEADER_ERROR_CODE_CHECK,
    key: "missingNameHeaderErrorCodeProbe",
  },
  {
    checkId: MISSING_NAME_HEADER_STATUS_CHECK,
    key: "missingNameHeaderStatusProbe",
  },
  {
    checkId: PARAM_HEADER_MISMATCH_REJECTED_CHECK,
    key: "paramHeaderMismatchRejectedProbe",
  },
] as const;

export type OwnInputProbeKey = (typeof OWN_INPUT_PROBES)[number]["key"];

/** The probe key of a check's own input tool, if it has one. */
export function ownInputProbeKey(checkId: string): OwnInputProbeKey | undefined {
  return OWN_INPUT_PROBES.find((own) => own.checkId === checkId)?.key;
}

/** Only the own input tools that are set, under their probe keys. */
export function ownInputProbeFields<P>(
  probes: Partial<Record<OwnInputProbeKey, P>> | undefined,
): Partial<Record<OwnInputProbeKey, P>> {
  return Object.fromEntries(
    OWN_INPUT_PROBES.flatMap(({ key }) =>
      probes?.[key] ? [[key, probes[key]]] : [],
    ),
  );
}
