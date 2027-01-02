/**
 * Fictional reports for the Reports screens' tests: Acme Notes, its MCP
 * server, two teammates, and one report at each step.
 */
import type { ConformanceRunListItem } from "@/components/conformance/ConformanceHistory";
import type { RemoteServer } from "@/hooks/useProjects";
import type { SwarmRunView } from "@/lib/swarm-run-view";
import type {
  ProjectGoal,
  ProjectPersona,
  ReportFeature,
  ReportProposals,
  ReportSource,
  ReportSummary,
  ReportView,
} from "../report-api";

/** Dec 4 2026, 15:00 local time. Every report here starts then. */
export const AT = new Date(2026, 11, 4, 15, 0).getTime();
export const after = (seconds: number) => AT + seconds * 1000;

export const PROJECT_ID = "proj_1";

const server = (id: string, name: string, url: string): RemoteServer => ({
  _id: id,
  projectId: PROJECT_ID,
  name,
  enabled: true,
  transportType: "http",
  url,
});

export const NOTES_SERVER = server(
  "srv_notes",
  "Acme Notes MCP",
  "https://mcp.acme-notes.example/mcp",
);
export const TASKS_SERVER = server(
  "srv_tasks",
  "Acme Tasks MCP",
  "https://mcp.acme-tasks.example/mcp",
);

export const MEMBERS = [
  { userId: "user_ada", user: { name: "Ada Park" } },
  { userId: "user_ben", user: { name: "Ben Ortiz" } },
];

const page = (path: string) => `https://acme-notes.example${path}`;

export const SOURCES: ReportSource[] = [
  {
    sourceId: "src_search",
    url: page("/help/search"),
    title: "Search your notes",
    status: "read",
    readAt: after(3),
  },
  {
    sourceId: "src_share",
    url: page("/help/sharing"),
    title: "Share a notebook",
    status: "read",
    readAt: after(6),
  },
  {
    sourceId: "src_export",
    url: page("/changelog"),
    title: null,
    status: "not_read",
    readAt: null,
  },
];

const cite = (source: ReportSource) => ({
  url: source.url,
  title: source.title,
  sourceId: source.sourceId,
});

/** Search on the UI and the MCP server, sharing on the UI, export only on an unread page. */
export const FEATURES: ReportFeature[] = [
  {
    id: "feat_search_ui",
    name: "Search notes",
    surface: "ui",
    description: "Find a note by the words in it.",
    sources: [cite(SOURCES[0])],
  },
  {
    id: "feat_search_mcp",
    name: "Search notes",
    surface: "mcp",
    description: null,
    sources: [cite(SOURCES[0])],
  },
  {
    id: "feat_share_ui",
    name: "Share a notebook",
    surface: "ui",
    description: null,
    sources: [cite(SOURCES[1])],
  },
  {
    id: "feat_export_api",
    name: "Export to PDF",
    surface: "api",
    description: null,
    sources: [cite(SOURCES[2])],
  },
];

export const INVENTORY: NonNullable<ReportView["inventory"]> = {
  features: FEATURES,
  outcome: "partial",
  outcomeReason: "The search stopped at 15 seconds.",
  writtenAt: after(15),
};

export const PROJECT_PERSONAS: ProjectPersona[] = [
  { _id: "per_riley", name: "Riley", role: "Writes the team's meeting notes" },
  { _id: "per_sam", name: "Sam", role: "Workspace admin" },
];

export const PROJECT_GOALS: ProjectGoal[] = [
  {
    _id: "goal_find",
    personaRefId: "per_riley",
    goal: "Find last week's meeting notes",
  },
  {
    _id: "goal_audit",
    personaRefId: "per_sam",
    goal: "List who can see the planning notebook",
  },
];

/**
 * One project goal matched to search, a goal drafted for Riley, and a new
 * persona drafted for sharing, which has no MCP tool.
 */
export const PROPOSALS: ReportProposals = {
  goals: [{ goalId: "goal_find", featureIds: ["feat_search_mcp"] }],
  drafts: [
    {
      draftId: "draft_share",
      featureIds: ["feat_share_ui"],
      persona: {
        name: "Jo",
        role: "Team lead",
        notes: "Shares notebooks with the design team.",
      },
      goal: { goal: "Share the planning notebook with the design team" },
      noMcpTool: true,
    },
    {
      draftId: "draft_tag",
      featureIds: ["feat_search_mcp"],
      persona: { personaId: "per_riley" },
      goal: { goal: "Find every note tagged launch" },
      noMcpTool: false,
    },
  ],
};

