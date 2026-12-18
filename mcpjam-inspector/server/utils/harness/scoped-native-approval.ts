import { AsyncLocalStorage } from "node:async_hooks";
import type { ConnectionToolMetadata } from "@mcpjam/sdk";
import type { ApprovalTiming } from "./qa-native-approval.js";

export type NativeMcpApprovalDriver = (request: {
  serverId: string;
  toolName: string;
  invocationId: string;
  input: unknown;
  connectionForInput?: ConnectionToolMetadata["_connectionForInput"];
  signal?: AbortSignal;
  timing?: ApprovalTiming;
}) => Promise<boolean | "denied">;

const scope = new AsyncLocalStorage<{
  driver?: NativeMcpApprovalDriver;
  startTiming?: () => ApprovalTiming;
}>();

export function withNativeMcpApprovalDriver<T>(
  driver: NativeMcpApprovalDriver | undefined,
  run: () => T,
  startTiming?: () => ApprovalTiming,
): T {
  return scope.run({ driver, startTiming }, run);
}

export function nativeMcpApprovalDriver(): NativeMcpApprovalDriver | undefined {
  return scope.getStore()?.driver;
}

export function nativeApprovalTimings() {
  return scope.getStore()?.startTiming;
}
