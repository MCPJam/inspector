/**
 * Public v1 evaluation reports (beta): start one, read one, list a project's,
 * and answer the step one waits at.
 *
 *   POST /projects/:projectId/reports
 *     `reports:create`. 201 with the report at `coverage`. The
 *     `Idempotency-Key` header wins over a key in the body.
 *   GET  /projects/:projectId/reports
 *     `reports:listPage`, newest first, with an optional continuation.
 *   GET  /projects/:projectId/reports/:reportId
 *     The report and its frozen document: `?version=N` or the latest version.
 *   POST /projects/:projectId/reports/:reportId/continue
 *     `reports:continueReport`. Approving checkpoint 2 and a retry also launch
 *     the runs and record them (`report-launch.ts`), and answer 200 with the
 *     report in `running`, or in `launching` with `launch.error`.
 *
 * Every call runs as the caller, whose bearer the backend checks for project
 * membership, a signed-in account and the `evaluation-reports` beta. The
 * backend reads a report by its ID alone, so these routes answer 404 for a
 * report in another project. Guest-DENIED by default: no
 * GUEST_ALLOWED_V1_RULES entry matches these.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import {
  EVALUATION_REPORT_ACTIONS,
  EVALUATION_REPORT_EXCLUSION_CATEGORIES,
  EVALUATION_REPORT_SEVERITIES,
  EVALUATION_REPORT_STEPS,
  EVALUATION_REPORT_SURFACES,
} from "@mcpjam/sdk/contract";
import {
  reportPlanningInputSchema,
  type PlatformReport,
  type PlatformReportSummary,
} from "@mcpjam/sdk/platform";
import {
  authorizeServer,
  projectServerSchema,
  runEphemeralConnection,
} from "../web/auth.js";
import { mockDialForRequest } from "../web/mock-dial.js";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import { startHostedConformanceRun } from "../shared/conformance-runs.js";
import { WEB_CONNECT_TIMEOUT_MS } from "../../config.js";
import { assertAdmitting } from "../../services/lifecycle/admission.js";
import { serverDrain } from "../../services/lifecycle/drain.js";
import { recordConnectInspectionRevision } from "../../services/server-canvas/connect-hook.js";
import { reportConformanceTokenForRequest } from "../../services/report-run-lease.js";
import { launchSwarmRun } from "../../services/swarm-launch/launch-swarm-run.js";
import { readAnyIdempotencyKey } from "../../utils/idempotency.js";
import { readLaunchContext } from "../../utils/launch-context.js";
import { logger } from "../../utils/logger.js";
import { principalKey } from "../../utils/request-principal.js";
import { resolveServerCanvasRollout } from "../../utils/server-canvas-rollout.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { readJsonObjectBody } from "./adapter.js";
import { createConvexClient } from "./convex-client.js";
import {
  translateAddressedConvexWriteError,
  translateConvexWriteError,
} from "./convex-errors.js";
import {
  looksLikeConvexId,
  requireConvexIdParam,
  requireProjectIdArg,
} from "./convex-id-param.js";
import { redactedReadRefusalError } from "./convex-read-errors.js";
import { v1PageJson, v1Resource } from "./envelope.js";
import { environmentsForHosts } from "./report-clients.js";
import {
  continueReport,
  launchesRuns,
  type ContinueReportArgs,
  type LaunchOutcome,
  type ReportLaunchPorts,
  type ReportView,
} from "./report-launch.js";
import {
  REPORT_NOT_FOUND,
  readReportForProject,
  withReportDocument,
} from "./report-versions.js";
import { launchDeps } from "./swarm-run-launch.js";

const SCOPE = "v1.reports";
const REPORT_ID = { scope: SCOPE, notFoundMessage: REPORT_NOT_FOUND };
const LIST_MAX_LIMIT = 100;
const CLIENTS_COUNT = "Choose 1 to 10 clients to run in.";

const createReport = makeFunctionReference<
  "mutation",
  {
    projectId: string;
    serverId: string;
    productName: string;
    website: string;
    idempotencyKey?: string;
  },
  ReportView
>("reports:create");
const listReports = makeFunctionReference<
  "query",
  { projectId: string; serverId?: string; limit?: number },
  PlatformReportSummary[]
>("reports:list");
const listReportPage = makeFunctionReference<
  "query",
  {
    projectId: string;
    serverId?: string;
    limit?: number;
    cursor?: string;
    query?: string;
  },
  { items: PlatformReportSummary[]; nextCursor: string | null }
>("reports:listPage");
const continueReportMutation = makeFunctionReference<
  "mutation",
  ContinueReportArgs,
  ReportView
>("reports:continueReport");
const reviewVersion = makeFunctionReference<
  "action",
  {
    reportId: string;
    step: "report_review" | "published";
    action: "approve" | "redraft";
    version: number;
    review?: NonNullable<ContinueReportArgs["review"]>;
  },
  ReportView
>("reports/drafting:reviewVersion");
const recordLaunch = makeFunctionReference<
  "mutation",
  { reportId: string; expectedAttempt: number; outcome: LaunchOutcome },
  ReportView
>("reports:recordLaunch");
const listServers = makeFunctionReference<
  "query",
  { projectId: string },
  Array<{ _id: string }>
>("servers:getProjectServers");

// Bodies are strict and mirror the backend's argument validators, which
// refuse an unknown key or a malformed ID before any message the caller could
// read; the backend checks lengths and counts itself, with its own sentences.
const id = z.string().trim().refine(looksLikeConvexId, "must be an ID");

const createSchema = z.strictObject({
  serverId: id,
  productName: z.string(),
  website: z.string(),
  idempotencyKey: z.string().optional(),
});

const inventorySchema = z.strictObject({
  features: z.array(
    z.strictObject({
      id: z.string().optional(),
      name: z.string(),
      surface: z.enum(EVALUATION_REPORT_SURFACES),
      description: z.string().optional(),
      sources: z.array(
        z.strictObject({
          url: z.string(),
          title: z.string().optional(),
          sourceId: id.optional(),
        }),
      ),
    }),
  ),
});

const draftSchema = z.strictObject({
  draftId: z.string(),
  featureIds: z.array(z.string()),
  persona: z.union([
    z.strictObject({ personaId: id }),
    z.strictObject({
      name: z.string(),
      role: z.string(),
      notes: z.string().optional(),
    }),
  ]),
  goal: z.strictObject({ name: z.string().optional(), goal: z.string() }),
  /** Sent back as `proposals.drafts` returned it. */
  noMcpTool: z.boolean().optional(),
});

