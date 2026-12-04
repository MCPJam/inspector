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

/** A tool call paused on an elicitation, waiting for the user's answer. */
export type ActiveElicitation = PendingToolExecutionResult & {
  request: ElicitRequest["params"];
  timestamp: string;
};

export function matchesElicitationExecution(
  active: ActiveElicitation | null,
  execution: ToolExecutionContext | undefined,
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
