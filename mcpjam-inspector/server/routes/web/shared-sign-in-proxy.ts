/**
 * The hosted proxy for sign-ins shared with a project.
 *
 * A teammate's local Inspector never receives a shared access token. It sends
 * each MCP request here with the teammate's own MCPJam sign-in, and this route
 * adds the token and calls the MCP server. The backend checks the teammate's
 * project access whenever the token is resolved, at most `REUSE_MS` before the
 * request.
 *
 * Only a shared account is served: this is not a relay for any other server.
 *
 * `401` means one thing here, that the MCPJam sign-in is not valid. A server
 * that keeps rejecting the shared token answers `424`, because the teammate
 * can't fix that by signing in.
 */
import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import type { HttpServerConfig, UnauthorizedRefreshHandler } from "@mcpjam/sdk";
import { HOSTED_MODE } from "../../config.js";
import { bearerAuthMiddleware } from "../../middleware/bearer-auth.js";
import { passthroughRateLimitMiddleware } from "../../middleware/passthrough-rate-limit.js";
import { guestRateLimitMiddleware } from "../../middleware/guest-rate-limit.js";
import { SHARED_SIGN_IN_PROXY_HEADER } from "../../../shared/shared-sign-in-proxy.js";
import { createFixedWindowRateLimit } from "../../utils/fixed-window-rate-limit.js";
import { forwardNativeMcp } from "../../utils/harness/forwarding/native-transport.js";
import {
  NativeWireError,
  parseNativeMessage,
  readNativeBody,
} from "../../utils/harness/forwarding/native-wire.js";
import { BlockedEgressTargetError } from "../../utils/hosted-egress-guard.js";
import {
  reportRouteFailure,
  type RouteFailureHop,
} from "../../utils/route-error-report.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { callerContextFromHono, createAuthorizedManager } from "./auth.js";
import { mapWebBoundaryError } from "./boundary-error.js";
import { ErrorCode, WebRouteError, webErrorFromRoute } from "./errors.js";

/** How long one authorization serves a caller's later requests. */
const REUSE_MS = 20_000;
const MAX_ENTRIES = 1_000;
const MCP_TIMEOUT_MS = 300_000;
const RATE_WINDOW_MS = 60_000;
const METHODS = new Set(["GET", "POST", "DELETE"]);

const authorizationLimit = createFixedWindowRateLimit({
  windowMs: RATE_WINDOW_MS,
  max: 120,
});
const rateLimit = createFixedWindowRateLimit({
  windowMs: RATE_WINDOW_MS,
  max: 600,
});

type Target = { projectId: string; serverId: string; connectionId: string };
type Upstream = {
  userId: string;
  config: HttpServerConfig & { baseFetch: typeof fetch };
};

const upstreams = new Map<
  string,
  { upstream: Promise<Upstream>; expiresAt: number }
>();

async function authorize(c: Context, target: Target): Promise<Upstream> {
  const { projectId, serverId, connectionId } = target;
  const authorized = await createAuthorizedManager(
    callerContextFromHono(c),
    await getConvexBearerForRequest(c),
    projectId,
    [serverId],
    MCP_TIMEOUT_MS,
    undefined,
    undefined,
    { lazyConnect: true, connectionIds: { [serverId]: connectionId } },
  );
  // Nothing connects through this manager: only its authorized config is used.
  await authorized.manager.disconnectAllServers();
  const userId = authorized.authenticatedUserId;
  if (authorized.authorizedAccountKinds?.[serverId] !== "shared" || !userId) {
    throw new WebRouteError(
      403,
      ErrorCode.FORBIDDEN,
      "This account isn't shared with the project, so MCPJam can't connect it for a local app.",
      { reason: "not_shared" },
    );
  }
  const config = authorized.authorizedServerConfigs?.[serverId];
  if (!config || config.url === undefined || !config.baseFetch) {
    throw new WebRouteError(
      400,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      "A shared sign-in works in a local app only for servers with a URL.",
      { reason: "unsupported_transport" },
    );
  }
  // The SDK's own rule for which servers get the old transport.
  if (config.preferSSE ?? new URL(config.url).pathname.endsWith("/sse")) {
    throw new WebRouteError(
      400,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      "This server uses the old SSE transport, which a shared sign-in can't use in a local app. Use it from the hosted app instead.",
      { reason: "unsupported_transport" },
    );
  }
  return { userId, config: { ...config, baseFetch: config.baseFetch } };
}

/** The caller's authorized config, and how to drop it once its token changed. */
function authorizedUpstream(c: Context, target: Target) {
  const caller = callerContextFromHono(c);
  // The credential itself is part of the key, so no caller can reach what
  // another one was authorized for.
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        c.req.header("authorization"),
        caller.workosUserId,
        caller.mcpjamOrganizationId,
        target.projectId,
        target.serverId,
        target.connectionId,
      ]),
    )
    .digest("hex");
  const now = Date.now();
  let entry = upstreams.get(key);
  if (!entry || now >= entry.expiresAt) {
    // Charge cache misses across all targets, including refused authorizations.
    if (
      caller.workosUserId &&
      authorizationLimit.limited(caller.workosUserId)
    ) {
      throw new WebRouteError(
        429,
        ErrorCode.RATE_LIMITED,
        "Too many shared sign-in attempts. Wait a minute, then try again.",
      ).withHeaders({ "Retry-After": String(RATE_WINDOW_MS / 1_000) });
    }
    for (const [other, { expiresAt }] of upstreams) {
      if (now < expiresAt && upstreams.size < MAX_ENTRIES) break;
      upstreams.delete(other);
    }
    entry = { upstream: authorize(c, target), expiresAt: now + REUSE_MS };
    upstreams.set(key, entry);
  }
  const held = entry;
  const forget = () => {
    if (upstreams.get(key) === held) upstreams.delete(key);
  };
  held.upstream.catch(forget);
  return { upstream: held.upstream, forget };
}

