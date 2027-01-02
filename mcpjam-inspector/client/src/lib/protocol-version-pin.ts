import {
  isKnownProtocolVersion,
  type NormalizedError,
} from "@mcpjam/sdk/browser";
import type { McpProtocolVersion } from "@/lib/client-config-v2";
import type { ConnectionDefaults } from "@/shared/connection-defaults";
import { isProtocolVersionPinFailure } from "@/shared/protocol-version-pin";

export {
  PROTOCOL_VERSION_PIN_SLUG,
  isProtocolVersionPinFailure,
} from "@/shared/protocol-version-pin";

type ReconnectOutcome = {
  success?: boolean;
  error?: string;
  normalized?: NormalizedError;
};

/**
 * After a client switch, reconnect once more at a negotiated version when the
 * server turned down only the new client's pinned version. The connection is
 * shared by every Compare pane, so failing it would take the server away from
 * clients that never pinned that version. Resolves to the pin the server
 * turned down and the negotiated outcome, or `undefined` when the failure
 * stands: another error, no client pin, or a per-server pin (the user's choice
 * for this server, which outranks the client's).
 */
export async function reconnectPastUnsupportedHostPin<
  T extends ReconnectOutcome,
>(
  failed: T | undefined,
  {
    hostPin,
    pinnedVersion,
    defaultsWithoutPin,
    reconnect,
  }: {
    hostPin: string | undefined;
    pinnedVersion: string | undefined;
    defaultsWithoutPin: (
      pin: McpProtocolVersion,
    ) => ConnectionDefaults | undefined;
    reconnect: (defaults: ConnectionDefaults | undefined) => Promise<T>;
  },
): Promise<{ pin: McpProtocolVersion; result: T } | undefined> {
  if (
    failed?.success ||
    !hostPin ||
    !isKnownProtocolVersion(hostPin) ||
    !isProtocolVersionPinFailure(failed?.normalized, failed?.error)
  ) {
    return undefined;
  }
  const defaults = defaultsWithoutPin(hostPin);
  if (defaults?.mcpProtocolVersion === pinnedVersion) return undefined;
  const result = await reconnect(defaults);
  return result.success ? { pin: hostPin, result } : undefined;
}
