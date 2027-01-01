import { createHash } from "node:crypto";
import { handleReportsBearer } from "./reports-bearer.js";
import type { Context, Next } from "hono";
import {
  ErrorCode,
  WebRouteError,
  hostedOnlyResponse,
} from "../routes/web/errors.js";
import { validateGuestTokenDetailedAsync } from "../services/guest-token.js";
import { getWorkOSClient } from "../services/workos-client.js";
import { resolveUserByExternalId } from "../services/identity.js";
import { lookupWorkosKeyBinding } from "../services/workos-key-bindings.js";
import {
  AGENT_REFUSAL_MESSAGES,
  AGENT_REGISTRATION_FEATURE,
  resolveAgentRegistrationCaller,
  type AgentRegistrationCaller,
  type AgentRegistrationClaims,
} from "../services/agent-registration-caller.js";
import {
  classifyAuthKitBearer,
  type AuthKitBearerVerdict,
} from "../services/authkit-jwt.js";
import { getRequestLocal, setRequestLocal } from "./request-local.js";
import {
  handleSlackServiceAuth,
  isSlackServiceToken,
} from "./slack-service-auth.js";
import { logger } from "../utils/logger.js";
import { scrubCredentialUrl } from "../../shared/credential-urls.js";
import { setRequestLogContext } from "../utils/request-logger.js";
import { logConvexId } from "../utils/log-convex-id.js";
import {
  handleSurfaceServiceAuth,
  isDiscordServiceToken,
} from "./surface-service-auth.js";
import { refuseUnservableSession } from "./session-revocation.js";
import { rateLimitResponse } from "../lib/rate-limit-contract.js";
import { guardWorkosValidation } from "./preauth-flood-guard.js";
import { hasServiceCredential, isServiceCredentialUnavailableError, WORKOS_API_KEY_FEATURE } from "../services/service-credential.js";
import {
  cachedBindingRefusal,
  evictExchangedApiKey,
  exchangeApiKey,
  type ApiKeyExchange,
} from "../services/token-exchange.js";

/**
 * The sign-out route (`routes/web/auth-session.ts`). It records the revocation
 * of the caller's own session and must answer for a session this process has
 * already marked — a second tab, or a retried sign-out — rather than refuse it.
 */
export const SESSION_REVOKE_PATH = "/api/web/auth-session/revoke";

/**
 * Reusable Hono middleware that:
 * 1. Requires a Bearer token in the Authorization header (401 if missing).
 * 2. If the token starts with `slk_`, handles it as the Slack bot's service
 *    credential (see slack-service-auth.ts) — allowlisted paths only.
 * 3. If the token starts with `sk_`, validates it as a WorkOS API key
 *    (memoized per request) and resolves the owning MCPJam user.
 * 4. Otherwise attempts to validate it as a guest JWT.
 * 5. If valid guest token, sets `c.set("guestId", guestId)`.
 * 6. If not a guest token and it claims a WorkOS AuthKit issuer, VERIFIES it
 *    (signature, issuer, audience, expiry) — `authkit_jwt` on success, 401 on
 *    a token that fails, and 401 `SESSION_REVOKED` for a session known to be
 *    revoked. A verified agent-registration token (auth.md) becomes
 *    `workos_agent` instead, handled like an org-bound `sk_` key. Anything
 *    else passes through for Convex to judge.
 *
 * Prefix discrimination is sound: real WorkOS JWTs start with `eyJ`
 * (base64 `{"`), so `sk_`/`slk_` prefixes are unambiguous and those
 * branches never fall through to JWT validation. `slk_` is checked FIRST
 * because `startsWith("sk_")` would not match it, but the ordering is made
 * explicit so a future prefix change cannot silently route a Slack token
 * into the WorkOS-key branch — which mints delegated tokens.
 */

/**
 * Per-key token bucket for `sk_` validations. WorkOS validate is ~200ms
 * and counts against our org-wide WorkOS rate budget; a misbehaving
 * client should not be able to drain it. In-process Map — resets on
 * deploy, which is fine for v1.
 *
 * Limits: 60 req/min sustained, burst 10. Buckets refill linearly.
 */
const WORKOS_RATE_LIMIT_PER_MIN = 60;
const WORKOS_RATE_BURST = 10;
const WORKOS_RATE_REFILL_PER_MS = WORKOS_RATE_LIMIT_PER_MIN / 60_000;