const goalsSchema = z
  .strictObject({
    personaIds: z.array(id).default([]),
    goalIds: z.array(id),
    drafts: z.array(draftSchema).optional(),
    /** The clients, as environments that include the report's server. */
    environmentIds: z.array(id).optional(),
    /** Or as hosts, which the route sets up with only that server (the Reports tab). */
    hostIds: z
      .array(id)
      .min(1, CLIENTS_COUNT)
      .max(10, CLIENTS_COUNT)
      .optional(),
    sessionsPerGoal: z.number(),
    judgeModel: z.string().optional(),
    testAccount: z.boolean(),
  })
  .refine(
    (goals) =>
      (goals.environmentIds === undefined) !== (goals.hostIds === undefined),
    "Send the clients in environmentIds or in hostIds, exactly one of the two.",
  );

const reviewSchema = z.strictObject({
  verdicts: z
    .array(
      z.strictObject({
        runId: z.string(),
        agrees: z.boolean(),
        note: z.string().optional(),
      }),
    )
    .optional(),
  exclusions: z
    .array(
      z.strictObject({
        runId: z.string(),
        category: z.enum(EVALUATION_REPORT_EXCLUSION_CATEGORIES),
        reason: z.string(),
      }),
    )
    .optional(),
  severities: z
    .array(
      z.strictObject({
        findingId: z.string(),
        severity: z.enum(EVALUATION_REPORT_SEVERITIES),
      }),
    )
    .optional(),
});

