/**
 * The stateless MCP surface behind `/mcp`.
 *
 * `createMcpHandler` builds a fresh `McpServer` per HTTP request from the
 * factory below and serves both protocol generations from it: the modern
 * 2026-07-28 revision, and — via the default `legacy: "stateless"` posture —
 * 2025-era Streamable HTTP clients. There is no Durable Object and no session:
 * nothing about a connection survives the request that created it, so there is
 * no session to hijack and no bearer token at rest.
 *
 * The one piece of cross-request state is the guest-token cache below, which
 * is best-effort by design (see `getBearerToken`).
 */
import {
  createMcpHandler,
  McpServer,
  type McpHandlerRequestOptions,
  type McpRequestContext,
} from "@modelcontextprotocol/server";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/server/validators/cf-worker";
import { createSessionToolRegistrar } from "./tools/sessionToolRegistrar.js";
import { registerPlatformCatalogTools } from "./tools/platformTools.js";
import {
  SKILLS_EXTENSION_CAPABILITY,
  registerSkillsSurface,
} from "./tools/skillsSurface.js";
import { registerShowServersTool } from "./tools/showServers.js";
import {
  DEFAULT_MCPJAM_APP_ORIGIN,
  type FeatureAvailability,
} from "@mcpjam/sdk/platform";
import { resolveCallerFeatures } from "@mcpjam/sdk/internal/mcp-surface";
import { GUEST_ISSUER } from "./auth.js";
import type { McpCaller } from "./analytics.js";
import { mintGuestToken, type GuestMintFailure } from "./guestMint.js";

const SERVER_INFO = {
  name: "MCPJam MCP",
  version: "0.2.0",
} as const;

/**
 * What the links these tools return are, said as facts about the results.
 *
 * Tool results carry a `permalinks` array and a matching text line; a URL
 * assembled from an id instead has no project in it, which opens whichever
 * project the READER last selected — a link that looks right, resolves, and
 * shows the wrong data. Stated as a property of the results rather than as
 * orders: Claude's directory review rejects server text that tells the model
 * how to behave, and nothing here may nudge it toward a tool the user did not
 * ask for (the `send_feedback` line that used to close this list did).
 */
const SERVER_INSTRUCTIONS = [
  "Connection diagnostics explain why a saved server cannot connect. Host compatibility checks describe support in a client. Protocol conformance runs test the server against the MCP specification.",
  "Repeatable task evaluations use a suite with at least one authored case. Case generation expands an existing suite from its server tools. Saving a suite and adding cases are authoring steps. Running the suite starts paid execution and produces a run ID for results.",
  "Simulated journeys pair a persona with a goal and target environments. Authoring a goal defines the task. Launching it starts paid sessions with a scorecard. Feature availability depends on the organization.",
  "Tool results may include a `permalinks` array; the text output repeats each one as a `Label: https://…` line.",
  "Those URLs carry the project they belong to. An MCPJam app URL built from an id alone has no project in it, so it opens whichever project the reader last selected rather than the one described.",
  "Results without a permalink identify resources by id; the resource type names the MCPJam screen it lives on.",
].join("\n");

/**
 * Everything a platform tool needs from the request it is executing under.
 * Replaces the `McpJamMcpServer` Durable Object instance the tools used to
 * receive: statelessly there is no long-lived object to hang this off, just a
 * per-request closure.
 */
