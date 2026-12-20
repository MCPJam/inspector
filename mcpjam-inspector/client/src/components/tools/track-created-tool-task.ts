import type { ToolExecutionResponse } from "@/lib/apis/mcp-tools-api";
import { trackTask } from "@/lib/task-tracker";
import type { ToolExecutionContext } from "./active-elicitation";

export function trackCreatedToolTask(
  response: Extract<ToolExecutionResponse, { status: "task_created" }>,
  execution: ToolExecutionContext,
) {
  if (!execution.serverId) return;

  const { task } = response;
  trackTask({
    taskId: task.taskId,
    serverId: execution.serverId,
    wire:
      response.wire ??
      (execution.tasksWire === "none" ? "legacy" : execution.tasksWire),
    createdAt: task.createdAt,
    toolName: execution.toolName,
    primitiveType: "tool",
    primitiveName: execution.toolName,
    ...(execution.scope !== undefined ? { scope: execution.scope } : {}),
  });
}
