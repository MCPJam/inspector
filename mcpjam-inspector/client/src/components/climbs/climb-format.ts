import { buildEvaluatePath } from "@/lib/app-navigation";
import type {
  ClimbDoc,
  ClimbTarget,
  Move,
  Round,
  TargetNumber,
} from "./climb-api";

export const plural = (n: number, word: string) =>
  `${n} ${word}${n === 1 ? "" : "s"}`;
const mean = (n: number) => (Math.round(n * 10) / 10).toLocaleString();

/** One number of a target, in the words the target's kind calls for. */
export function formatNumber(
  kind: ClimbTarget["kind"],
  value?: number,
  total?: number,
): string {
  if (value === undefined) return "No number";
  switch (kind) {
    case "pass_rate":
      return `${value} of ${total ?? 0} iterations`;
    case "goal":
      return `${value} of ${total ?? 0}`;
    case "finding":
      return `${value} of ${total ?? 0} iterations fail`;
    case "tokens":
      return `${mean(value)} tokens`;
    case "tool_calls":
      return `${mean(value)} tool calls`;
  }
}

export const formatTargetNumber = (target: ClimbTarget, n?: TargetNumber) =>
  formatNumber(target.kind, n?.value, n?.total);

/**
 * The run every new round is compared with, once a round has settled: the
 * baseline on the mock, or the last round kept. Each round's moves end at its
 * own run's numbers. Undefined while the best is still the baseline run.
 */
export function bestSoFar(
  climb: Pick<ClimbDoc, "bestRunId">,
  rounds: Round[],
): { label: string; numbers: Record<string, TargetNumber> } | undefined {
  const round = rounds.find(
    (r) => r.runId === climb.bestRunId && r.status === "settled",
  );
  if (!round) return undefined;
  return {
    label:
      round.kind === "baseline"
        ? "baseline on the mock"
        : `round ${round.number}`,
    numbers: Object.fromEntries(
      round.moves.map((m) => [m.key, { value: m.after, total: m.afterTotal }]),
    ),
  };
}

/**
 * The noise a count target's moves must beat, in iterations, once the
 * baseline round has recorded it. Costs have a 10% margin instead.
 */
export function targetNoise(
  noise: ClimbDoc["noise"],
  target: ClimbTarget,
): number | undefined {
  if (!noise || target.kind === "tokens" || target.kind === "tool_calls") {
    return undefined;
  }
  return (
    noise.byTarget?.find((n) => n.key === target.key)?.iterations ??
    noise.passIterations
  );
}

export const formatMove = (
  target: ClimbTarget,
  m: Move,
  side: "before" | "after",
) =>
  formatNumber(
    target.kind,
    m[side],
    side === "before" ? m.beforeTotal : m.afterTotal,
  );

export const CHANGE_WORD: Record<Move["change"], string> = {
  better: "Better",
  worse: "Worse",
  same: "No change",
  not_compared: "Not compared",
};

export const VERDICT_WORD = {
  kept: "Kept",
  reverted: "Reverted",
  not_decided: "Not decided",
} as const;

const REASONS: Record<string, string> = {
  kept_aim_better:
    "The target this round aimed at got better by more than the noise.",
  aim_did_not_move:
    "The target this round aimed at did not move beyond the noise.",
  aim_worse:
    "The target this round aimed at got worse by more than the noise.",
  other_target_worse: "Another watched target got worse.",
  drifted_from_baseline:
    "Another target is now worse than it was at the start of the climb.",
  run_not_completed:
    "The run did not complete, so its results cannot be compared.",
  lost_iterations:
    "Too many iterations were lost to errors to judge this round.",
  not_comparable:
    "The run did not have the same cases and iterations as the run it was compared with.",
  run_did_not_finish: "The run did not finish in time.",
  goal_not_graded:
    "The run's goal was not graded, so its results cannot be compared.",
  baseline_recorded:
    "The unchanged mock's run was recorded as the starting point, with its noise.",
};

// The reasons are the rule's, and a member can overrule it, so who decided is
// said apart from them.
export const decisionSentence = (round: Round) =>
  round.verdict === "kept" || round.verdict === "reverted"
    ? `${round.decidedBy === "member" ? "A member" : "The rule"} ${round.verdict} this round.`
    : null;

// A reason newer than this page has no sentence yet; a reload fetches one.
export const reasonSentence = (code: string) =>
  REASONS[code] ??
  "This page can't describe why the round was judged this way. Reload the page to see the reason.";

export const roundsLabel = (n: number) => plural(n, "round");

export const runPath = (suiteId: string, runId: string) =>
  buildEvaluatePath({ type: "run-detail", suiteId, runId });
