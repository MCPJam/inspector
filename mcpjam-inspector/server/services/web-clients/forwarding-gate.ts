import { reportRouteFailure } from "../../utils/route-error-report.js";
import {
  isRecord,
  type RpcMessage,
  type RpcRequest,
} from "./forwarding-wire.js";
import type { TurnWindow, TurnWindowStore } from "./turn-windows.js";

const SOURCE = "web-clients.forwarding";

export const GATE_COPY = {
  noTurn:
    "No MCPJam run is using this connector, so the tool call was not sent. Start a run in MCPJam, then send the prompt again.",
  denied:
    "MCPJam's tool approval did not allow this call, so it was not sent. Change the approval in MCPJam, then send the prompt again.",
  approvalFailed:
    "MCPJam could not check this tool call, so it was not sent. Send the prompt again.",
  noToolName:
    "This tool call names no tool, so it was not sent. Send it again with a tool name.",
} as const;

export function paramsOf(message: RpcMessage): Record<string, unknown> {
  return isRecord(message.params) ? message.params : {};
}

/** claude.ai's id for the model's tool use, on every call it makes. */
export function toolUseIdOf(
  params: Record<string, unknown>,
): string | undefined {
  const value = isRecord(params._meta)
    ? params._meta["claudecode/toolUseId"]
    : undefined;
  return typeof value === "string" && value ? value : undefined;
}

/** Undefined when the call may go; otherwise the reason it may not. */
export async function decide(
  turns: TurnWindowStore,
  connectorId: string,
  window: TurnWindow | undefined,
  call: RpcRequest,
  userId: string | undefined,
): Promise<string | undefined> {
  if (!window) return GATE_COPY.noTurn;
  const params = paramsOf(call);
  if (typeof params.name !== "string" || !params.name)
    return GATE_COPY.noToolName;
  const toolUseId = toolUseIdOf(params);
  let decision;
  try {
    decision = await window.approve({
      connectorId,
      turnId: window.turnId,
      jsonrpcId: call.id,
      toolName: params.name,
      arguments: params.arguments,
      ...(toolUseId ? { toolUseId } : {}),
      ...(userId ? { userId } : {}),
    });
  } catch (error) {
    reportRouteFailure("Web connector tool approval failed", error, {
      source: SOURCE,
      hop: "mcpjam_internal",
    });
    return GATE_COPY.approvalFailed;
  }
  if (!decision.allow) return decision.reason.trim() || GATE_COPY.denied;
  // The turn may have ended while the approval was pending.
  return turns.active(connectorId)?.turnId === window.turnId
    ? undefined
    : GATE_COPY.noTurn;
}
