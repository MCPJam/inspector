import type { EvalTraceSpan } from "@/shared/eval-trace";
import { formatBackendStepSpanId } from "../services/evals/eval-trace-capture";

export function pendingApprovalSpan({
  promptIndex,
  stepIndex,
  toolCallId,
  toolName,
  serverId,
  connectionId,
  approvalMs,
}: {
  promptIndex: number;
  stepIndex: number;
  toolCallId: string;
  toolName: string;
  serverId: string;
  connectionId?: string;
  approvalMs: number;
}): EvalTraceSpan {
  return {
    id: `backend-tool-approval-${toolCallId}`,
    parentId: formatBackendStepSpanId(promptIndex, stepIndex),
    name: toolName,
    category: "tool",
    promptIndex,
    stepIndex,
    toolCallId,
    toolName,
    toolOrigin: "mcp",
    serverId,
    ...(connectionId ? { connectionId } : {}),
    status: "ok",
    pause: { reason: "approval", paused: true },
    startMs: approvalMs,
    endMs: approvalMs,
  };
}
