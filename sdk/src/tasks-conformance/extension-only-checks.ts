import { NEW_MCP_TASKS_CHECK_IDS } from "../conformance-new-check-ids.js";
import { TASKS_CHECK_SOURCES } from "../conformance-sources.js";
import type { MCPServerConfig } from "../mcp-client-manager/index.js";
import { notApplicable } from "./metadata.js";
import type { MCPTasksCheckId, MCPTasksCheckResult } from "./types.js";

/** The first protocol version that carries the tasks extension. */
const FIRST_EXTENSION_VERSION = "2026-07-28";

/**
 * The verdict for a check that exists only on the tasks extension when the
 * run is pinned to an earlier protocol version, or `undefined` when the
 * check could apply.
 *
 * A run normally learns its wire from the connection. When the connection is
 * refused (a login wall), the pin still says the extension cannot be there,
 * so the check is not applicable instead of "could not run".
 *
 * Only the checks behind the `conformance-new-checks` flag are judged here:
 * the verdicts of the checks already in the main list stay as they are.
 */
export function notApplicableOnPinnedVersion(
  id: MCPTasksCheckId,
  serverConfig: MCPServerConfig
): MCPTasksCheckResult | undefined {
  if (!NEW_MCP_TASKS_CHECK_IDS.some((check) => check === id)) return undefined;
  if ("legacy" in TASKS_CHECK_SOURCES[id]) return undefined;
  const pinned =
    "mcpProtocolVersion" in serverConfig
      ? serverConfig.mcpProtocolVersion
      : undefined;
  // Protocol versions are ISO dates, so they sort as text.
  if (typeof pinned !== "string" || pinned >= FIRST_EXTENSION_VERSION) {
    return undefined;
  }
  return notApplicable(id, "check applies to the extension wire only");
}
