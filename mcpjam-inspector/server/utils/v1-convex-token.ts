import { getRequestLocal } from "../middleware/request-local.js";
import { HOSTED_MODE } from "../config.js";
import { logger } from "./logger.js";
/**
 * Convex bearer resolution for the public /api/v1 surface.
 *
 * Convex client auth (`ConvexHttpClient.setAuth`) and several Convex HTTP
 * routes are JWT-only, but /api/v1 callers authenticate with WorkOS API keys
 * (`sk_…`). For those requests the Inspector exchanges its service-token
 * delegation (the same `x-mcpjam-acting-as` / `x-mcpjam-acting-in-org` trust
 * model used by `authorizeBatch`) for a short-lived org-scoped JWT minted by
 * the backend's `POST /web/delegated-token`. JWT callers pass through
 * untouched.
 *
 * The minted token is an internal credential: it is held in this process
 * (request flow + background eval task closures) and is never returned to
 * the API caller.
 */
import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import { ConvexHttpClient } from "convex/browser";
import {
  AuthKitVerificationError,
  verifyAuthKitToken,
} from "../services/authkit-jwt.js";
import {
  bindGrant,
  exchangeForApprovedAction,
  requestBackgroundGrant,
  startGrantBearer,
  type BackgroundRunKind,
  type GrantBearer,
  type GrantSubject,
} from "../services/run-tokens.js";
import { isTokenExchangeEnabled } from "../services/token-exchange.js";
import {
  ErrorCode,
  WebRouteError,
  assertBearerToken,
  parseErrorMessage,
} from "../routes/web/errors.js";
import {
  agentAttributionCacheKey,
  agentAttributionHeaders,
  resolveAgentSurface,
  stableAgentAttribution,
  volatileAgentAttribution,
  type AgentAttribution,
} from "./agent-attribution.js";
import {
  assertSessionServable,
  SESSION_CHECK_UNAVAILABLE_REASON,
} from "../middleware/session-revocation.js";
import { usableExchangedBearer } from "./org-bound-credential.js";
import {
  requireServiceCredential,
  WORKOS_API_KEY_FEATURE,
} from "../services/service-credential.js";

const MINT_TIMEOUT_MS = 10_000;
// Re-mint when the cached token is within this window of expiry. Generous
// because background eval runs capture the token at POST time and keep using
// it for the duration of the run.
const EXPIRY_SLACK_MS = 10 * 60 * 1000;
// Assumed TTL when the mint response omits `expiresAt`. Must comfortably
// exceed EXPIRY_SLACK_MS — a fallback of exactly the slack window would put
// the token inside the re-mint window the moment it's cached, turning the
// cache into a per-request mint. Tokens live ~2h server-side; 1h is safe.
const FALLBACK_TTL_MS = 60 * 60 * 1000;

type CachedToken = { token: string; expiresAt: number };

// Keyed by `${workosUserId}:${organizationId}:${surface}:${apiKeyId}` — the
// inputs BAKED INTO the minted token. Attribution is part of the key because a
// token carries it: sharing one across surfaces would label a CLI write as
// Slack, and a wrong attribution is worse than none because it gets believed.
// Only the stable half of an attribution is ever cached (see
// `agentAttributionCacheKey`), so this still costs roughly one mint per
// user+org+surface per ~2h token lifetime.
const mintedTokenCache = new Map<string, CachedToken>();
const inflightMints = new Map<string, Promise<CachedToken>>();

function delegationContext(c: Context): {
  workosUserId: string;
  organizationId: string;
} {
  const workosUserId = c.get("workosUserId");
  const organizationId = c.get("mcpjamOrganizationId");
  if (!workosUserId || !organizationId) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Missing WorkOS delegation context for Convex token exchange"
    );
  }
  return { workosUserId, organizationId };
}

