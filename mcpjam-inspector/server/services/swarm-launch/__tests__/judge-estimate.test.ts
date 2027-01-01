import { describe, expect, it, vi } from "vitest";
import { createConvexClient } from "../../evals/route-helpers.js";
import {
  estimateGoalCost,
  estimateJudgeSpend,
  type GoalCostEstimate,
} from "../judge-estimate.js";

vi.mock("../../evals/route-helpers.js", () => ({
  createConvexClient: vi.fn(() => ({
    query: vi.fn(async () => ({ lines: [] })),
  })),
}));

/** A goal's estimate: one model line, and a judge line unless it is off. */
function estimateOf(judge?: { units: number; credits: number | null }) {
  const lines: GoalCostEstimate["lines"] = [{ units: 6, credits: 40 }];
  if (judge) lines.push({ kind: "judge", ...judge });
  return { lines };
}

describe("estimateJudgeSpend", () => {
  it("sums the judge lines, and a goal with its judge off adds nothing", async () => {
    const answers: Record<string, GoalCostEstimate> = {
      g1: estimateOf({ units: 6, credits: 12 }),
      g2: estimateOf(),
      g3: estimateOf({ units: 2, credits: 3 }),
    };
    const estimate = vi.fn(async (args: { journeyId: string }) => {
      return answers[args.journeyId]!;
    });

    const spend = await estimateJudgeSpend(
      [
        { goalId: "g1", sessionsPerTarget: 3, environmentIds: ["env_1"] },
        { goalId: "g2" },
        { goalId: "g3" },
      ],
      estimate,
    );

    expect(spend).toEqual({
      credits: 15,
      lowerBoundCredits: 15,
      sessions: 8,
      unpricedGoals: 0,
    });
    // Each goal is priced with what this launch gives it.
    expect(estimate).toHaveBeenCalledWith(
      {
        journeyId: "g1",
        kind: "swarm",
        sessionsPerTarget: 3,
        environmentIds: ["env_1"],
      },
      expect.any(AbortSignal),
    );
    expect(estimate).toHaveBeenCalledWith(
      { journeyId: "g2", kind: "swarm" },
      expect.any(AbortSignal),
    );
  });
});

describe("estimateGoalCost", () => {
  it("hands its signal to the Convex client, which aborts the request", async () => {
    const signal = new AbortController().signal;

    await estimateGoalCost(
      "bearer-1",
      { journeyId: "g1", kind: "swarm" },
      signal,
    );

    expect(createConvexClient).toHaveBeenCalledWith("bearer-1", signal);
  });
});
