/**
 * What the goal-completion judge would spend in user-paid credits grading a
 * planned swarm launch.
 *
 * Each planned goal is priced on its own by the backend's
 * `journeyRuns:estimateJourneyRunCredits`, with the iterations and
 * environments the launch gives it, and the lines it marks `kind: "judge"`
 * are summed after excluding MCPJam-sponsored conversations (whose scheduled
 * grades are paid by MCPJam, not the organization). A goal whose judge is off
 * or whose sessions are all sponsored adds nothing. When a goal mixes
 * sponsored and credit-funded sessions, the paid sessions are priced from the
 * line's `usdPerUnit` with the same `ceil(usd * 100)` rule as the backend
 * (an approximation when environments in the goal have different trace sizes).
 * Calls run four at a time, as a launch starts goals. When the funding
 * preview is unavailable we cannot tell which conversations are sponsored, so
 * every goal counts as unpriced (`credits: null`). A goal whose estimate fails
 * or takes longer than `ESTIMATE_DEADLINE_MS` (its request is then aborted, so
 * a stall does not stay open), or whose judge line has no price, is counted in
 * `unpricedGoals`: then `credits` is null and `lowerBoundCredits` is the sum
 * of what was priced, so the total never reads low without saying so.
 * `sessions` counts only user-paid sessions from goals whose estimate answered.
 */
import { makeFunctionReference } from "convex/server";
import { createConvexClient } from "../evals/route-helpers.js";
import { logger } from "../../utils/logger.js";
import type { JudgeSpendEstimate } from "../../../shared/swarm-launch.js";
import type { FundedGoal, LaunchPricing } from "./funding.js";

/** Goals priced at once. */
const PARALLEL_ESTIMATES = 4;

/** How long one goal's estimate may take before it counts as unpriced. */
export const ESTIMATE_DEADLINE_MS = 10_000;

/**
 * `work`, or a rejection once `ms` have passed, so one stall cannot hold the
 * plan. At the deadline the signal handed to `work` aborts, which cancels its
 * request; the rejection does not wait for `work` to notice.
 */
function withDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`judge estimate took over ${ms} ms`);
      controller.abort(error);
      reject(error);
    }, ms);
  });
  // A synchronous throw from `work` becomes a rejection, so the timer is cleared.
  const answer = new Promise<T>((resolve) => resolve(work(controller.signal)));
  return Promise.race([answer, deadline]).finally(() => clearTimeout(timer));
}

/** The parts of the backend's run cost estimate this reads. */
export interface GoalCostEstimate {
  lines: Array<{
    kind?: "judge";
    units: number;
    usdPerUnit?: number | null;
    credits: number | null;
  }>;
}

type EstimateGoalArgs = {
  journeyId: string;
  kind: "swarm";
  sessionsPerTarget?: number;
  environmentIds?: string[];
};

const ESTIMATE = makeFunctionReference<
  "query",
  EstimateGoalArgs,
  GoalCostEstimate
>("journeyRuns:estimateJourneyRunCredits");

/** The estimate request; `signal` aborts it. */
export function estimateGoalCost(
  bearer: string,
  args: EstimateGoalArgs,
  signal?: AbortSignal,
): Promise<GoalCostEstimate> {
  return createConvexClient(bearer, signal).query(ESTIMATE, args);
}

/** One goal's estimate; it should stop when `signal` aborts. */
export type EstimateGoal = (
  args: EstimateGoalArgs,
  signal: AbortSignal,
) => Promise<GoalCostEstimate>;

type GoalJudgeSpend = { priced: boolean; credits: number; sessions: number };

export interface EstimateJudgeSpendOptions {
  /** Funding preview for `goals`; sponsored sessions are excluded from user-paid judge spend. */
  pricing?: LaunchPricing;
  /** Planned session counts per goal (same order as `goals`) to skip estimates on fully sponsored goals. */
  plannedSessions?: readonly number[];
  deadlineMs?: number;
}

