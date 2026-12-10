import { z } from "zod";
import {
  assembleRunCase,
  failedOnEveryClient,
  GOAL_CASE_NOTES,
  isFrozenReady,
  MAX_PASS_TRIES,
  orderPasses,
  replayBlocker,
  type FrozenGoalBlock,
  type ProposedRunCase,
  type ProposedRunSkip,
  type RunCaseNote,
} from "../contract/run-cases.js";
import type { PlatformApiClient } from "./client.js";
import { isPlatformApiError, PlatformApiError } from "./errors.js";
import {
  resolveProjectOrThrow,
  toSelectedProjectInfo,
} from "./operation-support.js";
import type {
  PlatformOperation,
  PlatformOperationContext,
} from "./operations.js";
import { derivePermalinks } from "./permalinks.js";
import {
  compileSessionRead,
  readSessionForCase,
  type SessionCaseRead,
} from "./propose-eval-case-operation.js";
import {
  deadlineClient,
  fillPage,
  memo,
  PageEnd,
  PROPOSE_EVAL_CASES_TIME_BUDGET_MS,
  type ProposeEvalCasesResult,
  type ProposedOutcome,
  writeCursor,
} from "./propose-eval-cases-page.js";
import { operationInputError } from "./resource-selectors.js";
export type {
  ProposedRunCase,
  ProposedRunSkip,
} from "../contract/run-cases.js";
export {
  PROPOSE_EVAL_CASES_SIZE_BUDGET,
  type ProposeEvalCasesResult,
} from "./propose-eval-cases-page.js";
import type { PlatformGoalRun, PlatformGoalRunSession } from "./types.js";

const MAX_SESSION_IDS = 20;
const MAX_RUN_SESSION_PAGES = 10;
const DEFAULT_GOALS_PER_PAGE = 3;
const MAX_GOALS_PER_PAGE = 10;

const proposeEvalCasesInput = z.object({
  project: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Project name or ID. Defaults to the only or default project."),
  swarmRunId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "A settled swarm run: propose a case for each of its goals, oldest goal run first."
    ),
  goalRunId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("A finished goal run: propose its goal's case."),
  sessionIds: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(MAX_SESSION_IDS)
    .optional()
    .describe(
      `Up to ${MAX_SESSION_IDS} chat or goal-run session IDs: propose a case for each.`
    ),
  includeRouteAssertions: z
    .boolean()
    .optional()
    .describe(
      "Put the recorded route checks (tool calls, replies, approvals) in a goal case's steps. By default they are only in proposals; a session with no goal keeps them, as propose_eval_case does."
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_GOALS_PER_PAGE)
    .optional()
    .describe(
      `Goals per page for a swarm run, 1-${MAX_GOALS_PER_PAGE}. Defaults to ${DEFAULT_GOALS_PER_PAGE}. A goal run is one goal; a session list is paged by time and size.`
    ),
  cursor: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("The nextCursor of the previous page."),
});
export type ProposeEvalCasesInput = z.infer<typeof proposeEvalCasesInput>;

interface GoalRunContext {
  run: PlatformGoalRun;
  frozen: FrozenGoalBlock;
  goal: NonNullable<ProposedRunCase["goal"]>;
  sessions: PlatformGoalRunSession[];
}

/**
 * Proposes eval cases from a finished goal run, or from listed sessions.
 * Read-only: save each case with create_eval_cases or create_eval_suite.
 */
export const proposeEvalCasesOperation: PlatformOperation<
  ProposeEvalCasesInput,
  ProposeEvalCasesResult
