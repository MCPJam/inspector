import type {
  CompiledSessionCase,
  ProposedAssertion,
  SessionCaseIssueCode,
} from "./session-case.js";

/**
 * Turns a run's sessions into proposed eval cases (KES-1222): which session
 * a goal's case replays, whether a compiled session can be replayed at all,
 * and the case body a goal adds to it. Pure, so `propose_eval_cases` keeps
 * its reads and this module keeps its choices.
 */

/** Why a note was written. The compiler's codes, the read's, and the run's own. */
export type RunCaseNoteCode =
  | SessionCaseIssueCode
  | "message_cut"
  | "no_trace"
  | "attempt_not_finished"
  | "judge_advisory"
  | "forbidden_write_checks_need_rubric"
  | "case_over_size_budget";

export interface RunCaseNote {
  code: RunCaseNoteCode;
  message: string;
}

/** Notes that mean the case would not replay what the person did. */
const BLOCKS_REPLAY: ReadonlySet<RunCaseNoteCode> = new Set<RunCaseNoteCode>([
  "no_prompt",
  "reply_unrecorded",
  "replies_over_cap",
  "steps_over_cap",
  "app_action_dropped",
  "unnamed_secret",
  "transcript_unread",
  "message_cut",
  "no_trace",
  "attempt_not_finished",
]);

/** Notes that leave the case replayable live but not frozen. */
const BLOCKS_FROZEN: ReadonlySet<RunCaseNoteCode> = new Set<RunCaseNoteCode>([
  "server_unnamed",
  "calls_over_cap",
  "spans_partial",
]);

/** The first note that stops a replay, or undefined when the case replays. */
export function replayBlocker(
  notes: readonly RunCaseNote[]
): RunCaseNote | undefined {
  return notes.find((note) => BLOCKS_REPLAY.has(note.code));
}

/** Whether a frozen run can replay the case: every call's server is named, and none is over the cap. */
export function isFrozenReady(notes: readonly RunCaseNote[]): boolean {
  return !notes.some((note) => BLOCKS_FROZEN.has(note.code));
}

/** How many passing sessions, or failing ones, a goal tries before it is skipped. */
export const MAX_PASS_TRIES = 5;

export interface PassCandidate {
  /** Tool results the session stored; absent on older rows. */
  toolCallCount?: number;
  startedAt: number | null;
}

/**
 * Passes, or failures, in the order they are tried: fewest tool calls first, then the
 * earliest. A session with no count, or no start, sorts after those with one.
 */
export function orderPasses<T extends PassCandidate>(
  sessions: readonly T[]
): T[] {
  const last = (value: number | null | undefined) =>
    value ?? Number.POSITIVE_INFINITY;
  return [...sessions].sort(
    (a, b) =>
      last(a.toolCallCount) - last(b.toolCallCount) ||
      last(a.startedAt) - last(b.startedAt)
  );
}

/** A target of the goal run, or the attempt that ran on it. */
interface TargetRef {
  hostId: string;
  targetId?: string | null;
}

/** A finished session of the goal run. */
export interface FinishedSession {
  chatSessionId: string;
  hostId?: string;
  verdict?: { verdict: string };
}

/**
 * Whether the goal failed on every client: each target of the run has a
 * finished session, and every finished session failed. A target is told by
 * its `targetId`, or by its host when it has none, so two targets on one host
 * each need their own failure. An attempt names a session's target; without
 * attempts, the session's host does. A `failed` verdict comes only from the
 * judge or a required check, so the frozen goal was gradable.
 */
export function failedOnEveryClient(
  run: {
    targets: readonly TargetRef[];
    attempts?: ReadonlyArray<TargetRef & { chatSessionId: string | null }>;
  },
  finished: readonly FinishedSession[]
): boolean {
  // Without attempts, nothing ties a session to a targetId: hosts stand for
  // targets. A target with no targetId is its host's legacy target, which its
  // attempts name `host:<hostId>`, as the backend spells it.
  const key = (ref: TargetRef) =>
    run.attempts ? (ref.targetId ?? `host:${ref.hostId}`) : ref.hostId;
  if (finished.some((session) => session.verdict?.verdict !== "failed"))
    return false;
  const failed = new Set(
    finished.map((session) => {
      const attempt = run.attempts?.find(
        (entry) => entry.chatSessionId === session.chatSessionId
      );
      if (attempt) return key(attempt);
      // A session with no host names no target.
      return session.hostId === undefined
        ? undefined
        : key({ hostId: session.hostId });
    })
  );
  return (
    run.targets.length > 0 &&
    run.targets.every((target) => failed.has(key(target)))
  );
}

