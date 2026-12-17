import { makeFunctionReference } from "convex/server";
import { ConvexHttpClient } from "convex/browser";
import type { TestStep } from "@/shared/steps";
import type { JourneyCriterion } from "@/shared/journey-rubric";
import type { InputAnswer, ToolApproval } from "@mcpjam/sdk/contract";

export type Persona = {
  _id: string;
  personaId: string;
  name: string;
  role: string;
  notes: string;
  avatarShape?: number;
  avatarPalette?: number;
};
type GoalSnapshot = {
  name?: string;
  goal: string;
  judgeNote?: string;
  sources?: { url: string; title?: string }[];
  possibleGap?: boolean;
};
export type Goal = GoalSnapshot & {
  _id: string;
  personaRefId: string;
};
export function journeySources(goal: Goal, persona: Persona | undefined) {
  const { name, judgeNote, sources, possibleGap } = goal;
  if (!persona || persona._id !== goal.personaRefId) return undefined;
  const { _id: personaRefId, personaId, name: personaName, role, notes } = persona;
  return {
    goal: { name, goal: goal.goal, judgeNote, sources, possibleGap },
    persona: { personaRefId, personaId, name: personaName, role, notes },
  };
}

export async function readJourneySources(
  url: string,
  token: string | null,
  projectId: string,
  goalId: string,
) {
  if (!token) throw new Error("Sign in again before saving this journey.");
  // The live subscription may still hold an older value when Save is clicked.
  const client = new ConvexHttpClient(url);
  client.setAuth(token);
  const [goals, personas] = await Promise.all([
    client.query(authoringApi.goals, { projectId }),
    client.query(authoringApi.personas, { projectId }),
  ]);
  const goal = goals.find(({ _id }) => _id === goalId);
  return goal && journeySources(
    goal,
    personas.find(({ _id }) => _id === goal.personaRefId),
  );
}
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
  goal: GoalSnapshot;
  persona: Omit<Persona, "_id"> & { personaRefId: string };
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
    Persona
  >("personas:createPersona"),
  updatePersona: makeFunctionReference<
    "mutation",
    { personaRefId: string; name?: string; role?: string; notes?: string },
    Persona
  >("personas:updatePersona"),
  createGoal: makeFunctionReference<
    "mutation",
    {
      projectId: string;
      personaRefId: string;
      goal: string;
      hostIds: string[];
      config: { sessionsPerTarget: number; maxTurns: number };
    },
    Goal
  >("journeys:createJourney"),
  updateGoal: makeFunctionReference<
    "mutation",
    { journeyRefId: string; goal?: string; name?: string },
    Goal
  >("journeys:updateJourney"),
};
