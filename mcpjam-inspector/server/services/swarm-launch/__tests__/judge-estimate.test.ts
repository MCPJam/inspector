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
function estimateOf(judge?: {
  units: number;
  usdPerUnit?: number | null;
  credits: number | null;
}) {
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

  it("counts a failed estimate and an unpriced judge line as unpriced goals", async () => {
    const estimate = vi.fn(async (args: { journeyId: string }) => {
      if (args.journeyId === "g1") throw new Error("Journey not found");
      if (args.journeyId === "g2")
        return estimateOf({ units: 4, credits: null });
      return estimateOf({ units: 2, credits: 5 });
    });

    const spend = await estimateJudgeSpend(
      [{ goalId: "g1" }, { goalId: "g2" }, { goalId: "g3" }],
      estimate,
    );

    expect(spend).toEqual({
      credits: null,
      lowerBoundCredits: 5,
      sessions: 6,
      unpricedGoals: 2,
    });
  });

  it("counts an estimate that outruns the deadline as unpriced", async () => {
    const estimate = vi.fn(async (args: { journeyId: string }) => {
      if (args.journeyId === "g1") return new Promise<never>(() => {});
      return estimateOf({ units: 2, credits: 5 });
    });

    const spend = await estimateJudgeSpend(
      [{ goalId: "g1" }, { goalId: "g2" }],
      estimate,
      20,
    );

    expect(spend).toEqual({
      credits: null,
      lowerBoundCredits: 5,
      sessions: 2,
      unpricedGoals: 1,
    });
  });

  it("aborts a stalled estimate's request at the deadline", async () => {
    const signals: AbortSignal[] = [];
    const estimate = vi.fn(
      (_args: { journeyId: string }, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<never>(() => {});
      },
    );

    const spend = await estimateJudgeSpend([{ goalId: "g1" }], estimate, 20);

    expect(spend).toMatchObject({ credits: null, unpricedGoals: 1 });
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);
  });

  it("leaves an answered estimate's signal unaborted", async () => {
    const signals: AbortSignal[] = [];
    const estimate = vi.fn(
      async (_args: { journeyId: string }, signal: AbortSignal) => {
        signals.push(signal);
        return estimateOf({ units: 2, credits: 5 });
      },
    );

    await estimateJudgeSpend([{ goalId: "g1" }], estimate, 20);
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(signals[0].aborted).toBe(false);
  });

  it("prices at most four goals at a time", async () => {
    let inFlight = 0;
    let most = 0;
    const estimate = vi.fn(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return estimateOf({ units: 1, credits: 1 });
    });
    const goals = Array.from({ length: 9 }, (_, i) => ({ goalId: `g${i}` }));

    const spend = await estimateJudgeSpend(goals, estimate);

    expect(most).toBe(4);
    expect(estimate).toHaveBeenCalledTimes(9);
    expect(spend?.credits).toBe(9);
  });

  it("answers nothing for a plan with no goals", async () => {
    expect(await estimateJudgeSpend([], vi.fn())).toBeUndefined();
  });

  it("returns 0 credits and skips estimating fully sponsored goals", async () => {
    const estimate = vi.fn(async () =>
      estimateOf({ units: 2, usdPerUnit: 0.025, credits: 5 }),
    );

    const spend = await estimateJudgeSpend(
      [{ goalId: "g1" }, { goalId: "g2" }],
      estimate,
      {
        pricing: { kind: "priced", perGoal: [2, 1], sponsored: 3, credits: 0 },
        plannedSessions: [2, 1],
      },
    );

    expect(spend).toEqual({
      credits: 0,
      lowerBoundCredits: 0,
      sessions: 0,
      unpricedGoals: 0,
    });
    expect(estimate).not.toHaveBeenCalled();
  });

  it("counts only user-paid judge sessions on a mixed launch", async () => {
    const answers: Record<string, GoalCostEstimate> = {
      g1: estimateOf({ units: 2, usdPerUnit: 0.024, credits: 5 }),
      g2: estimateOf({ units: 2, credits: 5 }),
      g3: estimateOf({ units: 2, usdPerUnit: 0.024, credits: 5 }),
    };
    const estimate = vi.fn(async (args: { journeyId: string }) => {
      return answers[args.journeyId]!;
    });

    const spend = await estimateJudgeSpend(
      [{ goalId: "g1" }, { goalId: "g2" }, { goalId: "g3" }],
      estimate,
      {
        pricing: {
          kind: "priced",
          perGoal: [2, 1, 0],
          sponsored: 3,
          credits: 3,
        },
        plannedSessions: [2, 2, 2],
      },
    );

    // g1 is fully sponsored (0); g2 has 1 paid of 2 without usdPerUnit -> ceil(5 * 1 / 2) = 3;
    // g3 has 0 sponsored -> full 5 credits verbatim.
    expect(spend).toEqual({
      credits: 8,
      lowerBoundCredits: 8,
      sessions: 3,
      unpricedGoals: 0,
    });
    expect(estimate).toHaveBeenCalledTimes(2);
  });

  it("uses usdPerUnit with ceil(usd * 100) for mixed goals when available", async () => {
    const estimate = vi.fn(async () =>
      estimateOf({ units: 2, usdPerUnit: 0.025, credits: 5 }),
    );

    const spend = await estimateJudgeSpend([{ goalId: "g1" }], estimate, {
      pricing: { kind: "priced", perGoal: [1], sponsored: 1, credits: 1 },
      plannedSessions: [2],
    });

    // 1 paid session at $0.025 -> ceil(2.5) = 3 credits.
    expect(spend).toEqual({
      credits: 3,
      lowerBoundCredits: 3,
      sessions: 1,
      unpricedGoals: 0,
    });
  });

  it("returns credits: null (not 0) when funding preview is unavailable", async () => {
    const estimate = vi.fn(async () =>
      estimateOf({ units: 2, usdPerUnit: 0.025, credits: 5 }),
    );

    const spend = await estimateJudgeSpend(
      [{ goalId: "g1" }, { goalId: "g2" }],
      estimate,
      {
        pricing: { kind: "unavailable" },
        plannedSessions: [2, 2],
      },
    );

    expect(spend).toEqual({
      credits: null,
      lowerBoundCredits: 0,
      sessions: 0,
      unpricedGoals: 2,
    });
    expect(estimate).not.toHaveBeenCalled();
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
