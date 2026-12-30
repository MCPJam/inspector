/**
 * Rollout gate for Inspector Events conformance (`conformance-events-enabled`,
 * off by default) on both hosted (`/api/web/conformance/events`) and local
 * (`/api/mcp/conformance/events`) routes, and for its push-only and SHOULD
 * checks (`conformance-events-push-and-shoulds`, off by default). The SDK and
 * CLI read their own switches, `MCPJAM_CONFORMANCE_EVENTS_ENABLED` and
 * `MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS`.
 */
import {
  CONFORMANCE_EVENTS_FLAG,
  CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG,
} from "../../shared/client-feature-flags.js";
import { HOSTED_MODE } from "../config.js";
import { serverRolloutAnswer } from "./analytics.js";
import { rolloutAnswerWithoutPostHog } from "./feature-flag-source.js";
import { flagAccountEmail } from "./flag-account.js";
import { verifiedFlagSubject } from "./flag-identity.js";
import { logger } from "./logger.js";

export { CONFORMANCE_EVENTS_FLAG, CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG };

type EventsRolloutFlag =
  | typeof CONFORMANCE_EVENTS_FLAG
  | typeof CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG;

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
 * Whether `flag` (`conformance-events-enabled` unless named) is on for this
 * request. Checks
 * process-level flag overrides (`MCPJAM_FEATURE_FLAGS` /
 * `MCPJAM_FEATURE_FLAGS_FILE` / `DO_NOT_TRACK`) first so local and self-hosted
 * installs work without sign-in; otherwise evaluates PostHog for the verified
 * bearer identity and fails closed (`false`).
 */
export async function resolveConformanceEventsRollout(
  authorization: string | null | undefined,
  flag: EventsRolloutFlag = CONFORMANCE_EVENTS_FLAG,
): Promise<boolean> {
  const staticAnswer = rolloutAnswerWithoutPostHog(flag);
  if (staticAnswer !== undefined) return staticAnswer;

  const token = bearerToken(authorization);
  if (!token) return false;
  try {
    const identity = await verifiedFlagSubject(token);
    if (identity.kind !== "id") return false;
    // One person has an answer per flag.
    const keptAs = `${flag} ${identity.distinctId}`;
    const kept = keptAnswers.get(keptAs);
    if (kept && kept.until > Date.now()) return kept.enabled;
    const email = identity.member
      ? await flagAccountEmail(token, identity.distinctId)
      : undefined;
    const answer = await serverRolloutAnswer(
      flag,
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
    if (answer === undefined) keptAnswers.delete(keptAs);
    else {
      keptAnswers.set(keptAs, {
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
