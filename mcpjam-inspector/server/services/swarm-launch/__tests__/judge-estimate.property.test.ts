import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ESTIMATE_DEADLINE_MS,
  estimateJudgeSpend,
  type GoalCostEstimate,
} from "../judge-estimate.js";

vi.mock("../../../utils/logger.js", () => ({ logger: { warn: () => {} } }));
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const judge = (credits: number | null, units = 2) => ({
  kind: "judge" as const,
  credits,
  units,
});
const MODEL = { units: 6, credits: 40 };
const LINES: Record<string, GoalCostEstimate["lines"]> = {
  "judge off": [MODEL],
  free: [judge(0)],
  "one price": [MODEL, judge(5)],
  "two prices": [judge(5), MODEL, judge(0.5, 1)],
  "one missing": [judge(5), judge(null)],
};

it("adds up what the judge would spend, and never passes a partial sum off as the total", async () => {
  const report = await checkProperty(
    async (draw) => {
      const plans = Array.from({ length: draw.choice(9) }, () => ({
        answer: draw.pick([...Object.keys(LINES), "fails", "throws", "stalls"]),
        ms: draw.pick([0, 50, ESTIMATE_DEADLINE_MS - 1]),
      }));
      draw.note(
        plans.map(({ answer, ms }) => `${answer} in ${ms} ms`).join(", "),
      );
      const signals = new Map<string, AbortSignal>();
      let open = 0;
      let most = 0;
      const pending = estimateJudgeSpend(
        plans.map((_, at) => ({ goalId: String(at) })),
        ({ journeyId }, signal) => {
          const { answer, ms } = plans[Number(journeyId)]!;
          signals.set(journeyId, signal);
          if (answer === "throws") throw new Error("no client");
          most = Math.max(most, (open += 1));
          return new Promise((resolve, reject) => {
            const settle = (end: () => void) => () => {
              open -= 1;
              end();
            };
            signal.addEventListener(
              "abort",
              settle(() => {}),
            );
            if (answer === "stalls") return;
            const fails = answer === "fails";
            setTimeout(
              settle(() =>
                fails
                  ? reject(new Error("offline"))
                  : resolve({ lines: LINES[answer]! }),
              ),
              ms,
            );
          });
        },
      );
      await vi.runAllTimersAsync();
      const spend = await pending;
      if (plans.length === 0)
        return spend !== undefined && "says nothing about no goals";

      const lines = plans.map(({ answer }) =>
        (LINES[answer] ?? [judge(null, 0)]).filter(
          (line) => line.kind === "judge",
        ),
      );
      const known = lines
        .flat()
        .reduce((sum, line) => sum + (line.credits ?? 0), 0);
      const units = lines.flat().reduce((sum, line) => sum + line.units, 0);
      const unpriced = lines.filter((goal) =>
        goal.some((line) => line.credits === null),
      ).length;
      draw.note(JSON.stringify(spend));
      if (spend?.unpricedGoals !== unpriced)
        return "counts the goals it could not price";
      if (spend.lowerBoundCredits !== known) return "adds up every known price";
      if (spend.credits !== (unpriced ? null : known))
        return "gives a total only when it is one";
      if (spend.sessions !== units) return "counts the sessions it would grade";
      if (most > 4) return "asks about four goals at a time";
      if (most === 4) draw.saw("four at once");
      for (const [id, signal] of signals) {
        if (signal.aborted !== (plans[Number(id)]!.answer === "stalls")) {
          return "cancels a stalled request and no other";
        }
      }
      if (unpriced) draw.saw("partial");
    },
    { runs: 2_000, seed: 1 },
  );
  expect(report.saw["four at once"]).toBeGreaterThan(200);
  expect(report.saw.partial).toBeGreaterThan(200);
});