const continueSchema = z.strictObject({
  step: z.enum(EVALUATION_REPORT_STEPS),
  action: z.enum(EVALUATION_REPORT_ACTIONS),
  expectedPlanningRevision: z.number().int().nonnegative().optional(),
  planning: reportPlanningInputSchema.optional(),
  testAccount: z.boolean().optional(),
  version: z.number().int().positive().optional(),
  inventory: inventorySchema.optional(),
  goals: goalsSchema.optional(),
  review: reviewSchema.optional(),
});

/**
 * The report the SDK reads. The backend's view has no versions until drafting
 * writes them, so they default to none; a view that carries them wins.
 */
async function toPlatformReport(
  convex: ConvexHttpClient,
  view: ReportView,
  signal: AbortSignal,
): Promise<PlatformReport> {
  if (view.latestVersion)
    return withReportDocument(convex, view, undefined, signal);
  return { ...view, versions: [], documentVersion: null, document: null };
}

function translateReportWrite(error: unknown): WebRouteError {
  return translateConvexWriteError(error, { resource: "Report" });
}

const reports = new Hono();

// POST /v1/projects/:projectId/reports
reports.post("/projects/:projectId/reports", async (c) => {
  const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
  const body = parseWithSchema(createSchema, await readJsonObjectBody(c));
  const idempotencyKey = readAnyIdempotencyKey(c) ?? body.idempotencyKey;
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  let view: ReportView;
  try {
    view = await convex.mutation(createReport, {
      projectId,
      serverId: body.serverId,
      productName: body.productName,
      website: body.website,
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    });
  } catch (error) {
    // A project the caller can't see fails as a plain error, which
    // production masks: answer it with the 404 a missing server gets.
    throw await translateAddressedConvexWriteError(
      error,
      {
        resource: "Report",
        notFoundMessage: "Server not found in this project",
      },
      async () =>
        (await convex.query(listServers, { projectId })).some(
          (server) => server._id === body.serverId,
        ),
    );
  }
  return v1Resource(
    c,
    await toPlatformReport(convex, view, c.req.raw.signal),
    201,
  );
});

// GET /v1/projects/:projectId/reports
reports.get("/projects/:projectId/reports", async (c) => {
  const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
  const serverId = c.req.query("serverId");
  if (serverId !== undefined && !looksLikeConvexId(serverId)) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "serverId must be a server ID.",
    );
  }
  const rawLimit = c.req.query("limit");
  const limit = rawLimit === undefined ? undefined : Number(rawLimit);
  if (
    limit !== undefined &&
    (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX_LIMIT)
  ) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `limit must be an integer between 1 and ${LIST_MAX_LIMIT}.`,
    );
  }
  const query = c.req.query("query")?.trim();
  const cursor = c.req.query("cursor");
  if (
    (query?.length ?? 0) > 120 ||
    (cursor !== undefined && (!cursor.length || cursor.length > 8192))
  ) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Start the report search again using up to 120 characters.",
    );
  }
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  const scope = {
    projectId,
    ...(serverId !== undefined ? { serverId } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
  try {
    let page;
    try {
      page = await convex.query(listReportPage, {
        ...scope,
        ...(query ? { query } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
      });
    } catch (error) {
      // Only an undeployed function permits a legacy read. An access refusal
      // or an interrupted paged query must reach the caller unchanged.
      if (
        !/Could not find public function[^\n]*reports:listPage/i.test(
          String(error),
        )
      )
        throw error;
      if (cursor !== undefined) {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          "This report page is unavailable. Start the search again.",
        );
      }
      const rows = await convex.query(listReports, scope);
      const text = query?.toLowerCase();
      page = {
        items: rows.filter(
          (row) =>
            !text ||
            row.productName.toLowerCase().includes(text) ||
            row.reportId === query,
        ),
        nextCursor: null,
      };
    }
    return v1PageJson(c, page.items, page.nextCursor ?? undefined);
  } catch (error) {
    if (error instanceof WebRouteError) throw error;
    throw (
      redactedReadRefusalError(error, "Project not found") ??
      translateReportWrite(error)
    );
  }
});