interface TokenBucket {
  /** Available tokens (fractional). */
  tokens: number;
  /** Last refill timestamp (ms). */
  lastRefill: number;
}

const workosKeyBuckets = new Map<string, TokenBucket>();

// Cleanup stale buckets every 5 minutes so revoked keys don't leak memory.
setInterval(() => {
  const now = Date.now();
  for (const [id, bucket] of workosKeyBuckets) {
    if (now - bucket.lastRefill > 5 * 60_000) {
      workosKeyBuckets.delete(id);
    }
  }
}, 5 * 60_000).unref();

/**
 * Try to consume one token from the bucket for `keyId`. Returns the
 * number of milliseconds the caller should wait before retrying, or
 * `null` if the request was admitted. Rejecting BEFORE incrementing
 * matches token-bucket semantics — a depleted bucket stays depleted
 * until time passes.
 */
function consumeWorkOSToken(keyId: string): number | null {
  const now = Date.now();
  const existing = workosKeyBuckets.get(keyId);
  if (!existing) {
    workosKeyBuckets.set(keyId, {
      tokens: WORKOS_RATE_BURST - 1,
      lastRefill: now,
    });
    return null;
  }

  const elapsed = now - existing.lastRefill;
  const refilled = Math.min(
    WORKOS_RATE_BURST,
    existing.tokens + elapsed * WORKOS_RATE_REFILL_PER_MS
  );
  if (refilled < 1) {
    existing.tokens = refilled;
    existing.lastRefill = now;
    const deficit = 1 - refilled;
    const waitMs = Math.ceil(deficit / WORKOS_RATE_REFILL_PER_MS);
    return Math.max(waitMs, 1);
  }
  existing.tokens = refilled - 1;
  existing.lastRefill = now;
  return null;
}

const API_KEY_RATE_LIMITED =
  "API key rate limit exceeded. Slow down and retry.";

const EVAL_ADMISSION_PATH =
  /^\/api\/v1\/projects\/[^/]+\/eval-ingest\/(start-run|pay-iteration)$/;

function usesBackendEvalAdmission(c: Context): boolean {
  return (
    c.req.method === "POST" &&
    EVAL_ADMISSION_PATH.test(c.req.path)
  );
}

/**
 * Debit the credential's bucket once per request (a middleware mounted on a
 * parent and a child router must not count twice), or answer 429.
 */
function refuseOverRateLimit(
  c: Context,
  bucketKey: string,
  message: string,
): Response | null {
  if (getRequestLocal(c, "workosRateLimitConsumed")) return null;
  const waitMs = consumeWorkOSToken(bucketKey);
  if (waitMs !== null) {
    return rateLimitResponse(c, {
      message,
      waitMs,
      capacity: WORKOS_RATE_BURST,
      reason: "org-rate",
    });
  }
  setRequestLocal(c, "workosRateLimitConsumed", true);
  return null;
}

/** Test-only: clear all token buckets. */
export function resetWorkOSRateLimitForTests(): void {
  workosKeyBuckets.clear();
}

type ValidateApiKeyResult = {
  apiKey: {
    id: string;
    owner: { id: string };
  } | null;
};

/**
 * Whether this server is configured to validate `sk_…` keys at all. That
 * takes MCPJam's WorkOS admin key AND the service credential (the user lookup
 * and the delegated-token mint behind every key call), and neither ships
 * outside the hosted app. Only a server with NEITHER is the self-hosted case
 * that gets the hosted-only answer; one holding either keeps its ordinary
 * failure, so a WorkOS outage still reads as a failed validation (401), not
 * as "use the hosted app".
 */
function canValidateWorkosApiKeysHere(): boolean {
  return hasServiceCredential() || Boolean(process.env.WORKOS_API_KEY?.trim());
}

