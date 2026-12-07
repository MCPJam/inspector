/**
 * What the goal-completion judge would spend grading a planned swarm launch.
 *
 * Each planned goal is priced on its own by the backend's
 * `journeyRuns:estimateJourneyRunCredits`, with the iterations and
 * environments the launch gives it, and the lines it marks `kind: "judge"`
 * are summed. A goal whose judge is off has no such line and adds nothing.
 * Calls run four at a time, as a launch starts goals. A goal whose estimate
 * fails or takes longer than `ESTIMATE_DEADLINE_MS`, or whose judge line has
 * no price, is counted in `unpricedGoals`: then `credits` is null and
 * `lowerBoundCredits` is the sum of what was priced, so the total never reads
 * low without saying so. `sessions` counts only goals whose estimate answered.
 */
import { makeFunctionReference } from "convex/server";
import { createConvexClient } from "../evals/route-helpers.js";
import { logger } from "../../utils/logger.js";
import type { JudgeSpendEstimate } from "../../../shared/swarm-launch.js";
import type { FundedGoal } from "./funding.js";

/** Goals priced at once. */
const PARALLEL_ESTIMATES = 4;

/** How long one goal's estimate may take before it counts as unpriced. */
export const ESTIMATE_DEADLINE_MS = 10_000;

/** `work`, or a rejection once `ms` have passed, so one stall cannot hold the plan. */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`judge estimate took over ${ms} ms`)),
      ms,
    );
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** The parts of the backend's run cost estimate this reads. */
export interface GoalCostEstimate {
  lines: Array<{
    kind?: "judge";
    units: number;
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

export function estimateGoalCost(
  bearer: string,
  args: EstimateGoalArgs,
): Promise<GoalCostEstimate> {
  return createConvexClient(bearer).query(ESTIMATE, args);
}

type GoalJudgeSpend = { priced: boolean; credits: number; sessions: number };

async function judgeSpendOf(
  goal: FundedGoal,
  estimate: (args: EstimateGoalArgs) => Promise<GoalCostEstimate>,
  deadlineMs: number,
): Promise<GoalJudgeSpend> {
  let answer: GoalCostEstimate;
  try {
    answer = await withDeadline(
      estimate({
        journeyId: goal.goalId,
        kind: "swarm",
        ...(goal.sessionsPerTarget !== undefined
          ? { sessionsPerTarget: goal.sessionsPerTarget }
          : {}),
        ...(goal.environmentIds?.length
          ? { environmentIds: goal.environmentIds }
          : {}),
      }),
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
  for (const line of answer.lines) {
    if (line.kind !== "judge") continue;
    sessions += line.units;
    if (line.credits === null) priced = false;
    else credits += line.credits;
  }
  return { priced, credits, sessions };
}

/** The judge's spend over `goals`, or undefined when there are none. */
export async function estimateJudgeSpend(
  goals: readonly FundedGoal[],
  estimate: (args: EstimateGoalArgs) => Promise<GoalCostEstimate>,
  deadlineMs = ESTIMATE_DEADLINE_MS,
): Promise<JudgeSpendEstimate | undefined> {
  if (goals.length === 0) return undefined;
  const spends: GoalJudgeSpend[] = [];
  for (let start = 0; start < goals.length; start += PARALLEL_ESTIMATES) {
    const batch = goals.slice(start, start + PARALLEL_ESTIMATES);
    spends.push(
      ...(await Promise.all(
        batch.map((goal) => judgeSpendOf(goal, estimate, deadlineMs)),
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
