export type Inventory = { name: string; status: string; listed: boolean };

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
        .map(
          ({ name, status, listed }) =>
            `${name} (${status === "connected" && !listed ? "tools pending" : status})`,
        )
        .join(", ")}.`,
    );
  }
}