function paidJudgeCredits(
  line: GoalCostEstimate["lines"][number],
  paidUnits: number,
): number | null {
  if (paidUnits <= 0) return 0;
  if (line.credits === null) return null;
  if (paidUnits >= line.units) return line.credits;
  if (typeof line.usdPerUnit === "number" && Number.isFinite(line.usdPerUnit)) {
    return line.usdPerUnit > 0 ? Math.ceil(line.usdPerUnit * paidUnits * 100) : 0;
  }
  return line.units > 0 ? Math.ceil((line.credits * paidUnits) / line.units) : 0;
}

async function judgeSpendOf(
  goal: FundedGoal,
  sponsoredSessions: number,
  plannedSessions: number | undefined,
  estimate: EstimateGoal,
  deadlineMs: number,
): Promise<GoalJudgeSpend> {
  if (plannedSessions !== undefined && sponsoredSessions >= plannedSessions) {
    return { priced: true, credits: 0, sessions: 0 };
  }
  let answer: GoalCostEstimate;
  try {
    answer = await withDeadline(
      (signal) =>
        estimate(
          {
            journeyId: goal.goalId,
            kind: "swarm",
            ...(goal.sessionsPerTarget !== undefined
              ? { sessionsPerTarget: goal.sessionsPerTarget }
              : {}),
            ...(goal.environmentIds?.length
              ? { environmentIds: goal.environmentIds }
              : {}),
          },
          signal,
        ),
      deadlineMs,
    );
  } catch (error) {
    logger.warn("[swarm-launch] judge estimate failed; goal is unpriced", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { priced: false, credits: 0, sessions: 0 };
  }
  let credits = 0;
  let sessions = 0;
  let priced = true;
  let remainingSponsored = Math.max(0, sponsoredSessions);
  for (const line of answer.lines) {
    if (line.kind !== "judge") continue;
    const paidUnits = Math.max(0, line.units - remainingSponsored);
    remainingSponsored = Math.max(0, remainingSponsored - line.units);
    if (paidUnits === 0) continue;
    sessions += paidUnits;
    const lineCredits = paidJudgeCredits(line, paidUnits);
    if (lineCredits === null) priced = false;
    else credits += lineCredits;
  }
  return { priced, credits, sessions };
}

/** The judge's user-paid spend over `goals`, or undefined when there are none. */
export async function estimateJudgeSpend(
  goals: readonly FundedGoal[],
  estimate: EstimateGoal,
  optionsOrDeadline: EstimateJudgeSpendOptions | number = {},
): Promise<JudgeSpendEstimate | undefined> {
  if (goals.length === 0) return undefined;
  const {
    pricing,
    plannedSessions,
    deadlineMs = ESTIMATE_DEADLINE_MS,
  } = typeof optionsOrDeadline === "number"
    ? { deadlineMs: optionsOrDeadline }
    : optionsOrDeadline;
  if (pricing?.kind === "unavailable") {
    return {
      credits: null,
      lowerBoundCredits: 0,
      sessions: 0,
      unpricedGoals: goals.length,
    };
  }
  const spends: GoalJudgeSpend[] = [];
  for (let start = 0; start < goals.length; start += PARALLEL_ESTIMATES) {
    const batch = goals.slice(start, start + PARALLEL_ESTIMATES);
    spends.push(
      ...(await Promise.all(
        batch.map((goal, offset) => {
          const index = start + offset;
          const sponsored =
            pricing?.kind === "priced" ? (pricing.perGoal[index] ?? 0) : 0;
          return judgeSpendOf(
            goal,
            sponsored,
            plannedSessions?.[index],
            estimate,
            deadlineMs,
          );
        }),
      )),
    );
  }
  const lowerBoundCredits = spends.reduce((sum, s) => sum + s.credits, 0);
  const unpricedGoals = spends.filter((s) => !s.priced).length;
  return {
    credits: unpricedGoals === 0 ? lowerBoundCredits : null,
    lowerBoundCredits,
    sessions: spends.reduce((sum, s) => sum + s.sessions, 0),
    unpricedGoals,
  };
}