function signInRejected(message?: string): WebRouteError {
  return new WebRouteError(
    424,
    ErrorCode.FORBIDDEN,
    message ??
      "The server rejected the sign-in shared with this project. Ask a project admin to reconnect it, then try again.",
    { reason: "shared_sign_in_rejected" },
  );
}

/**
 * An upload is renewed by uploading again, so its own message stays. Any other
 * `401` here would tell a teammate to sign in to an account that isn't theirs.
 */
function withoutSignInPrompt(error: unknown): unknown {
  if (!(error instanceof WebRouteError) || error.status !== 401) return error;
  return signInRejected(
    error.details?.uploadedAccount === true ? error.message : undefined,
  );
}

/** `Mcp-Param-*` headers are forwarded as they came: only the server knows what they mirror. */
function withoutParamHeaders(headers: Headers): Headers {
  const kept = new Headers();
  headers.forEach((value, name) => {
    if (!name.startsWith("mcp-param-")) kept.set(name, value);
  });
  return kept;
}

async function forward(
  c: Context,
  target: Target,
  onDial: () => void,
): Promise<Response> {
  const request = c.req.raw;
  const body =
    request.method === "POST" ? await readNativeBody(request) : undefined;
  const message =
    body === undefined
      ? undefined
      : parseNativeMessage(body, withoutParamHeaders(request.headers));
  const { upstream, forget } = authorizedUpstream(c, target);
  const { config, userId } = await upstream.catch((error: unknown) => {
    // The backend's own 401 is about the MCPJam sign-in and stays one.
    const aboutServer =
      error instanceof WebRouteError &&
      (error.details?.oauthRequired === true ||
        error.details?.uploadedAccount === true);
    throw aboutServer ? withoutSignInPrompt(error) : error;
  });
  if (rateLimit.limited(`${userId}:${target.serverId}`)) {
    throw new WebRouteError(
      429,
      ErrorCode.RATE_LIMITED,
      "Too many requests to this server through its shared sign-in. Wait a minute, then try again.",
    ).withHeaders({ "Retry-After": String(RATE_WINDOW_MS / 1_000) });
  }
  const refresh = config.onUnauthorized;
  const onUnauthorized: UnauthorizedRefreshHandler | undefined =
    refresh &&
    ((context) => {
      // The held config still has the rejected token.
      forget();
      return refresh(context);
    });
  onDial();
  const response = await forwardNativeMcp({
    url: String(config.url),
    serverId: target.serverId,
    request,
    body,
    message,
    trustedHeaders: config.requestInit?.headers,
    fetch: config.baseFetch,
    onUnauthorized,
  }).catch((error: unknown) => {
    throw withoutSignInPrompt(error);
  });
  if (response.status === 401) {
    forget();
    await response.body?.cancel();
    throw signInRejected();
  }
  response.headers.set(SHARED_SIGN_IN_PROXY_HEADER, "forwarded");
  return response;
}

function routeError(error: unknown): WebRouteError {
  if (error instanceof NativeWireError) {
    return new WebRouteError(400, ErrorCode.VALIDATION_ERROR, error.message);
  }
  if (error instanceof BlockedEgressTargetError) {
    return new WebRouteError(
      403,
      ErrorCode.FORBIDDEN,
      "This server is on a private network, which MCPJam can't reach, so its shared sign-in doesn't work in a local app. Sign in with your own account instead.",
      { reason: "private_server" },
    );
  }
  return mapWebBoundaryError(error);
}

const sharedSignInProxy = new Hono();

// Mounted here and not beside the other families in `index.ts`: every MCP
// message is a request, so this route is metered by its own limit rather than
// by the one that covers everything a signed-in caller does.
sharedSignInProxy.use(
  "*",
  bearerAuthMiddleware,
  guestRateLimitMiddleware,
  // Unverified callers have no trusted user ID. Apply the token and IP
  // budgets after bearer auth has classified the request.
  (c, next) =>
    c.get("authMethod") === "unverified_passthrough"
      ? passthroughRateLimitMiddleware(c, next)
      : next(),
);

sharedSignInProxy.all("/:projectId/:serverId/:connectionId", async (c) => {
  let hop: RouteFailureHop = "mcpjam_internal";
  try {
    if (!HOSTED_MODE) {
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        "Shared sign-ins are served by the hosted MCPJam app.",
      );
    }
    if (!METHODS.has(c.req.raw.method)) {
      throw new WebRouteError(
        405,
        ErrorCode.VALIDATION_ERROR,
        "MCP uses POST, GET and DELETE.",
      ).withHeaders({ Allow: [...METHODS].join(", ") });
    }
    return await forward(c, c.req.param(), () => {
      hop = "user_server_hop";
    });
  } catch (error) {
    // The local app closed the request, so nobody reads an answer.
    if (c.req.raw.signal.aborted) return new Response(null, { status: 499 });
    const answer = routeError(error);
    if (answer.status >= 500) {
      reportRouteFailure("Shared sign-in proxy request failed", error, {
        source: "web.shared-sign-in-proxy",
        hop,
      });
    }
    return webErrorFromRoute(c, answer);
  }
});

/** Test seam: forget every held authorization and count. */
export function resetSharedSignInProxy(): void {
  upstreams.clear();
  authorizationLimit.reset();
  rateLimit.reset();
}

export default sharedSignInProxy;
