/**
 * Session Authentication Middleware
 *
 * Requires a valid session token for all API requests (except health checks).
 *
 * Token delivery methods:
 * 1. Header: X-MCP-Session-Auth: Bearer <token> (preferred for fetch API)
 * 2. Query param: ?_token=<token> (SSE/EventSource routes only)
 *
 * The query parameter fallback exists because the EventSource API does not
 * support custom headers. Anywhere else a token in the URL is a token in
 * history, logs and `Referer`, so other routes refuse it.
 *
 * SECURITY NOTE: When adding new routes, consider whether they should be protected.
 * Only add routes to UNPROTECTED_* if they:
 * - Are public health checks
 * - Are loaded in sandboxed iframes that can't include auth headers
 * - Are static assets that don't expose sensitive data
 */

import { tunnelManager } from "../services/tunnel-manager.js";
import "../types/hono.js";
import type { Context, Next } from "hono";
import { validateToken } from "../services/session-token.js";
import { scrubCredentialsInText } from "../../shared/credential-urls.js";

/**
 * Routes that don't require authentication.
 *
 * SECURITY: Each route here must have a documented reason for being unprotected.
 */
const UNPROTECTED_ROUTES = [
  "/health", // Health check - no sensitive data
  "/api/mcp/health", // Health check - no sensitive data
  "/api/apps/health", // Health check - no sensitive data
  // Only the sandbox document loads in an iframe. The host uses authFetch for widget content.
  "/api/apps/mcp-apps/sandbox-proxy",
  "/api/session-token", // Credential confirmation endpoint; validates its own header
  // Public model catalog proxy: guests fetch it to populate the picker. It
  // forwards no auth and returns only the keyless backend /v1/models (no
  // sensitive data). Without this exemption the client's authless fetch 401s
  // and the picker silently falls back to the static snapshot. EXACT match —
  // it has no sub-paths.
  "/api/mcp/models",
  // Mock OIDC IdP front-channel/RP endpoints: external browsers and relying
  // parties reach these without any MCPJam session (that's their purpose).
  // EXACT matches only — never move these to UNPROTECTED_PREFIXES, where the
  // startsWith match would silently make /api/mcp/xaa/token-exchange public.
  "/api/mcp/xaa/authorize",
  "/api/mcp/xaa/authorize/confirm",
  "/api/mcp/xaa/token",
  "/api/mcp/xaa/userinfo",
];

/**
 * Route prefixes that don't require authentication.
 *
 * SECURITY: Each prefix here must have a documented reason for being unprotected.
 */
