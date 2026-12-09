import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  cancelRelayedListen,
  isJsonRpcId,
  LISTEN_METHOD,
  relayListenStream,
} from "../../../routes/web/harness-mcp-listen-relay.js";

/** Every binding shares the manager, but owns its own cancellations and listeners. */
export function createLocalSubscriptionBinding() {
  const scope = randomUUID();
  const lifetime = new AbortController();

  async function serve(
    response: ServerResponse,
    serverId: string,
    body: { method?: string; id?: unknown; params?: { requestId?: unknown } },
    manager: MCPClientManager,
  ): Promise<boolean> {
    const caller = JSON.stringify([scope, serverId]);
    const key = (id: string | number) => JSON.stringify([scope, serverId, id]);
    if (body.method === "notifications/cancelled" && isJsonRpcId(body.params?.requestId)) {
      if (!cancelRelayedListen(key(body.params.requestId))) return false;
      response.writeHead(202).end();
      return true;
    }
    if (body.method !== LISTEN_METHOD) return false;
    if (!isJsonRpcId(body.id)) {
      response.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({
        jsonrpc: "2.0", id: null, error: { code: -32600, message: "A subscription requires a request id." },
      }));
      return true;
    }
    const reader = relayListenStream({
      id: body.id, params: body.params, serverId, manager, caller,
      managerScope: "shared", cancelKey: key(body.id), maxMs: 10 * 60_000,
    }).getReader();
    const cancel = () => { void reader.cancel(); };
    response.once("close", cancel);
    lifetime.signal.addEventListener("abort", cancel, { once: true });
    try {
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      for (;;) {
        const frame = await reader.read();
        if (frame.done || response.destroyed || lifetime.signal.aborted) break;
        await new Promise<void>((resolve, reject) => {
          response.write(frame.value, error => error ? reject(error) : resolve());
        });
      }
    } finally {
      lifetime.signal.removeEventListener("abort", cancel);
      response.off("close", cancel);
      await reader.cancel();
      response.end();
    }
    return true;
  }

  return { serve, close: () => lifetime.abort() };
}
