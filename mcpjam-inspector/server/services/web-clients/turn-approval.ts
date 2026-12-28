import { randomUUID } from "node:crypto";
import {
  decideToolPolicyFromSnapshot,
  type ToolPolicySnapshot,
} from "@mcpjam/sdk/contract";
import { SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import { HARNESS_POLICY_BLOCK_TEXT_PREFIX } from "../../utils/harness/harness-proxy-policy-enforcement.js";
import type {
  WebTurnApproval,
  WebTurnToolPolicy,
} from "./run-web-client-turn.js";
import type { ApprovalDecision, ToolCallRequest } from "./turn-windows.js";

/** A call on a connector the turn can't place under a server has no decision. */
const NO_DECISION: ToolPolicySnapshot = {
  mode: "default",
  denied: {},
  known: [],
  unknownTool: "deny",
};

/**
 * The turn's approval gate as the forwarding endpoint calls it. The run's
 * tool policy decides first, whatever the switch says, by the lookup the
 * harness proxy makes, and a refusal reads as the proxy's does.
 */
export function webTurnApprover(
  approval: WebTurnApproval,
  policy?: WebTurnToolPolicy & {
    serverOf: (connectorId: string) => string | undefined;
  },
): (call: ToolCallRequest) => Promise<ApprovalDecision> {
  return async (call) => {
    if (policy) {
      const serverId = policy.serverOf(call.connectorId);
      const snapshot =
        serverId === undefined
          ? NO_DECISION
          : Object.hasOwn(policy.snapshots, serverId)
            ? policy.snapshots[serverId]
            : undefined;
      const decided =
        snapshot &&
        decideToolPolicyFromSnapshot({ snapshot, toolName: call.toolName });
      if (decided && !decided.allowed) {
        policy.onBlock?.({
          toolName: call.toolName,
          reason: decided.reason,
          classification: decided.classification,
          at: Date.now(),
          // The grade leaves a refused call out by this id. ChatGPT sends
          // none, so the refusal names the call, and the transcript's call
          // takes the same id (`matchWebToolCalls`).
          toolCallId: call.toolUseId ?? `web-blocked-${randomUUID()}`,
          ...(serverId ? { serverId } : {}),
        });
        return {
          allow: false,
          reason: `${HARNESS_POLICY_BLOCK_TEXT_PREFIX}${decided.reason}`,
          refusal: "policy_denied",
        };
      }
    }
    // An MCP server's tools sit at the `setting` floor: the switch decides.
    if (!approval.requireToolApproval) return { allow: true };
    if (approval.answer === "deny") {
      return {
        allow: false,
        reason: SYNTHETIC_SESSION_APPROVAL_DENIAL,
        refusal: "approval_required",
      };
    }
    return {
      allow: false,
      reason:
        "This tool call needs a person's approval, and nobody can answer during this run.",
      refusal: "approval_required",
    };
  };
}
