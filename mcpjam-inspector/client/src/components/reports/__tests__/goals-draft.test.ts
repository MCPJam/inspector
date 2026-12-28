/** Checkpoint 2's edits: proposed personas, choices, blockers and the approval body. */
import { describe, expect, it } from "vitest";
import {
  coverageByFeature,
  goalsBlockers,
  goalsBody,
  planningGoalsBody,
  draftPersonaKey,
  initialGoalsDraft,
  personasInPlay,
  proposedPersonas,
  removePersona,
  sessionsPerGoalCount,
  summarizeGoals,
  togglePersona,
  type GoalsDraft,
} from "../goals-draft";
import {
  FEATURES,
  PROJECT_GOALS,
  PROJECT_PERSONAS,
  PROPOSALS,
  at,
} from "./report-fixtures";

const proposed = () =>
  proposedPersonas(at.goalsReview(), PROJECT_PERSONAS, PROJECT_GOALS);
const JO = "draft:Jo\nTeam lead\nShares notebooks with the design team.";
const withDraft = (patch: Partial<GoalsDraft>): GoalsDraft => ({
  ...initialGoalsDraft(),
  ...patch,
});
const summaryOf = (draft: GoalsDraft) =>
  summarizeGoals(
    personasInPlay(proposed(), draft, PROJECT_PERSONAS, PROJECT_GOALS),
    draft,
  );

describe("proposedPersonas", () => {
  it("joins matched project goals and drafts under their personas", () => {
    const personas = proposed();
    expect(
      personas.map((persona) => [persona.key, persona.name, persona.personaId]),
    ).toEqual([
      ["per_riley", "Riley", "per_riley"],
      [JO, "Jo", undefined],
    ]);
    expect(personas[0].goals).toEqual([
      {
        key: "goal_find",
        goalId: "goal_find",
        label: "Find last week's meeting notes",
        featureIds: ["feat_search_mcp"],
      },
      {
        key: "draft:draft_tag",
        draft: {
          draftId: "draft_tag",
          featureIds: ["feat_search_mcp"],
          persona: { personaId: "per_riley" },
          goal: { goal: "Find every note tagged launch" },
        },
        label: "Find every note tagged launch",
        featureIds: ["feat_search_mcp"],
        noMcpTool: false,
      },
    ]);
    expect(personas[1]).toMatchObject({
      role: "Team lead",
      context: "Shares notebooks with the design team.",
      goals: [{ key: "draft:draft_share", noMcpTool: true }],
    });
  });

  it("skips proposals that name a goal or persona the project no longer has", () => {
    expect(proposedPersonas(at.goalsReview(), [], [])).toEqual([
      expect.objectContaining({ key: JO }),
    ]);
    expect(proposedPersonas({ proposals: undefined })).toEqual([]);
  });

  it("groups drafts by the persona's name, role and notes, not the name alone", () => {
    const draft = (draftId: string, role: string) => ({
      draftId,
      featureIds: ["feat_share_ui"],
      persona: { name: "Sam", role },
      goal: { goal: `Goal ${draftId}` },
      noMcpTool: false,
    });
    const personas = proposedPersonas({
      proposals: {
        goals: [],
        drafts: [
          draft("d1", "Admin"),
          draft("d2", "Viewer"),
          draft("d3", "Admin"),
        ],
      },
    });
    expect(
      personas.map((persona) => [
        persona.key,
        persona.role,
        persona.goals.map((goal) => goal.key),
      ]),
    ).toEqual([
      [
        draftPersonaKey({ name: "Sam", role: "Admin" }),
        "Admin",
        ["draft:d1", "draft:d3"],
      ],
      [
        draftPersonaKey({ name: "Sam", role: "Viewer" }),
        "Viewer",
        ["draft:d2"],
      ],
    ]);
  });
});

describe("choosing personas", () => {
  it("adds a project persona with its saved goals, and takes it out again", () => {
    let draft = togglePersona(initialGoalsDraft(), "per_sam", proposed());
    const personas = personasInPlay(
      proposed(),
      draft,
      PROJECT_PERSONAS,
      PROJECT_GOALS,
    );
    expect(personas.map((persona) => persona.name)).toEqual([
      "Riley",
      "Jo",
      "Sam",
    ]);
    expect(personas[2].goals.map((goal) => goal.goalId)).toEqual([
      "goal_audit",
    ]);

    draft = removePersona(draft, personas[2]);
    expect(draft.addedPersonaIds).toEqual([]);
  });

  it("removes and restores a proposed persona", () => {
    const removed = togglePersona(initialGoalsDraft(), "per_riley", proposed());
    expect(removed.removedPersonas).toEqual(["per_riley"]);
    expect(
      personasInPlay(proposed(), removed).map((persona) => persona.name),
    ).toEqual(["Jo"]);
    expect(
      togglePersona(removed, "per_riley", proposed()).removedPersonas,
    ).toEqual([]);

    const [, jo] = proposed();
    expect(removePersona(initialGoalsDraft(), jo).removedPersonas).toEqual([
      JO,
    ]);
  });
});

