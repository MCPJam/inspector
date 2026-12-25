import {
  withEphemeralClient,
  type MCPClientManager,
  type McpProtocolVersion,
} from "@mcpjam/sdk";
import { pinSuiteVersion } from "../shared/conformance.js";

// Keep discovery and execution on the same revision without reconnecting
// the active Inspector session.
export async function withLocalEventsVersion<T>(
  manager: MCPClientManager,
  serverId: string,
  pin: McpProtocolVersion | undefined,
  run: (client: MCPClientManager, id: string) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!pin || manager.getNegotiatedProtocolVersion(serverId) === pin) {
    return run(manager, serverId);
  }
  const config = manager.getServerConfig(serverId);
  if (!config) throw new Error("Reconnect the server before running Events.");
  return withEphemeralClient(
    { ...pinSuiteVersion(config, pin), supportedProtocolVersions: [pin] },
    async (client, id) => {
      if (client.getNegotiatedProtocolVersion(id) !== pin) {
        throw new Error(
          "The Events connection did not negotiate the selected protocol version.",
        );
      }
      return run(client, id);
    },
    { signal },
  );
}
