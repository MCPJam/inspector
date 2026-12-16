import { AsyncLocalStorage } from "node:async_hooks";
import type { ConnectionToolMetadata } from "@mcpjam/sdk";

export type NativeMcpApprovalDriver = (request: {
  serverId: string;
  toolName: string;
  invocationId: string;
  input: unknown;
  connectionForInput?: ConnectionToolMetadata["_connectionForInput"];
  unboundProxy?: boolean;
  signal?: AbortSignal;
}) => Promise<boolean | "denied">;

const scope = new AsyncLocalStorage<NativeMcpApprovalDriver | undefined>();

export function withNativeMcpApprovalDriver<T>(driver: NativeMcpApprovalDriver | undefined, run: () => T): T {
  return scope.run(driver, run);
}

export function nativeMcpApprovalDriver(): NativeMcpApprovalDriver | undefined {
  return scope.getStore();
}