> = {
  name: "propose_eval_cases",
  title: "Propose eval cases from a swarm run, goal run or sessions",
  description:
    `Turn a settled swarm run, a finished goal run, or up to ${MAX_SESSION_IDS} sessions, into proposed eval cases. Name exactly one of swarmRunId, goalRunId or sessionIds. ` +
    "A goal's case replays its replayable passing session with the fewest tool calls. With no pass, a goal that failed on every client gets a failing case from its replayable failure with the fewest tool calls. A case's expected output is the goal as the run launched it, then its judge note, and it carries the rubric's forbidden-write checks. " +
    "Returns { nextCursor?, skipped, cases }; each case's `case` saves unchanged with create_eval_cases or create_eval_suite. " +
    "Eval judges are advisory for now, so a case with only an expected output passes whenever its run finishes. " +
    `A page ends after ${DEFAULT_GOALS_PER_PAGE} goals (limit), 25 seconds or 20,000 characters; pass nextCursor back as cursor for the rest. ` +
    "Refused with CONFLICT (reason run_not_finished) while the swarm run or goal run is still going.",
  readOnly: true,
  permalink: derivePermalinks((result) =>
    result.cases.map((proposed) => ({
      type: "chat_session" as const,
      id: proposed.evidence.sessionId,
      projectId: result.project.id,
    }))
  ),
  inputSchema: proposeEvalCasesInput,
  async execute(input, context) {
    // The CLI passes input without parsing the schema.
    const named = [input.swarmRunId, input.goalRunId, input.sessionIds].filter(
      (value) => value !== undefined
    );
    if (named.length !== 1) {
      throw operationInputError(
        "Name exactly one of swarmRunId, goalRunId or sessionIds."
      );
    }
    const budget = new AbortController();
    const timer = setTimeout(
      () => budget.abort(),
      PROPOSE_EVAL_CASES_TIME_BUDGET_MS
    );
    try {
      return await proposeCases(input, context, budget.signal);
    } finally {
      clearTimeout(timer);
      // Ends a read the pool started for a goal the page no longer returns.
      budget.abort();
    }
  },
};