export interface PlatformToolContext {
  /** The bearer to authenticate Platform API calls with (see `getBearerToken`). */
  getBearerToken(): Promise<BearerResult>;
  runtimeEnv: { PLATFORM_API_URL: string; MCPJAM_APP_ORIGIN: string };
  /**
   * WHICH AGENT IS CALLING, as its inbound `user-agent` names it.
   *
   * A run this worker launches stamps `source: "api"` like every other hosted
   * launch, so a Runs table could not tell an MCP agent from a script. The
   * worker declares `launcher: { kind: "mcp" }` to fix that, and this is the
   * best answer it has for WHICH agent.
   *
   * The fallback for `callerClientName`: `createMcpHandler` builds a fresh
   * `McpServer` per HTTP request, so a 2025-era tool call carries no
   * `clientInfo` (only its `initialize` did). A 2026 request carries it in
   * `_meta`, and then `callerClientName` names the agent instead.
   *
   * Caller-controlled text, treated as such: it is a display label beside a
   * server-stamped `source` and a platform-minted attribution, never an
   * authorization input, and the platform caps it before storing it.
   */
  callerUserAgent?: string;
  /**
   * The agent's own `clientInfo.name`, read from this request's body at the
   * edge (`analytics.ts`), preferred over `callerUserAgent` when present.
   */
  callerClientName?: string;
  /** Counts a guest mint failure; it never reaches the Platform API. */
  onGuestMintFailed?: () => void;
  /**
   * Whether this request runs as an ANONYMOUS guest: no bearer at all (a guest
   * is minted on first use), or a verified guest-issuer token.
   *
   * Read by the error text only, to keep it from suggesting `send_feedback`,
   * which refuses guests. Keyed on the token's ISSUER rather than on whether a
   * token was verified, because guest tokens are verified too. Optional so a
   * context built anywhere else reads as signed in, the state in which the
   * suggestion is merely unhelpful rather than wrong.
   */
  isGuestSession?: boolean;
  /**
   * The gated features on for the caller, from `GET /v1/me/features`. Decides
   * which catalog tools are listed; empty for an anonymous or guest caller,
   * who sees released tools only.
   */
  features: FeatureAvailability;
}

// Re-mint a minted guest token this far before its expiry. A guest token is
// long-lived (~24h) but a long-running anonymous client must not start failing
// every tool call the moment it lapses — refresh ahead of the edge.
const GUEST_TOKEN_REFRESH_SLACK_MS = 60_000;

// Cache key for an anonymous request the edge gave us no client IP for. Such
// requests all share one guest identity, which is the same trade the IP-keyed
// entries make for clients behind a shared NAT.
const UNKNOWN_CLIENT_IP = "unknown";

// Bound on the isolate-local cache. Anonymous traffic is low-volume and each
// entry is tiny, but the map must not grow without limit inside a long-lived
// isolate; oldest-first eviction (Map preserves insertion order) just costs the
// evicted client a re-mint.
const GUEST_CACHE_MAX_ENTRIES = 1_000;

/** A bearer to call the Platform API with, or why an anonymous one could not be minted. */
export type BearerResult =
  | { ok: true; token: string }
  | { ok: false; failure: GuestMintFailure };

type GuestCacheEntry = {
  minted?: { token: string; expiresAt: number };
  inFlight?: Promise<BearerResult>;
};

/**
 * Isolate-global guest-token cache, keyed by client IP. Mirrors `jwksCache` in
 * `auth.ts`: best-effort per isolate (a cold isolate re-mints) and deliberately
 * not backed by KV — the inspector's mint route is the authoritative rate
 * limiter (10/min/IP), and its own comment notes that worker-side limiting is
 * unreliable anyway. Two anonymous users behind one NAT share a guest identity;
 * that is acceptable for throwaway anonymous use.
 */
const guestTokenCache = new Map<string, GuestCacheEntry>();

/**
 * The bearer to authenticate Platform API calls with. For an authenticated
 * request it is the token `index.ts` already verified. For an anonymous one it
 * is a guest token minted lazily on first tool execution (NOT at
 * connect/`tools/list` — listing tools needs no Platform API, so an anonymous
 * preflight must not create a guest session) and re-minted before it expires.
 * Concurrent callers on the same IP share one mint; a mint failure comes back
 * with its reason, surfaces as a tool error, and is retried next call.
 */