const UNPROTECTED_PREFIXES = [
  // NOTE: only /api/* paths need listing here — everything else already
  // bypasses this middleware (see the startsWith("/api/") check below).
  // /relay (the PostHog reverse proxy, routes/relay.ts) relies on that
  // non-/api bypass: analytics must flow before any session exists. It must
  // never be moved under /api/ or it would silently gain session auth.
  "/assets/", // Static assets (JS, CSS, images) - no sensitive data
  // Web account sign-in, save and handback, for Claude web and ChatGPT web.
  // Like /api/web/*, these hosted routes verify the caller's AuthKit bearer
  // themselves, and a hosted browser never holds a session token. The local
  // Inspector's own `/api/web-clients/local-connectors` is not listed: it
  // stays behind the session token.
  "/api/web-clients/accounts/",
  "/api/web-clients/reconnect/",
  // Widget file DOWNLOAD only. The download URL is fetched directly from
  // inside the sandboxed iframe (img/script/fetch) and can't carry auth
  // headers, so it must be public. Upload is intentionally NOT in this
  // prefix: `POST /api/apps/files/upload-file` is always invoked from the
  // host page (via `authFetch` in widget-file-messages.ts), so it CAN
  // and DOES carry the session token. Keeping upload behind auth blocks
  // unauthenticated callers from filling the in-memory fileStore with up
  // to 20 MB blobs per request.
  "/api/apps/files/file/",
  "/api/mcp/xaa/.well-known/", // Public XAA issuer discovery + JWKS for external authorization servers
  // CLI OAuth bridge: public front-channel (config metadata + browser
  // redirects through AuthKit). Returns no tokens or sensitive data; the
  // callback's redirect target is integrity-protected by an HMAC-signed
  // state and restricted to loopback (see routes/cli-auth/state.ts).
  "/api/cli/auth/",
  // Slack account-link bridge: public front-channel. The user is NOT signed
  // in when they arrive — establishing who they are is the entire point of
  // the flow — so a session requirement here would make linking impossible.
  // Authorization comes from the two identity proofs plus an HMAC-signed
  // state, never from a session (see routes/slack-link/index.ts).
  "/api/slack/link/",
  // Discord account-link bridge: like Slack, this is a public OAuth
  // front-channel. The HMAC state, Discord proof, and WorkOS proof authorize
  // the flow; a browser session does not exist until the flow completes.
  "/api/surface-link/",
  // Backend→Inspector connection-work doorbell. The caller is the Convex
  // backend, which sends `x-inspector-service-token` and nothing else — it has
  // no browser session to present, so session auth would 401 it before its own
  // guard ever ran. Authorization is NOT waived: the router mounts
  // `internalServiceAuthMiddleware()`, which rejects a missing or wrong service
  // token. This carve-out only decides WHICH gate answers.
  //
  // TRAILING SLASH DELIBERATELY. These are `startsWith` matches, so the
  // unslashed form would also exempt any sibling that merely begins with the
  // same characters — `/api/internal/server-connections-admin` would inherit a
  // bypass nobody wrote it for. The router's only path is
  // `/api/internal/server-connections/dispatch`, so the slash costs nothing.
  "/api/internal/server-connections/",
  // Backend→Inspector judge doorbell, for the same reason and with the same
  // guard: the caller is Convex with a service token and no browser session, so
  // session auth would 401 it before `internalServiceAuthMiddleware()` — which
  // the router does mount — could reject a wrong token. The run id in the body
  // is a selector, not authorization. Trailing slash for the same
  // `startsWith` reason as above; the router's only path is
  // `/api/internal/evals/judge-completed`.
  "/api/internal/evals/",
  // Backend→Inspector chat-session chain doorbell. Same caller, same guard,
  // same reason: Convex sends `x-inspector-service-token` and no browser
  // session, so session auth would 401 it before
  // `internalServiceAuthMiddleware()` could reject a wrong token. The body
  // carries no selector at all — the pass claims from the backend's own queue
  // — so there is nothing here for a caller to name. Trailing slash for the
  // same `startsWith` reason as above; the router's only path is
  // `/api/internal/chat-stage/derivation-requested`.
  "/api/internal/chat-stage/",
  "/api/internal/agent-turns/",
  // MCP Events. The callers are the inbox Worker (`/enqueue`, authenticated
  // by its own `x-events-inbox-token`, constant-time, fail-closed) and the
  // backend (`/dispatch`, `internalServiceAuthMiddleware()`); neither has a
  // browser session. Authorization is NOT waived — the router's own gates
  // answer instead. Trailing slash for the same `startsWith` reason as above.
  "/api/internal/events/",
  // The LOCAL development webhook receiver (`routes/mcp/events.ts`): an MCP
  // server POSTs events here and cannot present a session token. Every
  // delivery is Standard-Webhooks signature-verified against the slot's
  // secret before anything is journalled, and the route exists only in local
  // mode (`/api/mcp/*` is not mounted hosted). Only the hooks sub-path is
  // exempt — every other `/api/mcp/events/*` route keeps session auth.
  "/api/mcp/events/hooks/",
  // Backend→Inspector hourly hosted-browser check. Same caller and same guard:
  // the router mounts `internalServiceAuthMiddleware()`, so this carve-out
  // only lets the backend's token reach it. Trailing slash for the
  // `startsWith` reason above; the router's only path is
  // `/api/internal/hosted-browser/synthetic`.
  "/api/internal/hosted-browser/",
];

