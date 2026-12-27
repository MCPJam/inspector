import {
  createRemoteJWKSet,
  decodeJwt,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
  type CryptoKey,
} from "jose";
import { resolveWorkosApiBaseUrl } from "./workos-api-base.js";

/**
 * WorkOS AuthKit access-token verification for the `/api/web/api-keys`
 * management surface.
 *
 * Why this exists: those routes perform privileged side effects (mint / list /
 * revoke WorkOS API keys with the server-side admin `WORKOS_API_KEY`, and
 * create/remove Convex org bindings) scoped to the caller's `sub`. Every other
 * `/api/web/*` route forwards the bearer to Convex, which verifies the AuthKit
 * JWT signature — but these routes call WorkOS/Convex-bindings directly and so
 * MUST verify the token themselves before trusting any claim. Decoding the
 * payload without signature verification (the previous behaviour) let a forged
 * bearer drive key lifecycle operations against another user's `sub`.
 *
 * The issuer/JWKS/audience set is mirrored byte-for-byte from the backend's
 * `convex/auth.config.ts` so Inspector accepts exactly the tokens Convex
 * already accepts — verifying here never rejects a token Convex would honor.
 * Client ids are public identifiers, not secrets.
 */

// Mirrors mcpjam-backend/convex/lib/authkit.ts.
const PRODUCTION_WORKOS_CLIENT_ID = "client_01K4C1TVPBE7JTBFQJF9SDW9P9";
const LEGACY_STAGING_WORKOS_CLIENT_ID = "client_01K4C1TVA6CMQ3G32F1P301A9G";
const STAGING_WORKOS_CLIENT_ID = "client_01KTN2EWHHJCKRB8RSR307X4SG";
// The disposable Jamroom tenant in mcpjam-backend/scripts/agentEnv/constants.ts.
const AGENTS_WORKOS_CLIENT_ID = "client_01M7GY3B5CJCB8VHR0K9MWTWJ2";
const AGENTS_AUTHKIT_DOMAIN = "balanced-cactus-76-agents.authkit.app";
const PRODUCTION_AUTHKIT_DOMAIN = "login.mcpjam.com";
const LEGACY_STAGING_AUTHKIT_DOMAIN = "dynamic-echo-14-staging.authkit.app";
const STAGING_AUTHKIT_DOMAIN = "deep-vanilla-68-test.authkit.app";
const PRODUCTION_MCP_RESOURCE = "https://mcp.mcpjam.com/mcp";
const STAGING_MCP_RESOURCE = "https://mcp-staging.mcpjam.com/mcp";
const DEVELOPMENT_MCP_RESOURCE = "http://localhost:8787/mcp";
const PRODUCTION_REPORTS_RESOURCE = "https://reports.mcpjam.com/mcp";
const STAGING_REPORTS_RESOURCE = "https://reports-staging.mcpjam.com/mcp";
const DEVELOPMENT_REPORTS_RESOURCE = "http://localhost:8789/mcp";

/** Raised when the server is missing the config needed to verify (→ 500). */
export class AuthKitConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthKitConfigError";
  }
}

/** Raised when a token fails verification (→ 401). Never leaks the token. */
export class AuthKitVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthKitVerificationError";
  }
}