async function proposeCases(
  input: ProposeEvalCasesInput,
  context: PlatformOperationContext,
  budget: AbortSignal
): Promise<ProposeEvalCasesResult> {
  const deadline = Date.now() + PROPOSE_EVAL_CASES_TIME_BUDGET_MS;
  const signal = context.signal
    ? AbortSignal.any([context.signal, budget])
    : budget;
  const { project } = await resolveProjectOrThrow(context, input.project);
  const projectId = project.id;
  const client = deadlineClient(context.client, deadline, context.signal);
  const reads: PlatformOperationContext = { ...context, client, signal };
  const namesOf = memo((id) =>
    client
      .listProjectServers({ projectId: id }, { signal })
      .then(
        (page): ReadonlyMap<string, string> =>
          new Map(page.items.map((server) => [server.id, server.name]))
      )
  );
  const goalRun = memo((runId) =>
    readGoalRun(client, projectId, runId, signal)
  );
  const includeRouteAssertions = input.includeRouteAssertions ?? false;

  /** One candidate session: a case, or why not. A read that fails for a reason other than time is a skip. */
  async function propose(
    sessionId: string,
    known?: { context: GoalRunContext; row: PlatformGoalRunSession }
  ): Promise<ProposedOutcome> {
    let read: SessionCaseRead;
    try {
      read = await readSessionForCase(reads, sessionId, projectId, namesOf);
    } catch (error) {
      if (error instanceof PageEnd || !isPlatformApiError(error)) throw error;
      return {
        skip: {
          sessionId,
          reason: "session_unreadable",
          message: `This session couldn't be read: ${error.message}`,
        },
      };
    }
    const runContext =
      known?.context ??
      (read.goalRunId ? await goalRun(read.goalRunId) : undefined);
    const row =
      known?.row ??
      runContext?.sessions.find((session) =>
        [session.id, session.chatSessionId].includes(read.sessionId)
      );
    const notes: RunCaseNote[] = [];
    if (read.trace.turnCount === 0)
      notes.push({
        code: "no_trace",
        message:
          "This session has no trace, so its tool calls can't be checked.",
      });
    if (read.cutMessages > 0)
      notes.push({
        code: "message_cut",
        message:
          "A prompt or tool call's arguments were cut when read, so a replay wouldn't match the session.",
      });
    if (runContext && row?.outcome !== "succeeded")
      notes.push({
        code: "attempt_not_finished",
        message:
          "This session's run attempt didn't finish, so it can't be replayed.",
      });
    const verdict = row?.verdict?.verdict;
    if (
      runContext &&
      notes.length === 0 &&
      verdict !== "passed" &&
      verdict !== "failed"
    ) {
      return {
        skip: {
          sessionId,
          reason: "verdict_not_decided",
          message:
            "This session has no pass or fail yet. Grade it, then propose its case again.",
        },
      };
    }
    const compiled = compileSessionRead(read, {});
    notes.push(...compiled.issues);
    const blocker = replayBlocker(notes);
    if (blocker)
      return {
        skip: { sessionId, reason: blocker.code, message: blocker.message },
      };
    const goal = runContext?.frozen;
    const assembled = assembleRunCase({
      compiled,
      sessionId: read.sessionId,
      includeRouteAssertions: includeRouteAssertions || !goal,
      ...(goal && { goal }),
    });
    const target = runContext?.run.targets.find(
      (entry) => entry.hostId === row?.hostId
    );
    return {
      case: {
        type: !runContext
          ? "session"
          : verdict === "passed"
            ? "passing"
            : "failing",
        ...(runContext && { goal: runContext.goal }),
        evidence: {
          sessionId: read.sessionId,
          ...(row?.hostId && { hostId: row.hostId }),
          ...(target?.hostName && { clientName: target.hostName }),
          ...(verdict && { verdict }),
          toolCalls: row?.toolCallCount ?? countToolCalls(read),
          frozenReady: isFrozenReady(notes),
        },
        notes: runContext ? [...notes, ...GOAL_CASE_NOTES] : notes,
        case: assembled.case,
        proposals: assembled.proposals,
        ...(runContext && {
          provenance: {
            ...(runContext.run.swarmRunId && {
              swarmRunId: runContext.run.swarmRunId,
            }),
            goalRunId: runContext.run.id,
            goalId: runContext.run.goalId,
            sources: runContext.frozen.sources ?? [],
          },
        }),
      },
    };
  }

  /** A goal's case: its passes, fewest tool calls first, until one replays. */
  async function proposeGoal(runId: string): Promise<ProposedOutcome> {
    const runContext = await goalRun(runId);
    const { run } = runContext;
    if (run.status === "running" || run.verdictSummary?.status === "pending") {
      throw new PlatformApiError(
        "This goal run is still going. Propose its cases once it finishes and every session is graded.",
        "CONFLICT",
        { status: 0, details: { reason: "run_not_finished" } }
      );
    }
    const about = { goalId: run.goalId, goalRunId: run.id };
    const finished = runContext.sessions.filter(
      (session) => session.outcome === "succeeded"
    );
    if (finished.length === 0) {
      return {
        skip: {
          ...about,
          reason: "no_finished_session",
          message:
            "No session of this goal run finished, so there is nothing to replay. Launch the goal again to record one.",
        },
      };
    }
    const passes = orderPasses(
      finished.filter((session) => session.verdict?.verdict === "passed")
    );
    if (passes.length > 0)
      return firstReplayable(passes, runContext, "no_replayable_pass");
    if (!failedOnEveryClient(run, finished)) {
      return {
        skip: {
          ...about,
          reason: "not_failed_on_every_client",
          message:
            "A client of this goal run has no finished session, or one with no pass or fail, so the goal didn't fail on every client. Regrade the swarm run with request_swarm_run_judge, then propose its cases again.",
        },
      };
    }
    return firstReplayable(
      orderPasses(finished),
      runContext,
      "no_usable_failure"
    );
  }

  /** The first of a goal's sessions that replays, after at most five tries. */
  async function firstReplayable(
    rows: PlatformGoalRunSession[],
    runContext: GoalRunContext,
    reason: "no_replayable_pass" | "no_usable_failure"
  ): Promise<ProposedOutcome> {
    let first: ProposedRunSkip | undefined;
    for (const row of rows.slice(0, MAX_PASS_TRIES)) {
      const outcome = await propose(row.id, { context: runContext, row });
      if ("case" in outcome) return outcome;
      first ??= outcome.skip;
    }
    const lead =
      reason === "no_replayable_pass"
        ? "No passing session could be replayed."
        : "No failing session could be replayed.";
    return {
      skip: {
        goalId: runContext.run.goalId,
        goalRunId: runContext.run.id,
        reason,
        message: first ? `${lead} ${first.message}` : lead,
      },
    };
  }

  /** A swarm run's goals, oldest goal run first, once nothing in it can change. */
  async function swarmGoals(
    swarmRunId: string
  ): Promise<Array<() => Promise<ProposedOutcome>>> {
    const swarm = await client.getSwarmRun(
      { projectId, swarmRunId },
      { signal }
    );
    if (!swarm.settled) {
      throw new PlatformApiError(
        "This swarm run is still going. Propose its cases once it finishes and every session is graded.",
        "CONFLICT",
        { status: 0, details: { reason: "run_not_finished" } }
      );
    }
    return [...swarm.runs]
      .sort(
        (a, b) => a.createdAt - b.createdAt || a.runId.localeCompare(b.runId)
      )
      .map((run) => () => proposeGoal(run.runId));
  }

  const selected = toSelectedProjectInfo(project);
  const { swarmRunId, goalRunId } = input;
  let units: Array<() => Promise<ProposedOutcome>>;
  if (swarmRunId) {
    try {
      units = await swarmGoals(swarmRunId);
    } catch (error) {
      if (!(error instanceof PageEnd)) throw error;
      // Throttled before any goal: the next call starts where this one would have.
      return {
        project: selected,
        nextCursor: input.cursor ?? writeCursor(0),
        skipped: [],
        cases: [],
      };
    }
  } else {
    units = goalRunId
      ? [() => proposeGoal(goalRunId)]
      : (input.sessionIds ?? []).map((id) => () => propose(id));
  }
  const limit = swarmRunId
    ? Math.min(
        MAX_GOALS_PER_PAGE,
        Math.max(1, input.limit ?? DEFAULT_GOALS_PER_PAGE)
      )
    : undefined;
  return fillPage(selected, units, { cursor: input.cursor, limit });
}