// GET /v1/projects/:projectId/reports/:reportId
reports.get("/projects/:projectId/reports/:reportId", async (c) => {
  const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
  const reportId = requireConvexIdParam(c, "reportId", REPORT_ID);
  const version = c.req.query("version");
  if (
    version !== undefined &&
    (!/^[1-9][0-9]*$/.test(version) || !Number.isSafeInteger(Number(version)))
  ) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "version must be a whole number from 1.",
    );
  }
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  const view = await readReportForProject(convex, projectId, reportId);
  return v1Resource(
    c,
    await withReportDocument(
      convex,
      view,
      version === undefined ? undefined : Number(version),
      c.req.raw.signal,
    ),
  );
});

// POST /v1/projects/:projectId/reports/:reportId/continue
reports.post("/projects/:projectId/reports/:reportId/continue", async (c) => {
  const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
  const reportId = requireConvexIdParam(c, "reportId", REPORT_ID);
  const { goals, review, version, ...answer } = parseWithSchema(
    continueSchema,
    await readJsonObjectBody(c),
  );
  const convexToken = await getConvexBearerForRequest(c);
  const convex = createConvexClient(convexToken);
  // Read first: a report in another project is a 404, and nothing changes.
  const report = await readReportForProject(convex, projectId, reportId);
  const { step, action, expectedPlanningRevision, planning, testAccount } = answer;
  const planningStep = step === "goals_review" || step === "inventory_review";
  const planningApproval = planningStep && action === "approve" && expectedPlanningRevision !== undefined;
  if (action === "save") {
    const matches = planningStep && planning && (step === "inventory_review"
      ? "inventory" in planning : "goals" in planning);
    if (!matches || expectedPlanningRevision === undefined || goals || answer.inventory || testAccount !== undefined)
      throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, "Send the planning edits and revision for the checkpoint you read.");
  } else if (planning || (expectedPlanningRevision !== undefined && !planningApproval) ||
      (testAccount !== undefined) !== (planningApproval && step === "goals_review")) {
    throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, "Send a revision to approve the saved plan and answer the test-account question for saved goals.");
  }
  if (action === "approve" && planningStep && report.planning && expectedPlanningRevision === undefined) {
    throw new WebRouteError(409, ErrorCode.CONFLICT, "This report has saved planning edits. Reopen them and approve the revision you reviewed.");
  }
  if (expectedPlanningRevision !== undefined && (report.step !== step || report.planningRevision !== expectedPlanningRevision)) {
    throw new WebRouteError(409, ErrorCode.CONFLICT, "The report's planning revision changed. Reopen the checkpoint and review the new plan.");
  }
  if (planningApproval && (goals || answer.inventory)) {
    throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, "Approve the saved revision with its revision number. Save any new edits first.");
  }
  if (
    (step === "report_review" &&
      (action === "approve" || action === "redraft")) ||
    (step === "published" && action === "redraft")
  ) {
    if (goals || answer.inventory) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "Answer the report review with verdicts, exclusions and severities. Leave out goals and inventory.",
      );
    }
    // Without it the newest draft would be published, even one nobody opened.
    if (version === undefined) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "Send the version you reviewed to publish or re-draft the report.",
      );
    }
    let updated: ReportView;
    try {
      updated = await convex.action(reviewVersion, {
        reportId,
        step,
        action,
        version,
        ...(review === undefined ? {} : { review }),
      });
    } catch (error) {
      throw translateReportWrite(error);
    }
    return v1Resource(
      c,
      await withReportDocument(convex, updated, undefined, c.req.raw.signal),
    );
  }
  if (version !== undefined || review !== undefined) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Send the version and review only when publishing or re-drafting a report.",
    );
  }
  const launching = launchesRuns(answer);
  // A launch this process started while draining could be cut off half done.
  if (launching) assertAdmitting();
  let args: ContinueReportArgs = { reportId, ...answer };
  if (action === "save" || planningApproval) args.projectId = projectId;
  if (goals) {
    const { hostIds, environmentIds, ...settings } = goals;
    // Hosts become clients only for an approval the report can take now;
    // the backend refuses any other answer with goals before reading them.
    const approving =
      answer.step === "goals_review" &&
      answer.action === "approve" &&
      report.step === "goals_review";
    args = {
      ...args,
      goals: {
        ...settings,
        environmentIds:
          environmentIds ??
          (approving
            ? await clientsForHosts(convex, report, hostIds ?? [])
            : []),
      },
    };
  }
  const work = continueReport(
    args,
    launchPorts({ c, convex, convexToken, projectId }),
  );
  const view = await (launching
    ? serverDrain.track("run_group_launch", work)
    : work);
  return v1Resource(c, await toPlatformReport(convex, view, c.req.raw.signal));
});

