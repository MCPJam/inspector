import { makeFunctionReference } from "convex/server";
export type Scope = { projectId: string; requestId: string };
export type Explore = {
  personaId: string;
  input:
    | { manualGoal: string }
    | {
        publicProduct: string;
        publicDomain: string;
        publicFocus?: string;
        confirmPublic: true;
      };
};
export type Decide = {
  suggestionId: string;
  decision:
    | { action: "reject" }
    | {
        action: "accept";
        goal: string;
        reuse?: { goalId: string; updatedAt: number };
        observationId?: string;
      };
};
export type Review = {
  personaId: string;
  outcome: string;
  matching: string;
  inventory: string;
  sources: { url: string; title?: string; status: string; readAt?: number }[];
  suggestions: {
    id: string;
    goal: string;
    name?: string;
    surface?: string;
    sources: string[];
    matches: string[];
  }[];
  goals: { goalId: string; goal: string; updatedAt: number; persona: string }[];
  observations: {
    id: string;
    server: string;
    scope: string;
    tool: string;
    observedAt: number;
    partial: boolean;
  }[];
  decisions: { suggestionId: string; goalId?: string }[];
};
export const exploreRef = makeFunctionReference<
  "action",
  Scope & Explore,
  { requestId: string }
>("journeys:exploreGoals");
export const reviewRef = makeFunctionReference<"query", Scope, Review>(
  "journeys:reviewGoalDiscovery",
);
export const decideRef = makeFunctionReference<
  "mutation",
  Scope & Decide,
  { goalId?: string }
>("journeys:decideGoalDiscovery");
