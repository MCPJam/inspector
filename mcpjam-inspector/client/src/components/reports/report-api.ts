/**
 * Every backend name the Reports screens use, kept in one place.
 *
 * Reads are live Convex queries, as the Swarms and Climb screens read theirs.
 * Writes go through the Inspector server's report routes and never through a
 * Convex mutation: approving checkpoint 2 launches the swarm and the
 * conformance run there.
 *
 * The view types mirror the backend's `ReportSummary` and `ReportView`, down
 * to the fields the screens read. Optional fields are ones a later backend
 * slice adds; the screens work without them.
 */
import type {
  PlatformReportPlanning,
  PlatformReportPlanningDraft,
} from "@mcpjam/sdk/platform";
import { useMemo } from "react";
import { useConvexAuth, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import {
  EVALUATION_REPORT_STEPS,
  type EvaluationReportCheckpoint,
  type EvaluationReportCoverageOutcome,
  type EvaluationReportExclusionCategory,
  type EvaluationReportSeverity,
  type EvaluationReportSourceStatus,
  type EvaluationReportStep,
  type EvaluationReportSurface,
  type EvaluationReportWaitingFor,
} from "@mcpjam/sdk/contract";
import type { ConformanceRunListItem } from "@/components/conformance/ConformanceHistory";
import { useHostList } from "@/hooks/useClients";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import {
  shouldQueryProjectId,
  useProjectMembers,
  type RemoteServer,
} from "@/hooks/useProjects";
import { useTaskOwnerId } from "@/hooks/use-task-owner-id";
import { registerArtifactUrls } from "@/lib/artifact-urls";
import { useArtifactQuery } from "@/lib/artifact-query";
import { authFetch } from "@/lib/session-token";
import { SWARM_QUERIES } from "@/lib/swarm-api";
import type { SwarmRunView } from "@/lib/swarm-run-view";

// ── View types ──────────────────────────────────────────────────────────

export const REPORT_STEPS = EVALUATION_REPORT_STEPS;
export type ReportStep = EvaluationReportStep;
/** The steps that wait for a person: checkpoints 1 to 3. */
export type ReportCheckpoint = EvaluationReportCheckpoint;
export type ReportSurface = EvaluationReportSurface;
/** Every page read, some pages missed, or the inventory written by hand. */
export type CoverageOutcome = EvaluationReportCoverageOutcome;

/** The coverage search's time limit, B3's `COVERAGE_BUDGET_MS`. */
export const COVERAGE_SECONDS = 15;

/** A report as `reports:list` returns it. */
export type ReportSummary = {
  reportId: string;
  projectId: string;
  serverId: string;
  productName: string;
  website: string;
  step: ReportStep;
  /** When the current step started. */
  stepStartedAt: number;
  failure: { step: ReportStep; reason: string; at: number } | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  /** The clients chosen at checkpoint 2. */
  environmentIds?: string[] | null;
  /** The newest published version. */
  latestVersion?: number | null;
  /** Why the launch failed, while the report waits in `launching` for a retry. */
  launchError?: string | null;
};

export type ReportFeatureSource = {
  url: string;
  title: string | null;
  sourceId: string | null;
};

/** One feature on one surface, with the pages that describe it. */
export type ReportFeature = {
  id: string;
  name: string;
  surface: ReportSurface;
  description: string | null;
  sources: ReportFeatureSource[];
};

/**
 * `unreadable`: the read failed, was refused or came back empty. `not_read`:
 * never sent, because time ran out, the link was past the read limit or on a
 * private host, or the spend hold was refused.
 */
export type ReportSourceStatus = EvaluationReportSourceStatus;

/** A link the coverage search found, read or tried. */
export type ReportSource = {
  sourceId: string;
  url: string;
  title: string | null;
  status: ReportSourceStatus;
  readAt: number | null;
};

export type DraftPersona =
  | { personaId: string }
  | { name: string; role: string; notes?: string };

/** A persona and goal the generation step drafted for features no goal covers. */
export type ReportDraft = {
  draftId: string;
  featureIds: string[];
  persona: DraftPersona;
  goal: { name?: string; goal: string };
};

export type ReportProposals = {
  /** Project goals matched to inventory features. */
  goals: { goalId: string; featureIds: string[] }[];
  /** Project personas, with the features their matched goals use. */
  personas?: { personaId: string; featureIds: string[] }[];
  /** `noMcpTool`: the server has no tool for the draft's features. */
  drafts: (ReportDraft & { noMcpTool: boolean })[];
  /** Features no project goal or draft covers, in inventory order. */
  uncoveredFeatureIds?: string[];
  /** Why matching or drafting didn't run, written for the person. Drafts are empty then. */
  outcomeReason?: string | null;
  writtenAt?: number;
};

/** One report, as `reports:get` returns it. */
export type ReportView = ReportSummary & {
  planningRevision?: number;
  planning?: PlatformReportPlanning | null;
  history: { step: ReportStep; at: number }[];
  approvals: {
    step: ReportCheckpoint;
    approvedBy: string;
    approvedAt: number;
  }[];
  cancellation: {
    step: ReportStep;
    cancelledBy: string;
    cancelledAt: number;
  } | null;
  inventory: {
    features: ReportFeature[];
    outcome: CoverageOutcome;
    outcomeReason: string | null;
    writtenAt: number;
  } | null;
  selection: {
    personaIds: string[];
    goalIds: string[];
    environmentIds: string[];
    sessionsPerGoal: number;
    judgeModel: string | null;
    testAccount: boolean;
  } | null;
  launch: {
    launchedBy: string;
    /** The swarm run's id, set before it starts: its page on the Swarms tab. */
    swarmRunGroupId: string;
    /** Null until the conformance run starts. */
    conformanceRunId: string | null;
    /** The server as it was when the runs started; null when it wasn't captured. */
    launchRevisionId: string | null;
    launchedAt: number | null;
    error: { code: string | null; message: string; at: number } | null;
  } | null;
  /**
   * While `running`, what drafting still waits for, as last checked; in
   * `drafting`, what was still missing at the cut-off. Absent until the
   * drafting slice of the backend reports it.
   */
  waitingFor?: EvaluationReportWaitingFor[] | null;
  /** When the swarm run ended. */
  runsSettledAt?: number | null;
  sources?: ReportSource[];
  proposals?: ReportProposals | null;
};

/** A persona saved in the project, as `personas:listPersonas` returns it. */
export type ProjectPersona = {
  _id: string;
  name: string;
  role: string;
  notes?: string;
  avatarShape?: number;
  avatarPalette?: number;
};

/** A goal saved in the project, as `journeys:listJourneysByProject` returns it. */
export type ProjectGoal = {
  _id: string;
  personaRefId: string;
  name?: string;
  goal: string;
};

// ── Reads ───────────────────────────────────────────────────────────────

const listReports = makeFunctionReference<
  "query",
  { projectId: string },
  ReportSummary[]
>("reports:list");
const getReport = makeFunctionReference<
  "query",
  { reportId: string },
  ReportView | null
>("reports:get");
const listProjectPersonas = makeFunctionReference<
  "query",
  { projectId: string },
  ProjectPersona[]
>("personas:listPersonas");
const listProjectGoals = makeFunctionReference<
  "query",
  { projectId: string },
  ProjectGoal[]
>("journeys:listJourneysByProject");
/** The same server list Climb names its servers from. */
const getProjectServers = makeFunctionReference<
  "query",
  { projectId: string },
  RemoteServer[]
>("servers:getProjectServers");

const projectArgs = (projectId: string, enabled = true) =>
  enabled && shouldQueryProjectId(projectId) ? { projectId } : "skip";

/** `undefined` while loading. A failed read throws to the route's error boundary. */
export function useReportList(projectId: string): ReportSummary[] | undefined {
  return useQuery(listReports, projectArgs(projectId));
}

/** `undefined` while loading, `null` when the report doesn't exist. */
export function useReport(reportId: string): ReportView | null | undefined {
  return useQuery(getReport, { reportId });
}

export function useProjectServers(
  projectId: string,
): RemoteServer[] | undefined {
  return useQuery(getProjectServers, projectArgs(projectId));
}

/** The project's saved personas and goals, read only while checkpoint 2 is open. */
export function useProjectPersonasAndGoals(
  projectId: string,
  enabled: boolean,
) {
  const personas = useQuery(
    listProjectPersonas,
    projectArgs(projectId, enabled),
  );
  const goals = useQuery(listProjectGoals, projectArgs(projectId, enabled));
  return { personas, goals };
}

export type ReportPeople = {
  /** The signed-in account. */
  you: string | undefined;
  nameOf: (userId: string | null | undefined) => string | undefined;
};

/** Reports name accounts by id; the page shows the project members' names. */
export function useReportPeople(projectId: string): ReportPeople {
  const { isAuthenticated } = useConvexAuth();
  const you = useTaskOwnerId();
  const { members } = useProjectMembers({
    isAuthenticated,
    projectId: shouldQueryProjectId(projectId) ? projectId : null,
  });
  return useMemo(() => {
    const names = new Map(
      members.flatMap((member) =>
        member.userId && member.user?.name
          ? [[member.userId, member.user.name] as const]
          : [],
      ),
    );
    return {
      you,
      nameOf: (userId) => (userId ? names.get(userId) : undefined),
    };
  }, [you, members]);
}

export type ReportClient = {
  environmentId: string;
  name: string;
  hostStyle?: string | null;
};

/** Names the clients behind environment ids, read only when a report has some. */
export function useReportClients(
  projectId: string,
  enabled: boolean,
): (environmentIds: readonly string[]) => ReportClient[] {
  const { isAuthenticated } = useConvexAuth();
  const scoped = enabled && shouldQueryProjectId(projectId) ? projectId : null;
  const environments = useProjectEnvironments(scoped, { includeAdhoc: true });
  const { hosts } = useHostList({ isAuthenticated, projectId: scoped });
  return useMemo(() => {
    const hostById = new Map(hosts.map((host) => [host.hostId, host]));
    const hostOf = new Map(
      (environments ?? []).map((environment) => [
        environment.environmentId,
        environment.hostId,
      ]),
    );
    return (environmentIds) =>
      environmentIds.flatMap((environmentId) => {
        const host = hostById.get(hostOf.get(environmentId) ?? "");
        return host
          ? [
              {
                environmentId,
                name: host.displayName ?? host.name,
                hostStyle: host.hostStyle,
              },
            ]
          : [];
      });
  }, [hosts, environments]);
}

const getSwarmRun = makeFunctionReference<
  "query",
  { projectId: string; swarmRunId: string },
  SwarmRunView | null
>(SWARM_QUERIES.getSwarmRun);

/**
 * The report's swarm run, live, as its page on the Swarms tab reads it.
 * `undefined` while loading; `null` when it hasn't started or doesn't exist.
 */
export function useReportSwarmRun(
  projectId: string,
  swarmRunId: string | null,
): SwarmRunView | null | undefined {
  const run = useQuery(
    getSwarmRun,
    swarmRunId && shouldQueryProjectId(projectId)
      ? { projectId, swarmRunId }
      : "skip",
  );
  return swarmRunId ? run : null;
}

/**
 * The report's conformance run, live, as its page reads it. `undefined` while
 * loading; `null` before it starts or when it doesn't exist.
 */
export function useReportConformanceRun(
  runId: string | null,
): ConformanceRunListItem | null | undefined {
  const run = useArtifactQuery<ConformanceRunListItem | null>(
    "conformanceRuns:getRun",
    runId ? { runId } : "skip",
  );
  return runId ? run : null;
}

// ── Writes, through the Inspector server ────────────────────────────────

export const REPORTS_ROUTE = "/api/v1/projects/:projectId/reports";
export const REPORT_CONTINUE_ROUTE =
  "/api/v1/projects/:projectId/reports/:reportId/continue";

export type CreateReportBody = {
  serverId: string;
  productName: string;
  website: string;
  /** One per dialog opening, so a repeated submit returns the same report. */
  idempotencyKey: string;
};

/** One feature as checkpoint 1 approves it. `id` keeps a feature the search proposed. */
export type InventoryInputFeature = {
  id?: string;
  name: string;
  surface: ReportSurface;
  description?: string;
  sources: { url: string; title?: string; sourceId?: string }[];
};

export type GoalsBody = {
  personaIds: string[];
  goalIds: string[];
  drafts?: ReportDraft[];
  /** The clients picked; the route makes each an environment that holds the report's server. */
  hostIds: string[];
  sessionsPerGoal: number;
  /** Left out, each goal keeps its own judge. */
  judgeModel?: string;
  testAccount: boolean;
};

/** Names the step it answers, so a stale page's call is refused. */
export type ContinueReportBody =
  | { step: "inventory_review" | "goals_review"; action: "save"; expectedPlanningRevision: number; planning: PlatformReportPlanningDraft }
  | { step: "inventory_review"; action: "approve"; expectedPlanningRevision: number }
  | { step: "goals_review"; action: "approve"; expectedPlanningRevision: number; testAccount: boolean }
  | {
      step: "inventory_review";
      action: "approve";
      inventory: { features: InventoryInputFeature[] };
    }
  | { step: "goals_review"; action: "approve"; goals: GoalsBody }
  | { step: "launching"; action: "retry" }
  | {
      step: "report_review";
      action: "approve" | "redraft";
      version?: number;
      review?: ReviewBody;
    }
  | { step: "published"; action: "redraft"; version: number }
  | { step: ReportStep; action: "cancel" };

/**
 * Checkpoint 3's answers, as `continue_report`'s `review` takes them. IDs are
 * the draft document's `runs[].id` and `findings[].id`.
 */
export type ReviewBody = {
  verdicts?: { runId: string; agrees: boolean; note?: string }[];
  exclusions?: {
    runId: string;
    category: EvaluationReportExclusionCategory;
    reason: string;
  }[];
  severities?: { findingId: string; severity: EvaluationReportSeverity }[];
};

/** A refused or failed write, with the server's own sentence when it sent one. */
export class ReportRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ReportRequestError";
    this.status = status;
    this.code = code;
  }
}