async function mintDelegatedToken(
  workosUserId: string,
  organizationId: string,
  attribution?: AgentAttribution
): Promise<CachedToken> {
  const convexUrl = process.env.CONVEX_HTTP_URL;
  if (!convexUrl) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Server missing CONVEX_HTTP_URL configuration"
    );
  }
  const serviceToken = requireServiceCredential(WORKOS_API_KEY_FEATURE);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MINT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${convexUrl}/web/delegated-token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${serviceToken}`,
        "x-mcpjam-acting-as": workosUserId,
        "x-mcpjam-acting-in-org": organizationId,
        // Which agent channel drove this. Sent on the MINT, alongside the
        // existing delegation headers and under the same trust rule: only a
        // holder of the service token can reach this endpoint, so the backend
        // can stamp these claims on the token knowing an API caller could not
        // have forged them. See ./agent-attribution.ts.
        ...agentAttributionHeaders(attribution),
      },
      signal: controller.signal,
    });
  } catch (error) {
    const isAbort =
      error instanceof Error &&
      (error.name === "AbortError" ||
        (error as { code?: string }).code === "ABORT_ERR");
    throw new WebRouteError(
      isAbort ? 504 : 502,
      ErrorCode.SERVER_UNREACHABLE,
      isAbort
        ? `Delegated token exchange timed out after ${MINT_TIMEOUT_MS}ms`
        : `Failed to reach delegated token exchange: ${parseErrorMessage(
            error
          )}`
    );
  } finally {
    clearTimeout(timeoutId);
  }

  type MintResponse = { ok?: boolean; token?: string; expiresAt?: number };
  let body: MintResponse | null = null;
  try {
    body = (await response.json()) as MintResponse;
  } catch {
    // handled below
  }
  if (!response.ok || !body?.ok || typeof body.token !== "string") {
    throw new WebRouteError(
      response.status === 403 ? 403 : 502,
      response.status === 403 ? ErrorCode.FORBIDDEN : ErrorCode.INTERNAL_ERROR,
      `Delegated token exchange failed (${response.status})`
    );
  }
  return {
    token: body.token,
    expiresAt:
      typeof body.expiresAt === "number"
        ? body.expiresAt
        : Date.now() + FALLBACK_TTL_MS,
  };
}

/**
 * The auth methods whose caller has NO Convex-verifiable bearer of their own,
 * so the gateway mints a delegated org-scoped JWT for them.
 *
 * One set, two consumers. `getConvexBearerForRequest` and
 * `getConvexBearerThunkForRequest` used to spell this out separately, once
 * positively and once negatively — and the drift is silent in the direction
 * that matters: add a fourth service credential to only one, and that caller
 * still gets a bearer, it just stops REFRESHING partway through a multi-hour
 * run. Tested on the LABEL rather than on the presence of the identity vars,
 * because a JWT caller can carry those vars too and minting for them would
 * swap a user's own bearer for a delegated one.
 */
const DELEGATED_AUTH_METHODS = new Set([
  "workos_api_key",
  "workos_agent",
  "slack_service",
  "discord_service",
]);

function usesDelegatedToken(c: Context): boolean {
  const authMethod = c.get("authMethod");
  return (
    typeof authMethod === "string" && DELEGATED_AUTH_METHODS.has(authMethod)
  );
}

/**
 * The organization this request is CONFINED TO, or `undefined` for a caller
 * who is confined to nothing.
 *
 * The backend applies this itself for anything that resolves MEMBERSHIP: the
 * token's org claim is enforced by `delegatedScopeAllowsOrganization` inside
 * `getOrgMembership` (mcpjam-backend `convex/lib/authorization.ts`), which
 * every `resolveProjectAccess`/`requireOrgRole`/`requireProjectRole` path
 * runs through. What the backend cannot clamp is a query that ENUMERATES
 * memberships without naming an org: `organizations:getMyOrganizations` and
 * `projects:getMyProjects` walk the user's membership rows directly and
 * answer for the acting HUMAN across every org they belong to — strictly more
 * than an org-bound `sk_` key may see. A route serving such a query must
 * intersect the result with this.
 *
 * Read the AUTH METHOD, not the presence of `mcpjamOrganizationId`: a session
 * JWT caller can carry the var too (it is the org their UI is looking at), and
 * clamping them to it would hide the other orgs they legitimately belong to —
 * the exact list this endpoint exists to return.
 *
 * FAILS CLOSED. A delegated caller whose org cannot be resolved throws rather
 * than returning `undefined`, because `undefined` here means "confined to
 * nothing" — the caller would skip the clamp entirely and receive everything.
 * The two states are opposites and must not share a return value. Routes are
 * free to call this before OR after the token mint (`POST /projects` clamps
 * before minting), so this throw cannot lean on `delegationContext` having
 * already rejected the same broken state.
 */
export function getDelegatedOrganizationId(c: Context): string | undefined {
  if (!usesDelegatedToken(c)) return undefined;
  const organizationId = c.get("mcpjamOrganizationId");
  if (typeof organizationId !== "string" || organizationId.length === 0) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Missing WorkOS delegation context for organization scoping"
    );
  }
  return organizationId;
}

/**
 * Resolve the bearer to use against Convex for this request:
 *   - JWT callers (WorkOS session, guest): the original bearer, verbatim.
 *   - WorkOS API-key callers: a cached short-lived delegated JWT.
 *   - Slack service callers: the same, for the LINKED user the request names.
 *     The `slk_` token itself is never exchanged — it identifies the bot, not
 *     a person, and the delegated token is minted for the human behind the
 *     Slack identity. The backend re-verifies that user's org membership on
 *     every mint, so an unlinked or removed user cannot be delegated for.
 *
 * Background tasks that outlive the request (async eval runs) should call
 * this once during the request and capture the returned string — the token's
 * TTL (hours) comfortably covers a capped eval run.
 */
export async function getConvexBearerForRequest(c: Context): Promise<string> {
  const activeTurn = getRequestLocal(c, "turnAuthorizationBearer");
  if (activeTurn) return activeTurn();
  // Both non-JWT auth methods need a minted token. Dispatching on
  // `authMethod` rather than on the presence of the delegation context vars
  // is deliberate: a JWT caller can carry those vars too, and minting for
  // them would swap a user's own bearer for a delegated one.
  if (!usesDelegatedToken(c)) {
    return assertBearerToken(c);
  }
  // An `sk_` key the backend exchanged (`MCPJAM_TOKEN_EXCHANGE`): its token,
  // not one minted with acting-as, while it has life left. A request kept
  // past that (a durable continuation) mints as it would with the switch off.
  const exchanged = getRequestLocal(c, "exchangedConvexBearer");
  const exchangedBearer = usableExchangedBearer({
    exchangedBearer: exchanged?.token,
    exchangedBearerExpiresAt: exchanged?.expiresAt,
  });
  if (exchangedBearer) return exchangedBearer;
  const { workosUserId, organizationId } = delegationContext(c);
  return getConvexBearerForDelegation(
    workosUserId,
    organizationId,
    stableAgentAttribution(c)
  );
}

/**
 * A RE-RESOLVING bearer for work that outlives the request.
 *
 * `getConvexBearerForRequest` hands back a string, which is right for anything
 * that finishes inside the request. A swarm run does not: it detaches after a
 * 202 and can fan out for hours, while a delegated JWT lives ~2h. A captured
 * string simply stops working partway through, and every later call — attempt
 * claims, terminal reports, transcript persists — fails on a run that looks
 * half-finished.
 *
 * Call this WHILE THE CONTEXT IS LIVE: it reads the delegation identity now
 * and closes over the ids, so the returned thunk never touches `c`. Each call
 * re-mints (or returns the cached token, which `getConvexBearerForDelegation`
 * already refreshes near expiry).
 *
 * For a session/guest JWT caller the thunk captures one access token. It does
 * NOT receive the browser's refreshed tokens, and the access token can expire
 * while the browser remains signed in. A longer background run can therefore
 * lose authorization for heartbeats and persistence. Fixing that requires a
 * renewable, scoped execution credential; the stale-run sweep only reports
 * the resulting loss of contact, not its cause.
 */
export function getConvexBearerThunkForRequest(
  c: Context
): () => Promise<string> {
  if (usesDelegatedToken(c)) {
    const { workosUserId, organizationId } = delegationContext(c);
    // Read the attribution now, while the context is live — the thunk runs
    // long after this request is gone and must never touch `c`.
    const attribution = stableAgentAttribution(c);
    return () =>
      getConvexBearerForDelegation(workosUserId, organizationId, attribution);
  }
  const bearer = assertBearerToken(c);
  return async () => bearer;
}

/** The run a background bearer is for: its kind, and an id for the logs. */
export type BackgroundRun = { kind: BackgroundRunKind; id?: string };

/**
 * The caller's own credential, when it can make a background grant: an `sk_`
 * key, or a first-party browser session, whose revocation the backend checks
 * on every renewal. Agents, bots and tokens for the MCP resource resolve
 * their bearer as before.
 */
async function grantSubjectOf(
  c: Context,
): Promise<{ subject: GrantSubject; sessionId?: string } | undefined> {
  const header = c.req.header("authorization");
  const bearer = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const surface = resolveAgentSurface(c);
  if (c.get("authMethod") === "workos_api_key") {
    return bearer.startsWith("sk_")
      ? { subject: { type: "api_key", key: bearer, surface } }
      : undefined;
  }
  if (c.get("authMethod") !== "authkit_jwt" || !bearer) return undefined;
  let sessionId: string | undefined;
  try {
    sessionId = (await verifyAuthKitToken(bearer)).sid;
  } catch (error) {
    // Not a first-party session; the path below decides what it may do.
    if (error instanceof AuthKitVerificationError) return undefined;
    throw error;
  }
  if (!sessionId) return undefined;
  assertSessionServable(sessionId, { requireFresh: false, path: c.req.path });
  return { subject: { type: "session", bearer, surface }, sessionId };
}

async function grantForRequest(
  c: Context,
  projectId: string,
  run: BackgroundRun,
): Promise<{ grant: GrantBearer; sessionId?: string } | undefined> {
  if (!HOSTED_MODE || !isTokenExchangeEnabled() || c.get("guestId")) return;
  const held = await grantSubjectOf(c);
  if (!held) return undefined;
  let answer: Awaited<ReturnType<typeof requestBackgroundGrant>>;
  try {
    answer = await requestBackgroundGrant(held.subject, {
      kind: run.kind,
      runId: run.id ?? randomUUID(),
      projectId,
    });
  } catch (error) {
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      `Background authorization failed: ${parseErrorMessage(error)}`,
    );
  }
  if (answer.kind === "unsupported") {
    logger.info("Backend has no background grants; delegating as before", {
      event: "auth.background_grant_unsupported",
      status: answer.status,
    });
    return undefined;
  }
  if (answer.kind === "refused") {
    throw new WebRouteError(
      answer.status,
      answer.status === 401 ? ErrorCode.UNAUTHORIZED : ErrorCode.FORBIDDEN,
      answer.message ??
        "Cannot authorize background execution for this project",
    );
  }
  return { grant: startGrantBearer(answer.grant), sessionId: held.sessionId };
}

/**
 * A background grant for work this request leaves running
 * (`services/run-tokens.ts`), or undefined where none applies: the switch
 * `MCPJAM_TOKEN_EXCHANGE` is off, the deployment isn't hosted, the caller is
 * a guest or holds a credential grants don't take, or the backend has no
 * grants yet. The run ends it with `release()`. Call while the request lives.
 */
export async function getBackgroundGrantForRequest(
  c: Context,
  projectId: string,
  run: BackgroundRun,
): Promise<GrantBearer | undefined> {
  return (await grantForRequest(c, projectId, run))?.grant;
}

/** A 503 from a stale revocation list, not a revoked or unnamed session. */
function isSessionListUnavailable(error: unknown): boolean {
  return (
    error instanceof WebRouteError &&
    error.status === 503 &&
    error.details?.reason === SESSION_CHECK_UNAVAILABLE_REASON
  );
}

/**
 * Authorize detached work while the browser token is still valid. With
 * `run`, a background grant replaces delegation where one applies, and
 * `releaseRunBearer` on the returned thunk ends it.
 */
export async function getBackgroundRunBearerForRequest(
  c: Context,
  projectId: string,
  options: {
    requireFreshSessionOnUse?: boolean;
    allowOriginalBearerOnMintFailure?: boolean;
    run?: BackgroundRun;
    /**
     * Return the renewal closure when the revocation list is stale, instead
     * of failing setup. The closure still refuses a revoked or unnamed
     * session, and the caller retries once the list is current. Delegation
     * failures still fail setup.
     */
    retryWhenSessionListUnavailable?: boolean;
  } = {},
): Promise<() => Promise<string>> {
  const granted = options.run
    ? await grantForRequest(c, projectId, options.run)
    : undefined;
  if (granted) {
    const { grant, sessionId } = granted;
    const path = c.req.path;
    return bindGrant(async () => {
      // The backend checks the session at each renewal; this keeps the
      // per-use check a delegated run has.
      if (options.requireFreshSessionOnUse && sessionId)
        assertSessionServable(sessionId, { requireFresh: true, path });
      return grant.current();
    }, grant);
  }
  if (usesDelegatedToken(c) || c.get("guestId")) {
    return getConvexBearerThunkForRequest(c);
  }
  const bearer = assertBearerToken(c);
  // Never elevate an unverified claim to service-token delegation.
  const verifyMcpSession = (token: string) =>
    verifyAuthKitToken(token, undefined, { allowMcpResourceAudience: true });
  const session = await verifyMcpSession(bearer).catch((error: unknown) => {
    if (error instanceof AuthKitVerificationError) {
      throw new WebRouteError(
        401,
        ErrorCode.UNAUTHORIZED,
        "Invalid or expired session token",
      );
    }
    throw error;
  });
  // A session known to be revoked is refused before anything is delegated
  // (MJ-011). Freshness is not required here: the project lookup below runs
  // under the caller's own bearer, and Convex checks the session itself.
  assertSessionServable(session.sid, {
    requireFresh: false,
    path: c.req.path,
  });
  // Native installs have no service credential. Keep the verified member
  // bearer; expiration/revocation stops work rather than elevating it.
  if (!HOSTED_MODE) return async () => {
    await verifyMcpSession(bearer);
    assertSessionServable(session.sid, { requireFresh: false, path: c.req.path });
    return bearer;
  };
  const convexUrl = process.env.CONVEX_URL;
  if (!convexUrl) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Server missing CONVEX_URL configuration",
    );
  }
  const authorized = getRequestLocal(c, "authorizedProject");
  let organizationId =
    authorized?.projectId === projectId && authorized.bearer === bearer
      ? authorized.organizationId
      : undefined;
  // Resolve the organization from the project authorized by the ORIGINAL
  // credential, not from a client header or the browser's active organization.
  if (!organizationId) {
    const client = new ConvexHttpClient(convexUrl);
    client.setAuth(bearer);
    const projects = (await client.query(
      "projects:getMyProjects" as never,
      {} as never,
    )) as Array<{ _id: string; organizationId?: string }>;
    organizationId = projects.find((row) => row._id === projectId)?.organizationId;
  }
  if (!organizationId) {
    throw new WebRouteError(
      403,
      ErrorCode.FORBIDDEN,
      "Cannot authorize background execution for this project",
    );
  }
  const attribution = stableAgentAttribution(c);
  const path = c.req.path;
  const getBearer = async () => {
    if (options.requireFreshSessionOnUse)
      assertSessionServable(session.sid, { requireFresh: true, path });
    try {
      return await getConvexBearerForDelegation(session.sub, organizationId, attribution);
    } catch (error) {
      if (!options.allowOriginalBearerOnMintFailure || !(error instanceof WebRouteError) ||
          (error.status !== 502 && error.status !== 504)) throw error;
      // Only a transient mint failure can use the original bearer. It remains
      // subject to signature, expiry, revocation and downstream project checks.
      await verifyMcpSession(bearer);
      assertSessionServable(session.sid, { requireFresh: true, path });
      logger.warn("Persistence delegation unavailable; using verified request credentials", { status: error.status });
      return bearer;
    }
  };
  // Fail before creating a durable run if delegation is unavailable. The
  // backend rechecks membership on each mint; the token stays server-side.
  // A stale revocation list is not that failure: the closure still refuses a
  // known revocation, and a caller that will retry can keep it. Dropping the
  // closure would leave a long run on the short browser token after the list
  // recovers.
  try {
    await getBearer();
  } catch (error) {
    if (
      !options.retryWhenSessionListUnavailable ||
      !isSessionListUnavailable(error)
    ) {
      throw error;
    }
  }
  return getBearer;
}

/**
 * The bearer for EXECUTING AN APPROVED PROPOSAL, minted fresh rather than
 * cached.
 *
 * This is the one path that carries the volatile half of an attribution — the
 * proposal's action id, and the request id of the execution — because it is
 * the one path where they are the point: they are the join between "a human
 * pressed Run it in Slack" and the row that changed. A cached token cannot
 * carry them (it would stamp one request's ids on every later request sharing
 * the cache key), so this deliberately pays a mint.
 *
 * The cost is proportionate. Execution already re-verifies membership,
 * self-dispatches a whole operation and spends; one extra token exchange is
 * noise against that, and unlike the read path it does not repeat per poll.
 *
 * A JWT caller has nothing to mint, so they get their own bearer verbatim and
 * no attribution — which is correct: they are not a delegated agent.
 */
export async function getConvexBearerForApprovedAction(
  c: Context,
  agentActionId: string
): Promise<string> {
  if (!usesDelegatedToken(c)) {
    return assertBearerToken(c);
  }
  // An `sk_` key the backend exchanges (`MCPJAM_TOKEN_EXCHANGE`): once more,
  // uncached, so the token names this action.
  const key = assertBearerToken(c);
  if (
    isTokenExchangeEnabled() &&
    c.get("authMethod") === "workos_api_key" &&
    key.startsWith("sk_")
  ) {
    const { surface, requestId } = volatileAgentAttribution(c, agentActionId);
    const answer = await exchangeForApprovedAction(key, surface, {
      agentActionId,
      ...(requestId ? { requestId } : {}),
    });
    if (answer.kind === "exchanged") return answer.token;
    if (answer.kind === "refused") {
      throw new WebRouteError(
        answer.status,
        answer.status === 401 ? ErrorCode.UNAUTHORIZED : ErrorCode.FORBIDDEN,
        answer.message ?? "API key exchange refused",
      );
    }
  }
  const { workosUserId, organizationId } = delegationContext(c);
  const minted = await mintDelegatedToken(
    workosUserId,
    organizationId,
    volatileAgentAttribution(c, agentActionId)
  );
  return minted.token;
}

/**
 * Delegation-direct variant for background callers with no request at all
 * (the scheduled-evals worker): mint (or reuse) a short-lived org-scoped
 * JWT for the given WorkOS user id + organization. Same cache + in-flight
 * dedupe as the request path; membership is re-verified by the backend on
 * every actual mint.
 */
export async function getConvexBearerForDelegation(
  workosUserId: string,
  organizationId: string,
  attribution?: AgentAttribution
): Promise<string> {
  const cacheKey = `${workosUserId}:${organizationId}:${agentAttributionCacheKey(
    attribution
  )}`;

  const cached = mintedTokenCache.get(cacheKey);
  if (cached && cached.expiresAt - Date.now() > EXPIRY_SLACK_MS) {
    return cached.token;
  }

  const inflight = inflightMints.get(cacheKey);
  if (inflight) {
    return (await inflight).token;
  }

  const mintPromise = mintDelegatedToken(
    workosUserId,
    organizationId,
    attribution
  )
    .then((minted) => {
      mintedTokenCache.set(cacheKey, minted);
      return minted;
    })
    .finally(() => {
      inflightMints.delete(cacheKey);
    });
  inflightMints.set(cacheKey, mintPromise);
  return (await mintPromise).token;
}
