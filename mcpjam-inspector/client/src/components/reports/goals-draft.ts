/**
 * Checkpoint 2's edits before approval: the test-account answer, decisions on
 * drafted goals for features the server has no MCP tool for, which personas
 * the report runs, and the launch settings.
 *
 * The personas come from the generation step's proposals (project goals
 * matched to features, and drafts for the rest) and from project personas
 * the person adds.
 */
import type { PlatformReportPlanningGoals } from "@mcpjam/sdk/platform";
import type { EvaluationReportTestAccountAnswer } from "@mcpjam/sdk/contract";
import type { GoalJudgeConfig } from "@/components/shared/session-quality/judge-config";
import {
  MAX_SWARM_ITERATIONS,
  MIN_SWARM_ITERATIONS,
} from "@/components/swarms/swarm-intensity";
import type {
  DraftPersona,
  GoalsBody,
  ProjectGoal,
  ProjectPersona,
  ReportDraft,
  ReportFeature,
  ReportView,
} from "./report-api";

export type TestAccountAnswer = EvaluationReportTestAccountAnswer;
export type GoalDecision = "keep" | "drop";

export const DEFAULT_SESSIONS_PER_GOAL = 2;

/** A goal the runs may use: saved in the project, or drafted for this report. */
export type ReportGoal = {
  key: string;
  goalId?: string;
  /** Set on a goal drafted for this report; approving saves it. */
  draft?: ReportDraft;
  label: string;
  featureIds: string[];
  /** Drafted for features the server has no MCP tool for: a person keeps or drops it. */
  noMcpTool?: boolean;
};

export type ReportPersona = {
  key: string;
  /** Set on a persona saved in the project. */
  personaId?: string;
  name: string;
  role: string;
  context?: string;
  avatarShape?: number;
  avatarPalette?: number;
  goals: ReportGoal[];
};

export type GoalsDraft = {
  testAccount?: TestAccountAnswer;
  /** Answers for drafted goals whose features have no MCP tool, by goal key. */
  goalDecisions: Record<string, GoalDecision>;
  /** Proposed personas taken out of the report, by persona key. */
  removedPersonas: string[];
  /** Project personas the person added. */
  addedPersonaIds: string[];
  /** The clients picked, as hosts. */
  hostIds: string[];
  /** Preserves an environment selection made from the CLI or the App until clients are changed. */
  environmentIds?: string[];
  /** As typed, so a half-typed count stays on screen; see `sessionsPerGoalCount`. */
  sessionsPerGoal: string;
  /** Undefined keeps each goal's own judge. */
  judge?: GoalJudgeConfig;
};

export const initialGoalsDraft = (report?: Pick<ReportView, "planning">): GoalsDraft => {
  const saved = report?.planning?.step === "goals_review" ? report.planning.goals : undefined;
  return {
    goalDecisions: Object.fromEntries((saved?.drafts ?? []).map((draft) => [`draft:${draft.draftId}`, "keep"])),
    removedPersonas: [],
    addedPersonaIds: [],
    hostIds: saved?.hostIds ?? [],
    environmentIds: saved?.environmentIds,
    sessionsPerGoal: String(saved?.sessionsPerGoal ?? DEFAULT_SESSIONS_PER_GOAL),
    judge: saved?.judgeModel ? { goalCompletion: { judgeModel: saved.judgeModel } } : undefined,
  };
};

export const reportClientCount = (draft: GoalsDraft) =>
  (draft.environmentIds ?? draft.hostIds).length;

function personaFrom(persona: ProjectPersona): ReportPersona {
  return {
    key: persona._id,
    personaId: persona._id,
    name: persona.name,
    role: persona.role,
    context: persona.notes,
    avatarShape: persona.avatarShape,
    avatarPalette: persona.avatarPalette,
    goals: [],
  };
}

const savedGoal = (goal: ProjectGoal, featureIds: string[]): ReportGoal => ({
  key: goal._id,
  goalId: goal._id,
  label: goal.goal,
  featureIds,
});

/**
 * Drafts that share a new persona carry the same name, role and notes, and the
 * backend saves that persona once; two drafted personas may share a name alone.
 */
export const draftPersonaKey = (persona: {
  name: string;
  role: string;
  notes?: string;
}) => `draft:${[persona.name, persona.role, persona.notes ?? ""].join("\n")}`;

