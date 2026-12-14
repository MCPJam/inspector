/**
 * Creates the caller's MCPJam account before an `/api/v1` route resolves them,
 * for signed-in WorkOS users who have never opened the web app (see
 * `services/signed-in-account.ts`).
 *
 * Runs after `bearerAuthMiddleware` and acts on WorkOS user tokens only:
 * - `authkit_jwt`: verified at the gateway for our client id (the browser and
 *   anything holding its session).
 * - `unverified_passthrough` that the gateway found correctly signed by the
 *   AuthKit OAuth issuer for another audience: the hosted MCP server's
 *   resource, or a Connect app such as the CLI. The bearer is classified again
 *   here because the gateway keeps that `sub` for analytics only.
 * `sk_` keys and Slack, Discord and agent callers resolve to an existing
 * account before they get here, and guests have their own account path.
 *
 * Never refuses a request. If the account can't be created, the route runs as
 * it would have without this middleware, and the failure is logged.
 */
import type { Context, Next } from "hono";
import { setRequestLocal } from "./request-local.js";
import { classifyAuthKitBearer } from "../services/authkit-jwt.js";
import { ensureSignedInAccount } from "../services/signed-in-account.js";
import { getRequestLogger } from "../utils/request-logger.js";

function bearerOf(c: Context): string | undefined {
  const header = c.req.header("authorization");
  if (!header?.startsWith("Bearer ")) return undefined;
  const token = header.slice("Bearer ".length).trim();
  return token.length > 0 ? token : undefined;
}

/** The verified WorkOS user behind this request's bearer, if it has one. */
async function signedInSubject(
  c: Context,
  bearer: string,
): Promise<string | undefined> {
  const authMethod = c.get("authMethod");
  if (authMethod === "authkit_jwt") return c.get("workosUserId");
  if (authMethod !== "unverified_passthrough") return undefined;
  const verdict = await classifyAuthKitBearer(bearer);
  return verdict.kind === "foreign_audience" ? verdict.sub : undefined;
}

export async function provisionSignedInAccount(
  c: Context,
  next: Next,
): Promise<Response | void> {
  const bearer = bearerOf(c);
  const subject = bearer ? await signedInSubject(c, bearer) : undefined;
  if (bearer && subject) {
    setRequestLocal(c, "evalConcurrencySubject", subject);
    const outcome = await ensureSignedInAccount(subject, bearer);
    const log = getRequestLogger(c, "middleware.provision-signed-in-account");
    if (outcome.kind === "created") {
      log.event("auth.account.created", {});
    } else if (outcome.kind === "failed") {
      log.event(
        "auth.account.create_failed",
        { reason: outcome.reason },
        { error: outcome.error },
      );
    }
  }
  return next();
}