/** One rubric criterion as the run froze it. */
export interface FrozenGoalCriterion {
  id: string;
  label?: string;
  predicate: { type: string } & Record<string, unknown>;
}

/** The goal as its run launched it. */
export interface FrozenGoalBlock {
  goal: string;
  judgeNote?: string;
  sources?: Array<{ url: string; title?: string }>;
  possibleGap?: boolean;
  rubric?: FrozenGoalCriterion[];
}

/** Rubric checks a case keeps: the ones that forbid a write. */
const FORBIDDEN_WRITE_CHECKS = new Set([
  "toolNeverCalled",
  "noDestructiveToolCalled",
]);

/** The two limits every goal case states (product spec, criterion 7). */
export const GOAL_CASE_NOTES: readonly RunCaseNote[] = [
  {
    code: "judge_advisory",
    message:
      "Eval judges are advisory for now, so a case with only an expected output passes whenever its run finishes, a failing one included. The judge's score is recorded beside it.",
  },
  {
    code: "forbidden_write_checks_need_rubric",
    message:
      "A goal made through the API, CLI or MCP server has no rubric, so its case carries no forbidden-write check. Only goals edited in the app can have one.",
  },
];

export type ProposedRunCaseBody = CompiledSessionCase["case"] & {
  expectedOutput?: string;
  checks?: { mode: "extend"; list: Array<FrozenGoalCriterion["predicate"]> };
  /** False on a goal case: a tool error the agent recovered from doesn't fail it. Absent on a session case. */
  failOnToolError?: false;
  source: { chatSessionId: string };
};

/**
 * The case body a compiled session becomes. Route checks stay in
 * `proposals` unless asked for. A goal adds its frozen text and judge note
 * as the expected output, and its rubric's forbidden-write checks.
 */
export function assembleRunCase(input: {
  compiled: Pick<CompiledSessionCase, "case" | "proposals">;
  sessionId: string;
  includeRouteAssertions: boolean;
  goal?: FrozenGoalBlock;
}): { case: ProposedRunCaseBody; proposals: ProposedAssertion[] } {
  const { compiled, goal } = input;
  const routeSteps = new Set(
    compiled.proposals.map((proposal) => proposal.stepId)
  );
  const steps = input.includeRouteAssertions
    ? compiled.case.steps
    : compiled.case.steps.filter((step) => !routeSteps.has(step.id));
  const checks = (goal?.rubric ?? [])
    .map((criterion) => criterion.predicate)
    .filter((predicate) => FORBIDDEN_WRITE_CHECKS.has(predicate.type));
  const { inputAnswers, toolApprovals } = compiled.case;
  return {
    case: {
      title: compiled.case.title,
      steps,
      ...(goal && {
        expectedOutput: [goal.goal, goal.judgeNote]
          .filter((text): text is string => !!text?.trim())
          .join("\n\n"),
      }),
      ...(checks.length > 0 && {
        checks: { mode: "extend" as const, list: checks },
      }),
      ...(inputAnswers && { inputAnswers }),
      ...(toolApprovals && { toolApprovals }),
      ...(goal && { failOnToolError: false as const }),
      source: { chatSessionId: input.sessionId },
    },
    proposals: compiled.proposals,
  };
}

export interface ProposedRunCase {
  /** `session` when the session has no goal. */
  type: "passing" | "failing" | "session";
  goal?: {
    goalId: string;
    goalRunId: string;
    name: string | null;
    changedSinceRun: boolean;
  };
  evidence: {
    sessionId: string;
    hostId?: string;
    clientName?: string;
    verdict?: string;
    toolCalls: number;
    /** Whether a frozen run can replay the case. */
    frozenReady: boolean;
  };
  notes: RunCaseNote[];
  /** Save it unchanged with create_eval_case, create_eval_cases or create_eval_suite. */
  case: ProposedRunCaseBody;
  proposals: ProposedAssertion[];
  provenance?: {
    swarmRunId?: string;
    goalRunId: string;
    goalId: string;
    sources: Array<{ url: string; title?: string }>;
  };
}

export interface ProposedRunSkip {
  goalId?: string;
  goalRunId?: string;
  sessionId?: string;
  reason: string;
  message: string;
}