export async function bearerAuthMiddleware(
  c: Context,
  next: Next
): Promise<Response | void> {
  const authHeader = c.req.header("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    // Label the 401 before returning it. Every branch below rejects a caller
    // who at least presented something; this one rejects a caller who
    // presented nothing, and that is the only 4xx class that carries no
    // signal about our own health. Scanners and crawlers generate it in
    // bulk against the public API, so the storm monitor has to be able to
    // exclude it — see `credentialPresented` in `log-events.ts`.
    setRequestLogContext(c, { credentialPresented: false });
    return c.json(
      { code: ErrorCode.UNAUTHORIZED, message: "Bearer token required" },
      401
    );
  }

  // Set once, here, rather than per-branch: everything past this point had a
  // bearer, so every 401 it produces is somebody's credential failing —
  // invalid key, unknown user, orphaned key alike.
  setRequestLogContext(c, { credentialPresented: true });

  const token = authHeader.slice("Bearer ".length);

  // Slack bot service credential. Terminal either way: it authorizes the
  // request (returns null) or answers it (401/429/503). It must never fall
  // through to the WorkOS-key or JWT branches.
  if (isSlackServiceToken(token)) {
    const denied = await handleSlackServiceAuth(c, token);
    if (denied) return denied;
    return next();
  }

  if (isDiscordServiceToken(token)) {
    // Account-link minting is intentionally usable before an account link
    // exists. The route authenticates the bot credential itself and creates a
    // short-lived pending session; the normal agent paths still require the
    // linked surface identity below.
    if (c.req.path === "/api/surface-link/session") return next();
    const denied = await handleSurfaceServiceAuth(c, token, "discord");
    if (denied) return denied;
    return next();
  }

  // WorkOS API key branch. Real WorkOS JWTs begin with `eyJ`, so an
  // `sk_` prefix is unambiguous; this branch never falls through.
  if (token.startsWith("sk_")) {
    const flooded = guardWorkosValidation(c, token);
    if (flooded) return flooded;
    const handled = await authenticateApiKeyByExchange(c, next, token);
    if (handled !== FALL_BACK_TO_LOCAL_VALIDATION) return handled;
    // Request-local memoization: a single `/api/v1/...` call hits this
    // middleware AND `authorizeBatch`, both of which would otherwise
    // pay the ~200ms WorkOS validate cost. Cached per request only —
    // no cross-request cache, so revocation stays immediate.
    let validation = getRequestLocal(c, "workosApiKeyValidation") as
      | ValidateApiKeyResult
      | undefined;
    if (!validation) {
      try {
        // ~200ms validate latency (single global WorkOS endpoint, no
        // local JWKS path). Counts against our WorkOS rate budget.
        validation = (await getWorkOSClient().apiKeys.createValidation({
          value: token,
        })) as unknown as ValidateApiKeyResult;
      } catch (error) {
        // A self-hosted server cannot validate an `sk_…` key at all: that
        // takes MCPJam's WorkOS admin key and the service credential, neither
        // of which ships outside the hosted app. Say so — "Invalid API key"
        // would send the caller hunting for a problem with a key that is fine.
        if (!canValidateWorkosApiKeysHere()) {
          return hostedOnlyResponse(c, WORKOS_API_KEY_FEATURE);
        }
        logger.warn("WorkOS API key validation threw", {
          error: error instanceof Error ? error.message : String(error),
        });
        return c.json(
          { code: ErrorCode.UNAUTHORIZED, message: "Invalid API key" },
          401
        );
      }
      setRequestLocal(c, "workosApiKeyValidation", validation);
    }

    if (!validation.apiKey) {
      return c.json(
        { code: ErrorCode.UNAUTHORIZED, message: "Invalid API key" },
        401
      );
    }

    const workosKeyId = validation.apiKey.id;
    const workosUserId = validation.apiKey.owner.id;
    // Count the key's owner in usage analytics even when the refusals below
    // (rate limit, orphaned or expired key) return before identity is set.
    c.set("analyticsUserId", workosUserId);

    // Per-key rate limit. Reject BEFORE doing the Convex user lookup so a
    // flood can't tie up the database either. Debit once per request (memoized
    // like the validation/binding lookups above) so the limit isn't double
    // counted if the middleware ever runs on both a parent and child router.
    const limited = refuseOverRateLimit(c, workosKeyId, API_KEY_RATE_LIMITED);
    if (limited) return limited;

    let mcpjamUser;
    try {
      mcpjamUser = await resolveUserByExternalId(workosUserId);
    } catch (error) {
      if (isServiceCredentialUnavailableError(error)) {
        return hostedOnlyResponse(c, WORKOS_API_KEY_FEATURE);
      }
      // The owner is suspended (the backend raises the alert). The key is
      // still live at WorkOS until the suspension's revocation reaches it,
      // so name it in the log for whoever answers that alert.
      if (error instanceof WebRouteError && error.status === 403) {
        logger.warn("WorkOS API key of a suspended account refused", {
          event: "auth.workos_api_key_suspended_account",
          workos_key_id: workosKeyId,
        });
        return c.json(
          { code: error.code, message: error.message, details: error.details },
          403,
        );
      }
      logger.error(
        "Failed to resolve MCPJam user from WorkOS externalId",
        error,
        { workosUserId },
      );
      return c.json(
        { code: ErrorCode.INTERNAL_ERROR, message: "Identity lookup failed" },
        500
      );
    }
    if (!mcpjamUser) {
      return c.json(
        { code: ErrorCode.UNAUTHORIZED, message: "Unknown user" },
        401
      );
    }

    // Resolve which MCPJam org this key acts inside. WorkOS keys are not
    // org-scoped natively, so the backend persists the binding at mint time
    // and we look it up here (memoized per request, like the validation
    // above). A missing binding means the key predates binding support or
    // its scope was removed — it cannot be safely delegated, so reject it as
    // orphaned rather than guessing an org.
    let binding = getRequestLocal(c, "workosApiKeyBinding");
    if (binding === undefined) {
      try {
        binding = await lookupWorkosKeyBinding(workosKeyId);
      } catch (error) {
        logger.error("Failed to look up WorkOS API key org binding", error, {
          workos_key_id: workosKeyId,
        });
        return c.json(
          {
            code: ErrorCode.INTERNAL_ERROR,
            message: "Org binding lookup failed",
          },
          500
        );
      }
      setRequestLocal(c, "workosApiKeyBinding", binding);
    }
    if (!binding) {
      logger.warn("Orphaned WorkOS API key (no org binding)", {
        workos_key_id: workosKeyId,
      });
      // Stay within the v1 public error-code contract: the wire `code` is the
      // canonical UNAUTHORIZED, with the specific reason carried in the opaque
      // `details` bag (see routes/v1/contract.ts — `ORPHANED_KEY` is NOT a
      // first-class v1 code). Clients that care can branch on
      // `details.reason === "ORPHANED_KEY"`; everyone else sees a 401.
      return c.json(ORPHANED_KEY_BODY, 401);
    }

    // Expiry, from MCPJam's own record. WorkOS is given the same `expires_at`
    // at mint and normally refuses the key itself before we get here; this
    // makes the guarantee hold even if it did not. A key minted before expiry
    // existed carries none and is not expired retroactively.
    if (
      typeof binding.expiresAt === "number" &&
      binding.expiresAt <= Date.now()
    ) {
      logger.info("Expired WorkOS API key rejected", {
        workos_key_id: workosKeyId,
        mcpjam_organization_id: binding.mcpjamOrganizationId,
      });
      // Same v1 contract as ORPHANED_KEY above: canonical 401, specific
      // reason in `details`.
      return c.json(EXPIRED_KEY_BODY, 401);
    }

    c.set("authMethod", "workos_api_key");
    c.set("workosApiKeyId", workosKeyId);
    c.set("workosUserId", workosUserId);
    c.set("mcpjamUserId", mcpjamUser._id);
    c.set("mcpjamOrganizationId", binding.mcpjamOrganizationId);
    // Onto the LOG context as well, not just the request vars. `/api/v1/*`
    // rows reached Axiom with no `orgId` at all, which structurally disabled
    // the error-class-spike monitor's "affects >= 3 organizations" rule for
    // the entire public API — the rule cannot fire on a field that is never
    // populated, so a v1 error class spiking across every customer counted as
    // one org forever. This is the only place the API-key path knows the org.
    setRequestLogContext(c, {
      orgId: logConvexId(binding.mcpjamOrganizationId),
    });

    logger.info("WorkOS API key request", {
      event: "auth.workos_api_key",
      auth_method: "workos_api_key",
      workos_key_id: workosKeyId,
      mcpjam_user_id: mcpjamUser._id,
      mcpjam_organization_id: binding.mcpjamOrganizationId,
    });

    return next();
  }

  const reports = await handleReportsBearer(c, next, token);
  if (reports !== null) return reports;

  // Try validating as a guest token
  try {
    const result = await validateGuestTokenDetailedAsync(token);
    if (result.valid && result.guestId) {
      c.set("guestId", result.guestId);
      c.set("authMethod", "guest");
      return next();
    }
  } catch {
    // Guest token service not initialized — treat as non-guest token
  }

  // Not a guest token. A bearer that claims a WorkOS AuthKit issuer is
  // verified HERE — signature against the issuer's JWKS, issuer, audience,
  // expiry — and one that fails is refused before any handler runs. Convex
  // still verifies whatever is forwarded to it; this makes the gateway stop
  // being the one hop that took an AuthKit token at its word. The keys are
  // cached by jose, so on the hot path this is a local signature check.
  const verdict = await classifyAuthKitBearer(token);
  if (verdict.kind === "verified" && verdict.agent) {
    return authenticateAgentRegistration(c, next, {
      ...verdict.agent,
      ...(verdict.orgId ? { workosOrganizationId: verdict.orgId } : {}),
    });
  }
  if (verdict.kind === "verified") {
    // A session this process knows to be revoked is refused here, on every
    // route (MJ-011). Only KNOWN revocations: most routes behind this
    // middleware forward the bearer to Convex, which checks the durable record
    // itself, so they need not wait for the list to be current. The routes
    // that decide on their own add that requirement (`requireVerifiedAuth`,
    // API-key management). Sign-out is exempt so it stays idempotent.
    if (c.req.path !== SESSION_REVOKE_PATH) {
      const refusal = refuseUnservableSession(c, verdict.sid, {
        requireFresh: false,
      });
      if (refusal) return refusal;
    }
    c.set("authMethod", "authkit_jwt");
    if (verdict.appSession && verdict.sid && c.req.path === "/api/web/chat-v2") {
      setRequestLocal(c, "verifiedAppSession", {
        ...verdict.appSession, sub: verdict.sub, sid: verdict.sid,
        bearerHash: createHash("sha256").update(token).digest("hex"),
      });
    }
    c.set("workosUserId", verdict.sub);
    if (verdict.sid) c.set("workosSessionId", verdict.sid);
    return next();
  }
  if (verdict.kind === "invalid") {
    // `info`, not `warn`: the volume is attacker-controlled (see the same note
    // in require-verified-auth.ts), and Axiom is where a spike is queried.
    logger.info("Rejected an AuthKit bearer that failed verification", {
      event: "auth.authkit_jwt_rejected",
      reason: verdict.reason,
      // Scrubbed: a credential route carries its secret in the path, and
      // this row ships to Axiom.
      path: scrubCredentialUrl(c.req.path),
    });
    return c.json(
      {
        code: ErrorCode.UNAUTHORIZED,
        message: "Invalid or expired session token",
      },
      401
    );
  }
  if (verdict.kind === "keys_unavailable") {
    warnAuthKitKeysUnavailable(verdict);
  }
  if (verdict.kind === "foreign_audience") {
    // Who to count in usage analytics, and nothing else: see `analyticsUserId`.
    c.set("analyticsUserId", verdict.sub);
  }

  // Everything else passes through UNVERIFIED, exactly as every JWT used to:
  //
  //   - `keys_unavailable`: the issuer is ours but its signing keys could not
  //     be fetched. Failing closed would turn a WorkOS JWKS blip into an
  //     outage for every signed-in user, while the routes behind this
  //     middleware forward the bearer to Convex, which verifies it anyway.
  //   - `foreign_audience`: a valid AuthKit token minted for another audience
  //     (the MCP worker, the CLI's Connect app). The backend decides which
  //     audiences it honours on which path; refusing here would break them.
  //   - `not_authkit`: MCPJam-minted guest/delegated JWTs (verified by Convex
  //     against the guest JWKS), non-JWT strings, or a deployment with no
  //     AuthKit configured at all (the OSS install).
  //
  // It is NOT legitimate for a route that does not forward the bearer to
  // trust this label. Such a route treats "reached the handler" as
  // "authenticated", and nothing downstream ever contradicts it. THE RULE:
  //
  //   A route that does not forward the bearer to Convex MUST mount
  //   `middleware/require-verified-auth.ts`.
  //
  // The label below is what lets that middleware tell the two apart: a
  // request that got here carries an ASSERTED identity, not a verified one.
  c.set("authMethod", "unverified_passthrough");
  return next();
}