function routePath(route: string, params: Record<string, string>): string {
  return route.replace(/:(\w+)/g, (_, name: string) =>
    encodeURIComponent(params[name] ?? ""),
  );
}

type RoutePayload = Partial<ReportView> & { code?: string; message?: string; url?: unknown };

/** The answer's JSON, or `null` when the body isn't JSON, such as a proxy's error page. */
async function readPayload(response: Response): Promise<RoutePayload | null> {
  const text = await response.text();
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object"
      ? (parsed as RoutePayload)
      : null;
  } catch {
    return null;
  }
}

async function postReportRequest(path: string, body: unknown) {
  let response: Response;
  try {
    response = await authFetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new ReportRequestError(
      "MCPJam didn't answer. Check your connection and try again.",
      0,
      undefined,
      error,
    );
  }
  const payload = await readPayload(response);
  if (!response.ok) {
    throw new ReportRequestError(
      payload?.message?.trim() ||
        "MCPJam could not save the report. Try again.",
      response.status,
      payload?.code,
    );
  }
  return { payload, status: response.status };
}

async function postReportRoute(path: string, body: unknown): Promise<ReportView> {
  const { payload, status } = await postReportRequest(path, body);
  if (!payload || typeof payload.reportId !== "string") {
    throw new ReportRequestError(
      "Couldn't read MCPJam's answer. Reload the page to see where the report is.",
      status,
    );
  }
  return payload as ReportView;
}

/** Starts a report and its coverage search. */
export function createReport(
  projectId: string,
  body: CreateReportBody,
): Promise<ReportView> {
  return postReportRoute(routePath(REPORTS_ROUTE, { projectId }), body);
}

/** Approves the open checkpoint with its edits, retries a failed launch, or cancels. */
export function continueReport(
  projectId: string,
  reportId: string,
  body: ContinueReportBody,
): Promise<ReportView> {
  return postReportRoute(
    routePath(REPORT_CONTINUE_ROUTE, { projectId, reportId }),
    body,
  );
}

/** Export the selected frozen version and register the signed download link. */
export async function exportReportPdf(
  projectId: string,
  version: { reportId: string; version: number },
): Promise<string> {
  const path = routePath("/api/v1/projects/:projectId/reports/:reportId/export", {
    projectId, reportId: version.reportId,
  });
  const { payload } = await postReportRequest(path, { version: version.version });
  if (typeof payload?.url !== "string") {
    throw new ReportRequestError("The PDF download link is missing. Export this version again.", 502);
  }
  registerArtifactUrls(payload.url);
  return payload.url;
}
