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

export type ClimbDoc = {
  _id: string;
  projectId: string;
  suiteId: string;
  baselineRunId: string;
  serverId: string;
  targets: ClimbTarget[];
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
  // Iterations counted in the run before and after; they differ when a run
  // loses iterations to errors.
  beforeTotal?: number;
  afterTotal?: number;
  change: "better" | "worse" | "same" | "not_compared";
};

export type Round = {
  _id: string;
  number: number;
  kind: "baseline" | "change";
  summary: string;
  aimKey?: string;
  runId: string;
  status: "running" | "settled" | "failed";
  verdict?: "kept" | "reverted" | "not_decided";
  reasons: string[];
  moves: Move[];
  decidedBy?: "rule" | "member";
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

export const startClimb = makeFunctionReference<
  "mutation",
  { baselineRunId: string; serverId: string },
  string
>("climbs:start");

export const stopClimb = makeFunctionReference<
  "mutation",
  { climbId: string },
  null
>("climbs:stop");

export const setRoundDecision = makeFunctionReference<
  "mutation",
  { climbId: string; number: number; verdict: "kept" | "reverted" },
  null
>("climbRounds:setDecision");

/** The query the Servers list reads, so the two share one subscription. */
export const getProjectServers = makeFunctionReference<
  "query",
  { projectId: string },
  RemoteServer[]
>("servers:getProjectServers");