/** The personas the generation step proposed, with their goals. */
export function proposedPersonas(
  report: Pick<ReportView, "proposals" | "planning">,
  projectPersonas: readonly ProjectPersona[] = [],
  projectGoals: readonly ProjectGoal[] = [],
): ReportPersona[] {
  const personas = new Map<string, ReportPersona>();
  const personaFor = (persona: DraftPersona): ReportPersona | undefined => {
    const key =
      "personaId" in persona ? persona.personaId : draftPersonaKey(persona);
    const existing = personas.get(key);
    if (existing) return existing;
    let created: ReportPersona | undefined;
    if ("personaId" in persona) {
      const saved = projectPersonas.find(
        (candidate) => candidate._id === persona.personaId,
      );
      created = saved ? personaFrom(saved) : undefined;
    } else {
      created = {
        key,
        name: persona.name,
        role: persona.role,
        context: persona.notes,
        goals: [],
      };
    }
    if (created) personas.set(key, created);
    return created;
  };
  const saved = report.planning?.step === "goals_review" ? report.planning.goals : undefined;
  const proposedGoals = report.proposals?.goals ?? [];
  for (const personaId of saved?.personaIds ?? []) personaFor({ personaId });
  const goals = saved ? saved.goalIds.map((goalId) => ({
    goalId,
    featureIds: proposedGoals.find((item) => item.goalId === goalId)?.featureIds ?? [],
  })) : proposedGoals;
  for (const proposal of goals) {
    const goal = projectGoals.find(
      (candidate) => candidate._id === proposal.goalId,
    );
    if (!goal) continue;
    personaFor({ personaId: goal.personaRefId })?.goals.push(
      savedGoal(goal, proposal.featureIds),
    );
  }
  const drafts = saved ? saved.drafts ?? [] : report.proposals?.drafts ?? [];
  for (const { noMcpTool, ...draft } of drafts) {
    personaFor(draft.persona)?.goals.push({
      key: `draft:${draft.draftId}`,
      draft,
      label: draft.goal.goal,
      featureIds: draft.featureIds,
      noMcpTool,
    });
  }
  return [...personas.values()];
}

/** The personas the report will run: the proposed ones still in, then the added ones. */
export function personasInPlay(
  proposed: readonly ReportPersona[],
  draft: GoalsDraft,
  projectPersonas: readonly ProjectPersona[] = [],
  projectGoals: readonly ProjectGoal[] = [],
): ReportPersona[] {
  const proposedIds = new Set(proposed.map((persona) => persona.personaId));
  const added = draft.addedPersonaIds
    .filter((id) => !proposedIds.has(id))
    .flatMap((id) => {
      const saved = projectPersonas.find((persona) => persona._id === id);
      if (!saved) return [];
      const goals = projectGoals
        .filter((goal) => goal.personaRefId === id)
        .map((goal) => savedGoal(goal, []));
      return [{ ...personaFrom(saved), goals }];
    });
  return [
    ...proposed.filter(
      (persona) => !draft.removedPersonas.includes(persona.key),
    ),
    ...added,
  ];
}

/** Adds a project persona to the report, or takes one out. */
export function togglePersona(
  draft: GoalsDraft,
  personaId: string,
  proposed: readonly ReportPersona[],
): GoalsDraft {
  if (proposed.some((persona) => persona.key === personaId)) {
    return draft.removedPersonas.includes(personaId)
      ? {
          ...draft,
          removedPersonas: draft.removedPersonas.filter(
            (key) => key !== personaId,
          ),
        }
      : { ...draft, removedPersonas: [...draft.removedPersonas, personaId] };
  }
  return draft.addedPersonaIds.includes(personaId)
    ? {
        ...draft,
        addedPersonaIds: draft.addedPersonaIds.filter((id) => id !== personaId),
      }
    : { ...draft, addedPersonaIds: [...draft.addedPersonaIds, personaId] };
}

export function removePersona(
  draft: GoalsDraft,
  persona: ReportPersona,
): GoalsDraft {
  if (persona.personaId && draft.addedPersonaIds.includes(persona.personaId)) {
    return {
      ...draft,
      addedPersonaIds: draft.addedPersonaIds.filter(
        (id) => id !== persona.personaId,
      ),
    };
  }
  return { ...draft, removedPersonas: [...draft.removedPersonas, persona.key] };
}

export type GoalChoice = { persona: ReportPersona; goal: ReportGoal };

export type GoalsSummary = {
  personas: ReportPersona[];
  /** Drafted goals for features with no MCP tool: each needs Keep or Drop. */
  flagged: GoalChoice[];
  /** Goals the runs will use. */
  runnable: GoalChoice[];
  /** Decisions still open, the test-account question included. */
  pending: number;
  sessions: number;
};

const needsDecision = (goal: ReportGoal) =>
  Boolean(goal.draft && goal.noMcpTool);

