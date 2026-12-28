import { executeToolApi, type TaskOptions } from "@/lib/apis/mcp-tools-api";
import { startToolRequest } from "@/lib/request-outcomes";

// Only a manual Run owns telemetry. A setup refusal never reaches dispatch.
export async function executeManualTool(
  serverId: string,
  toolName: string,
  parameters: Record<string, unknown>,
  taskOptions?: TaskOptions,
  allowTaskResult?: boolean,
) {
  let finish: ReturnType<typeof startToolRequest> | undefined;
  try {
    const response = await executeToolApi(
      serverId,
      toolName,
      parameters,
      taskOptions,
      allowTaskResult,
      (phase) => {
        if (phase === "dispatch") finish = startToolRequest();
        else finish?.({ status: "cancelled" });
      },
    );
    finish?.(response);
    return response;
  } catch (error) {
    finish?.();
    throw error;
  }
}