function normalizeDomain(domain: string | undefined): string | undefined {
  if (!domain) return undefined;
  return domain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

export function resolveWorkosClientId(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  // Inspector ships the client id to the browser as VITE_WORKOS_CLIENT_ID;
  // it's the same id AuthKit issues tokens for. WORKOS_CLIENT_ID overrides.
  return env.WORKOS_CLIENT_ID || env.VITE_WORKOS_CLIENT_ID || undefined;
}

function deriveAuthkitDomain(clientId: string): string | undefined {
  switch (clientId) {
    case PRODUCTION_WORKOS_CLIENT_ID:
      return PRODUCTION_AUTHKIT_DOMAIN;
    case LEGACY_STAGING_WORKOS_CLIENT_ID:
      return LEGACY_STAGING_AUTHKIT_DOMAIN;
    case STAGING_WORKOS_CLIENT_ID:
      return STAGING_AUTHKIT_DOMAIN;
    default:
      return undefined;
  }
}

/** The exact MCP OAuth resources registered for each AuthKit client. */
export function resolveMcpResourceIndicator(
  clientId: string,
): readonly string[] | undefined {
  switch (clientId) {
    case PRODUCTION_WORKOS_CLIENT_ID:
      return [PRODUCTION_MCP_RESOURCE];
    case LEGACY_STAGING_WORKOS_CLIENT_ID:
      return [STAGING_MCP_RESOURCE];
    case STAGING_WORKOS_CLIENT_ID:
      // Deep-vanilla is shared by staging and the local development worker.
      return [DEVELOPMENT_MCP_RESOURCE, STAGING_MCP_RESOURCE];
    default:
      return undefined;
  }
}

export function isReportsResource(audience: string): boolean {
  return [PRODUCTION_REPORTS_RESOURCE, STAGING_REPORTS_RESOURCE, DEVELOPMENT_REPORTS_RESOURCE].includes(audience);
}

/** Only the dedicated Reports gateway can exchange these resource tokens. */
export function resolveReportsResourceIndicators(clientId?: string, env: NodeJS.ProcessEnv = process.env): readonly string[] {
  switch (clientId) {
    case AGENTS_WORKOS_CLIENT_ID:
      return normalizeDomain(env.AUTHKIT_DOMAIN) === AGENTS_AUTHKIT_DOMAIN ? [DEVELOPMENT_REPORTS_RESOURCE] : [];
    case PRODUCTION_WORKOS_CLIENT_ID: return [PRODUCTION_REPORTS_RESOURCE];
    case LEGACY_STAGING_WORKOS_CLIENT_ID: return [STAGING_REPORTS_RESOURCE];
    case STAGING_WORKOS_CLIENT_ID: return [DEVELOPMENT_REPORTS_RESOURCE, STAGING_REPORTS_RESOURCE];
    default: return [];
  }
}

/** Exported for the CLI auth bridge (`routes/cli-auth`), which advertises the issuer's authorize/token endpoints. */
export function resolveAuthkitIssuer(
  clientId: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const domain = normalizeDomain(
    env.AUTHKIT_DOMAIN || deriveAuthkitDomain(clientId),
  );
  return domain ? `https://${domain}` : undefined;
}

/**
 * Allowed issuer → JWKS URL, mirroring `convex/auth.config.ts`. The token's
 * `iss` selects the JWKS; an issuer absent from this map is rejected. The guest
 * issuer is intentionally excluded — API-key management is JWT-only and guests
 * cannot manage keys.
 */
export function authkitIssuerJwks(
  clientId: string,
  env: NodeJS.ProcessEnv = process.env,
): Map<string, string> {
  const map = new Map<string, string>();
  // The issuer KEYS below stay literal — they are what WorkOS stamps on a
  // token and what we agree to trust. Only the URL we fetch keys FROM follows
  // the base, so an emulator issuing `https://api.workos.com/...` tokens can
  // still have its JWKS reached.
  const workosJwks = `${resolveWorkosApiBaseUrl(env).baseUrl}/sso/jwks/${clientId}`;
  const mcpjamJwks = `https://api.mcpjam.com/sso/jwks/${clientId}`;
  const authJwks = `https://auth.mcpjam.com/sso/jwks/${clientId}`;
  map.set("https://api.workos.com/", workosJwks);
  map.set(`https://api.workos.com/user_management/${clientId}`, workosJwks);
  map.set("https://api.mcpjam.com/", mcpjamJwks);
  map.set(`https://api.mcpjam.com/user_management/${clientId}`, mcpjamJwks);
  map.set("https://auth.mcpjam.com/", authJwks);
  map.set(`https://auth.mcpjam.com/user_management/${clientId}`, authJwks);
  const authkitIssuer = resolveAuthkitIssuer(clientId, env);
  if (authkitIssuer) {
    map.set(authkitIssuer, `${authkitIssuer}/oauth2/jwks`);
  }
  return map;
}

// One remote JWKS per URL (jose caches the fetched keys internally per set).
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** Test-only: drop cached key sets so a new emulator's JWKS is fetched fresh. */
export function resetAuthKitJwksCacheForTests(): void {
  jwksCache.clear();
  keysUnavailableUntil.clear();
}
function remoteJwks(url: string): ReturnType<typeof createRemoteJWKSet> {
  let set = jwksCache.get(url);
  if (!set) {
    set = createRemoteJWKSet(new URL(url));
    jwksCache.set(url, set);
  }
  return set;
}

export interface VerifiedSession {
  /** WorkOS user id (the user's Convex `externalId`). */
  sub: string;
  /** Active WorkOS organization id, if present on the token. */
  orgId?: string;
  /**
   * The AuthKit session (`sid` claim), if present on the token — what a
   * revocation is keyed on (see `services/revoked-session-cache.ts`).
   */
  sid?: string;
}

// A remote JWKS getter, or a static key (jose 6 dropped the `KeyLike` alias;
// static keys are `CryptoKey | Uint8Array`).
type KeyResolver =
  | ReturnType<typeof createRemoteJWKSet>
  | CryptoKey
  | Uint8Array;

export interface AuthKitVerifyDeps {
  /** Expected `aud` of the access token. */
  clientId: string;
  /** Key/JWKS for an allowed issuer, or `null` to reject the issuer. */
  resolveKey: (issuer: string) => KeyResolver | null;
}

function defaultDeps(): AuthKitVerifyDeps {
  const clientId = resolveWorkosClientId();
  if (!clientId) {
    throw new AuthKitConfigError(
      "WORKOS_CLIENT_ID (or VITE_WORKOS_CLIENT_ID) is not configured",
    );
  }
  const issuers = authkitIssuerJwks(clientId);
  return {
    clientId,
    resolveKey: (issuer) => {
      const jwksUrl = issuers.get(issuer);
      return jwksUrl ? remoteJwks(jwksUrl) : null;
    },
  };
}

/**
 * Verify a WorkOS AuthKit access token and return only the claims we trust
 * (`sub`, `org_id`, `sid`). Throws `AuthKitVerificationError` on any failure
 * (malformed, untrusted issuer, bad signature, wrong audience, expired/nbf).
 *
 * `deps` is injectable for tests; production uses the env-derived issuer set.
 */
export async function verifyAuthKitToken(
  token: string,
  deps: AuthKitVerifyDeps = defaultDeps(),
  options: { allowMcpResourceAudience?: boolean } = {},
): Promise<VerifiedSession> {
  // Read the (unverified) issuer ONLY to pick the matching JWKS. The actual
  // trust decision is `jwtVerify` below — signature + issuer pin + audience +
  // exp/nbf — so a spoofed `iss` cannot grant access (it must also be in the
  // allow-list AND be signed by that issuer's keys).
  let unverifiedIssuer: string | undefined;
  try {
    unverifiedIssuer = decodeJwt(token).iss;
  } catch {
    throw new AuthKitVerificationError("Malformed session token");
  }
  if (!unverifiedIssuer) {
    throw new AuthKitVerificationError("Session token missing issuer");
  }

  const key = deps.resolveKey(unverifiedIssuer);
  if (!key) {
    throw new AuthKitVerificationError("Untrusted session token issuer");
  }
  // Normalize to a key-getter so the overload is unambiguous: a remote JWKS is
  // already a function; a static key (tests / injected deps) is wrapped.
  const getKey: JWTVerifyGetKey =
    typeof key === "function" ? (key as JWTVerifyGetKey) : async () => key;

  // The MCP resource is an additional audience only for the matching
  // AuthKit OAuth issuer, and only at the detached-run/local-harness call
  // sites that explicitly opt in. All other callers remain client-id-only.
  const mcpResource =
    options.allowMcpResourceAudience &&
    unverifiedIssuer === resolveAuthkitIssuer(deps.clientId)
      ? resolveMcpResourceIndicator(deps.clientId)
      : undefined;
  const audiences = mcpResource
    ? [deps.clientId, ...mcpResource]
    : deps.clientId;

  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, getKey, {
      issuer: unverifiedIssuer,
      audience: audiences,
      algorithms: ["RS256"],
      clockTolerance: 5,
    }));
  } catch (error) {
    throw new AuthKitVerificationError(
      error instanceof Error ? error.message : "Token verification failed",
    );
  }

  if ((Array.isArray(payload.aud) ? payload.aud : [payload.aud]).some(aud => typeof aud === "string" && isReportsResource(aud))) {
    throw new AuthKitVerificationError("Reports requires its dedicated gateway");
  }
  const sub = typeof payload.sub === "string" ? payload.sub : undefined;
  if (!sub) {
    throw new AuthKitVerificationError("Verified token is missing `sub`");
  }
  const orgIdClaim = (payload as { org_id?: unknown }).org_id;
  const orgId = typeof orgIdClaim === "string" ? orgIdClaim : undefined;
  const sid = stringClaim(payload, "sid");
  return sid ? { sub, orgId, sid } : { sub, orgId };
}