const ORPHANED_KEY_BODY = {
  code: ErrorCode.UNAUTHORIZED,
  message:
    "This API key is not bound to an organization. Re-create it from Settings → API keys.",
  details: { reason: "ORPHANED_KEY" },
};

const EXPIRED_KEY_BODY = {
  code: ErrorCode.UNAUTHORIZED,
  message:
    "This API key has expired. Create a new one from Settings → API keys.",
  details: { reason: "EXPIRED_KEY" },
};

const FALL_BACK_TO_LOCAL_VALIDATION = Symbol("fall back to local validation");

/**
 * An `sk_` key through the backend's token exchange. The backend validates the key and answers
 * with a token for the key's user in the key's organization, which routes
 * then send instead of acting-as (`getConvexBearerForRequest`, the caller
 * context). Same identity variables, rate limit and refusals as local
 * validation, so routes can't tell the two apart. A backend without the
 * exchange falls back to local validation.
 */
async function authenticateApiKeyByExchange(
  c: Context,
  next: Next,
  token: string,
): Promise<Response | void | typeof FALL_BACK_TO_LOCAL_VALIDATION> {
  const backendValidates = usesBackendEvalAdmission(c);
  let result: ApiKeyExchange;
  try {
    result = await exchangeApiKey(
      token,
      "rest",
      backendValidates ? "backend" : "inspector",
    );
  } catch (error) {
    if (isServiceCredentialUnavailableError(error)) {
      return hostedOnlyResponse(c, WORKOS_API_KEY_FEATURE);
    }
    logger.error("API key token exchange failed", error);
    return c.json(
      { code: ErrorCode.INTERNAL_ERROR, message: "API key exchange failed" },
      500,
    );
  }
  if (result.kind === "unsupported") return FALL_BACK_TO_LOCAL_VALIDATION;
  if (result.kind === "refused") return refuseExchangedApiKey(c, result);

  const exchanged = result.value;
  c.set("analyticsUserId", exchanged.externalId);
  if (!backendValidates) {
    const limited = refuseOverRateLimit(c, exchanged.apiKeyId, API_KEY_RATE_LIMITED);
    if (limited) return limited;
  }

  setRequestLocal(c, "exchangedConvexBearer", {
    token: exchanged.token,
    expiresAt: exchanged.expiresAt,
  });
  c.set("authMethod", "workos_api_key");
  c.set("workosApiKeyId", exchanged.apiKeyId);
  c.set("workosUserId", exchanged.externalId);
  c.set("mcpjamUserId", exchanged.userId);
  c.set("mcpjamOrganizationId", exchanged.organizationId);
  setRequestLogContext(c, { orgId: logConvexId(exchanged.organizationId) });
  logger.info("WorkOS API key request", {
    event: "auth.workos_api_key",
    auth_method: "workos_api_key",
    token_exchange: true,
    workos_key_id: exchanged.apiKeyId,
    mcpjam_user_id: exchanged.userId,
    mcpjam_organization_id: exchanged.organizationId,
  });
  await next();
  if (c.res.status !== 401) return;
  evictExchangedApiKey(token, "rest", exchanged.token);
  if (!result.validateAtBackend) return;

  // Convex has already denied the operation. Only recover the legacy reason
  // from the binding; a failed lookup must leave that refusal intact.
  const reason = await cachedBindingRefusal(exchanged).catch(() => {
    logger.warn("Could not classify a refused exchanged eval token");
    return null;
  });
  if (reason) {
    c.res = refuseExchangedApiKey(c, { kind: "refused", status: 401, reason });
  }
}

