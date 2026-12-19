/**
 * A member's local server for MCPJam's cloud (EFTW-139). The CLI's
 * `--local <name>=<target>` opens one for the length of a command: Convex
 * finds or creates the member's hidden row for the name, the relay grant
 * carries a secret Convex derives and never stores, and the CLI receives
 * only what it needs to hold the tunnel. No saved server changes. A run then
 * names the row (`localServers` on POST /eval-runs) and Convex authorize
 * hands the tunnel's key to that member's connections alone.
 */
import { Hono } from "hono";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import {
  ErrorCode,
  WebRouteError,
  parseWithSchema,
  readJsonBody,
} from "../web/errors.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { withTunnelLock } from "../../services/tunnel-locks.js";
import {
  closeTunnelGrant,
  fetchRelayGrant,
} from "../../services/tunnel-grants.js";
import { createConvexClient } from "./convex-client.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { v1Resource } from "./envelope.js";

const openLocalServer = makeFunctionReference<
  "mutation",
  {
    projectId: string;
    name: string;
    targetKind: "url" | "stdio";
    listed?: boolean;
  },
  { serverId: string; created: boolean }
>("tunnels:openLocalServer");

export const openLocalServerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "name is required")
    .max(128, "name must be at most 128 characters"),
  kind: z.enum(["url", "stdio"]),
});

/** The grant's address without its `?k=`: the key never leaves MCPJam's cloud. */
function withoutKey(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete("k");
  return parsed.toString();
}

export type OpenedLocalServer = {
  serverId: string;
  name: string;
  slug: string;
  url: string;
  connectToken: string;
  connectTokenExpiresAt?: number;
  relayWsUrl: string;
  secretVersion?: number;
};

/**
 * Opens (or reopens) the caller's local server for `name` and mints its
 * tunnel grant. `listed` is `mcpjam cloud tunnel`'s registered server.
 */
export async function openLocalServerGrant(args: {
  bearer: string;
  projectId: string;
  name: string;
  kind: "url" | "stdio";
  listed?: boolean;
}): Promise<{
  server: OpenedLocalServer;
  bearerUrl: string;
  created: boolean;
}> {
  let opened: { serverId: string; created: boolean };
  try {
    opened = await createConvexClient(args.bearer).mutation(openLocalServer, {
      projectId: args.projectId,
      name: args.name,
      targetKind: args.kind,
      ...(args.listed ? { listed: true } : {}),
    });
  } catch (error) {
    throw translateConvexWriteError(error, { resource: "Local server" });
  }
  const grant = await withTunnelLock(opened.serverId, async () => {
    try {
      return await fetchRelayGrant(opened.serverId, `Bearer ${args.bearer}`);
    } catch (error) {
      throw new WebRouteError(
        502,
        ErrorCode.SERVER_UNREACHABLE,
        error instanceof Error ? error.message : "Failed to open the tunnel",
      );
    }
  });
  return {
    server: {
      serverId: opened.serverId,
      name: args.name,
      slug: grant.slug,
      url: withoutKey(grant.url),
      connectToken: grant.connectToken,
      ...(grant.connectTokenExpiresAt !== undefined
        ? { connectTokenExpiresAt: grant.connectTokenExpiresAt }
        : {}),
      relayWsUrl: grant.relayWsUrl,
      ...(grant.secretVersion !== undefined
        ? { secretVersion: grant.secretVersion }
        : {}),
    },
    // For `mcpjam cloud tunnel`, which prints it to its own member.
    bearerUrl: grant.url,
    created: opened.created,
  };
}

const localServers = new Hono();

// POST /v1/projects/:projectId/local-servers
localServers.post("/projects/:projectId/local-servers", async (c) => {
  const { name, kind } = parseWithSchema(
    openLocalServerSchema,
    await readJsonBody<unknown>(c),
  );
  const { server } = await openLocalServerGrant({
    bearer: await getConvexBearerForRequest(c),
    projectId: c.req.param("projectId"),
    name,
    kind,
  });
  return v1Resource(c, server, 201);
});

// POST /v1/projects/:projectId/local-servers/:serverId/close
// Closes the tunnel (the relay drops the socket and refuses its grant). The
// row stays, so runs that used it keep their label; a later run refuses it
// until the member opens it again.
localServers.post(
  "/projects/:projectId/local-servers/:serverId/close",
  async (c) => {
    const serverId = c.req.param("serverId");
    const bearer = await getConvexBearerForRequest(c);
    await withTunnelLock(serverId, async () => {
      try {
        await closeTunnelGrant(serverId, `Bearer ${bearer}`);
      } catch (error) {
        throw new WebRouteError(
          502,
          ErrorCode.SERVER_UNREACHABLE,
          error instanceof Error ? error.message : "Failed to close the tunnel",
        );
      }
    });
    return v1Resource(c, { serverId, status: "closed" });
  },
);

export default localServers;
