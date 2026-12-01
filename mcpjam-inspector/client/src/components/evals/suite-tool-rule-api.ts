import { makeFunctionReference } from "convex/server";

type Target = {
  hostId: string;
  hostName: string;
  serverId: string;
  serverName: string;
  hostConfigId: string;
  serverRevision: string;
};
type Rule = {
  revisionId: string;
  hostId: string;
  serverId: string;
  tool: string;
  expiresAt: number;
  maxCalls: number;
  hasForm: boolean;
  connectionMatches: boolean;
  authorAuthorized: boolean;
  revokedAt?: number;
};
type Editor = { targets: Target[]; rule: Rule | null };
export type Snapshot = { editor: Editor; mode: "save" | "revoke" };
export type SetRuleArgs = {
  suiteId: string;
  reviewed: {
    revisionId: string | null;
    revokedAt: number | null;
    hostConfigId: string;
    serverRevision: string;
  };
  hostId: string;
  serverId: string;
  tool: string;
  argumentsDigest: string;
  formFixtureDigest?: string;
  maxCalls: number;
  expiresAt: number;
};
export const getEditor = makeFunctionReference<
  "query",
  { suiteId: string },
  Editor | null
>("evalToolPolicies:getRuleEditor");
export const setRule = makeFunctionReference<"mutation", SetRuleArgs, string>(
  "evalToolPolicies:setRule",
);
export const revokeRule = makeFunctionReference<
  "mutation",
  { suiteId: string; revisionId: string },
  unknown
>("evalToolPolicies:revokeRule");
