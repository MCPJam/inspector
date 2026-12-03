import type { Context } from "hono";
import { HOSTED_MODE } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { startRefreshingBearer } from "../../utils/run-bearer.js";
import { getBackgroundRunBearerForRequest } from "../../utils/v1-convex-token.js";
import { hasServiceCredential } from "../service-credential.js";

/**
 * A hosted run outlives its request, and the browser's access token lives a
 * few minutes, so a long run that kept it lost its heartbeat and writes
 * partway through ("Worker heartbeat lost"). Hosted runs refresh it the way
 * swarm runs do. Locally, for a guest (whose token lasts a day and can't be
 * renewed), without a service credential to delegate with, or if background
 * authorization can't be set up, the run keeps the request's token as before.
 */
export async function hostedRunBearer(
  c: Context,
  projectId: string | undefined,
  requestBearer: string,
) {
  if (!HOSTED_MODE || !projectId || c.get("guestId") || !hasServiceCredential()) {
    return undefined;
  }
  try {
    // Each renewal re-checks that the signed-in session is still servable, so
    // revoking it stops renewal. A token already issued stays valid until it
    // expires. A stale revocation list only defers a renewal: the run keeps
    // its current token and tries again.
    const refresh = await getBackgroundRunBearerForRequest(c, projectId, {
      requireFreshSessionOnUse: true,
    });
    return startRefreshingBearer({
      initial: requestBearer,
      refresh,
      onError: (error) =>
        logger.warn("[web evals] could not refresh a run's token", {
          projectId,
          error: error instanceof Error ? error.message : String(error),
        }),
    });
  } catch (error) {
    logger.warn("[web evals] run keeps the request's token", {
      projectId,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

