import { makeFunctionReference } from "convex/server";
import type { TestStep } from "@/shared/steps";
import type { JourneyCriterion } from "@/shared/journey-rubric";
import type { InputAnswer, ToolApproval } from "@mcpjam/sdk/contract";

export type Persona = {
  _id: string;
  personaId: string;
  name: string;
  role: string;
  notes: string;
};
export type Goal = {
  _id: string;
  personaRefId: string;
  name?: string;
  goal: string;
};
export type ScenarioHead = {
  scenarioId: string;
  journeyId: string;
  revisionId: string;
  revision: number;
  title: string;
};
export type ScenarioContent = {
  caseDefinition: {
    title: string;
    intent?: string;
    steps: TestStep[];
    rubric?: JourneyCriterion[];
    inputAnswers?: InputAnswer[];
    toolApprovals?: ToolApproval[];
    isNegativeTest?: boolean;
    scenario?: string;
  };
  userPlan: string;
  continueSimulation: boolean;
};
type GoalCompletion = {
  role: "required" | "advisory";
  threshold?: number;
};
export type Revision = {
  _id: string;
  scenarioId: string;
  journeyId: string;
  revision: number;
  content: ScenarioContent;
  goalCompletion?: GoalCompletion;
  goal: { goal: string };
  persona: { name: string };
};
export const authoringApi = {
  personas: makeFunctionReference<"query", { projectId: string }, Persona[]>(
    "personas:listPersonas",
  ),
  goals: makeFunctionReference<"query", { projectId: string }, Goal[]>(
    "journeys:listJourneysByProject",
  ),
  scenarios: makeFunctionReference<
    "query",
    {
      projectId: string;
      paginationOpts: { cursor: string | null; numItems: number };
    },
    { page: ScenarioHead[]; isDone: boolean; continueCursor: string }
  >("testSuites:listEvalScenarios"),
  revision: makeFunctionReference<
    "query",
    { projectId: string; revisionId: string },
    Revision | null
  >("testSuites:getEvalScenarioRevision"),
  save: makeFunctionReference<
    "mutation",
    {
      projectId: string;
      journeyId: string;
      scenarioId?: string;
      expectedHeadRevision: number;
      idempotencyKey: string;
      content: ScenarioContent;
      goalCompletion?: GoalCompletion;
    },
    { scenarioId: string; revisionId: string; revision: number }
  >("testSuites:saveEvalScenarioRevision"),
  createPersona: makeFunctionReference<
    "mutation",
    {
      projectId: string;
      personaId: string;
      name: string;
      role: string;
      notes: string;
    },
    string
  >("personas:createPersona"),
  createGoal: makeFunctionReference<
    "mutation",
    {
      projectId: string;
      personaRefId: string;
      goal: string;
      hostIds: string[];
      config: { sessionsPerTarget: number; maxTurns: number };
    },
    string
  >("journeys:createJourney"),
};
