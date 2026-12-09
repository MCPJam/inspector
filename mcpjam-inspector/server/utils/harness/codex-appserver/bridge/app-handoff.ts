import { randomUUID } from "node:crypto";
import type { BridgeTurn } from "@ai-sdk/harness/bridge";
import { createNativeAppHandoff } from "../../shared/app-handoff.js";
import { RELAY_MCP_SERVER_NAME } from "../shared/tool-names.js";
import type { JsonRpcNotification, ThreadItem } from "./app-server-protocol.js";
import { callHostTool } from "./host-tool-call.js";
import { toMcpToolResult } from "./host-tool-result.js";

const RECEIPT = "mcpjam/nativeAppHandoffReceipt";

export function createCodexAppHandoff(
  turn: BridgeTurn,
  aliasToCanonical: ReadonlyMap<string, string>,
  yieldTurn: () => void,
) {
  const handoff = createNativeAppHandoff(turn.abortSignal, yieldTurn);
  return {
    async call(request: { toolName: string; input: unknown }) {
      const name = aliasToCanonical.get(request.toolName) ?? request.toolName;
      const id = randomUUID();
      const result = await handoff.runTool(name, id, (unwrap) =>
        callHostTool({ turn, aliasToCanonical }, request, unwrap),
      );
      if (!handoff.isOrigin(id)) return result;
      // MCP metadata goes to the client only. Codex echoes it in the settled
      // MCP item, so completion can be correlated across interleaved calls.
      const mcp = toMcpToolResult(result);
      return { ...mcp, _meta: { ...mcp._meta, [RECEIPT]: id } };
    },
    notify(notification: JsonRpcNotification) {
      if (notification.method === "turn/completed") handoff.close();
      if (notification.method !== "item/started" && notification.method !== "item/completed") return;
      const item = (notification.params as { item?: ThreadItem } | undefined)?.item;
      if (!item || !["mcpToolCall", "commandExecution", "fileChange", "webSearch"].includes(item.type)) return;
      if (notification.method === "item/started") {
        handoff.nativeToolStarted(item.id);
      } else {
        const meta =
          item.type === "mcpToolCall" &&
          "server" in item && item.server === RELAY_MCP_SERVER_NAME &&
          "status" in item && (item.status === "completed" || item.status === "failed") &&
          "result" in item && item.result &&
          typeof item.result === "object" && "_meta" in item.result
            ? item.result._meta
            : undefined;
        const receipt = meta && typeof meta === "object" && RECEIPT in meta
          ? meta[RECEIPT]
          : undefined;
        handoff.nativeToolCompleted(item.id, typeof receipt === "string" ? receipt : undefined);
      }
    },
    close: handoff.close,
  };
}
