/**
 * What the swarm run page says about a launch that stopped before every goal
 * started: why it stopped, and when it can resume.
 *
 * A stop reason is stored as the launch met it: a status, a code and the
 * server's message. The codes the launch itself sets, and the limits and
 * restarts it meets on the way, get this page's own words, so a reader sees one
 * voice and the next step. A reason that is none of these is a refusal whose
 * message was written to be shown, and is shown as it is.
 */
import { formatResetClock, formatResetDistance } from "@/lib/reset-time";
import { isAccountLimit } from "@/shared/swarm-attempt-error";
import type { LaunchError, LaunchState } from "@/shared/swarm-launch";
import { SWARM_FUNDING_CHANGED_CODE } from "@/shared/swarm-sponsorship";

/** `stopReason.code` when a project member stopped the launch. */
export const STOPPED_BY_USER_CODE = "STOPPED_BY_USER";
/** `stopReason.code` when the sign-in the launch used expired. */
export const AUTH_EXPIRED_CODE = "AUTH_EXPIRED";
const SERVER_DRAINING_CODE = "SERVER_DRAINING";

// Module-local: tests assert the copy with their own literals. "MCPJam's
// server", because the page's heading names the MCP servers under test.
const INTERRUPTED =
  "MCPJam's server stopped responding while launching this swarm run.";
const STOPPED_BY_USER = "A project member stopped this launch.";
const AUTH_EXPIRED =
  "The sign-in this launch used expired before every goal started.";
const SERVER_RESTARTING = "MCPJam's server was restarting.";
const USAGE_LIMIT = "A usage limit stopped this launch.";
// The step after a reason, which only the person who can resume is given.
const RESUME_REST = "Resume it to start the rest.";
const RESUME_LAUNCH = "Resume the launch to start the rest.";
const USAGE_LIMIT_LATER = "Resume it once the limit lifts.";
// Resume replays the sponsored counts the launch was given, so it would be
// refused again, and dropping them would move goals onto credits nobody was
// shown. New swarm is the one place the split is shown and checked.
const FUNDING_CHANGED =
  "Sponsored conversations changed during this launch. Review the split in New swarm before launching the rest.";

type StopKind = "user" | "auth" | "funding" | "draining" | "limit" | "other";

/** Which stop a stored reason is. The launch's own codes come first. */
function stopKind(stop: LaunchError): StopKind {
  if (stop.code === STOPPED_BY_USER_CODE) return "user";
  if (stop.code === AUTH_EXPIRED_CODE) return "auth";
  if (stop.code === SWARM_FUNDING_CHANGED_CODE) return "funding";
  // A draining server answers with the throttle's code and keeps its own
  // reason out of the stored one, so its sentence is what is left to read.
  if (stop.code === SERVER_DRAINING_CODE || /server is restarting/i.test(stop.message)) {
    return "draining";
  }
  if (stop.status === 402 || isAccountLimit(stop.message, stop.code)) {
    return "limit";
  }
  return "other";
}

/**
 * Whether Resume would only be refused again: a funding change replays
 * against the counts it was refused for.
 */
export function stopBlocksResume(stop: LaunchError | undefined): boolean {
  return stop !== undefined && stopKind(stop) === "funding";
}

/**
 * "in about 8 hours, after 7:00 PM", or null once the time has passed. The
 * date is added when the time is not today.
 */
function resumeWhen(retryAfterAt: number | undefined, now: number) {
  if (retryAfterAt === undefined || !Number.isFinite(retryAfterAt)) return null;
  const distance = formatResetDistance(retryAfterAt, now);
  if (distance === null) return null;
  const at = new Date(retryAfterAt);
  const clock = formatResetClock(retryAfterAt);
  const date =
    at.toDateString() === new Date(now).toDateString()
      ? ""
      : `${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(at)}, `;
  return `in ${distance}, after ${date}${clock}`;
}

/**
 * Why the launch stopped and when it can resume, in a sentence or two, or
 * null for a launch with no reason to give. A viewer who cannot resume it is
 * given the reason and the time, not the step to take.
 */
export function launchStopMessage(
  launch: {
    state: LaunchState;
    stopReason?: LaunchError;
    retryAfterAt?: number;
  },
  now: number,
  viewerCanResume = true,
): string | null {
  const stop = launch.stopReason;
  const when = resumeWhen(launch.retryAfterAt, now);
  const retry = when ? `This launch can resume ${when}.` : null;
  const say = (why: string, next?: string) =>
    viewerCanResume && next ? `${why} ${next}` : why;
  if (!stop) {
    // An interrupted launch has none: the server launching it stopped answering.
    return launch.state === "interrupted" ? INTERRUPTED : null;
  }
  switch (stopKind(stop)) {
    case "user":
      return say(STOPPED_BY_USER, RESUME_REST);
    case "auth":
      return say(AUTH_EXPIRED, RESUME_REST);
    case "funding":
      return FUNDING_CHANGED;
    case "draining":
      return say(SERVER_RESTARTING, RESUME_LAUNCH);
    case "limit":
      return `${USAGE_LIMIT} ${retry ?? (viewerCanResume ? USAGE_LIMIT_LATER : "")}`.trim();
    case "other":
      return [stop.message, retry].filter(Boolean).join(" ");
  }
}
