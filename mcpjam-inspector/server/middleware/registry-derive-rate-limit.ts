import type { Context, Next } from "hono";
import { getClientIp } from "../utils/client-ip.js";
import { HOSTED_MODE } from "../config.js";
import { createFixedWindow, rateLimited } from "./fixed-window.js";

/**
 * Per-IP ceiling on org-registry URL derivation.
 *
 * Deriving an entry means dialing a server the caller named — an MCP
 * initialize, an SSE fallback, resource metadata, authorization-server
 * metadata, each with its own retries. The route authorizes first (org
 * membership, checked against the backend with the caller's own bearer), so
 * this is not the thing standing between a stranger and our egress. It bounds
 * how much of that egress ONE member can spend, which authorization does not:
 * a member is entitled to add entries, not to point us at a thousand addresses
 * a minute.
 *
 * Sized for the act it meters. Adding a server to the shelf is a deliberate,
 * occasional thing: paste, look at what came back, maybe fix a typo and paste
 * again. Twenty in ten minutes covers a person setting up a whole team's
 * registry in one sitting and still refuses a loop.
 *
 * PER PROCESS, not per fleet — the same trade `conformance-run-rate-limit.ts`
 * documents at length. The window lives in this replica's memory, so the real
 * ceiling is this number times the replica count and it moves when the
 * deployment scales. It blunts abuse; making it a guarantee needs shared
 * state, not a smaller number.
 *
 * Local/desktop mode is exempt: one user, dialing servers they already have.
 */

const DERIVE_RATE_LIMIT = 20;
const DERIVE_WINDOW_MS = 10 * 60_000;

const window = createFixedWindow(DERIVE_WINDOW_MS);

export const REGISTRY_DERIVE_RATE_LIMIT = DERIVE_RATE_LIMIT;

export function resetRegistryDeriveRateLimitForTests(): void {
  window.reset();
}

export function consumeRegistryDeriveRateLimit(c: Context): Response | null {
  if (!HOSTED_MODE) return null;
  if (c.req.method !== "POST") return null;

  const ip = getClientIp(c);
  if (!ip) return null;

  const wait = window.charge(ip, DERIVE_RATE_LIMIT);
  return wait === null
    ? null
    : rateLimited(
        c,
        "Too many servers derived from this address. Try again in a few minutes.",
        wait,
      );
}

export async function registryDeriveRateLimitMiddleware(
  c: Context,
  next: Next
): Promise<Response | void> {
  return consumeRegistryDeriveRateLimit(c) ?? next();
}