/** The backend's refusal, in the answers local validation gives. */
function refuseExchangedApiKey(
  c: Context,
  refusal: Extract<ApiKeyExchange, { kind: "refused" }>,
): Response {
  if (refusal.status === 403) {
    return c.json(
      {
        code: ErrorCode.FORBIDDEN,
        message: refusal.message ?? "This API key can't be used right now.",
      },
      403,
    );
  }
  if (refusal.reason === "key_orphaned") return c.json(ORPHANED_KEY_BODY, 401);
  if (refusal.reason === "key_expired") return c.json(EXPIRED_KEY_BODY, 401);
  const message =
    refusal.reason === "user_unknown" ? "Unknown user" : "Invalid API key";
  return c.json({ code: ErrorCode.UNAUTHORIZED, message }, 401);
}

/**
 * A verified WorkOS agent-registration token (auth.md). The agent acts as the
 * user who approved it, inside the organization they chose, the way an
 * org-bound `sk_…` key acts for its owner: the same per-credential budget,
 * and Convex receives a delegated token for that user
 * (`DELEGATED_AUTH_METHODS`), never the agent token. It never falls back to
 * `authkit_jwt`, whose `workosUserId` would be the registration id.
 */
async function authenticateAgentRegistration(
  c: Context,
  next: Next,
  claims: AgentRegistrationClaims,
): Promise<Response | void> {
  if (!usesBackendEvalAdmission(c)) {
    const limited = refuseOverRateLimit(
      c,
      `agent:${claims.registrationId}`,
      "Agent rate limit exceeded. Slow down and retry.",
    );
    if (limited) return limited;
  }

  let caller = getRequestLocal(c, "workosAgentCaller");
  if (!caller) {
    caller = await resolveAgentRegistrationCaller(claims);
    setRequestLocal(c, "workosAgentCaller", caller);
  }
  if (!caller.ok) return refuseAgentRegistration(c, claims, caller);

  setRequestLocal(c, "workosAgentClaims", claims);
  c.set("authMethod", "workos_agent");
  c.set("workosAgentRegistrationId", caller.registrationId);
  c.set("workosUserId", caller.workosUserId);
  c.set("mcpjamUserId", caller.mcpjamUserId);
  c.set("mcpjamOrganizationId", caller.mcpjamOrganizationId);
  setRequestLogContext(c, { orgId: logConvexId(caller.mcpjamOrganizationId) });
  logger.info("WorkOS agent request", {
    event: "auth.workos_agent",
    auth_method: "workos_agent",
    workos_agent_registration_id: caller.registrationId,
    mcpjam_user_id: caller.mcpjamUserId,
    mcpjam_organization_id: caller.mcpjamOrganizationId,
  });
  return next();
}

