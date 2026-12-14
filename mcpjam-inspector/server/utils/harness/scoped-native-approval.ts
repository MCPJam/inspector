import { AsyncLocalStorage } from "node:async_hooks";

export type NativeMcpApprovalDriver = (request: {
  serverId: string;
  toolName: string;
  invocationId: string;
  input: unknown;
  signal?: AbortSignal;
}) => Promise<boolean | "denied">;

type PreapprovedToolsForServer = (serverId: string) => readonly string[];

const scope = new AsyncLocalStorage<{
  driver?: NativeMcpApprovalDriver;
  preapprovedToolsForServer?: PreapprovedToolsForServer;
}>();

export function withNativeMcpApprovalDriver<T>(
  driver: NativeMcpApprovalDriver | undefined,
  run: () => T,
  preapprovedToolsForServer?: PreapprovedToolsForServer,
): T {
  return scope.run({ driver, preapprovedToolsForServer }, run);
}

export function nativeMcpApprovalDriver(): NativeMcpApprovalDriver | undefined {
  return scope.getStore()?.driver;
}

export function nativeMcpPreapprovedTools(): PreapprovedToolsForServer | undefined {
  return scope.getStore()?.preapprovedToolsForServer;
}
