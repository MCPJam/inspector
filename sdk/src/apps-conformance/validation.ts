import {
  getDefaultClientCapabilities,
  mergeClientCapabilities,
  MCP_UI_EXTENSION_ID,
  MCP_UI_RESOURCE_MIME_TYPE,
  type MCPServerConfig,
} from "../mcp-client-manager/index.js";
import {
  NEW_MCP_APPS_CHECK_IDS,
  isVisibleCheckId,
} from "../conformance-new-checks.js";
import {
  MCP_APPS_CHECK_IDS,
  type MCPAppsCheckId,
  type MCPAppsConformanceConfig,
  type NormalizedMCPAppsConformanceConfig,
} from "./types.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeCheckIds(
  checkIds: MCPAppsConformanceConfig["checkIds"],
  newChecks: boolean
): MCPAppsCheckId[] | undefined {
  if (!checkIds || checkIds.length === 0) {
    return undefined;
  }

  const selected = new Set(checkIds);
  if (selected.has("ui-tools-present")) {
    console.warn(
      "Skipping retired Apps check ui-tools-present. UI tool counts are available in discovery."
    );
  }
  const normalized = Array.from(selected).filter(
    (id) => id !== "ui-tools-present"
  );
  for (const checkId of normalized) {
    // A check behind the flag is unknown while the flag is off.
    if (
      !isVisibleCheckId(
        checkId,
        MCP_APPS_CHECK_IDS,
        NEW_MCP_APPS_CHECK_IDS,
        newChecks
      )
    ) {
      throw new Error(`Unknown MCP Apps conformance check id: ${checkId}`);
    }
  }

  return normalized;
}

/**
 * The operator's safe-to-call tools. A blank name or arguments that are not
 * an object are refused, not dropped: a fixture that vanished would turn its
 * check into a skip that reads as "the server has nothing to test".
 */
function normalizeFixtures(
  fixtures: MCPAppsConformanceConfig["fixtures"]
): NormalizedMCPAppsConformanceConfig["fixtures"] {
  const toolCalls = (fixtures?.toolCalls ?? []).map((entry, index) => {
    const toolName =
      typeof entry?.toolName === "string" ? entry.toolName.trim() : "";
    if (!toolName) {
      throw new Error(
        `MCP Apps conformance fixtures.toolCalls[${index}] requires a non-empty toolName`
      );
    }
    if (entry.arguments !== undefined && !isPlainObject(entry.arguments)) {
      throw new Error(
        `MCP Apps conformance fixtures.toolCalls[${index}].arguments must be an object`
      );
    }
    return {
      toolName,
      ...(entry.arguments ? { arguments: entry.arguments } : {}),
    };
  });
  return { toolCalls };
}

function deriveTarget(config: MCPServerConfig): string {
  return ("url" in config ? config.url : config.command) ?? "";
}

function ensureUiCapability(config: MCPServerConfig): MCPServerConfig {
  if (!("clientCapabilities" in config) || !config.clientCapabilities) {
    return config;
  }

  const mergedCapabilities = mergeClientCapabilities(
    getDefaultClientCapabilities(),
    config.clientCapabilities
  );

  const capabilityRecord = mergedCapabilities as Record<string, unknown>;
  const extensions = isPlainObject(capabilityRecord.extensions)
    ? { ...capabilityRecord.extensions }
    : {};
  const uiExtension = isPlainObject(extensions[MCP_UI_EXTENSION_ID])
    ? { ...(extensions[MCP_UI_EXTENSION_ID] as Record<string, unknown>) }
    : {};
  const existingMimeTypes = Array.isArray(uiExtension.mimeTypes)
    ? uiExtension.mimeTypes.filter(
        (value): value is string =>
          typeof value === "string" && value.trim().length > 0
      )
    : [];

  extensions[MCP_UI_EXTENSION_ID] = {
    ...uiExtension,
    mimeTypes: [
      MCP_UI_RESOURCE_MIME_TYPE,
      ...existingMimeTypes.filter(
        (value) => value !== MCP_UI_RESOURCE_MIME_TYPE
      ),
    ],
  };

  return {
    ...config,
    clientCapabilities: {
      ...(mergedCapabilities as Record<string, unknown>),
      extensions,
    } as MCPServerConfig["clientCapabilities"],
  };
}

export function normalizeMCPAppsConformanceConfig(
  config: MCPAppsConformanceConfig
): NormalizedMCPAppsConformanceConfig {
  // The usage-ping flag is the runner's, not the client's: keep it out of
  // the server config every connection is built from.
  const {
    checkIds,
    fixtures,
    signal,
    __suppressTelemetry: _suppressTelemetry,
    __newChecks,
    ...serverConfig
  } = config;
  const normalizedServerConfig = ensureUiCapability(
    serverConfig as MCPServerConfig
  );
  const target = deriveTarget(normalizedServerConfig).trim();

  if (!target) {
    throw new Error("MCP Apps conformance config requires a target");
  }

  return {
    serverConfig: normalizedServerConfig,
    signal,
    target,
    timeout: normalizedServerConfig.timeout ?? 30_000,
    ...(__newChecks === true ? { newChecks: true } : {}),
    checkIds: normalizeCheckIds(checkIds, __newChecks === true),
    fixtures: normalizeFixtures(fixtures),
  };
}
