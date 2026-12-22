import type { RoundSkillEvidence } from "@mcpjam/sdk/mocks/definition";
import type { PlatformClimbRoundMeasurement } from "@mcpjam/sdk/platform";
import { makeFunctionReference } from "convex/server";
import type { RemoteServer } from "@/hooks/useProjects";
import type { ClimbMock } from "./climb-sign-in-api";

/** Every backend reference the Climb screens use, kept in one place. */
export type TargetKind =
  | "pass_rate"
  | "goal"
  | "finding"
  | "tokens"
  | "tool_calls";

export type ClimbTarget = {
  key: string;
  kind: TargetKind;
  title: string;
  findingId?: string;
  caseKeys?: string[];
};

/** An accepted finding a climb started with no named targets did not take. */
export type LeftOutFinding = { findingId: string; title: string; reason: string };

/** The client and models of the baseline run. Every round runs with them. */
export type RunContext = {
  hostConfigId?: string;
  clientName?: string;
  models?: string[];
  // How the client gives the model the tools: `off` sends every tool's
  // definition on every step, `native` is a real client's runtime. Absent
  // when the run pinned no client config.
  progressiveTools?: "on" | "off" | "auto" | "native";
};

export type ClimbDoc = {
  _id: string;
  projectId: string;
  suiteId: string;
  baselineRunId: string;
  serverId: string;
  // Climbs started before the backend recorded it have none.
  runContext?: RunContext;
  objective?: "pass_rate" | "tokens";
  targets: ClimbTarget[];
  // Only on the climb itself, and only when it was started with no targets
  // named; the list leaves it out.
  leftOutFindings?: LeftOutFinding[];
  state: "ready" | "running" | "stopped";
  bestRunId: string;
  bestRound?: number;
  // Recorded by the baseline round, in iterations. `byTarget` holds each count
  // target's own; climbs from before it have only the pass rate's.
  noise?: {
    passIterations: number;
    byTarget?: { key: string; iterations: number }[];
  };
  createdAt: number;
};

export type Move = {
  key: string;
  before?: number;
  after?: number;
  // Iterations counted in the run before and after; they differ when MCPJam
  // lost some of a run's iterations, or some were cancelled or skipped.
  beforeTotal?: number;
  afterTotal?: number;
  change: "better" | "worse" | "same" | "not_compared";
};

/**
 * A case whose passed iterations, out of those the pass rate counts, changed
 * between the run a round was compared with and its own run.
 */
export type CaseMove = {
  caseKey: string;
  title?: string;
  before: number;
  beforeTotal: number;
  after: number;
  afterTotal: number;
  change: "better" | "worse" | "same" | "not_compared";
};

export type Round = {
  _id: string;
  number: number;
  kind: "baseline" | "change";
  summary: string;
  aimKey?: string;
  // The mock and version the round ran, and the run it was compared with.
  mockServerId: string;
  mockVersion: number;
  runId: string;
  againstRunId: string;
  status: "running" | "settled" | "failed";
  verdict?: "kept" | "reverted" | "not_decided";
  reasons: string[];
  moves: Move[];
  // The cases whose numbers changed, once settled. Older rounds have none.
  cases?: CaseMove[];
  parentRunId?: string;
  liveSkillsEnabled?: true;
  originalCases?: CaseMove[];
  measurement?: PlatformClimbRoundMeasurement;
  removals?: { kind: "tool" | "skill"; name: string }[];
  decidedBy?: "rule" | "member";
  // Set by a member's decision, so the page can name them.
  decidedByUserId?: string;
  // A member's reason for their keep or revert, and when the verdict was set.
  decisionReason?: string;
  decidedAt?: number;
};

export type TargetNumber = { value?: number; total?: number };

export type ClimbDetail = {
  climb: ClimbDoc;
  baseline: Record<string, TargetNumber>;
  rounds: Round[];
  /** The mock shown with its sign-in; absent from an older backend. */
  mock?: ClimbMock | null;
};

/** A climb as the list returns it. Older backends send neither count. */
export type ClimbListItem = ClimbDoc & {
  baselineRunNumber?: number;
  changeRounds?: number;
};

export const listClimbs = makeFunctionReference<
  "query",
  { projectId: string },
  ClimbListItem[]
>("climbs:listForProject");

/** `mockId`: the mock to show with its sign-in; by default the latest round's. */
export const getClimb = makeFunctionReference<
  "query",
  { climbId: string; mockId?: string },
  ClimbDetail
>("climbs:get");

export const roundSkillEvidence = makeFunctionReference<
  "query",
  { climbId: string; number: number },
  RoundSkillEvidence | null
>("climbs:roundSkillEvidence");

export const startClimb = makeFunctionReference<
  "mutation",
  {
    baselineRunId: string;
    serverId: string;
    projectId?: string;
    objective?: "pass_rate" | "tokens";
    findingId?: string;
  },
  string
>("climbs:start");

export const stopClimb = makeFunctionReference<
  "mutation",
  { climbId: string },
  null
>("climbs:stop");

/** A member's keep or revert. A keep needs `reason`, 1 to 500 characters. */
export const setRoundDecision = makeFunctionReference<
  "mutation",
  {
    climbId: string;
    number: number;
    verdict: "kept" | "reverted";
    reason?: string;
  },
  null
>("climbRounds:setDecision");

/**
 * One saved version of a mock: its definition, and the real server's listing
 * saved with it, null when another member saved it with their own credentials.
 */
export type MockVersionRow = {
  mockId: string;
  name: string;
  version: number;
  definitionJson: string;
  discovery: { visibility: "project" | "caller"; listingJson: string } | null;
  hasDiscovery: boolean;
};

export const getMockVersion = makeFunctionReference<
  "query",
  { mockId: string; version: number },
  MockVersionRow
>("mockServers:getMock");

/** The query the Servers list reads, so the two share one subscription. */
export const getProjectServers = makeFunctionReference<
  "query",
  { projectId: string },
  RemoteServer[]
>("servers:getProjectServers");
