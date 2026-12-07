import type { Transport } from "@modelcontextprotocol/client";
import type { ClientCapabilityOptions } from "./types.js";

const clientCapabilitiesMetaKey =
  "io.modelcontextprotocol/clientCapabilities";

export function applyManagedDiscoveryCapabilities(
  transport: Transport,
  capabilities: ClientCapabilityOptions
): void {
  const send = transport.send.bind(transport);
  transport.send = (message, options) => {
    if (!("method" in message) || message.method !== "server/discover") {
      return send(message, options);
    }

    const params = message.params ?? {};
    const existingMeta = Reflect.get(params, "_meta");
    const meta =
      typeof existingMeta === "object" &&
      existingMeta !== null &&
      !Array.isArray(existingMeta)
        ? existingMeta
        : {};

    return send(
      {
        ...message,
        params: {
          ...params,
          _meta: {
            ...meta,
            [clientCapabilitiesMetaKey]: capabilities,
          },
        },
      },
      options
    );
  };
}