describe("summarizeGoals", () => {
  it("holds back drafted goals with no MCP tool until someone keeps them", () => {
    const open = summaryOf(withDraft({ hostIds: ["host_desktop"] }));
    expect(open.flagged.map(({ goal }) => goal.key)).toEqual([
      "draft:draft_share",
    ]);
    expect(open.runnable.map(({ goal }) => goal.key)).toEqual([
      "goal_find",
      "draft:draft_tag",
    ]);
    expect(open.pending).toBe(2);
    expect(open.sessions).toBe(4);

    const kept = summaryOf(
      withDraft({
        testAccount: "no",
        hostIds: ["host_desktop", "host_cli"],
        goalDecisions: { "draft:draft_share": "keep" },
      }),
    );
    expect(kept.runnable).toHaveLength(3);
    expect(kept.pending).toBe(0);
    expect(kept.sessions).toBe(12);
  });

  it("counts a goal for a feature on another surface as covering the MCP feature", () => {
    const runnable = summaryOf(initialGoalsDraft()).runnable;
    expect(
      coverageByFeature(FEATURES, runnable).map(({ feature, goals }) => [
        feature.id,
        goals.map(({ goal }) => goal.key),
      ]),
    ).toEqual([["feat_search_mcp", ["goal_find", "draft:draft_tag"]]]);

    const onUi = [
      {
        ...runnable[0],
        goal: { ...runnable[0].goal, featureIds: ["feat_search_ui"] },
      },
    ];
    expect(coverageByFeature(FEATURES, onUi)[0].goals).toHaveLength(1);
  });
});

describe("goalsBlockers", () => {
  it("lists what is left, in order", () => {
    expect(
      goalsBlockers(summaryOf(initialGoalsDraft()), initialGoalsDraft()),
    ).toEqual([
      "Answer the test-account question.",
      "Keep or drop 1 drafted goal.",
      "Choose at least one client.",
    ]);
    const ready = withDraft({
      testAccount: "yes",
      hostIds: ["host_desktop"],
      goalDecisions: { "draft:draft_share": "drop" },
    });
    expect(goalsBlockers(summaryOf(ready), ready)).toEqual([]);
    const tooMany = { ...ready, sessionsPerGoal: "9" };
    expect(goalsBlockers(summaryOf(tooMany), tooMany)).toEqual([
      "Set sessions per goal from 1 to 5.",
    ]);
    const none = { ...ready, removedPersonas: ["per_riley", JO] };
    expect(goalsBlockers(summaryOf(none), none)).toEqual([
      "Choose at least one goal.",
    ]);
  });

  it("reads sessions per goal only as a whole number from 1 to 5", () => {
    for (const value of ["", "0", "6", "2.5", "two"]) {
      expect(sessionsPerGoalCount({ sessionsPerGoal: value })).toBeUndefined();
    }
    expect(sessionsPerGoalCount({ sessionsPerGoal: "3" })).toBe(3);
  });
});

describe("goalsBody", () => {
  it("sends saved goals, drafts, clients and the test-account answer", () => {
    const draft = withDraft({
      testAccount: "no",
      hostIds: ["host_desktop", "host_cli"],
      sessionsPerGoal: "3",
      goalDecisions: { "draft:draft_share": "keep" },
      judge: { goalCompletion: { judgeModel: "test-judge-model" } },
    });
    const body = goalsBody(summaryOf(draft), { ...draft, testAccount: "no" });
    expect(body).toEqual({
      personaIds: ["per_riley"],
      goalIds: ["goal_find"],
      drafts: [
        {
          draftId: "draft_tag",
          featureIds: ["feat_search_mcp"],
          persona: { personaId: "per_riley" },
          goal: { goal: "Find every note tagged launch" },
        },
        {
          draftId: "draft_share",
          featureIds: ["feat_share_ui"],
          persona: {
            name: "Jo",
            role: "Team lead",
            notes: "Shares notebooks with the design team.",
          },
          goal: { goal: "Share the planning notebook with the design team" },
        },
      ],
      hostIds: ["host_desktop", "host_cli"],
      sessionsPerGoal: 3,
      judgeModel: "test-judge-model",
      testAccount: false,
    });
  });

  it("leaves out drafts and the judge when there are none", () => {
    const personas = proposedPersonas(
      { proposals: { goals: PROPOSALS.goals, drafts: [] } },
      PROJECT_PERSONAS,
      PROJECT_GOALS,
    );
    const draft = withDraft({ testAccount: "yes", hostIds: ["host_desktop"] });
    const body = goalsBody(summarizeGoals(personas, draft), {
      ...draft,
      testAccount: "yes",
    });
    expect(body).toEqual({
      personaIds: ["per_riley"],
      goalIds: ["goal_find"],
      hostIds: ["host_desktop"],
      sessionsPerGoal: 2,
      testAccount: true,
    });
  });
});


it("resumes only the saved goals and preserves environment choices without a test-account answer", () => {
  const goals = { personaIds: ["per_riley"], goalIds: ["goal_find"], drafts: [], environmentIds: ["env_worker"], sessionsPerGoal: 3 };
  const report = { ...at.goalsReview(), planningRevision: 2,
    planning: { step: "goals_review" as const, goals, editedAt: 10, editedBy: "user_riley" } };
  const draft = initialGoalsDraft(report);
  const personas = proposedPersonas(report, PROJECT_PERSONAS, PROJECT_GOALS);
  const summary = summarizeGoals(personas, draft);
  expect(draft.testAccount).toBeUndefined();
  expect(summary.sessions).toBe(3);
  expect(planningGoalsBody(summary, draft)).toEqual({
    personaIds: ["per_riley"], goalIds: ["goal_find"], environmentIds: ["env_worker"], sessionsPerGoal: 3,
  });
});
