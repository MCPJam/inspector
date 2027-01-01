import { buildEvaluatePath } from "@/lib/app-navigation";
import { buildProjectPath } from "@/lib/project-route";
import { modelDisplayName } from "@/lib/model-display-name";
import { formatDate } from "@/lib/utils";
import type {
  ClimbDoc,
  ClimbTarget,
  Move,
  Round,
  RunContext,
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

// A keep tried the change on a mock. The server has it only once it is built.
const VERDICT_WORD = {
  kept: "Kept on a mock",
  reverted: "Reverted",
  not_decided: "Not decided",
} as const;

/**
 * A change round's verdict in a word or three. A member's decision is theirs,
 * not the rule's, so its word says a member made it.
 */
export function verdictWord(round: Pick<Round, "verdict" | "decidedBy">): string {
  const verdict = round.verdict ?? "not_decided";
  if (round.decidedBy === "member" && verdict !== "not_decided") {
    return verdict === "kept" ? "Kept by a member" : "Reverted by a member";
  }
  return VERDICT_WORD[verdict];
}

const REASONS: Record<string, string> = {
  member_decision_required: "A member decides whether to keep or revert this change.",
  comparison_unavailable: "Couldn't compare this round with both the parent and the unchanged mock. Start a new climb from a completed run.",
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
    "Couldn't judge this round because too many iterations didn't finish. Check your provider and credits, then run the round again.",
  not_comparable:
    "The run did not have the same cases and iterations as the run it was compared with.",
  run_did_not_finish: "The run did not finish in time.",
  goal_not_graded:
    "The run's goal was not graded, so its results cannot be compared.",
  baseline_recorded:
    "The unchanged mock's run was recorded as the starting point, with its noise.",
};

// The reasons are the rule's, and a member can overrule it, so who decided is
// said apart from them: the member by name when the page knows it, and when.
export function decisionSentence(round: Round, decider?: string): string | null {
  if (round.verdict !== "kept" && round.verdict !== "reverted") return null;
  if (round.decidedBy !== "member") return `The rule ${round.verdict} this round.`;
  const when =
    round.decidedAt === undefined
      ? ""
      : ` on ${formatDate(new Date(round.decidedAt), "MMM d, HH:mm")}`;
  return `${decider?.trim() || "A member"} ${round.verdict} this round${when}.`;
}

// The rule's reasons stay on a round a member decides, so they still say what
// the rule made of it (backend convex/lib/climbRule.ts, judgeRound).
const KEPT = "The rule had kept it";
const REVERTED = "The rule had reverted it";
const NOT_JUDGED = "The rule could not judge it";
const RULE_HAD: Record<string, string> = {
  kept_aim_better: KEPT,
  aim_did_not_move: REVERTED,
  aim_worse: REVERTED,
  other_target_worse: REVERTED,
  drifted_from_baseline: REVERTED,
  run_not_completed: NOT_JUDGED,
  lost_iterations: NOT_JUDGED,
  not_comparable: NOT_JUDGED,
  run_did_not_finish: NOT_JUDGED,
  goal_not_graded: NOT_JUDGED,
};

/**
 * What the rule had decided, on a round a member decided since, so the
 * reasons under it read as the rule's. Nothing for a reason this page does
 * not know, rather than a guess.
 */
export function ruleHadSentence(round: Round): string | null {
  if (round.decidedBy !== "member") return null;
  const had = round.reasons.map((r) => RULE_HAD[r]);
  if (had.length === 0 || had.some((h) => h === undefined)) return null;
  return `${had[0]}, for these reasons:`;
}

/** "a", "a and b", "a, b and c". */
const listOf = (items: string[]) =>
  items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** Models the page can name, such as the hosted catalog's. */
export type KnownModels = Parameters<typeof modelDisplayName>[1];

/** The client and models the baseline run recorded, models by display name. */
function recordedRun(context?: RunContext, known?: KnownModels) {
  const models = (context?.models ?? [])
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => modelDisplayName(id, known));
  return {
    client: context?.clientName?.trim() || undefined,
    models: [...new Set(models)],
  };
}

const PROGRESSIVE_TOOLS = { on: "On", off: "Off", auto: "Auto" } as const;

/**
 * The header's line: the client and models every round runs with, and the
 * client's Progressive tools setting. A real client's runtime loads tools its
 * own way, so its line names no setting.
 */
export function clientAndModelLine(
  context?: RunContext,
  known?: KnownModels,
): string {
  const { client, models } = recordedRun(context, known);
  if (!client && models.length === 0) return "Client and model not recorded";
  const label = models.length > 1 ? "Models" : "Model";
  const setting = context?.progressiveTools;
  const tools =
    setting && setting !== "native"
      ? ` · Progressive tools: ${PROGRESSIVE_TOOLS[setting]}`
      : "";
  return `Client: ${client ?? "not recorded"} · ${label}: ${listOf(models) || "not recorded"}${tools}`;
}

/**
 * What a kept round shows, and what is left before the server improves. The
 * rule keeps a change that held on a mock, for one client and model, on the
 * suite's own cases. A member's keep is their call on the same run.
 */
export function handOverSentence(
  round: Round,
  context?: RunContext,
  known?: KnownModels,
): string | null {
  if (round.verdict !== "kept") return null;
  const { client, models } = recordedRun(context, known);
  const where =
    client && models.length > 0
      ? `for ${listOf(models)} on ${client}`
      : "for the baseline run's client and model";
  const shown = round.decidedBy === "member" ? "was tried" : "held";
  return `This change ${shown} on a mock ${where}, on this suite's cases. Build it into the server and rerun the suite before you call it an improvement.`;
}

// A reason newer than this page has no sentence yet; a reload fetches one.
export const reasonSentence = (code: string) =>
  REASONS[code] ??
  "This page can't describe why the round was judged this way. Reload the page to see the reason.";

export const roundsLabel = (n: number) => plural(n, "round");

export function previewClimbPath(projectId: string, climbId?: string, legacySearch?: string, suiteId?: string) {
  const search = new URLSearchParams({ tab: "experiments" });
  if (suiteId) search.set("benchmark", suiteId);
  if (climbId) search.set("climb", climbId);
  // The legacy path selects the climb. Query fields must not open the Journey editor.
  for (const [key, value] of new URLSearchParams(legacySearch)) {
    if (!["project", "tab", "climb", "goal", "revision", "case", "benchmark"].includes(key))
      search.append(key, value);
  }
  return buildProjectPath(projectId, `/evaluate/preview?${search}`);
}

export function runPath(climb: ClimbDoc, runId: string, preview?: boolean) {
  const path = buildEvaluatePath({ type: "run-detail", suiteId: climb.suiteId, runId });
  if (!preview) return path;
  const search = new URLSearchParams({ previewTab: "experiments", climb: climb._id });
  return buildProjectPath(climb.projectId, `${path}?${search}`);
}