export async function getBearerToken(
  env: Env,
  verifiedToken: string | undefined,
  clientIp: string | undefined
): Promise<BearerResult> {
  if (verifiedToken) return { ok: true, token: verifiedToken };

  const key = clientIp ?? UNKNOWN_CLIENT_IP;
  let entry = guestTokenCache.get(key);
  if (!entry) {
    entry = {};
    if (guestTokenCache.size >= GUEST_CACHE_MAX_ENTRIES) {
      const oldest = guestTokenCache.keys().next();
      if (!oldest.done) guestTokenCache.delete(oldest.value);
    }
    guestTokenCache.set(key, entry);
  }

  const cached = entry.minted;
  if (cached && cached.expiresAt - Date.now() > GUEST_TOKEN_REFRESH_SLACK_MS) {
    return { ok: true, token: cached.token };
  }

  // Absent or within the refresh window → (re)mint once, shared across
  // concurrent callers.
  const pending = entry;
  if (!pending.inFlight) {
    pending.inFlight = mintGuestToken(env, clientIp)
      .then((result): BearerResult => {
        if (!result.ok) {
          pending.minted = undefined;
          return result;
        }
        pending.minted = { token: result.token, expiresAt: result.expiresAt };
        return { ok: true, token: result.token };
      })
      .finally(() => {
        pending.inFlight = undefined; // allow refresh/retry next call
      });
  }
  return pending.inFlight;
}

/**
 * Build the per-request MCP server. `createMcpHandler` calls this once per HTTP
 * request (for either era), so it must register the same surface every time
 * for the same caller — keep it side-effect-free apart from the registrations
 * themselves and the cached features read that decides which betas they list.
 */
async function buildServer(
  env: Env,
  ctx: McpRequestContext,
  caller?: McpCaller
): Promise<McpServer> {
  // `authInfo` is strict pass-through from `index.ts`, which has already
  // verified the bearer (AuthKit or guest). Absent → anonymous request.
  const verifiedToken = ctx.authInfo?.token;
  // Edge-provided client IP, trustworthy here because Cloudflare sets it on the
  // inbound hit. Forwarded to the rate-limited mint route so it can limit per
  // client rather than per worker. `requestInfo` is optional on the context
  // type (stdio serving never sets it), hence the optional chain.
  const clientIp =
    ctx.requestInfo?.headers.get("cf-connecting-ip") ?? undefined;

  const server = new McpServer(SERVER_INFO, {
    // The MCP equivalent of the hosted agent's prompt rule: this worker has no
    // system prompt of its own, so `instructions` is the only place it can
    // tell a model what to do with the URLs it hands back.
    instructions: SERVER_INSTRUCTIONS,
    // Declared here rather than via `registerCapabilities` after construction:
    // the SDK merges these with the ones `registerTool`/`registerResource`
    // add, so nothing is lost, and a post-construction call is an extra
    // failure mode (it throws once a transport is attached) for no gain.
    capabilities: { extensions: SKILLS_EXTENSION_CAPABILITY },
    // The workerd default already resolves to this eval-free validator; passing
    // it explicitly pins that choice regardless of how the bundle is built.
    jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
  });

  // The calling agent's own name, from the request this server was built for.
  // `requestInfo` is optional on the context type (stdio serving never sets
  // one), so an absent header simply leaves the launcher unnamed rather than
  // guessing.
  const callerUserAgent = ctx.requestInfo?.headers.get("user-agent") ?? undefined;
  const claims = ctx.authInfo?.extra?.claims as { iss?: unknown } | undefined;
  const isGuestSession = !ctx.authInfo || claims?.iss === GUEST_ISSUER;

  const platformApiUrl = requirePlatformApiUrl(env);
  // A guest belongs to no organization, so asking would only cost a request;
  // an anonymous caller has no token to ask with until a tool runs.
  const features =
    verifiedToken && !isGuestSession
      ? await resolveCallerFeatures({
          baseUrl: platformApiUrl,
          token: verifiedToken,
          userAgent: "mcpjam-mcp-worker/0.2.0",
        })
      : {};

  const toolContext: PlatformToolContext = {
    getBearerToken: () => getBearerToken(env, verifiedToken, clientIp),
    runtimeEnv: {
      PLATFORM_API_URL: platformApiUrl,
      MCPJAM_APP_ORIGIN: resolveAppOrigin(env),
    },
    ...(callerUserAgent ? { callerUserAgent } : {}),
    ...(caller?.clientName ? { callerClientName: caller.clientName } : {}),
    ...(caller ? { onGuestMintFailed: caller.onGuestMintFailed } : {}),
    isGuestSession,
    features,
  };

  const registrar = createSessionToolRegistrar(server);
  registerShowServersTool(registrar, toolContext);
  registerPlatformCatalogTools(registrar, toolContext);

  // Skills are served to EVERY caller, anonymous included. They are public
  // documentation about this server's own tools, they touch no platform data,
  // and nothing in this path reaches `getBearerToken` — so gating them behind
  // auth would withhold the instructions for tools the caller can already see.
  registerSkillsSurface(server);

  return server;
}

