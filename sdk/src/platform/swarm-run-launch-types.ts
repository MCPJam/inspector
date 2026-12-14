/**
 * Launching, planning and stopping a swarm run, as the API takes and answers
 * them. Interfaces, so the Inspector's OpenAPI parity test can compare them
 * with the published schemas. The launch record is `PlatformSwarmRunLaunch`,
 * the shape `get_swarm_run` returns, so a launch reply and a read agree.
 */
import type {
  PlatformSwarmRunLaunch,
  PlatformSwarmRunLaunchError,
  PlatformSwarmMcpTraffic,
} from "./swarm-run-read-types.js";

/** One goal of an explicit list, with its own iterations and environments. */
export interface PlatformSwarmRunGoalInput {
  goalId: string;
  /** Sessions per target for this goal, 1-5. */
  iterations?: number;
  /** At most 10. */
  environmentIds?: string[];
}

/**
 * What a launch starts: exactly one of `swarmRun`, `swarm` or `goals`.
 * `goalIds` narrows a swarm run or a swarm; `iterations` and `environmentIds`
 * apply to every goal that sets none of its own.
 */
export interface PlatformSwarmRunPlanBody {
  swarmRun?: string;
  swarm?: string;
  goals?: PlatformSwarmRunGoalInput[];
  goalIds?: string[];
  iterations?: number;
  environmentIds?: string[];
  /** Refuse the launch when fewer conversations would be sponsored. */
  expectedSponsored?: number;
  mcpTraffic?: PlatformSwarmMcpTrafficInput;
}

export interface PlatformSwarmMcpTrafficInput {
  requestsPerMinute?: number;
  backoff?: boolean;
}

export interface PlatformSwarmRunLaunchBody extends PlatformSwarmRunPlanBody {
  /** Exact project server id and tool name pairs Claude Code can run unattended. */
  preapprovedMcpTools?: PlatformSwarmPreapprovedMcpTool[];
  /** The same key replays the launch, and resumes it once stopped. */
  idempotencyKey?: string;
}

export interface PlatformSwarmPreapprovedMcpTool {
  serverId: string;
  toolName: string;
}

/** How the launch's conversations are funded, when the preview could say. */
export interface PlatformSwarmRunFunding {
  /** False when sponsorship does not apply: every conversation uses credits. */
  supported: boolean;
  sponsored: number;
  credits: number;
}

export interface PlatformSwarmRunLaunchedGoal {
  goalId: string;
  name: string;
  sessionCount: number;
}

export interface PlatformSwarmRunLaunchedPlan {
  sessionTotal: number;
  goals: PlatformSwarmRunLaunchedGoal[];
}

/** A launch under way: its first goal started, and the rest follow. */
export interface PlatformSwarmRunLaunched {
  swarmRunId: string;
  launch: PlatformSwarmRunLaunch;
  /** What was planned. Absent on a replay or a resume, which plan nothing. */
  plan?: PlatformSwarmRunLaunchedPlan;
  funding?: PlatformSwarmRunFunding;
}

/** Why a planned launch cannot start. */
export interface PlatformSwarmRunPlanProblem {
  goalId?: string;
  code:
    | "not_in_set"
    | "archived"
    | "not_found"
    | "environment"
    | "model_policy"
    | "mcp_traffic"
    | "bounds"
    | "empty";
  message: string;
}

export interface PlatformSwarmRunPlannedGoal {
  /** What launches: a repaired copy of the goal when one replaced it. */
  goalId: string;
  originalGoalId: string;
  /** The goal's run in the swarm run launched again, if any. */
  sourceRunId: string | null;
  name: string;
  iterations: number;
  environmentIds: string[];
  /** Environments, else the goal's clients. */
  targetCount: number;
  /** `targetCount` x `iterations`. */
  sessionCount: number;
}

/** What a launch would start, worked out with nothing written. */
export interface PlatformSwarmRunPlan {
  swarmId: string | null;
  sourceSwarmRunId: string | null;
  goals: PlatformSwarmRunPlannedGoal[];
  /** Empty when the launch can start. */
  problems: PlatformSwarmRunPlanProblem[];
  sessionTotal: number;
  mcpTraffic?: PlatformSwarmMcpTraffic;
  funding?: PlatformSwarmRunFunding;
  /** What the judge would spend grading these sessions, in credits. */
  judgeSpendEstimate?: PlatformJudgeSpendEstimate;
}

/**
 * The goal-completion judge's spend on a planned launch. `credits` is null
 * when a goal could not be priced; `lowerBoundCredits` sums the rest.
 */
export interface PlatformJudgeSpendEstimate {
  credits: number | null;
  lowerBoundCredits: number;
  /**
   * Sessions the judge would grade; goals with their judge off add none.
   * Counts only goals whose estimate answered, so it is a lower bound when
   * `unpricedGoals` is above 0.
   */
  sessions: number;
  /** Goals whose judge spend could not be priced. */
  unpricedGoals: number;
}

/** One goal run the stop reached. */
export interface PlatformSwarmRunStoppedRun {
  runId: string;
  goalId: string;
  /**
   * `stopped`: this call stopped it. `finished`: it ended on its own first.
   * `failed`: the stop was refused, and `error` says why.
   */
  outcome: "stopped" | "finished" | "failed";
  /** A stopped run whose sessions are still being settled. */
  cleanupPending?: boolean;
  error?: PlatformSwarmRunLaunchError;
}

export interface PlatformSwarmRunStopped {
  swarmRunId: string;
  /** Null for a swarm run that was not started as one launch. */
  launch: PlatformSwarmRunLaunch | null;
  /** The goal runs that were still running. */
  runs: PlatformSwarmRunStoppedRun[];
}
