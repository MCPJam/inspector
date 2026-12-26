/**
 * The newest MCPJam access token this local app has seen from each person.
 *
 * A local connection lives as long as the process, but the access token it was
 * opened with lasts minutes. A connection through the shared sign-in proxy
 * sends that token on every request, so it reads the newest one here.
 *
 * The claims are read, not verified: they only pick which of a person's tokens
 * to send, and the hosted app verifies the one it gets. Only requests that
 * passed the local session check add one. Webhook deliveries skip that check,
 * so they are left out.
 */
import type { MiddlewareHandler } from "hono";
import { decodeJwt } from "jose";

/** The one part of `/api/mcp` the session check lets through (`session-auth.ts`). */
const SESSION_EXEMPT_PREFIX = "/api/mcp/events/hooks/";

type Seen = { token: string; expiresAt: number };

const newest = new Map<string, Seen>();

/** Whose token it is and when it ends, or `undefined` for one that isn't a JWT. */
function read(token: string): { person: string; expiresAt: number } | undefined {
  try {
    const { iss, sub, exp } = decodeJwt(token);
    return sub && exp
      ? { person: JSON.stringify([iss, sub]), expiresAt: exp }
      : undefined;
  } catch {
    // An opaque token, such as an API key, doesn't expire under a connection.
    return undefined;
  }
}

export function rememberLocalBearer(token: string): void {
  const claims = read(token);
  if (!claims) return;
  // Requests can arrive out of order, so an older token never replaces a newer.
  const seen = newest.get(claims.person);
  if (!seen || claims.expiresAt >= seen.expiresAt)
    newest.set(claims.person, { token, expiresAt: claims.expiresAt });
}

/** `token`, or a later one from the same person. */
export function latestLocalBearer(token: string): string {
  const claims = read(token);
  const seen = claims && newest.get(claims.person);
  return seen && seen.expiresAt > claims.expiresAt ? seen.token : token;
}

export const rememberLocalBearerMiddleware: MiddlewareHandler = async (
  c,
  next,
) => {
  const token = c.req.header("authorization")?.match(/^Bearer\s+(\S+)\s*$/i)?.[1];
  if (token && !c.req.path.startsWith(SESSION_EXEMPT_PREFIX))
    rememberLocalBearer(token);
  await next();
};

/** Test seam: forget every token. */
export function resetLocalBearers(): void {
  newest.clear();
}