/**
 * Scrub credentials from a request line before it is logged (the hono/logger
 * print function in server/index.ts and server/app.ts hands each
 * `<-- GET /path?query` / `--> GET /path?query 200 3ms` line through here).
 *
 * Delegates to the credential registry (`shared/credential-urls.ts`) rather
 * than keeping its own list. The list this used to keep — `_token` (session
 * token), `k` (tunnel bearer secret), `t` (the retired harness proxy token)
 * and `token` (the computer terminal token, scrubbed defensively) — is a
 * subset of the registry's secret query keys, and it missed the rest: an
 * OAuth callback's `?code=`/`?state=`, presigned-URL signatures, and every
 * credential that sits in the PATH (`/results/<token>`,
 * `/api/web/score/runs/<token>`, …), none of which has a query key at all.
 * Secret values become the registry's placeholder, `[redacted]`.
 */
export function scrubTokenFromUrl(url: string): string {
  return scrubCredentialsInText(url);
}

// Routes an EventSource opens, the only ones that may take `?_token=`. An
// entry ending in "/" is a prefix: the bridges' SSE streams and the message
// URLs they hand their clients.
const SSE_ROUTES = [
  "/api/mcp/servers/rpc/stream",
  "/api/mcp/events/stream",
  "/api/mcp/elicitation/stream",
  "/api/mcp/subscriptions/stream",
  "/api/mcp/subscribe",
  "/api/mcp/adapter-http/",
  "/api/mcp/manager-http/",
];

function isSSERoute(path: string): boolean {
  return SSE_ROUTES.some((route) =>
    route.endsWith("/") ? path.startsWith(route) : path === route,
  );
}

/**
 * Session authentication middleware.
 * Validates the session token from header or query parameter.
 */
export async function sessionAuthMiddleware(
  c: Context,
  next: Next,
): Promise<Response | void> {
  const path = c.req.path;
  const method = c.req.method;

  // Allow CORS preflight requests through - they can't include auth headers
  if (method === "OPTIONS") {
    return next();
  }

  // Only protect API routes - static files and HTML pages don't need auth
  // Public documents contain no session credentials.
  if (!path.startsWith("/api/")) {
    return next();
  }

  // Hosted web routes use bearer auth and Convex authorization, not session tokens.
  if (path.startsWith("/api/web/")) {
    return next();
  }

  // Hosted public API (v1) uses bearer auth + Convex authorization, exactly like
  // /api/web/* — its own bearerAuthMiddleware runs in routes/v1. Server-to-server
  // callers (MCP worker, CLI, agents) send `Authorization: Bearer`, not the
  // browser session token, so they must not be gated by session auth here.
  if (path.startsWith("/api/v1/")) {
    return next();
  }

  // Allow unprotected API routes without auth
  if (UNPROTECTED_ROUTES.some((route) => path === route)) {
    return next();
  }

  // Allow unprotected prefixes without auth
  if (UNPROTECTED_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return next();
  }

  // A tunnel bearer is valid only for its exact adapter server, on every
  // transport path. Never infer authorization from forwarding headers.
  const adapter = /^\/api\/mcp\/adapter-http\/([^/]+)(?:\/|$)/.exec(path);
  const secrets = c.req.queries("k");
  if (adapter && secrets !== undefined) {
    let serverId: string;
    try {
      serverId = decodeURIComponent(adapter[1]);
    } catch {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (
      secrets.length !== 1 ||
      !tunnelManager.verifyTunnelSecret("adapter-http", serverId, secrets[0])
    ) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    c.set("bridgeCaller", "tunnel");
    return next();
  }

  // Extract token from header (preferred)
  let token: string | undefined;
  const authHeader = c.req.header("X-MCP-Session-Auth");

  if (authHeader?.startsWith("Bearer ")) {
    token = authHeader.substring(7);
  }

  if (!token && isSSERoute(path)) {
    token = c.req.query("_token") ?? undefined;
  }

  // No token provided
  if (!token) {
    c.header("X-MCPJam-Session", "missing");
    return c.json(
      {
        error: "Unauthorized",
        message: "Session token required.",
        hint: isSSERoute(path)
          ? "SSE endpoints require ?_token=<token> query parameter"
          : "Include X-MCP-Session-Auth: Bearer <token> header",
      },
      401,
    );
  }

  // Invalid token
  if (!validateToken(token)) {
    c.header("X-MCPJam-Session", "invalid");
    return c.json(
      {
        error: "Unauthorized",
        message: "Invalid session token.",
        hint: "Try refreshing the page to get a new token.",
      },
      401,
    );
  }

  c.set("bridgeCaller", "local");
  return next();
}
