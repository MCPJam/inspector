/**
 * The rollout decision for conformance checks behind `conformance-new-checks`
 * (default off), resolved on the Inspector server for each run request. The
 * browser reads the same flag to hide those checks; this is what stops a
 * request that names one anyway. Hosted API runs, scheduled runs and the bench
 * worker never ask, so they stay off.
 *
 * Follows `server-canvas-rollout.ts`: the identity is the one the request's
 * bearer verifies as (`verifiedFlagSubject`), the flag source and person
 * properties are the ones `GET /api/web/flags` uses, a definite answer is
 * kept for a minute per identity, and anything that fails to resolve is off.
 * One difference: a flag file or `MCPJAM_FEATURE_FLAGS` answers before the
 * identity is read, because it answers the same for every visitor, a
 * signed-out one on a local install included. Rollout conditions must not use
 * `platform`: a local run request does not carry it.
 */
import { HOSTED_MODE } from "../config.js";
import { NEW_CHECKS_FLAG } from "../../shared/conformance-new-checks.js";
import { serverRolloutAnswer } from "./analytics.js";
import { rolloutAnswerWithoutPostHog } from "./feature-flag-source.js";
import { flagAccountEmail } from "./flag-account.js";
import { verifiedFlagSubject } from "./flag-identity.js";
import { logger } from "./logger.js";

/** How long a definite answer, yes or no, stands for one identity. */
export const NEW_CHECKS_ANSWER_TTL_MS = 60_000;
const keptAnswers = new Map<string, { enabled: boolean; until: number }>();

/** Test seam: forget every kept answer. */
export function resetConformanceNewChecksRolloutForTests(): void {
  keptAnswers.clear();
}

/**
 * Whether `conformance-new-checks` is on for the caller behind
 * `authorization` (a bearer token, with or without its `Bearer ` prefix).
 * Never throws. A failed lookup is not kept, so the next run asks again.
 */
export async function resolveConformanceNewChecks(
  authorization: string | null | undefined,
): Promise<boolean> {
  try {
    const fixed = rolloutAnswerWithoutPostHog(NEW_CHECKS_FLAG);
    if (fixed !== undefined) return fixed;
    const token = (authorization ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!token) return false;
    const identity = await verifiedFlagSubject(token);
    if (identity.kind !== "id") return false;
    const kept = keptAnswers.get(identity.distinctId);
    if (kept && kept.until > Date.now()) return kept.enabled;
    const email = identity.member
      ? await flagAccountEmail(token, identity.distinctId)
      : undefined;
    const answer = await serverRolloutAnswer(
      NEW_CHECKS_FLAG,
      identity.distinctId,
      HOSTED_MODE
        ? { deployment: "hosted", platform: "web" }
        : { deployment: "self_hosted" },
      email,
    );
    const now = Date.now();
    for (const [id, { until }] of keptAnswers) {
      if (until <= now) keptAnswers.delete(id);
    }
    if (answer === undefined) keptAnswers.delete(identity.distinctId);
    else {
      keptAnswers.set(identity.distinctId, {
        enabled: answer,
        until: now + NEW_CHECKS_ANSWER_TTL_MS,
      });
    }
    return answer === true;
  } catch (error) {
    logger.debug(
      "[conformance-new-checks] rollout check failed; treating it as off",
      { message: error instanceof Error ? error.message : String(error) },
    );
    return false;
  }
}
