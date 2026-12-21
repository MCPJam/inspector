/**
 * The shapes of a climb: a series of rounds that each try one change on a mock
 * of a server and rerun the same eval suite against it.
 */
import type { RoundSkillDifference } from "../mocks/skill-evidence.js";
import type {
  RoundFieldChange,
  ServerChange,
} from "../mocks/server-changes.js";

export type PlatformClimbTargetKind =
  "pass_rate" | "goal" | "finding" | "tokens" | "tool_calls";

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
  /**
   * How the client gives the model the server's tools, from the config the
   * baseline run pinned: `off` sends every tool's definition on every step,
   * `on` lets the model search for tools and load the ones it needs, `auto`
   * does that once the tools pass about 30 tools, 10,000 tokens or 3% of the
   * model's context, and `native` is a real client's runtime, such as Claude
   * Code's, loading tools its own way. Absent when the run pinned no client
   * config, as a run across several models does.
   */
  progressiveTools?: "on" | "off" | "auto" | "native";
}

export interface PlatformClimb {
  /** Only on an authorized detail read while the original acceptance holds. */
  motivation?: { findingId: string };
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

/**
 * A case whose numbers changed between the run a round was compared with and
 * the round's run: its passed iterations out of those the pass rate counts,
 * in each. `change` compares them as rates, as the rule does.
 */
export interface PlatformClimbCaseMove {
  /** The case as Review keys it, as a finding's `caseKeys` name it. */
  caseKey: string;
  title?: string;
  before: number;
  beforeTotal: number;
  after: number;
  afterTotal: number;
  change: "better" | "worse" | "same" | "not_compared";
}

type TrialCounts = {
  passed: number;
  total: number;
  tokens: number | null;
  passedTokens: number | null;
};

type RoundTotals = {
  passed: number;
  total: number;
  tokensPerTask: number | null;
  tokensPerPass: number | null;
};

type GoalChange = {
  before: number | null;
  after: number | null;
  delta: number | null;
};

export interface PlatformClimbComparison {
  assessment?: "regression" | "insufficient_evidence" | "descriptive";
  goal?: GoalChange;
  missingGoalCases?: string[];
  /** After minus before. A negative token delta means fewer tokens used. */
  delta?: { passRate: number | null; tokensPerTask: number | null };
  identicalCalls?: { before: number; after: number };
  status: "descriptive" | "insufficient_evidence";
  reasons: string[];
  missingCases: string[];
  cases: {
    key: string;
    before: TrialCounts;
    after: TrialCounts;
    /** Difference in pass rates, after minus before. */
    quality: number;
    goal?: GoalChange;
    /** Mean tokens saved per task, before minus after. */
    saving: number | null;
  }[];
  repeat: string[];
  independentFamilies: number | null;
  /** Null totals mean the comparison does not cover the entire set. */
  before: RoundTotals | null;
  after: RoundTotals | null;
  next:
    | "rerun_both"
    | "repair_evidence"
    | "add_matched_cases"
    | "verify_coverage_and_families"
    | "repeat_unstable"
    | "review_changes";
}

/** Measurements are evidence. A member's Keep or Revert is recorded separately. */
export interface PlatformClimbRoundMeasurement {
  version: 2;
  target: "pass_rate" | "tokens";
  assessment?: PlatformClimbComparison["assessment"];
  control?: PlatformClimbComparison;
  parent: PlatformClimbComparison;
  /** The unchanged mock, even if a later round was kept. */
  original: PlatformClimbComparison;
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
  parentRunId?: string;
  requestKey?: string;
  retryOwned?: true;
  liveSkillsEnabled?: true;
  removals?: PlatformExperimentLaunch["removals"];
  originalCases?: PlatformClimbCaseMove[];
  measurement?: PlatformClimbRoundMeasurement;
  status: "running" | "settled" | "failed";
  verdict?: "kept" | "reverted" | "not_decided";
  reasons: string[];
  moves: PlatformClimbMove[];
  /**
   * The cases whose numbers changed, once the round settles. Round 0's are
   * where the unchanged mock's run differs from the real run. Absent on rounds
   * settled before the platform recorded them.
   */
  cases?: PlatformClimbCaseMove[];
  /** Who set the verdict: the rule when the run ended, or a member who overruled it. */
  decidedBy?: "rule" | "member";
  /** A member's reason for their keep or revert. A member's keep needs one. */
  decisionReason?: string;
  /** When the verdict was set, in milliseconds since the epoch. */
  decidedAt?: number;
  createdAt: number;
  settledAt?: number;
}

/** The reader's own sign-in to the mock: the one MCPJam's hosted runs use. */
export interface PlatformClimbYourSignIn {
  state: "live" | "none" | "ended";
  identity?: { kind: string; name: string; email?: string };
  /** Scopes the head version needs that the sign-in does not grant. */
  missingScopes: string[];
  /** The real-server account live calls use, when the mock makes live calls. */
  realAccount?: {
    name: string | null;
    serverName: string;
    state: "ok" | "removed" | "needs-reconnect" | "none";
  };
  /** Why an ended sign-in ended, e.g. `refresh-refused`. */
  endedReason?: string;
  lastUsedAt?: number;
}

/** How the mock's head version asks for sign-in. */
export interface PlatformClimbMockSignIn {
  ask: string;
  challenge: string;
  scopes: { name: string; description: string; implies: string[] }[];
  /** Each tool's rule: `public`, or the scopes it needs. */
  tools: { name: string; rule: "public" | string[] }[];
  registration: Record<string, unknown>;
  tokens: Record<string, unknown>;
  /** Where each copied value came from, by its path in the section. */
  sources: Record<string, string>;
  notMocked: string[];
  /** Faults that are on. A round is refused while any is. */
  faultsOn: string[];
  /** The section differs from the baseline round's version's. A round is refused while it does. */
  differsFromBaseline: boolean;
  liveCallTools: string[];
  yours: PlatformClimbYourSignIn;
}

/** The mock a climb read shows: the one asked for, else the latest round's. */
export interface PlatformClimbMock {
  id: string;
  name: string;
  headVersion: number;
  /** Absent when the mock asks for no sign-in. */
  signIn?: PlatformClimbMockSignIn;
}

/** A climb, the baseline run's numbers for each target (by target key), and its rounds in order. */
type ExperimentPin =
  | { kind: "preview"; serverId: string; buildId: string; catalogHash: string }
  | { kind: "mock"; serverId: string; mockVersion: number };

export interface PlatformExperimentLaunch {
  pair?: {
    planHash: string;
    control: ExperimentPin;
    candidate: ExperimentPin;
    controlRunId?: string;
  };
  liveSkillsEnabled?: true;
  version: 1;
  requestKey: string;
  baselineRunId: string;
  parentRunId: string;
  mockServerId: string;
  mockVersion: number;
  kind: "baseline" | "change";
  aimKey?: string;
  summary: string;
  removals: { kind: "tool" | "skill"; name: string }[];
}

export interface PlatformClimbList {
  climbs: PlatformClimb[];
  previewTargets?: (Extract<ExperimentPin, { kind: "preview" }> & {
    name: string;
    expiresAt: number;
    allowedTools: string[];
  })[];
}

export interface PlatformClimbRead {
  previewTargets?: PlatformClimbList["previewTargets"];
  experimentLaunchVersion?: number;
  climb: PlatformClimb;
  baseline: Record<string, unknown>;
  rounds: PlatformClimbRound[];
  /** Null before any round when no mock was asked for; absent from an older platform. */
  mock?: PlatformClimbMock | null;
}

export interface PlatformClimbStarted {
  id: string;
  /** The baseline run's client and models, which every round runs with. */
  runContext?: PlatformClimbRunContext;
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

/** A round, as a hand-over lists it. */
export interface PlatformClimbHandOverRound {
  number: number;
  summary: string;
  /** `member` when a member set its verdict by their own choice. */
  decidedBy?: "rule" | "member";
}

/**
 * Whether the real server's values came from the listing saved with the mock:
 * `private` when another member saved it with their own credentials, `none`
 * when the mock has none.
 */
export type PlatformClimbListing = "saved" | "private" | "none";

/**
 * What a climb kept, as the changes a server's owner makes in its code: the
 * best round's mock compared with round 0's unchanged one, each change with
 * the real server's value now and the value to set.
 */
export interface PlatformClimbHandOver {
  view: "hand_over";
  climbId: string;
  /** The real server the changes are for. */
  server: { id: string; name: string };
  /** The mock the rounds ran on; absent before round 0 settles. */
  mock?: { id: string; name: string };
  listing: PlatformClimbListing;
  /** The best kept round, or null while no change is kept. */
  bestRound: number | null;
  /** Round 0's mock version and the best round's. */
  fromVersion: number | null;
  toVersion: number | null;
  /** The kept rounds the best mock was built on, oldest first. */
  keptRounds: PlatformClimbHandOverRound[];
  /** Rounds the best mock was built on that a member reverted since: their change is still in `changes`. */
  revertedInside: PlatformClimbHandOverRound[];
  /** Kept rounds whose change the best mock does not carry, such as one a member kept after later rounds ran without it. */
  keptElsewhere: PlatformClimbHandOverRound[];
  changes: ServerChange[];
  /** The changes as one prompt for a coding agent; empty while no change is kept. */
  prompt: string;
}

/** What one round changed on the mock, compared with the round it was measured against. */
export interface PlatformClimbRoundChanges {
  view: "round";
  climbId: string;
  round: number;
  /** The round it was compared with, or null for round 0, which is compared with the real server. */
  against: number | null;
  mock: { id: string; name: string };
  listing: PlatformClimbListing;
  fromVersion: number | null;
  toVersion: number;
  changes: RoundFieldChange[];
  /** Available only for rounds that recorded live server skills. */
  skillEvidence?: RoundSkillDifference | null;
}

export type PlatformClimbChanges =
  PlatformClimbHandOver | PlatformClimbRoundChanges;
