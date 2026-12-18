export type Inventory = {
  name: string;
  status: string;
  listed: boolean;
  httpStatus?: number;
  rpcCode?: number;
};

function describeStatus({ status, listed, httpStatus, rpcCode }: Inventory) {
  if (status === "connected" && !listed) return "tools pending";
  if (status === "failed") {
    if (httpStatus !== undefined) return `failed: HTTP ${httpStatus}`;
    if (rpcCode !== undefined) return `failed: JSON-RPC ${rpcCode}`;
  }
  return status;
}

export function inventoryDecision(servers: Inventory[]) {
  let waiting = false;
  for (const server of servers) {
    if (["disabled", "failed", "needs-auth"].includes(server.status))
      return "fail";
    if (server.status !== "connected" || !server.listed) waiting = true;
  }
  return waiting ? "wait" : "ready";
}

export class ServerNotConnected extends Error {
  readonly code = "server_not_connected";
  readonly details = { reason: this.code };

  constructor(client: string, servers: Inventory[]) {
    super(
      `${client} could not load tools from all selected servers: ${servers
        .map((server) => `${server.name} (${describeStatus(server)})`)
        .join(", ")}.`,
    );
  }
}