/**
 * Verify an access token the AuthKit OAuth issuer gave an MCP client for one
 * of `audiences`, the resource the client asked for (RFC 8707). Only that
 * issuer mints these tokens, so its own JWKS is the only key set consulted,
 * and a token for any other resource, MCPJam's own included, is refused.
 *
 * Throws `AuthKitVerificationError` for a token that fails, and
 * `AuthKitConfigError` when AuthKit is not configured; a key set that cannot
 * be fetched rethrows as is, because no verdict on the token was reached.
 */
export async function verifyAuthKitResourceToken(
  token: string,
  audiences: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<VerifiedSession> {
  const clientId = resolveWorkosClientId(env);
  const issuer = clientId ? resolveAuthkitIssuer(clientId, env) : undefined;
  if (!issuer) {
    throw new AuthKitConfigError("AuthKit is not configured on this server");
  }
  let unverifiedIssuer: unknown;
  try {
    unverifiedIssuer = decodeJwt(token).iss;
  } catch {
    throw new AuthKitVerificationError("Malformed access token");
  }
  if (unverifiedIssuer !== issuer) {
    throw new AuthKitVerificationError("Untrusted access token issuer");
  }
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, remoteJwks(`${issuer}/oauth2/jwks`), {
      issuer,
      audience: [...audiences],
      algorithms: ["RS256"],
      clockTolerance: 5,
      requiredClaims: ["exp"],
    }));
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && TOKEN_REJECTION_CODES.has(code)) {
      throw new AuthKitVerificationError(code);
    }
    throw error;
  }
  const sub = stringClaim(payload, "sub");
  // An agent registration is not a user, so it can't stand for one here.
  if (!sub || sub.startsWith(AGENT_REGISTRATION_SUBJECT_PREFIX)) {
    throw new AuthKitVerificationError("Access token does not name a user");
  }
  const orgId = stringClaim(payload, "org_id");
  const sid = stringClaim(payload, "sid");
  return { sub, ...(orgId ? { orgId } : {}), ...(sid ? { sid } : {}) };
}