function refuseAgentRegistration(
  c: Context,
  claims: AgentRegistrationClaims,
  refusal: Extract<AgentRegistrationCaller, { ok: false }>,
): Response {
  if (refusal.reason === "SERVICE_CREDENTIAL_UNAVAILABLE") {
    return hostedOnlyResponse(c, AGENT_REGISTRATION_FEATURE);
  }
  if (refusal.reason === "LOOKUP_FAILED") {
    logger.error("Failed to resolve the caller of a WorkOS agent token", refusal.error, {
      workos_agent_registration_id: claims.registrationId,
    });
    return c.json(
      {
        code: ErrorCode.INTERNAL_ERROR,
        message: AGENT_REFUSAL_MESSAGES.LOOKUP_FAILED,
      },
      500
    );
  }
  logger.info("WorkOS agent token refused", {
    event: "auth.workos_agent_refused",
    reason: refusal.reason,
    workos_agent_registration_id: claims.registrationId,
  });
  // Same v1 contract as `ORPHANED_KEY`: the canonical 401 code, with the
  // specific reason in `details`.
  return c.json(
    {
      code: ErrorCode.UNAUTHORIZED,
      message: AGENT_REFUSAL_MESSAGES[refusal.reason],
      details: { reason: refusal.reason },
    },
    401
  );
}

/**
 * Throttled: during a JWKS outage every AuthKit request lands here, and the
 * verifier already backs off per issuer (`AUTHKIT_KEYS_UNAVAILABLE_BACKOFF_MS`),
 * so one line per minute is the signal and the rest is noise.
 */
const KEYS_UNAVAILABLE_WARN_INTERVAL_MS = 60_000;
let lastKeysUnavailableWarnAt = 0;

function warnAuthKitKeysUnavailable(
  verdict: Extract<AuthKitBearerVerdict, { kind: "keys_unavailable" }>
): void {
  const now = Date.now();
  if (now - lastKeysUnavailableWarnAt < KEYS_UNAVAILABLE_WARN_INTERVAL_MS) {
    return;
  }
  lastKeysUnavailableWarnAt = now;
  logger.warn(
    "AuthKit signing keys unavailable; deferring bearer verification to Convex",
    {
      event: "auth.authkit_jwks_unavailable",
      issuer: verdict.issuer,
      reason: verdict.reason,
    }
  );
}

/** Test-only: re-arm the throttled JWKS-outage warning. */
export function resetAuthKitKeysWarningForTests(): void {
  lastKeysUnavailableWarnAt = 0;
}
