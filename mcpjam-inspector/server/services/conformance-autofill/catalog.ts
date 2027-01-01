import { createHash, randomUUID } from "node:crypto";
import type { Context } from "hono";
import { MCP_PROTOCOL_VERSIONS, type MCPClientManager } from "@mcpjam/sdk";
import { listAllPrompts, listAllTools } from "@mcpjam/sdk/operations";
import { stableStringifyJson } from "@mcpjam/sdk/widget-runtime";
import { z } from "zod";
import {
  authorizeServer,
  callerContextFromHono,
  createAuthorizedManager,
} from "../../routes/web/auth.js";
import { readEventCatalog } from "../../routes/web/event-catalog.js";
import {
  assertCheckable,
  isSharedProxyConnection,
  sharedProxyCheckRefusal,
} from "../../utils/shared-sign-in-proxy.js";
import { resolveXaaIssuer } from "../xaa-mint.js";
import { resolveConformanceEventsRollout } from "../../utils/conformance-events-rollout.js";
import { HOSTED_MODE } from "../../config.js";
import { invalid, stale, type Scope, type Backend } from "./backend.js";
import type {
  AutofillEvent,
  AutofillTool,
  AutofillPrompt,
} from "../../../shared/conformance-autofill.js";
import type { ProtocolVersionPin } from "../../../shared/conformance-settings.js";

export type Target = Scope & {
  serverName: string;
  local: boolean;
  version: ProtocolVersionPin;
  suites: string[];
};
export interface Catalog {
  tools: AutofillTool[];
  prompts: AutofillPrompt[];
  events: AutofillEvent[];
  fingerprint: string;
  version: ProtocolVersionPin;
  execute(name: string, args: Record<string, unknown>): Promise<unknown>;
}

const sessions = new WeakMap<object, string>();
function localSession(manager: MCPClientManager, id: string) {
  const client = manager.getManagedClient(id);
  if (!client) return invalid("Connect the server before using Autofill.");
  const key = sessions.get(client) ?? randomUUID();
  sessions.set(client, key);
  return key;
}

async function catalog(
  manager: MCPClientManager,
  serverId: string,
  target: Target,
  signal: AbortSignal,
): Promise<Catalog> {
  // Hosted managers start connecting in the background. Reading capabilities
  // before initialization would make a healthy server look empty.
  await manager.ensureManagedClient(serverId, { signal });
  const info = manager.getInitializationInfo(serverId);
  if (!info) return invalid("Connect the server before using Autofill.");
  const negotiated = manager.getNegotiatedProtocolVersion(serverId);
  const agreed = z.enum(MCP_PROTOCOL_VERSIONS).safeParse(negotiated);
  const version =
    target.version === "auto" && agreed.success ? agreed.data : target.version;
  const params = { serverId, cacheMode: "bypass", signal } as const;
  const tools = info?.serverCapabilities?.tools
    ? (await listAllTools(manager, params)).tools
    : [];
  const prompts = info?.serverCapabilities?.prompts
    ? (await listAllPrompts(manager, params)).prompts
    : [];
  const events: AutofillEvent[] = [];
  if (target.suites.includes("events")) {
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = await readEventCatalog(manager, serverId, cursor);
      events.push(...page.events);
      if (!page.nextCursor || events.length >= 250) break;
      cursor = page.nextCursor;
    }
  }
  const order = (a: { name: string }, b: { name: string }) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  const signature = {
    tools: tools.sort(order),
    prompts: prompts.sort(order),
    events: events.sort(order),
    version,
    negotiated,
    capabilities: info?.serverCapabilities,
    session: target.local ? localSession(manager, serverId) : undefined,
  };
  return {
    tools,
    prompts,
    events,
    version,
    fingerprint: createHash("sha256")
      .update(stableStringifyJson(signature))
      .digest("hex"),
    execute: (name, args) =>
      manager.executeTool(serverId, name, args, { timeout: 5000, signal }),
  };
}

async function authorizedTarget(c: Context, token: string, target: Scope) {
  if (!target.serverId) return invalid("Select a saved server.");
  const auth = await authorizeServer(
    c,
    token,
    target.projectId,
    target.serverId,
    { connectionId: target.connectionId, signal: c.req.raw.signal },
  );
  assertCheckable(auth);
  if (auth.accessLevel !== "project_member" || auth.permissions.chatOnly)
    return invalid("Select a server in your project.");
  if (target.connectionId && auth.oauthCredentialId !== target.connectionId)
    stale();
  if (auth.serverConfig.useOAuth && !auth.oauthCredentialId)
    return invalid("Connect an account before using Autofill.");
  const scope: Scope = {
    projectId: target.projectId,
    serverId: target.serverId,
    connectionId: auth.oauthCredentialId,
    authorizedAt: auth.oauthCredentialAuthorizedAt,
    serverUpdatedAt: auth.serverConfig.updatedAt,
  };
  return { auth, scope };
}

export async function withCatalog<T>(
  c: Context,
  api: Backend,
  target: Target,
  run: (catalog: Catalog, scope: Scope, name: string) => Promise<T>,
): Promise<T> {
  const signal = c.req.raw.signal;
  if (
    target.suites.includes("events") &&
    !(await resolveConformanceEventsRollout(
      target.local ? `Bearer ${api.token}` : c.req.header("authorization"),
    ))
  ) {
    return invalid("Events checks are unavailable for this connection.");
  }
  if (target.local) {
    const manager = c.mcpClientManager;
    const config = manager.getServerConfig(target.serverName);
    if (!config) return invalid("Connect the server before using Autofill.");
    if (isSharedProxyConnection(config)) throw sharedProxyCheckRefusal();
    // A local connection name or URL cannot prove ownership of a saved credential.
    const scope = { projectId: target.projectId };
    return run(
      await catalog(manager, target.serverName, target, signal),
      scope,
      target.serverName,
    );
  }
  const { scope, auth } = await authorizedTarget(c, api.token, target);
  const id = target.serverId;
  if (!id) return invalid("Select a saved server.");
  const { manager } = await createAuthorizedManager(
    callerContextFromHono(c),
    api.token,
    target.projectId,
    [id],
    12_000,
    undefined,
    undefined,
    {
      pluginComputerRuntime: false,
      xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
      ...(scope.connectionId
        ? { connectionIds: { [id]: scope.connectionId } }
        : {}),
    },
  );
  try {
    return await run(
      await catalog(manager, id, target, signal),
      scope,
      auth.serverConfig.name ?? target.serverName,
    );
  } finally {
    await manager.disconnectAllServers();
  }
}