// ---------------------------------------------------------------------------
// Gateway verification (`bearerAuthMiddleware`)
// ---------------------------------------------------------------------------

/**
 * What the gateway concluded about a bearer that is not an `sk_` key, a
 * service credential or a valid guest token.
 *
 * - `verified` — signed by a trusted AuthKit issuer, unexpired, and issued for
 *   this environment's client id: the same set of tokens `verifyAuthKitToken`
 *   accepts. An agent-registration token (`sub` = `agent_reg_…`, from WorkOS
 *   Agent Registration / auth.md) also carries `agent`, and may instead be
 *   issued for one of this environment's MCP resources. Its `sub` is the
 *   registration, NOT a user: the approving user is `agent.userId` (`act.sub`).
 * - `invalid` — claims a trusted AuthKit issuer and fails verification: a bad
 *   signature, an unknown signing key, expired or not yet valid, malformed,
 *   no `sub`, or (for the `api.workos.com`-style issuers) an audience other
 *   than our client id. Nothing downstream would accept it either.
 * - `foreign_audience` — correctly signed and unexpired by the AuthKit OAuth
 *   issuer, but for a different audience (the MCP worker's resource
 *   indicator, a Connect OAuth application such as the CLI). The backend
 *   accepts these on some paths, so the gateway lets them through for
 *   downstream to judge rather than rejecting a valid credential. `sub` rides
 *   along for usage analytics only (`analyticsUserId`), never for access.
 * - `keys_unavailable` — the issuer is trusted but its signing keys could not
 *   be fetched. The gateway cannot decide; downstream still verifies.
 * - `not_authkit` — not a JWT, or not from an AuthKit issuer (MCPJam-minted
 *   guest/delegated tokens, which the backend verifies against its own keys),
 *   or AuthKit is not configured on this deployment.
 */
