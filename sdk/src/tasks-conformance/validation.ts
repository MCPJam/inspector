import { validateTaskOverrides } from "./plan.js";
import {
  NEW_MCP_TASKS_CHECK_IDS,
  isVisibleCheckId,
} from "../conformance-new-checks.js";
import type { MCPServerConfig } from "../mcp-client-manager/index.js";
import {
  MCP_TASKS_CHECK_IDS,
  MCP_TASKS_READINESS_IDS,
  REMOVED_MCP_TASKS_CHECK_IDS,
  RENAMED_MCP_TASKS_CHECK_IDS,
  type MCPTasksCheckId,
  type MCPTasksConformanceConfig,
  type MCPTasksReadinessId,
  type NormalizedMCPTasksConformanceConfig,
} from "./types.js";

function normalizeCheckIds(
  checkIds: MCPTasksConformanceConfig["checkIds"],
  newChecks: boolean
): MCPTasksCheckId[] | undefined {
  if (!checkIds || checkIds.length === 0) {
    return undefined;
  }

  // A removed id runs nothing. A list of ONLY removed ids has nothing left to
  // run, and an emptied list would run every check instead, so it is refused
  // with the reason the check went away.
  const kept = checkIds.filter(
    (id) => !Object.hasOwn(REMOVED_MCP_TASKS_CHECK_IDS, id)
  );
  if (kept.length === 0) {
    const id = checkIds[0] as keyof typeof REMOVED_MCP_TASKS_CHECK_IDS;
    throw new Error(
      `MCP Tasks conformance check ${id} was removed and nothing runs in its place. ${REMOVED_MCP_TASKS_CHECK_IDS[id]} Pick another check, or leave checkIds out to run every check.`
    );
  }

  // A renamed id runs under its current name.
  const normalized = Array.from(
    new Set(
      kept.map((id) =>
        Object.hasOwn(RENAMED_MCP_TASKS_CHECK_IDS, id)
          ? RENAMED_MCP_TASKS_CHECK_IDS[
              id as keyof typeof RENAMED_MCP_TASKS_CHECK_IDS
            ]
          : (id as MCPTasksCheckId)
      )
    )
  );
  for (const checkId of normalized) {
    // A check behind the flag is unknown while the flag is off.
    if (
      !isVisibleCheckId(
        checkId,
        MCP_TASKS_CHECK_IDS,
        NEW_MCP_TASKS_CHECK_IDS,
        newChecks
      )
    ) {
      throw new Error(`Unknown MCP Tasks conformance check id: ${checkId}`);
    }
  }

  return normalized;
}

/** Unlike check ids, an empty list stays empty: it means no advice at all. */
function normalizeReadinessIds(
  readinessIds: MCPTasksReadinessId[]
): MCPTasksReadinessId[] {
  const normalized = Array.from(new Set(readinessIds));
  for (const readinessId of normalized) {
    if (!MCP_TASKS_READINESS_IDS.includes(readinessId)) {
      throw new Error(`Unknown MCP Tasks readiness id: ${readinessId}`);
    }
  }

  return normalized;
}

function deriveTarget(config: MCPServerConfig): string {
  return ("url" in config ? config.url : config.command) ?? "";
}

export function normalizeMCPTasksConformanceConfig(
  config: MCPTasksConformanceConfig
): NormalizedMCPTasksConformanceConfig {
  const {
    signal,
    checkIds,
    readinessIds,
    checkOverrides,
    toolName,
    toolArguments,
    pollTimeoutMs,
    inputResponses,
    // The runner's usage-ping flag, kept out of the server config.
    __suppressTelemetry: _suppressTelemetry,
    __newChecks,
    ...rest
  } = config;
  const serverConfig = rest as MCPServerConfig;
  const target = deriveTarget(serverConfig).trim();

  if (!target) {
    throw new Error("MCP Tasks conformance config requires a target");
  }

  return {
    signal,
    serverConfig,
    target,
    timeout: serverConfig.timeout ?? 30_000,
    pollTimeoutMs: pollTimeoutMs ?? 30_000,
    ...(__newChecks === true ? { newChecks: true } : {}),
    checkIds: normalizeCheckIds(checkIds, __newChecks === true),
    ...(readinessIds !== undefined
      ? { readinessIds: normalizeReadinessIds(readinessIds) }
      : {}),
    ...(checkOverrides
      ? { checkOverrides: validateTaskOverrides(checkOverrides) }
      : {}),
    ...(toolName ? { toolName } : {}),
    ...(toolArguments ? { toolArguments } : {}),
    ...(inputResponses ? { inputResponses } : {}),
  };
}