async function readGoalRun(
  client: PlatformApiClient,
  projectId: string,
  runId: string,
  signal: AbortSignal
): Promise<GoalRunContext> {
  const run = await client.getGoalRun({ projectId, runId }, { signal });
  if (!run.frozenGoal) {
    throw new PlatformApiError(
      "This MCPJam deployment doesn't return the goal a run launched with, so no goal case can be proposed. Propose a case from one of its sessions with propose_eval_case.",
      "UNSUPPORTED",
      { status: 0 }
    );
  }
  const frozen: FrozenGoalBlock = run.frozenGoal;
  const goals = await client.listGoals({ projectId }, { signal });
  const live = goals.items.find((goal) => goal.id === run.goalId);
  const sessions: PlatformGoalRunSession[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_RUN_SESSION_PAGES; page++) {
    const rows = await client.listGoalRunSessions(
      { projectId, runId, ...(cursor && { cursor }) },
      { signal }
    );
    sessions.push(...rows.items);
    cursor = rows.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return {
    run,
    frozen,
    goal: {
      goalId: run.goalId,
      goalRunId: run.id,
      name: live?.name ?? null,
      changedSinceRun:
        !live ||
        live.goal !== frozen.goal ||
        live.judgeNote !== frozen.judgeNote,
    },
    sessions,
  };
}

function countToolCalls(read: SessionCaseRead): number {
  return read.messages
    .flatMap((message) =>
      Array.isArray(message.content) ? message.content : []
    )
    .filter((part) => (part as { type?: unknown } | null)?.type === "tool-call")
    .length;
}