async function clientsForHosts(
  convex: ConvexHttpClient,
  report: ReportView,
  hostIds: string[],
): Promise<string[]> {
  try {
    return await environmentsForHosts(convex, {
      projectId: report.projectId,
      serverId: report.serverId,
      hostIds,
    });
  } catch (error) {
    throw translateConvexWriteError(error, {
      resource: "Client",
      fallbackMessage: "The report's clients couldn't be set up. Try again.",
    });
  }
}

/** The request a launch runs as: the caller, their project and Convex token. */
type Caller = {
  c: Context;
  convex: ConvexHttpClient;
  convexToken: string;
  projectId: string;
};

/** What the launch calls, as the caller, while the request is live. */
function launchPorts(caller: Caller): ReportLaunchPorts {
  const { c, convex, convexToken, projectId } = caller;
  const writeReport = async (write: () => Promise<ReportView>) => {
    try {
      return await write();
    } catch (error) {
      throw translateReportWrite(error);
    }
  };
  return {
    continueReport: (args) =>
      writeReport(() => convex.mutation(continueReportMutation, args)),
    readReport: (reportId) => readReportForProject(convex, projectId, reportId),
    recordLaunch: (args) =>
      writeReport(() => convex.mutation(recordLaunch, args)),
    captureRevision: (serverId) => captureRevision(caller, serverId),
    launchSwarm: async (request) =>
      launchSwarmRun({ projectId, request }, await launchDeps(c, projectId)),
    startConformance: async (serverId, externalRunId) => {
      const authorized = await authorizeServer(
        c,
        convexToken,
        projectId,
        serverId,
      );
      const bindRunBearer = reportConformanceTokenForRequest(c, projectId);
      const receipt = await startHostedConformanceRun({
        defaultRunTimeoutSeconds: 300,
        ...(bindRunBearer ? { bindRunBearer } : {}),
        convexToken,
        projectId,
        serverId,
        authorized,
        externalRunId,
        launcher: readLaunchContext(c)?.launcher,
        mockDial: mockDialForRequest(c, convexToken, projectId, serverId),
        // The conformance start budget every other start spends.
        startLimitKey: c.get("workosUserId")
          ? `user:${c.get("workosUserId")}`
          : principalKey(c),
        translateError: (error) =>
          translateConvexWriteError(error, { resource: "Conformance run" }),
      });
      return receipt.runId;
    },
  };
}

/**
 * The server's revision at launch, through a fresh connection like Connect's.
 * Null when it can't be recorded: the report then says the launch revision
 * wasn't captured, and the launch goes ahead.
 */
async function captureRevision(
  { c, convexToken, projectId }: Caller,
  serverId: string,
): Promise<string | null> {
  try {
    return await runEphemeralConnection(
      c,
      { projectId, serverId },
      projectServerSchema,
      async (manager) => {
        const { revisionId } = await recordConnectInspectionRevision({
          hosted: true,
          projectId,
          serverId,
          managerKey: serverId,
          manager,
          convexBearer: convexToken,
          canvasRollout: resolveServerCanvasRollout(convexToken),
          logPrefix: "report-launch-inspection",
        });
        return revisionId;
      },
      { timeoutMs: WEB_CONNECT_TIMEOUT_MS },
    );
  } catch (error) {
    logger.warn("[reports] launch revision not captured", {
      projectId,
      serverId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export default reports;
