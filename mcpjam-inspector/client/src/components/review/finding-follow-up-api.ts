import { makeFunctionReference } from "convex/server";
import type { Predicate } from "@mcpjam/sdk/predicates";
import type { EvalJudgeConfig } from "../evals/types";
import type { CodeEvaluator } from "../evals/evaluator-library/code-evaluator-model";

export type FindingScope = {
  projectId: string;
  suiteId: string;
  sourceRunId: string;
  findingId: string;
};

export type Resolution = {
  acceptedAt: number;
  draftTools: string[];
  state: "open" | "verified" | "reopened";
  revisionNumber: number;
  link: { id: string; version: number; check: Predicate } | null;
  history: { state: "verified" | "reopened"; runId: string; at: number }[];
  evidence: {
    eligible: boolean;
    reason: string | null;
    sessionIds: string[];
    iterationIds: string[];
    method: "check" | "trace";
  } | null;
};

export const proposeFindingEvaluator = makeFunctionReference<
  "query",
  FindingScope & { acceptedAt: number; toolName: string },
  { assertions: { mode: "extend"; list: Predicate[] } }
>("reviewFindings:proposeFindingEvaluator");

export const addFindingCheck = makeFunctionReference<
  "mutation",
  FindingScope & {
    acceptedAt: number;
    proposed?: boolean;
    expectedRevisionNumber: number;
    check: Predicate;
  },
  { revisionNumber: number }
>("testSuites:addFindingCheck");

export const verifyFix = makeFunctionReference<
  "mutation",
  FindingScope & {
    runId: string;
    sessionIds: string[];
    expectedRevisionNumber: number;
  },
  { state: "verified" }
>("reviewFindings:verifyFix");

// Never retry against the legacy unguarded settings writer.
export const saveEvaluator = makeFunctionReference<
  "mutation",
  {
    suiteId: string;
    expectedRevisionNumber: number;
    revision: { source: "ui" };
    judgeConfig?: EvalJudgeConfig;
    codeEvaluators?: CodeEvaluator[];
  }
>("testSuites:applySuiteSettings");
