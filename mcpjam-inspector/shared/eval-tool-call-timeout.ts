import type { ResolvedExecutionBudgets } from "@mcpjam/sdk/contract";
import { parseConnectionKey } from "./connection-key";

export type ToolCallTimeoutForServer = (serverId: string) => number;

/** Leave unauthored and older runs on the connection's request timeout. */
export function evalToolCallTimeoutForServer(
  budgets: ResolvedExecutionBudgets,
  requestTimeoutByServerId?: Readonly<Record<string, number>>,
): ToolCallTimeoutForServer | undefined {
  const timeout = budgets.toolCallTimeoutMs;
  if (budgets.sources.toolCallTimeoutMs !== "authored" || !isRequestTimeoutMs(timeout)) {
    return undefined;
  }

  return (serverId) => {
    const { serverKey } = parseConnectionKey(serverId);
    const direct = requestTimeoutByServerId?.[serverId];
    if (isRequestTimeoutMs(direct)) return direct;
    const override = requestTimeoutByServerId?.[serverKey];
    return isRequestTimeoutMs(override) ? override : timeout;
  };
}

export function isRequestTimeoutMs(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
