import type { MCPClientManager } from "@mcpjam/sdk";
import type { UncertainWrite } from "@/shared/eval-uncertain-writes";
import type {
  MCPJamToolCallEvent,
  MCPJamToolResultEvent,
} from "../../utils/mcpjam-stream-handler.js";

type DispatchedCall = {
  toolName: string;
  arguments: Record<string, unknown>;
  toolCallId: string;
};

/**
 * The tool calls one harness turn dispatched, kept for a cancel.
 *
 * A cancelled turn returns no trace, so without this record the iteration
 * shows no calls even when a write reached its server. Every real client
 * harness reports each call through the engine's `onToolCall` before it runs
 * and its result through `onToolResult`; a call with no result when the turn
 * stops has an unknown outcome.
 */
export function trackTurnCalls(
  manager: Pick<MCPClientManager, "getAllToolAnnotations">,
) {
  const calls = new Map<string, MCPJamToolCallEvent>();
  const settled = new Set<string>();
  // MCP tools are assumed to write unless the server declares them read-only.
  const declaresReadOnly = (serverId: string, toolName: string) =>
    manager.getAllToolAnnotations(serverId)[toolName]?.readOnlyHint === true;
  return {
    call(event: MCPJamToolCallEvent) {
      if (event.toolName) calls.set(event.toolCallId, event);
    },
    result(event: Pick<MCPJamToolResultEvent, "toolCallId">) {
      settled.add(event.toolCallId);
    },
    /** Every call the turn dispatched, and the MCP writes still open. */
    stopped(): { calls: DispatchedCall[]; uncertainWrites: UncertainWrite[] } {
      const dispatched = [...calls.values()];
      return {
        calls: dispatched.map((event) => ({
          toolName: event.toolName,
          arguments: (event.input ?? {}) as Record<string, unknown>,
          toolCallId: event.toolCallId,
        })),
        uncertainWrites: dispatched.flatMap((event) =>
          event.serverId &&
          !settled.has(event.toolCallId) &&
          !declaresReadOnly(event.serverId, event.toolName)
            ? [
                {
                  toolName: event.toolName,
                  serverId: event.serverId,
                  toolCallId: event.toolCallId,
                },
              ]
            : [],
        ),
      };
    },
  };
}