export function summarizeGoals(
  personas: readonly ReportPersona[],
  draft: GoalsDraft,
): GoalsSummary {
  const all = personas.flatMap((persona) =>
    persona.goals.map((goal) => ({ persona, goal })),
  );
  const flagged = all.filter(({ goal }) => needsDecision(goal));
  const runnable = all.filter(
    ({ goal }) =>
      !needsDecision(goal) || draft.goalDecisions[goal.key] === "keep",
  );
  return {
    personas: [...personas],
    flagged,
    runnable,
    pending:
      (draft.testAccount === undefined ? 1 : 0) +
      flagged.filter(({ goal }) => draft.goalDecisions[goal.key] === undefined)
        .length,
    sessions:
      runnable.length *
      reportClientCount(draft) *
      (sessionsPerGoalCount(draft) ?? 0),
  };
}

const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Which runnable goals cover each feature on the MCP server. A goal matched to
 * the same feature on another surface covers it too.
 */
export function coverageByFeature(
  features: readonly ReportFeature[],
  runnable: readonly GoalChoice[],
): { feature: ReportFeature; goals: GoalChoice[] }[] {
  const nameOf = new Map(features.map((feature) => [feature.id, feature.name]));
  return features
    .filter((feature) => feature.surface === "mcp")
    .map((feature) => ({
      feature,
      goals: runnable.filter(({ goal }) =>
        goal.featureIds.some((id) =>
          sameName(nameOf.get(id) ?? "", feature.name),
        ),
      ),
    }));
}

/** Sessions per goal as a number, or `undefined` while it isn't a valid count. */
export function sessionsPerGoalCount(
  draft: Pick<GoalsDraft, "sessionsPerGoal">,
): number | undefined {
  const value = Number(draft.sessionsPerGoal);
  return draft.sessionsPerGoal.trim() !== "" &&
    Number.isInteger(value) &&
    value >= MIN_SWARM_ITERATIONS &&
    value <= MAX_SWARM_ITERATIONS
    ? value
    : undefined;
}

/** What still stands between the person and approval, in the order to do it. */
export function goalsBlockers(
  summary: GoalsSummary,
  draft: GoalsDraft,
): string[] {
  const blockers: string[] = [];
  if (draft.testAccount === undefined)
    blockers.push("Answer the test-account question.");
  const undecided = summary.flagged.filter(
    ({ goal }) => draft.goalDecisions[goal.key] === undefined,
  ).length;
  if (undecided > 0) {
    blockers.push(
      `Keep or drop ${undecided === 1 ? "1 drafted goal" : `${undecided} drafted goals`}.`,
    );
  }
  if (summary.runnable.length === 0) blockers.push("Choose at least one goal.");
  if (reportClientCount(draft) === 0) blockers.push("Choose at least one client.");
  if (sessionsPerGoalCount(draft) === undefined) {
    blockers.push(
      `Set sessions per goal from ${MIN_SWARM_ITERATIONS} to ${MAX_SWARM_ITERATIONS}.`,
    );
  }
  return blockers;
}

export function planningGoalsBody(summary: GoalsSummary, draft: GoalsDraft): PlatformReportPlanningGoals {
  const personaIds = new Set(summary.personas.flatMap((persona) => persona.personaId ? [persona.personaId] : []));
  const goalIds: string[] = [];
  const drafts: NonNullable<PlatformReportPlanningGoals["drafts"]> = [];
  for (const { persona, goal } of summary.runnable) {
    if (persona.personaId) personaIds.add(persona.personaId);
    if (goal.goalId) goalIds.push(goal.goalId);
    else if (goal.draft) drafts.push({ ...goal.draft, ...(goal.noMcpTool === undefined ? {} : { noMcpTool: goal.noMcpTool }) });
  }
  const judgeModel = draft.judge?.goalCompletion?.judgeModel;
  return {
    personaIds: [...personaIds],
    goalIds,
    ...(drafts.length > 0 ? { drafts } : {}),
    ...(draft.environmentIds ? { environmentIds: draft.environmentIds } : { hostIds: draft.hostIds }),
    sessionsPerGoal: sessionsPerGoalCount(draft) ?? DEFAULT_SESSIONS_PER_GOAL,
    ...(judgeModel ? { judgeModel } : {}),
  };
}

/** Legacy untouched checkpoints take the selection with the fresh answer. */
export function goalsBody(
  summary: GoalsSummary,
  draft: GoalsDraft & { testAccount: TestAccountAnswer },
): GoalsBody {
  const { environmentIds: _environments, drafts, ...scope } = planningGoalsBody(summary, draft);
  const personaIds = [...new Set(summary.runnable.flatMap(({ persona }) => persona.personaId ? [persona.personaId] : []))];
  return {
    ...scope, personaIds, hostIds: draft.hostIds,
    ...(drafts ? { drafts: drafts.map(({ noMcpTool: _gap, ...entry }) => entry) } : {}),
    testAccount: draft.testAccount === "yes",
  };
}