/**
 * Serve one `/mcp` request. `authInfo` is pass-through — the handler verifies
 * nothing itself.
 *
 * The handler is built per request so the factory closes over *this* request's
 * `env`. A module-scoped handler reading a shared `let currentEnv` would be
 * unsound: `fetch` awaits request classification (body read + era routing)
 * before it calls the factory, so a second request can reassign the binding in
 * between and the first would build its server against the wrong bindings.
 * The cost is near zero — `createMcpHandler` only allocates the handler object
 * and its event bus; the expensive part, registering the tool catalog, is
 * per-request under this SDK either way, since the factory is invoked once per
 * request by design.
 *
 * `handler.close()` is never called. That is safe only under the no-SSE
 * invariant: this worker registers no subscriptions and its tools emit no
 * progress/logging notifications, so `responseMode: "auto"` never upgrades a
 * response to a stream and no keepalive interval is ever created. Adding
 * either would require closing the handler once the exchange completes.
 */
export function handleMcpRequest(
  request: Request,
  env: Env,
  options?: McpHandlerRequestOptions,
  caller?: McpCaller
): Promise<Response> {
  const handler = createMcpHandler(
    (ctx) => buildServer(env, ctx, caller),
    // The default posture, spelled out: one handler serves the modern era and,
    // through the stateless fallback, 2025-era clients. Legacy clients get no
    // `Mcp-Session-Id` and a spec-compliant 405 on GET/DELETE.
    { legacy: "stateless" }
  );
  return handler.fetch(request, options);
}

/**
 * Every tool on this worker is a Platform API adapter, so a missing
 * `PLATFORM_API_URL` is a deploy-time misconfiguration, not a degraded mode.
 * Without this the optional binding would reach `PlatformApiClient` as
 * `undefined` and every call would fetch `undefined/projects` — an opaque
 * network error instead of a legible one. Mirrors the `AUTHKIT_DOMAIN` /
 * `WORKOS_CLIENT_ID` fail-fast checks in `index.ts`.
 */
function requirePlatformApiUrl(env: Env): string {
  const url = env.PLATFORM_API_URL;
  if (!url) {
    throw new Error("Server misconfigured: PLATFORM_API_URL is not set");
  }
  return url;
}

/**
 * Where a HUMAN opens the links this worker hands back.
 *
 * Explicit `MCPJAM_APP_ORIGIN` first. Falling back to the API URL's origin is
 * not a guess: every configured environment serves the app and `/api/v1` from
 * the same host, so a staging worker keeps minting staging links and a local
 * one keeps minting localhost links without a config change. The hosted
 * default is the last resort, and only reachable if `PLATFORM_API_URL` is
 * itself unparseable — which `requirePlatformApiUrl` has already made
 * unlikely.
 *
 * Never derived inside the SDK: `@mcpjam/sdk/platform` is runtime-agnostic and
 * reads no ambient configuration, so every adapter answers this question for
 * itself.
 */
function resolveAppOrigin(env: Env): string {
  const explicit = env.MCPJAM_APP_ORIGIN?.trim();
  if (explicit) {
    try {
      // PARSED, not trusted. `buildAppPermalink` rejects an origin with a path
      // prefix, a query, credentials, or a non-http(s) scheme — and the
      // adapter catches that rejection per link, so one malformed variable
      // would silently strip every permalink from every tool result on the
      // deployment, with nothing failing to point at the cause. Normalizing to
      // `.origin` here also drops a trailing slash, which is the likeliest way
      // for someone to write this by hand.
      const parsed = new URL(explicit);
      // The SCHEME too, not just parseability: `ftp://app.mcpjam.com` parses
      // happily and `.origin` hands it straight back, so a protocol check is
      // the difference between this guard working and merely appearing to.
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
      // Fall through to the API origin rather than minting nothing at all.
    }
  }
  try {
    return new URL(requirePlatformApiUrl(env)).origin;
  } catch {
    return DEFAULT_MCPJAM_APP_ORIGIN;
  }
}
