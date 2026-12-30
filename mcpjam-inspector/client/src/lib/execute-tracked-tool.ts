import { executeToolApi, type TaskOptions } from "@/lib/apis/mcp-tools-api";
import { startToolRequest, type ToolRequestSource } from "./request-outcomes";

// A setup refusal never reaches dispatch. Retries within a call and hosted
// continuations share the first dispatch and its single terminal outcome.
export async function executeTrackedTool(
  source: ToolRequestSource,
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
        if (phase === "dispatch") finish ??= startToolRequest(source);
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
