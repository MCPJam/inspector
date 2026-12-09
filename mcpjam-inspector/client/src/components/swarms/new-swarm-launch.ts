/**
 * New Swarm's launch: one call to the server launch Run again uses
 * (`POST /api/web/swarm/swarm-runs`), with the goals the flow created or
 * reuses, and what Confirm does with each way that call can refuse.
 *
 * The server plans the launch, checks its sponsored split against the one
 * Confirm showed, starts the first goal and replies, then starts the rest
 * itself. New Swarm's progress rows read that launch from the swarm run
 * (`swarm-launch-progress.tsx`).
 */
import { stableStringifyJson } from "@mcpjam/sdk/widget-runtime";
import { djb2Hex16 } from "@/lib/mcp-ui/synthesize-fallback-uri";
import {
  fundingChangeOf,
  LaunchJourneyRunError,
  LaunchSwarmRunError,
  type LaunchSwarmRunArgs,
  type SwarmLaunchReply,
} from "@/lib/swarm-api";
import { SWARM_FUNDING_CHANGED_CODE } from "@/shared/swarm-sponsorship";
import type { LaunchTarget } from "./new-swarm-confirm-step";
import {
  fundingChangedNotice,
  fundingReviewNotice,
  fundingUnverifiedNotice,
  launchRunOverrides,
} from "./swarm-funding-plan";

/** The server's code for a key sent again with a different launch. */
const IDEMPOTENCY_KEY_REUSED = "IDEMPOTENCY_KEY_REUSED";

export type NewSwarmLaunchRequest = Omit<
  LaunchSwarmRunArgs,
  "idempotencyKey" | "swarmRun"
>;

/**
 * The launch request for the flow's goals, in launch order. Each goal carries
 * the overrides it launched with before: a reused goal its Confirm iterations,
 * and the Describe selection when its stored targets differ. A just-created
 * goal is born with both and sends neither (`launchRunOverrides`).
 */
export function newSwarmLaunchRequest(args: {
  projectId: string;
  /** The swarm row the flow wrote; null when it could not be written. */
  swarmId: string | null;
  targets: readonly LaunchTarget[];
  environmentIds: string[] | null;
  /** The sponsored conversations Confirm showed, or null when it showed none. */
  shownSponsored: number | null;
  mcpTraffic?: NewSwarmLaunchRequest["mcpTraffic"];
}): NewSwarmLaunchRequest {
  return {
    projectId: args.projectId,
    ...(args.swarmId ? { swarm: args.swarmId } : {}),
    goals: args.targets.map((target) => {
      const { environmentIds, sessionsPerTarget } = launchRunOverrides(
        target,
        args.environmentIds,
      );
      return {
        goalId: target.journeyId,
        ...(sessionsPerTarget !== undefined
          ? { iterations: sessionsPerTarget }
          : {}),
        ...(environmentIds ? { environmentIds } : {}),
      };
    }),
    // Nothing shown is held as zero: no check of the launch as a whole, but
    // each run is still held to the count the server's preview gives it.
    expectedSponsored: args.shownSponsored ?? 0,
    ...(args.mcpTraffic ? { mcpTraffic: args.mcpTraffic } : {}),
  };
}

/**
 * The launch's idempotency key, from the flow, the attempt and what the launch
 * is: its project, swarm and goals with their overrides. The same launch gets
 * the same key, so a retry or a reload replays it rather than starting its
 * goals twice. A changed launch gets a new key, as the server refuses a key
 * sent again with a different launch.
 *
 * `expectedSponsored` is left out, as the server leaves it out of a replay's
 * check: after a reload mid-launch, Confirm shows the split the launch itself
 * moved, and a key that followed it would start every goal again.
 */
export function newSwarmLaunchKey(
  flowId: string,
  attempt: number,
  request: NewSwarmLaunchRequest,
): string {
  const { projectId, swarm, goals, mcpTraffic } = request;
  const launch = stableStringifyJson({ attempt, projectId, swarm, goals, ...(mcpTraffic ? { mcpTraffic } : {}) });
  return `${flowId}:launch:${djb2Hex16(launch)}`;
}

function isFundingRefusal(error: unknown): error is LaunchJourneyRunError {
  return (
    error instanceof LaunchJourneyRunError &&
    error.status === 409 &&
    error.code === SWARM_FUNDING_CHANGED_CODE
  );
}

/**
 * Confirm's notice for a launch refused because the sponsored split moved, or
 * null for any other refusal. Refused before anything was written, the counts
 * are the whole launch's; refused at its first run (a launch record came
 * back), they are that run's.
 */
export function fundingRefusalNotice(error: unknown): string | null {
  if (!isFundingRefusal(error)) return null;
  const change = fundingChangeOf(error);
  if (!change) return fundingUnverifiedNotice();
  return error instanceof LaunchSwarmRunError && error.launch
    ? fundingChangedNotice(change)
    : fundingReviewNotice(change.totalConversations - change.actualSponsored);
}

/**
 * The first goal a refused launch failed before it stopped, by its error. A
 * goal that fails without taking its sponsored share is often why the next
 * one's split moved, so a funding stop names it too.
 */
export function failedGoalError(error: unknown): string | undefined {
  if (!(error instanceof LaunchSwarmRunError)) return undefined;
  return error.launch?.goals.find((goal) => goal.status === "failed")?.error
    ?.message;
}

/**
 * The problems a refused plan lists (400), as one paragraph, or null. Each is
 * a sentence that names its goal and what to change.
 */
export function launchProblemsText(error: unknown): string | null {
  if (!(error instanceof LaunchJourneyRunError) || error.status !== 400) {
    return null;
  }
  const details = error.details;
  const problems =
    details && typeof details === "object" && "problems" in details
      ? details.problems
      : undefined;
  if (!Array.isArray(problems)) return null;
  const sentences = problems.flatMap((problem: unknown) => {
    const message =
      problem && typeof problem === "object" && "message" in problem
        ? problem.message
        : undefined;
    return typeof message === "string" && message.trim()
      ? [message.trim()]
      : [];
  });
  return sentences.length > 0 ? sentences.join(" ") : null;
}

/**
 * Whether the next launch needs a new key. The same key would replay this
 * launch as it stands: one whose goals all failed, one that must be planned
 * and priced again because its split moved, or one the server would not
 * replay. Any other refusal is replayed, and resumed where it stopped.
 */
export function startsAfresh(
  error: unknown,
  reply: SwarmLaunchReply | null,
): boolean {
  if (reply) return reply.launch.state === "failed";
  if (isFundingRefusal(error)) return true;
  return (
    error instanceof LaunchSwarmRunError &&
    (error.launch?.state === "failed" || error.code === IDEMPOTENCY_KEY_REUSED)
  );
}
