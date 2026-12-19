/**
 * Public v1 tunnel surface for `mcpjam cloud tunnel`: register a server on
 * the caller's machine in the project and hand the caller what it needs to
 * hold the relay connection.
 *
 * POST /projects/:projectId/tunnels opens the caller's LISTED local server
 * for `name` (EFTW-139): a server row only its owner's runs may connect,
 * whose address is the tunnel's stable, secret-free URL. It never changes a
 * server the caller did not register this way, and never stores the
 * tunnel's secret: Convex derives it again at authorize time. The bearer URL
 * in the response (with `?k=`) is for the caller's own terminal. The caller
 * (the CLI) hosts the relay WebSocket itself; this route never touches the
 * in-process tunnel-manager.
 */
import { Hono } from "hono";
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
  convexFetch,
  requireConvexHttpUrl,
} from "../../services/tunnel-grants.js";
import { v1Resource } from "./envelope.js";
import { openLocalServerGrant } from "./local-servers.js";

const tunnels = new Hono();

const createTunnelSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "name is required")
    .max(128, "name must be at most 128 characters"),
  /** Older CLIs send none; their targets were URLs or the stdio bridge alike. */
  kind: z.enum(["url", "stdio"]).optional(),
});

type ProjectServerDto = { id?: unknown };

/**
 * The project's saved servers via the same Convex `/v1/project-servers`
 * read the catalog routes proxy. Doubles as the project membership check
 * (Convex 404s/403s projects the caller can't see).
 */
async function fetchProjectServers(
  projectId: string,
  bearer: string
): Promise<ProjectServerDto[]> {
  const convexUrl = requireConvexHttpUrl();
  const response = await convexFetch(
    `${convexUrl}/v1/project-servers?projectId=${encodeURIComponent(projectId)}`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${bearer}` },
    }
  );

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }

  if (!response.ok) {
    const upstream = (body ?? {}) as { code?: string; message?: string };
    const status =
      response.status === 401 || response.status === 403
        ? 403
        : response.status === 404 || response.status === 400
          ? 404
          : 502;
    throw new WebRouteError(
      status,
      status === 403
        ? ErrorCode.FORBIDDEN
        : status === 404
          ? ErrorCode.NOT_FOUND
          : ErrorCode.INTERNAL_ERROR,
      upstream.message || `Project lookup failed (${response.status})`
    );
  }

  const items = (body as { items?: unknown })?.items;
  return Array.isArray(items) ? (items as ProjectServerDto[]) : [];
}

// POST /v1/projects/:projectId/tunnels
// Open (or reopen) the caller's registered tunnel server. Re-calling is the
// rotation path: each grant moves to the next secret and the relay drops the
// previous one; the server's address stays the same.
tunnels.post("/projects/:projectId/tunnels", async (c) => {
  const { name, kind } = parseWithSchema(
    createTunnelSchema,
    await readJsonBody<unknown>(c)
  );
  const { server, bearerUrl, created } = await openLocalServerGrant({
    bearer: await getConvexBearerForRequest(c),
    projectId: c.req.param("projectId"),
    name,
    kind: kind ?? "url",
    listed: true,
  });

  // Explicit whitelist: the grant's secret never passes through, only the
  // bearer URL the caller prints for itself.
  return v1Resource(
    c,
    {
      serverId: server.serverId,
      name,
      existed: !created,
      slug: server.slug,
      url: bearerUrl,
      connectToken: server.connectToken,
      ...(server.connectTokenExpiresAt !== undefined
        ? { connectTokenExpiresAt: server.connectTokenExpiresAt }
        : {}),
      relayWsUrl: server.relayWsUrl,
      ...(server.secretVersion !== undefined
        ? { secretVersion: server.secretVersion }
        : {}),
    },
    201
  );
});

// POST /v1/projects/:projectId/tunnels/:serverId/close
// Revoke the live grant (edge denies the secret, socket drops). The server
// record — including its now-dead URL — is intentionally left untouched so
// the tunnel revives with the same slug on the next create.
tunnels.post("/projects/:projectId/tunnels/:serverId/close", async (c) => {
  const projectId = c.req.param("projectId");
  const serverId = c.req.param("serverId");

  const bearer = await getConvexBearerForRequest(c);
  // Convex authorizes by user identity; this check just makes the path's
  // project scope real so a serverId from another project reads NOT_FOUND.
  const servers = await fetchProjectServers(projectId, bearer);
  if (!servers.some((server) => server.id === serverId)) {
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      "Server not found in this project"
    );
  }

  // Serialized with creates for this server: a close interleaving with a
  // mint's grant/persist steps would race the edge's view of the live grant.
  await withTunnelLock(serverId, async () => {
    try {
      await closeTunnelGrant(serverId, `Bearer ${bearer}`);
    } catch (error) {
      throw new WebRouteError(
        502,
        ErrorCode.SERVER_UNREACHABLE,
        error instanceof Error ? error.message : "Failed to close tunnel"
      );
    }
  });

  return v1Resource(c, { serverId, status: "closed" });
});

export default tunnels;
