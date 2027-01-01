import { isAuthorizationRefusal } from "../conformance-authorization.js";
import { NEW_MCP_TASKS_CHECK_IDS } from "../conformance-new-check-ids.js";
import { isNewCheckId } from "../conformance-new-checks.js";
import {
  TASKS_CHECK_SOURCES,
  type ConformanceCheckSource,
} from "../conformance-sources.js";
import type { MCPServerConfig } from "../mcp-client-manager/index.js";
import { isTasksExtensionEra } from "../mcp-client-manager/tasks-dispatch.js";
import { notApplicable } from "./metadata.js";
import type { MCPTasksCheckId, MCPTasksCheckResult } from "./types.js";

/**
 * The verdict for a Tasks check that exists only on the tasks extension, when
 * the server refused the connection for credentials (a login wall) and the
 * run is pinned to a protocol version from before the extension. `undefined`
 * in every other case, and the caller keeps its own verdict.
 *
 * A run normally learns its wire from the connection. Behind a login wall it
 * cannot, but the pin still says the extension cannot be there, so the check
 * is not applicable (Skip) instead of "could not run" (Warning).
 *
 * `error` is what the connection threw. Anything but a refusal for
 * credentials (a refused connection, a timeout, a 403) says nothing about the
 * server's wire and stays the failure it is.
 *
 * Only the checks behind `conformance-new-checks` are judged here, and of
 * those only the ones whose source has no legacy link (see
 * `TASKS_CHECK_SOURCES`): the verdicts of the checks in the main list stay as
 * they are.
 */
export function notApplicableOnPinnedVersion(
  id: MCPTasksCheckId,
  serverConfig: MCPServerConfig,
  error: unknown
): MCPTasksCheckResult | undefined {
  if (!isAuthorizationRefusal(error)) return undefined;
  if (!isNewCheckId(id, NEW_MCP_TASKS_CHECK_IDS)) return undefined;
  const source: ConformanceCheckSource = TASKS_CHECK_SOURCES[id];
  if (source.legacy !== undefined) return undefined;
  const pinned =
    "mcpProtocolVersion" in serverConfig
      ? serverConfig.mcpProtocolVersion
      : undefined;
  if (pinned === undefined || isTasksExtensionEra(pinned)) return undefined;
  return notApplicable(id, "check applies to the extension wire only");
}
