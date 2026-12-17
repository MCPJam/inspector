import { makeFunctionReference } from "convex/server";
import type {
  EvalSuite,
  EvalSuiteOverviewEntry,
  EvalSuiteRunListItem,
  EvalJudgeConfig,
} from "@/components/evals/types";
import type { BenchmarkCase } from "./journey-pin-api";
import type { ScenarioContent } from "./authoring-api";

export const benchmarkApi = {
  overview: makeFunctionReference<
    "query",
    { projectId: string },
    EvalSuiteOverviewEntry[]
  >("testSuites:getTestSuitesOverview"),
  cases: makeFunctionReference<"query", { suiteId: string }, BenchmarkCase[]>(
    "testSuites:listTestCases",
  ),
  create: makeFunctionReference<
    "mutation",
    {
      projectId: string;
      name: string;
      idempotencyKey: string;
      environmentIds?: string[];
      verdictPolicyVersion: 2;
      verdictPolicyDefaults: { repetitions: number; passThreshold: number };
      verdictPolicyRolloutMode: "enforce";
      gradingEngine: { mode: "enforce" };
      judgeConfig: EvalJudgeConfig;
    },
    EvalSuite | null
  >("testSuites:createTestSuite"),
  createCase: makeFunctionReference<
    "mutation",
    {
      suiteId: string;
      title: string;
      query: string;
      expectedOutput: string;
      steps: ScenarioContent["caseDefinition"]["steps"];
      models: [];
      idempotencyKey: string;
    },
    string
  >("testSuites:createTestCase"),
  runs: makeFunctionReference<
    "query",
    {
      suiteId: string;
      paginationOpts: { cursor: string | null; numItems: number };
    },
    { page: EvalSuiteRunListItem[]; isDone: boolean; continueCursor: string }
  >("testSuites:listTestSuiteRunSummaries"),
};
