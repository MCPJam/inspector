export const MCP_RESOURCE_TOOL_NAMES = [
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
] as const;

export type McpResourceToolName = (typeof MCP_RESOURCE_TOOL_NAMES)[number];

const MCP_RESOURCE_TOOL_NAME_SET: ReadonlySet<string> = new Set(
  MCP_RESOURCE_TOOL_NAMES,
);

export function isMcpResourceToolName(
  name: string,
): name is McpResourceToolName {
  return MCP_RESOURCE_TOOL_NAME_SET.has(name);
}

/** Which MCP resource tools a client's model gets. */
export interface ModelResourcesPolicy {
  list: boolean;
  templates: boolean;
  read: boolean;
  omitUiFromLists: boolean;
}

/**
 * The client's `mcpProfile.modelResources`. A client without the setting gets
 * every resource tool, as MCPJam behaves today. Once it is set, each operation
 * needs an explicit `true`, and `ui://` entries stay hidden unless
 * `omitUiFromLists` is `false`.
 */
export function modelResourcesPolicyFromMcpProfile(
  mcpProfile: unknown,
): ModelResourcesPolicy {
  const setting =
    mcpProfile !== null && typeof mcpProfile === "object"
      ? (mcpProfile as { modelResources?: unknown }).modelResources
      : undefined;
  if (setting === undefined || setting === null) {
    return { list: true, templates: true, read: true, omitUiFromLists: true };
  }
  const saved = setting as Partial<Record<keyof ModelResourcesPolicy, unknown>>;
  return {
    list: saved.list === true,
    templates: saved.templates === true,
    read: saved.read === true,
    omitUiFromLists: saved.omitUiFromLists !== false,
  };
}

/** Cap on serialized built-in tool output before it reaches model context. */
export const MODEL_OUTPUT_CAP = 24_000;

const HALF_MODEL_OUTPUT_CAP = MODEL_OUTPUT_CAP / 2;

export function isUiResourceUri(uri: string): boolean {
  return uri.toLowerCase().startsWith("ui://");
}

/** Whether the model's lists show this URI. A hidden one can still be read. */
export function isListedForModel(
  uri: string,
  policy: ModelResourcesPolicy,
): boolean {
  return !policy.omitUiFromLists || !isUiResourceUri(uri);
}

export interface TruncatedModelOutput {
  truncated: true;
  totalChars: number;
  preview: string;
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

/**
 * Pass small results through untouched; large ones keep the first and last
 * 12,000 characters with a notice in between so neither head nor tail is lost
 * and no UTF-16 surrogate pair is split at either cut boundary.
 */
export function truncateMiddleForModel(value: unknown): unknown {
  let json: string;
  try {
    json = JSON.stringify(value) ?? "null";
  } catch {
    return { error: "Result could not be serialized." };
  }
  if (json.length <= MODEL_OUTPUT_CAP) return value;

  let headEnd = HALF_MODEL_OUTPUT_CAP;
  if (headEnd > 0 && isHighSurrogate(json.charCodeAt(headEnd - 1))) {
    headEnd -= 1;
  }

  let tailStart = json.length - HALF_MODEL_OUTPUT_CAP;
  if (tailStart < json.length && isLowSurrogate(json.charCodeAt(tailStart))) {
    tailStart += 1;
  }

  const omitted = tailStart - headEnd;
  return {
    truncated: true,
    totalChars: json.length,
    preview: `${json.slice(0, headEnd)}…${omitted} chars truncated…${json.slice(tailStart)}`,
  } satisfies TruncatedModelOutput;
}

export function isTruncatedForModel(
  output: unknown,
): output is TruncatedModelOutput {
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return false;
  }
  const record = output as Record<string, unknown>;
  return (
    record.truncated === true &&
    typeof record.totalChars === "number" &&
    Number.isFinite(record.totalChars) &&
    typeof record.preview === "string"
  );
}
