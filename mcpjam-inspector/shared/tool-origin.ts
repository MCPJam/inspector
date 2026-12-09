export type ToolOrigin = "mcp" | "native" | "builtin" | "unknown";

/** MCP identity takes precedence over runtime or built-in name collisions. */
export function toolOrigin(
  toolName: string,
  tool: { _serverId?: unknown; _toolOrigin?: unknown } = {},
): ToolOrigin {
  if (
    (typeof tool._serverId === "string" && tool._serverId.length > 0) ||
    toolName.startsWith("mcp__")
  )
    return "mcp";
  return tool._toolOrigin === "builtin" || tool._toolOrigin === "native"
    ? tool._toolOrigin
    : "unknown";
}

export function harnessToolOrigin(input: {
  rawToolName: string;
  toolName: string;
  serverId?: string;
  /**
   * The harness's own id. A harness names its own tools `mcp__<id>__…` (Codex
   * lists and reads MCP resources that way), so such a name with no server is
   * the client's tool, not a server's.
   */
  harnessId?: string;
  hostTools: Record<string, unknown>;
  nativeTools: readonly { key: string; name?: string; commonName?: string }[];
}): ToolOrigin {
  const { rawToolName, toolName, serverId, hostTools, nativeTools } = input;
  if (serverId) return "mcp";
  if (input.harnessId && rawToolName.startsWith(`mcp__${input.harnessId}__`))
    return "native";
  if (rawToolName.startsWith("mcp__")) return "mcp";
  const hostTool = hostTools[rawToolName];
  if (hostTool && typeof hostTool === "object") {
    const origin = toolOrigin(rawToolName, hostTool);
    if (origin !== "unknown") return origin;
  }
  const normalizedName = toolName.toLowerCase();
  return nativeTools.some((tool) =>
    [tool.key, tool.name, tool.commonName].some(
      name => name?.toLowerCase() === normalizedName,
    ),
  )
    ? "native"
    : "unknown";
}
