import type {
  PlatformReport,
  PlatformReportPreferences,
  PlatformReportDraftInput,
  PlatformReportPlanningGoals,
} from "@mcpjam/sdk/platform";

export interface Choice {
  id: string;
  name: string;
}
export interface Choices {
  personas: (Choice & { role: string })[];
  goals: (Choice & { goal: string; personaId: string })[];
  hosts: Choice[];
  environments: Choice[];
  models: Choice[];
}
export const emptyChoices: Choices = { personas: [], goals: [], hosts: [], environments: [], models: [] };
export function initialScope(report: PlatformReport, defaults?:PlatformReportPreferences, choices?:Choices): PlatformReportPlanningGoals {
  if (report.planning?.step === "goals_review") return report.planning.goals;
  return {
    goalIds: report.proposals?.goals.map((g) => g.goalId) ?? [],
    personaIds: report.proposals?.personas.map((p) => p.personaId) ?? [],
    drafts: report.proposals?.drafts.map((d) => ({ ...d })) ?? [],
    hostIds: defaults?.projectId===report.projectId ? defaults.hostIds.filter(id=>choices?.hosts.some(h=>h.id===id)) : [],
    sessionsPerGoal: defaults?.sessionsPerGoal ?? 1,
    ...(defaults?.judgeModel && choices?.models.some(m=>m.id===defaults.judgeModel)?{judgeModel:defaults.judgeModel}:{}),
  };
}
export function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}
export function countNoun(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
export function scopeWorkload(plan: PlatformReportPlanningGoals) {
  const goals = plan.goalIds.length + (plan.drafts?.length ?? 0),
    clients = (plan.hostIds ?? plan.environmentIds ?? []).length;
  return { goals, clients, sessions: goals * clients * plan.sessionsPerGoal };
}
export function scopeClients(
  plan: PlatformReportPlanningGoals,
  kind: "hosts" | "environments",
  ids: string[],
): PlatformReportPlanningGoals {
  const { hostIds, environmentIds, ...rest } = plan;
  return kind === "hosts" ? { ...rest, hostIds: ids } : { ...rest, environmentIds: ids };
}
export const newProposal = (): PlatformReportDraftInput => ({
  draftId: crypto.randomUUID(),
  featureIds: [],
  persona: { name: "", role: "" },
  goal: { goal: "" },
  noMcpTool: false,
});
