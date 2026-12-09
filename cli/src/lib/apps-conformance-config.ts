import {
  MCP_APPS_CHECK_CATEGORIES,
  MCP_APPS_SELECTABLE_CHECK_IDS,
  NEW_MCP_APPS_CHECK_IDS,
  withoutHiddenCheckIds,
  isKnownProtocolVersion,
  type MCPAppsCheckCategory,
  type MCPAppsCheckId,
  type MCPAppsConformanceConfig,
  type McpProtocolVersion,
} from "@mcpjam/sdk";
import { parseServerConfig, type SharedServerTargetOptions } from "./server-config.js";
import { newChecksEnabled } from "./new-checks-flag.js";
import { usageError } from "./output.js";

const APPS_CHECK_IDS_BY_CATEGORY: Record<
  MCPAppsCheckCategory,
  readonly (MCPAppsCheckId | (typeof NEW_MCP_APPS_CHECK_IDS)[number])[]
> = {
  // The second is behind `conformance-new-checks`; it is dropped while off.
  tools: ["ui-tool-metadata-valid", "ui-tool-result-content-present"],
  resources: [
    "ui-listed-resources-valid",
    "ui-resources-readable",
    "ui-resource-mime-type-valid",
    "ui-resource-contents-valid",
    "ui-resource-meta-valid",
  ],
};

export interface AppsConformanceOptions extends SharedServerTargetOptions {
  category?: string[];
  checkId?: string[];
  protocolVersion?: string;
  /** Tools that are safe to call with no arguments. */
  fixtureTool?: string[];
}

function collectInvalidEntries(
  values: string[] | undefined,
  allowedValues: readonly string[],
): string[] {
  return (values ?? []).filter((value) => !allowedValues.includes(value));
}

export function buildAppsConformanceConfig(
  options: AppsConformanceOptions,
): MCPAppsConformanceConfig {
  const serverConfig = parseServerConfig(options);
  const categories = options.category?.filter(Boolean);
  const invalidCategories = collectInvalidEntries(
    categories,
    MCP_APPS_CHECK_CATEGORIES,
  );
  if (invalidCategories.length > 0) {
    throw usageError(
      invalidCategories.length === 1
        ? `Unknown category: ${invalidCategories[0]}`
        : `Unknown categories: ${invalidCategories.join(", ")}`,
    );
  }

  const checkIds = options.checkId?.filter(Boolean);
  const newChecks = newChecksEnabled();
  const invalidCheckIds = collectInvalidEntries(checkIds, [
    ...MCP_APPS_SELECTABLE_CHECK_IDS,
    ...(newChecks ? NEW_MCP_APPS_CHECK_IDS : []),
  ]);
  if (invalidCheckIds.length > 0) {
    throw usageError(
      `Unknown check id${
        invalidCheckIds.length === 1 ? "" : "s"
      }: ${invalidCheckIds.join(", ")}`,
    );
  }

  const resolvedCheckIds =
    checkIds && checkIds.length > 0
      ? checkIds
      : categories && categories.length > 0
      ? withoutHiddenCheckIds(
          Array.from(
            new Set(
              categories.flatMap(
                (category) =>
                  APPS_CHECK_IDS_BY_CATEGORY[category as MCPAppsCheckCategory],
              ),
            ),
          ),
          NEW_MCP_APPS_CHECK_IDS,
          newChecks,
        )
      : undefined;

  const trimmedProtocolVersion = options.protocolVersion?.trim();
  let mcpProtocolVersion: McpProtocolVersion | undefined;
  if (trimmedProtocolVersion) {
    if (!isKnownProtocolVersion(trimmedProtocolVersion)) {
      throw usageError(`Unknown --protocol-version: ${trimmedProtocolVersion}`);
    }
    if (!("url" in serverConfig) || !serverConfig.url) {
      throw usageError(
        "--protocol-version can only be used with an HTTP target (--url).",
      );
    }
    mcpProtocolVersion = trimmedProtocolVersion;
  }

  const fixtureTools = (options.fixtureTool ?? [])
    .map((name) => name.trim())
    .filter(Boolean);
  if (fixtureTools.length > 0 && !newChecks) {
    throw usageError("Unknown option: --fixture-tool");
  }

  return {
    ...serverConfig,
    ...(mcpProtocolVersion ? { mcpProtocolVersion } : {}),
    ...(fixtureTools.length > 0
      ? {
          fixtures: {
            toolCalls: fixtureTools.map((toolName) => ({ toolName })),
          },
        }
      : {}),
    ...(resolvedCheckIds && resolvedCheckIds.length > 0
      ? { checkIds: resolvedCheckIds as MCPAppsConformanceConfig["checkIds"] }
      : {}),
  };
}
