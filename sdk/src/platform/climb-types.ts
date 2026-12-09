/**
 * The shapes of a climb: a series of rounds that each try one change on a mock
 * of a server and rerun the same eval suite against it.
 */

export type PlatformClimbTargetKind =
  "pass_rate" | "goal" | "finding" | "tokens" | "tool_calls";

export interface PlatformClimbTarget {
  key: string;
  kind: PlatformClimbTargetKind;
  title: string;
  findingId?: string;
  caseKeys?: string[];
}

export interface PlatformClimbTargetRequest {
  kind: PlatformClimbTargetKind;
  findingId?: string;
}

export interface PlatformClimb {
  id: string;
  projectId: string;
  suiteId: string;
  baselineRunId: string;
  /** The real server being improved. */
  serverId: string;
  targets: PlatformClimbTarget[];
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
  decidedBy?: "rule" | "member";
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
export interface PlatformClimbRead {
  climb: PlatformClimb;
  baseline: Record<string, unknown>;
  rounds: PlatformClimbRound[];
  /** Null before any round when no mock was asked for; absent from an older platform. */
  mock?: PlatformClimbMock | null;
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