export function summary(overrides: Partial<ReportSummary> = {}): ReportSummary {
  return {
    reportId: "rep_1",
    projectId: PROJECT_ID,
    serverId: NOTES_SERVER._id,
    productName: "Acme Notes",
    website: "https://acme-notes.example/",
    step: "coverage",
    stepStartedAt: AT,
    failure: null,
    createdBy: "user_ada",
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

export function view(overrides: Partial<ReportView> = {}): ReportView {
  return {
    ...summary(),
    history: [{ step: "coverage", at: AT }],
    approvals: [],
    cancellation: null,
    inventory: null,
    selection: null,
    launch: null,
    ...overrides,
  };
}

/** The launch checkpoint 2 started, once both runs are recorded. */
export const LAUNCH: NonNullable<ReportView["launch"]> = {
  launchedBy: "user_ada",
  swarmRunGroupId: "swarm_run_1",
  conformanceRunId: "conf_run_1",
  launchRevisionId: "rev_1",
  launchedAt: after(620),
  error: null,
};

const inventoryApproval = {
  step: "inventory_review" as const,
  approvedBy: "user_ben",
  approvedAt: after(120),
};
const goalsApproval = {
  step: "goals_review" as const,
  approvedBy: "user_ada",
  approvedAt: after(600),
};

/** A report at each step, as `reports:get` returns it. */
export const at = {
  coverage: () => view({ step: "coverage", sources: SOURCES.slice(0, 2) }),
  inventoryReview: () =>
    view({
      step: "inventory_review",
      stepStartedAt: after(15),
      history: [
        { step: "coverage", at: AT },
        { step: "inventory_review", at: after(15) },
      ],
      inventory: INVENTORY,
      sources: SOURCES,
    }),
  generation: () =>
    view({
      step: "generation",
      approvals: [inventoryApproval],
      inventory: INVENTORY,
      sources: SOURCES,
    }),
  goalsReview: () =>
    view({
      step: "goals_review",
      approvals: [inventoryApproval],
      inventory: INVENTORY,
      sources: SOURCES,
      proposals: PROPOSALS,
    }),
  launching: (error?: string) =>
    view({
      step: "launching",
      approvals: [inventoryApproval, goalsApproval],
      inventory: INVENTORY,
      launch: {
        ...LAUNCH,
        conformanceRunId: null,
        launchRevisionId: null,
        launchedAt: null,
        error: error
          ? { code: "launch_failed", message: error, at: after(610) }
          : null,
      },
    }),
  later: (
    step: "running" | "drafting" | "report_review" | "published",
    overrides: Partial<ReportView> = {},
  ) =>
    view({
      step,
      stepStartedAt: after(620),
      approvals: [inventoryApproval, goalsApproval],
      inventory: INVENTORY,
      launch: LAUNCH,
      ...overrides,
    }),
};

/** The report's swarm run as its page reads it: 2 goals on 2 clients. */
export function swarmRun(overrides: Partial<SwarmRunView> = {}): SwarmRunView {
  const goalRun = (runId: string, goalId: string, goalName: string) => ({
    runId,
    goalId,
    goalName,
    status: "running",
    cancelRequested: false,
    cleanupPending: false,
    sessionsPerTarget: 2,
    environmentIds: ["env_claude", "env_chatgpt"],
    createdAt: after(620),
    sessions: {
      total: 4,
      succeeded: 2,
      errored: 0,
      rateLimited: 0,
      pending: 2,
    },
    grading: { status: "pending" as const },
    goalScore: null,
  });
  return {
    swarmRunId: LAUNCH.swarmRunGroupId,
    swarmId: "swarm_1",
    swarmName: "Acme Notes report",
    createdAt: after(620),
    state: "running",
    settled: false,
    totals: {
      runs: 2,
      sessions: {
        total: 8,
        succeeded: 4,
        errored: 1,
        rateLimited: 0,
        pending: 3,
      },
      grading: {
        pendingSessions: 1,
        passedTrials: 3,
        failedTrials: 1,
        runsDecided: 0,
        runsPending: 2,
        runsNotEstablished: 0,
        runsIntegrityFailed: 0,
      },
      goalScore: { graded: 4, passed: 3, failed: 1, pending: 1 },
    },
    runs: [
      goalRun("run_find", "goal_find", "Find last week's meeting notes"),
      goalRun(
        "run_audit",
        "goal_audit",
        "List who can see the planning notebook",
      ),
    ],
    launch: null,
    ...overrides,
  };
}

/** The report's conformance run as its page reads it. */
export function conformanceRun(
  overrides: Partial<ConformanceRunListItem> = {},
): ConformanceRunListItem {
  return {
    _id: "conf_run_1",
    projectId: PROJECT_ID,
    targetKind: "server",
    targetKey: NOTES_SERVER._id,
    serverId: NOTES_SERVER._id,
    source: "report",
    verification: "mcpjam_verified",
    status: "completed",
    outcome: "failed",
    incompleteReason: null,
    score: 0.91,
    applicable: 22,
    passed: 20,
    failed: 2,
    couldNotRun: 0,
    requestedSuites: ["protocol"],
    protocolVersion: "2025-11-25",
    actorLabel: null,
    ciMetadata: null,
    createdAt: after(625),
    completedAt: after(700),
    durationMs: 75_000,
    sharingEnabled: false,
    ...overrides,
  };
}

/** The JSON body of an `authFetch` call, by call index. */
export function postedBody(calls: unknown[][], index = 0): unknown {
  const init = calls[index]?.[1] as RequestInit | undefined;
  return typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
}

/** What the report routes answer: the report, as JSON. */
export function answer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
