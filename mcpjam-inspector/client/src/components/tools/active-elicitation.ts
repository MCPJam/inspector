import type { ElicitRequest, Tool } from "@modelcontextprotocol/client";
import type { TasksSupport } from "@/lib/apis/mcp-tasks-api";

export type ToolExecutionContext = {
  executionId?: string;
  requestId?: string;
  executionGeneration: number;
  serverId?: string;
  tasksWire: TasksSupport["wire"];
  toolName: string;
  outputSchema?: Tool["outputSchema"];
  scope?: string;
};

export type PendingToolExecutionResult = ToolExecutionContext & {
  executionId: string;
  requestId: string;
};

export type ElicitationExecutionIdentity = Pick<
  PendingToolExecutionResult,
  "executionId" | "requestId" | "executionGeneration"
>;

/** A tool call paused on an elicitation, waiting for the user's answer. */
export type ActiveElicitation = PendingToolExecutionResult & {
  request: ElicitRequest["params"];
  timestamp: string;
};

export function matchesElicitationExecution(
  active: ElicitationExecutionIdentity | null,
  execution: Partial<ElicitationExecutionIdentity> | undefined,
): boolean {
  return Boolean(
    active &&
      execution?.executionId &&
      execution.requestId &&
      active.executionId === execution.executionId &&
      active.requestId === execution.requestId &&
      active.executionGeneration === execution.executionGeneration,
  );
}
