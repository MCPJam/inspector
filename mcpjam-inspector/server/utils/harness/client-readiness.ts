export const relayCodes = [
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EPROTO",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_SSL_WRONG_VERSION_NUMBER",
  "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR",
  "HPE_HEADER_OVERFLOW",
  "UNKNOWN",
] as const;

export type Inventory = {
  name: string;
  status: string;
  listed: boolean;
  httpStatus?: number;
  rpcCode?: number;
  relayCode?: (typeof relayCodes)[number];
};

function describeStatus({
  status,
  listed,
  httpStatus,
  rpcCode,
  relayCode,
}: Inventory) {
  if (status === "connected" && !listed) return "tools pending";
  if (status === "failed") {
    if (relayCode) return `failed: relay ${relayCode}`;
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
