import { sandboxDigest } from "./sandbox-view-policy.js";

/** Stable across admissions, including when a saved App is reopened. */
export function sandboxViewOriginLabel(
  originOwner: string,
  serverId: string,
): string {
  return sandboxDigest(
    JSON.stringify(["app-origin", originOwner, serverId]),
  ).slice(0, 16);
}
