import {
  isCrossServerToolCall,
  pinMcpManagerToServer,
} from "../../../services/mcp-tool-call-target.js";
import { rpcLogBus } from "../../../services/rpc-log-bus.js";
import type { StreamFailureReporter } from "../../stream-failure-reporter.js";
/** Session-scoped loopback MCP transport over the caller's authorized manager. */
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { MCPClientManager } from "@mcpjam/sdk";
import type { ToolPolicySnapshot } from "@mcpjam/sdk/contract";
import { handleJsonRpc, parseAndValidateJsonRpc, type JsonRpcBridgeOptions, type ToolCallEvidenceHook } from "../../../services/mcp-http-bridge.js";
import { downstreamProtocolVersionOf } from "../../../services/bridge-protocol-version.js";
import { evaluateHarnessProxyToolPolicy } from "../harness-proxy-policy-enforcement.js";
import { publishHarnessPolicyBlock } from "../harness-policy-block-channel.js";
import { publishHarnessScopeStepUpFromToolError } from "../harness-scope-step-up.js";

import { createLocalSubscriptionBinding } from "./subscription-relay.js";

export interface LocalHarnessMcpPlaneArgs {
  manager: MCPClientManager;
  serverIds: string[];
  turnId: string;
  toolPolicy?: Record<string, ToolPolicySnapshot>;
  evidence?: () => ToolCallEvidenceHook;
  caseApproval?: JsonRpcBridgeOptions["caseApproval"];
  failureReporter?: StreamFailureReporter;
  toolCallTimeoutForServer?: import("@/shared/eval-tool-call-timeout").ToolCallTimeoutForServer;
}

export async function startLocalHarnessMcpPlane(args: LocalHarnessMcpPlaneArgs) {
  const token = randomBytes(32).toString("base64url");
  let active: LocalHarnessMcpPlaneArgs | undefined = args;
  let allowed = new Set(args.serverIds);
  let subscriptions = createLocalSubscriptionBinding();
  let closed = false;
  let windowStart = Date.now();
  let requests = 0;
  const server = createServer(async (request, response) => {
    const finish = (status: number, body?: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    try {
      const presented = request.headers["x-mcpjam-proxy-token"];
      const current = active;
      const binding = subscriptions;
      if (closed || !current || typeof presented !== "string" || Buffer.byteLength(presented) !== Buffer.byteLength(token) || !timingSafeEqual(Buffer.from(presented), Buffer.from(token))) {
        finish(403); return;
      }
      // Browser pages never get cross-origin access, even if a capability leaks.
      if (request.headers.origin) { finish(403); return; }
      const serverId = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname.slice(1));
      if (!allowed.has(serverId)) { finish(404); return; }
      if (request.method !== "POST") { finish(405); return; }
      if (Date.now() - windowStart >= 60_000) { windowStart = Date.now(); requests = 0; }
      if (++requests > 240) { finish(429, { error: "Local MCP request rate exceeded" }); return; }
      let bytes = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 4 * 1024 * 1024) { finish(413); return; }
        chunks.push(Buffer.from(chunk));
      }
      const parsed = await parseAndValidateJsonRpc(async () => JSON.parse(Buffer.concat(chunks).toString("utf8")));
      if (!parsed.ok) { finish(parsed.status, parsed.response); return; }
      if (binding !== subscriptions || !active || closed) { finish(403); return; }
      if (isCrossServerToolCall(current.manager, serverId, parsed.body)) {
        finish(400, { jsonrpc: "2.0", id: parsed.body.id ?? null, error: { code: -32602, message: "Tool is outside this server's scope" } }); return;
      }
      const policy = current.toolPolicy?.[serverId];
      if (policy) {
        const block = evaluateHarnessProxyToolPolicy({ body: parsed.body, policyServerId: serverId, policy, hasServer: id => current.manager.hasServer(id) });
        if (block) {
          publishHarnessPolicyBlock(current.turnId, { serverId, ...block.marker, at: Date.now() });
          finish(200, block.response); return;
        }
      }
      // The bridge accepts prefixed tool names; limit its resolver to this entry
      // so a server's capability cannot route to another configured server.
      const manager = pinMcpManagerToServer(current.manager, serverId);
      rpcLogBus.publish({ serverId, direction: "send", timestamp: new Date().toISOString(), message: parsed.body });
      if (parsed.body.method === "subscriptions/listen" || parsed.body.method === "notifications/cancelled") {
        if (await binding.serve(response, serverId, parsed.body, manager)) return;
      }
      const result = await handleJsonRpc(serverId, parsed.body, manager, "adapter", {
        toolCallTimeoutMs: current.toolCallTimeoutForServer?.(serverId),
        downstreamProtocolVersion: downstreamProtocolVersionOf(parsed.body),
        failureReporter: current.failureReporter,
        caseApproval: current.caseApproval,
        proxyDenialScope: { plane: "local", turnId: current.turnId },
        ...(current.evidence ? { toolCallEvidence: current.evidence() } : {}),
        onToolCallError: context => publishHarnessScopeStepUpFromToolError(current.turnId, context, current.turnId),
      });
      if (result !== null) rpcLogBus.publish({ serverId, direction: "receive", timestamp: new Date().toISOString(), message: result });
      finish(result === null ? 202 : 200, result ?? undefined);
    } catch {
      if (!response.headersSent && !response.destroyed) finish(500, { error: "Local MCP request failed" });
      else response.end();
    }
  });
  server.requestTimeout = 120_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No loopback MCP listener");
  return {
    strategy: { plane: "local-loopback" as const, baseUrl: `http://127.0.0.1:${address.port}`, token },
    hold: () => { subscriptions.close(); active = undefined; allowed.clear(); },
    rebind: (next: LocalHarnessMcpPlaneArgs) => {
      if (closed) throw new Error("Cannot rebind a closed local MCP listener");
      subscriptions.close();
      subscriptions = createLocalSubscriptionBinding();
      allowed = new Set(next.serverIds);
      active = next;
    },
    close: async () => {
      if (closed) return;
      closed = true;
      subscriptions.close();
      active = undefined;
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    },
  };
}