export type AuthKitBearerVerdict =
  | {
      kind: "verified";
      sub: string;
      sid?: string;
      orgId?: string;
      agent?: AgentRegistrationClaim;
      appSession?: { issuer: string; audience: string; sessionExp: number };
    }
  | { kind: "invalid"; reason: string }
  | { kind: "foreign_audience"; sub: string }
  | { kind: "keys_unavailable"; issuer: string; reason: string }
  | { kind: "not_authkit" };

/**
 * The agent half of a verified agent-registration token. `userId` is the WorkOS
 * user who approved the agent, present only once the registration is claimed
 * and only when it names a WorkOS user (`user_…`).
 */
export interface AgentRegistrationClaim {
  registrationId: string;
  userId?: string;
}

/** WorkOS agent-registration ids, the `sub` of every agent token. */
export const AGENT_REGISTRATION_SUBJECT_PREFIX = "agent_reg_";

export interface AuthKitGatewayDeps extends AuthKitVerifyDeps {
  /**
   * Issuers whose tokens the backend accepts for more than one audience: the
   * AuthKit OAuth issuer. Its access tokens are verified here for signature,
   * issuer and expiry, and an audience other than the client id is left to
   * the backend (see {@link AuthKitBearerVerdict}).
   */
  anyAudienceIssuers: ReadonlySet<string>;
  /**
   * MCP resources an agent-registration token from one of
   * `anyAudienceIssuers` may be issued for instead of the client id (WorkOS
   * sets `aud` to the `resource` the agent asked for).
   */
  agentResourceAudiences?: readonly string[];
}

function defaultGatewayDeps(): AuthKitGatewayDeps {
  const base = defaultDeps();
  const oauthIssuer = resolveAuthkitIssuer(base.clientId);
  return {
    ...base,
    anyAudienceIssuers: new Set(oauthIssuer ? [oauthIssuer] : []),
    agentResourceAudiences: resolveMcpResourceIndicator(base.clientId) ?? [],
  };
}

/**
 * jose failure codes that are a verdict on the TOKEN. Anything else — a JWKS
 * timeout, a non-200 or unparseable key set, a network error — is a failure to
 * reach a verdict, and is treated as {@link AuthKitBearerVerdict}
 * `keys_unavailable`.
 */
const TOKEN_REJECTION_CODES = new Set([
  "ERR_JWT_EXPIRED",
  "ERR_JWT_CLAIM_VALIDATION_FAILED",
  "ERR_JWT_INVALID",
  "ERR_JWS_INVALID",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JOSE_ALG_NOT_ALLOWED",
  "ERR_JOSE_NOT_SUPPORTED",
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
]);

/**
 * After an issuer's keys could not be fetched, how long the gateway stops
 * trying and defers to downstream verification.
 *
 * jose does not cache a failed fetch, so without this every request during a
 * JWKS outage would wait out the fetch timeout before being let through.
 * Per issuer, so a token naming an issuer whose key set is broken cannot turn
 * verification off for the others.
 */
export const AUTHKIT_KEYS_UNAVAILABLE_BACKOFF_MS = 30_000;
const keysUnavailableUntil = new Map<string, number>();

