import type { Context } from "hono";
import { getRequestLocal } from "../middleware/request-local.js";
import { stableAgentAttribution } from "./agent-attribution.js";
import { usableExchangedBearer } from "./org-bound-credential.js";
import { getConvexBearerForDelegation } from "./v1-convex-token.js";

/**
 * For a request whose Convex bearer is the token the backend exchanged its
 * `sk_` key for (`MCPJAM_TOKEN_EXCHANGE`), a function that resolves that
 * bearer again at each use, for work kept past the request: a manager's 401
 * refresh, a turn's MRTR store writes.
 *
 * The exchanged token lasts at most 10 minutes and can't be renewed, because
 * the raw key isn't kept. So this returns it while it has life left
 * (`usableExchangedBearer`), then a token minted for the same user and
 * organization, as the switch-off path does; `getConvexBearerForDelegation`
 * re-mints that one near its own expiry. It reads the request now and never
 * touches `c` again.
 *
 * `undefined` for every other request, whose captured bearer stays as it is:
 * a minted token has at least 10 minutes left when it's captured, and a
 * turn's own authorization (`turnAuthorizationBearer`) replaces the
 * exchanged token as the bearer.
 */
export function exchangedBearerResolver(
  c: Context,
): (() => Promise<string>) | undefined {
  const exchanged = getRequestLocal(c, "exchangedConvexBearer");
  if (!exchanged || getRequestLocal(c, "turnAuthorizationBearer")) {
    return undefined;
  }
  const workosUserId = c.get("workosUserId");
  const organizationId = c.get("mcpjamOrganizationId");
  if (!workosUserId || !organizationId) return undefined;
  const attribution = stableAgentAttribution(c);
  return async () =>
    usableExchangedBearer({
      exchangedBearer: exchanged.token,
      exchangedBearerExpiresAt: exchanged.expiresAt,
    }) ??
    getConvexBearerForDelegation(workosUserId, organizationId, attribution);
}

/**
 * The Convex bearer for writes made later in this request, read at each use:
 * {@link exchangedBearerResolver} when the bearer is an exchanged token, even
 * if the request fetched none yet, else `bearer`, the one
 * `getConvexBearerForRequest` gave, as it is. `undefined` when there's
 * neither, so callers keep the bearer they were handed.
 */
export function bearerForLater(
  c: Context,
  bearer: string | undefined,
): (() => Promise<string>) | undefined {
  const resolve = exchangedBearerResolver(c);
  return resolve ?? (bearer ? async () => bearer : undefined);
}
