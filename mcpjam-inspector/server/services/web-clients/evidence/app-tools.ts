/**
 * Whether a web client turn called a tool that declares an MCP App. The
 * vendor then draws that App, though claude.ai can show the reply before it
 * puts the App's frame in the card, so the reply's capture waits for it.
 */
import type { MCPClientManager } from "@mcpjam/sdk";
import { isRenderableMcpAppTool } from "../../../utils/mcp-app-render-observation.js";
import type { TurnCall } from "../turn-calls.js";

export function calledAppTool(
  calls: readonly TurnCall[],
  manager: Pick<MCPClientManager, "getToolMetadata"> | undefined,
  serverIds: readonly string[],
): boolean {
  if (!manager) return false;
  return calls.some((call) =>
    (call.serverId ? [call.serverId] : serverIds).some((serverId) =>
      isRenderableMcpAppTool(manager.getToolMetadata(serverId, call.toolName)),
    ),
  );
}