function stringClaim(payload: JWTPayload, name: string): string | undefined {
  const value = (payload as Record<string, unknown>)[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function agentRegistrationVerdict(
  payload: JWTPayload,
  registrationId: string,
  issuer: string,
  audiences: readonly unknown[],
  resolved: AuthKitGatewayDeps,
): AuthKitBearerVerdict {
  const accepted = new Set<string>([resolved.clientId]);
  if (resolved.anyAudienceIssuers.has(issuer)) {
    for (const resource of resolved.agentResourceAudiences ?? []) {
      accepted.add(resource);
    }
  }
  if (!audiences.some((aud) => typeof aud === "string" && accepted.has(aud))) {
    return { kind: "invalid", reason: "audience" };
  }
  const act = (payload as Record<string, unknown>).act;
  const actorSub =
    act && typeof act === "object"
      ? (act as Record<string, unknown>).sub
      : undefined;
  const userId =
    typeof actorSub === "string" && actorSub.startsWith("user_")
      ? actorSub
      : undefined;
  return {
    kind: "verified",
    sub: registrationId,
    orgId: stringClaim(payload, "org_id"),
    agent: { registrationId, ...(userId ? { userId } : {}) },
  };
}

/**
 * Classify a bearer for `bearerAuthMiddleware`. Never throws for a bad token;
 * a genuinely unexpected error (a bug here) propagates.
 */
export async function classifyAuthKitBearer(
  token: string,
  deps?: AuthKitGatewayDeps,
  nowOverride?: number,
): Promise<AuthKitBearerVerdict> {
  let issuer: string | undefined;
  try {
    const iss = decodeJwt(token).iss;
    issuer = typeof iss === "string" && iss.length > 0 ? iss : undefined;
  } catch {
    return { kind: "not_authkit" };
  }
  if (!issuer) return { kind: "not_authkit" };

  let resolved: AuthKitGatewayDeps;
  try {
    resolved = deps ?? defaultGatewayDeps();
  } catch (error) {
    if (error instanceof AuthKitConfigError) return { kind: "not_authkit" };
    throw error;
  }
  const key = resolved.resolveKey(issuer);
  if (!key) return { kind: "not_authkit" };

  // Read the clock only once the bearer is known to be an AuthKit JWT: every
  // other credential passes through here, and it should cost them nothing.
  const now = nowOverride ?? Date.now();
  const backoffUntil = keysUnavailableUntil.get(issuer);
  if (backoffUntil !== undefined) {
    if (now < backoffUntil) {
      return {
        kind: "keys_unavailable",
        issuer,
        reason: "signing keys recently unreachable",
      };
    }
    keysUnavailableUntil.delete(issuer);
  }

  const getKey: JWTVerifyGetKey =
    typeof key === "function" ? (key as JWTVerifyGetKey) : async () => key;
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, getKey, {
      issuer,
      algorithms: ["RS256"],
      clockTolerance: 5,
      requiredClaims: ["exp"],
      currentDate: new Date(now),
    }));
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && TOKEN_REJECTION_CODES.has(code)) {
      return { kind: "invalid", reason: code };
    }
    keysUnavailableUntil.set(issuer, now + AUTHKIT_KEYS_UNAVAILABLE_BACKOFF_MS);
    return {
      kind: "keys_unavailable",
      issuer,
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  const sub = stringClaim(payload, "sub");
  if (!sub) return { kind: "invalid", reason: "missing_sub" };

  const audiences =
    typeof payload.aud === "string"
      ? [payload.aud]
      : Array.isArray(payload.aud)
        ? payload.aud
        : [];
  if (audiences.some(aud => typeof aud === "string" && isReportsResource(aud))) return { kind: "invalid", reason: "audience" };
  // Decided on `sub` alone, before the audience split: an agent token must
  // never fall through to the user path below, where its registration id
  // would be treated as a user. `act` is not a signal on its own, because
  // WorkOS impersonation tokens carry it too (holding the admin's email).
  if (sub.startsWith(AGENT_REGISTRATION_SUBJECT_PREFIX)) {
    return agentRegistrationVerdict(payload, sub, issuer, audiences, resolved);
  }
  if (audiences.includes(resolved.clientId)) {
    const appSession =
      audiences.length === 1 &&
      (issuer === resolveAuthkitIssuer(resolved.clientId) ||
        issuer === `https://api.workos.com/user_management/${resolved.clientId}` ||
        issuer === `https://api.mcpjam.com/user_management/${resolved.clientId}` ||
        issuer === `https://auth.mcpjam.com/user_management/${resolved.clientId}`) &&
      payload.act === undefined && payload.impersonator === undefined &&
      typeof payload.exp === "number" && Number.isSafeInteger(payload.exp * 1000)
        ? { issuer, audience: resolved.clientId, sessionExp: payload.exp * 1000 }
        : undefined;
    return {
      kind: "verified",
      ...(appSession ? { appSession } : {}),
      sub,
      sid: stringClaim(payload, "sid"),
      orgId: stringClaim(payload, "org_id"),
    };
  }
  return resolved.anyAudienceIssuers.has(issuer)
    ? { kind: "foreign_audience", sub }
    : { kind: "invalid", reason: "audience" };
}
