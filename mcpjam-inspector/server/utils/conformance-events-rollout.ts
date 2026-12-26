/**
 * Rollout gate for Inspector Events conformance (`conformance-events-enabled`,
 * off by default) on both hosted (`/api/web/conformance/events`) and local
 * (`/api/mcp/conformance/events`) routes. The SDK and CLI read their own
 * switch, `MCPJAM_CONFORMANCE_EVENTS_ENABLED`.
 */
import { CONFORMANCE_EVENTS_FLAG } from "../../shared/client-feature-flags.js";
import { HOSTED_MODE } from "../config.js";
import { serverRolloutAnswer } from "./analytics.js";
import { rolloutAnswerWithoutPostHog } from "./feature-flag-source.js";
import { flagAccountEmail } from "./flag-account.js";
import { verifiedFlagSubject } from "./flag-identity.js";
import { logger } from "./logger.js";

export { CONFORMANCE_EVENTS_FLAG };

const ROLLOUT_ANSWER_TTL_MS = 60_000;
const keptAnswers = new Map<string, { enabled: boolean; until: number }>();

/** Test seam: forget every kept answer. */
export function resetConformanceEventsRolloutForTests(): void {
  keptAnswers.clear();
}

function bearerToken(authorization: string | null | undefined): string {
  return (authorization ?? "").replace(/^Bearer\s+/i, "").trim();
}

/**
 * Whether `conformance-events-enabled` is on for this request. Checks
 * process-level flag overrides (`MCPJAM_FEATURE_FLAGS` /
 * `MCPJAM_FEATURE_FLAGS_FILE` / `DO_NOT_TRACK`) first so local and self-hosted
 * installs work without sign-in; otherwise evaluates PostHog for the verified
 * bearer identity and fails closed (`false`).
 */
export async function resolveConformanceEventsRollout(
  authorization: string | null | undefined,
): Promise<boolean> {
  const staticAnswer = rolloutAnswerWithoutPostHog(CONFORMANCE_EVENTS_FLAG);
  if (staticAnswer !== undefined) return staticAnswer;

  const token = bearerToken(authorization);
  if (!token) return false;
  try {
    const identity = await verifiedFlagSubject(token);
    if (identity.kind !== "id") return false;
    const kept = keptAnswers.get(identity.distinctId);
    if (kept && kept.until > Date.now()) return kept.enabled;
    const email = identity.member
      ? await flagAccountEmail(token, identity.distinctId)
      : undefined;
    const answer = await serverRolloutAnswer(
      CONFORMANCE_EVENTS_FLAG,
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
        until: now + ROLLOUT_ANSWER_TTL_MS,
      });
    }
    return answer === true;
  } catch (error) {
    logger.debug(
      "[conformance-events] rollout check failed; treating it as off",
      {
        message: error instanceof Error ? error.message : String(error),
      },
    );
    return false;
  }
}
