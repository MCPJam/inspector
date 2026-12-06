/**
 * The shapes of a climb: a series of rounds that each try one change on a mock
 * of a server and rerun the same eval suite against it.
 */

export type PlatformClimbTargetKind = "pass_rate" | "goal" | "finding" | "tokens" | "tool_calls";

export interface PlatformClimbTarget {
  key: string;
  kind: PlatformClimbTargetKind;
  title: string;
  findingId?: string;
  caseKeys?: string[];
}

/** An accepted finding a climb started with no named targets did not take, and why. */
export interface PlatformClimbLeftOutFinding {
  findingId: string;
  title: string;
  reason: string;
}

export interface PlatformClimbTargetRequest {
  kind: PlatformClimbTargetKind;
  findingId?: string;
}

/**
 * The client and models the baseline run ran on, as the run recorded them.
 * Every round runs with them, so a kept change holds for them alone. A part
 * the run did not record is left out.
 */
export interface PlatformClimbRunContext {
  hostConfigId?: string;
  clientName?: string;
  models?: string[];
}

export interface PlatformClimb {
  id: string;
  projectId: string;
  suiteId: string;
  baselineRunId: string;
  /** The real server being improved. */
  serverId: string;
  /** Absent on climbs started before the platform recorded it. */
  runContext?: PlatformClimbRunContext;
  targets: PlatformClimbTarget[];
  /**
   * With no targets named, the accepted findings the climb did not take, each
   * with why. Absent when targets were named, and on climbs started before
   * the platform recorded them. `climbs list` leaves it out.
   */
  leftOutFindings?: PlatformClimbLeftOutFinding[];
  state: "ready" | "running" | "stopped";
  bestRunId: string;
  bestRound?: number;
  /**
   * Recorded by the baseline round: how far the unchanged mock's run was from
   * the baseline run, in iterations. `byTarget` holds each count target's own,
   * which is the margin its moves must beat; climbs from before it have only
   * `passIterations`, which then stands for every target.
   */
  noise?: {
    passIterations: number;
    byTarget?: { key: string; iterations: number }[];
  };
  createdAt: number;
  updatedAt: number;
}

export interface PlatformClimbMove {
  key: string;
  /** Left out when the run has no number for the target. */
  before?: number;
  after?: number;
  /** Iterations counted in each run, for the rate targets. */
  beforeTotal?: number;
  afterTotal?: number;
  change: "better" | "worse" | "same" | "not_compared";
}

export interface PlatformClimbRound {
  climbId: string;
  /** 0 is the baseline round on an unchanged mock; changes start at 1. */
  number: number;
  kind: "baseline" | "change";
  mockServerId: string;
  mockVersion: number;
  summary: string;
  aimKey?: string;
  runId: string;
  againstRunId: string;
  status: "running" | "settled" | "failed";
  verdict?: "kept" | "reverted" | "not_decided";
  reasons: string[];
  moves: PlatformClimbMove[];
  /** Who set the verdict: the rule when the run ended, or a member who overruled it. */
  decidedBy?: "rule" | "member";
  /** A member's reason for their keep or revert. A member's keep needs one. */
  decisionReason?: string;
  /** When the verdict was set, in milliseconds since the epoch. */
  decidedAt?: number;
  createdAt: number;
  settledAt?: number;
}

/** A climb, the baseline run's numbers for each target (by target key), and its rounds in order. */
export interface PlatformClimbRead {
  climb: PlatformClimb;
  baseline: Record<string, unknown>;
  rounds: PlatformClimbRound[];
}

export interface PlatformClimbStarted {
  id: string;
}

/** What registering a round answers: the climb's next round number. */
export interface PlatformClimbRoundSubmitted {
  number: number;
}

export interface PlatformClimbRoundBody {
  mockServerId: string;
  mockVersion: number;
  runId: string;
  kind: "baseline" | "change";
  aimKey?: string;
  summary: string;
}
