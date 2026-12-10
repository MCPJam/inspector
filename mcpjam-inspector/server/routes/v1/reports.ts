/**
 * Public v1 evaluation reports (beta): start one, read one, list a project's,
 * and answer the step one waits at.
 *
 *   POST /projects/:projectId/reports
 *     `reports:create`. 201 with the report at `coverage`. The
 *     `Idempotency-Key` header wins over a key in the body.
 *   GET  /projects/:projectId/reports
 *     `reports:list`, newest first: `{ items }`.
 *   GET  /projects/:projectId/reports/:reportId
 *     `reports:get`. Until versions are served, `versions` is empty and
 *     `document` null, and any `?version` is a 404.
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
import type {
  PlatformReport,
  PlatformReportSummary,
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
import { launchDeps } from "./swarm-run-launch.js";

const SCOPE = "v1.reports";
const NOT_FOUND =
  "This report was not found in this project. Check the report ID and try again.";
const REPORT_ID = { scope: SCOPE, notFoundMessage: NOT_FOUND };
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
const getReport = makeFunctionReference<
  "query",
  { reportId: string },
  ReportView | null
>("reports:get");
const listReports = makeFunctionReference<
  "query",
  { projectId: string; serverId?: string; limit?: number },
  PlatformReportSummary[]
>("reports:list");
const continueReportMutation = makeFunctionReference<
  "mutation",
  ContinueReportArgs,
  ReportView
>("reports:continueReport");
const recordLaunch = makeFunctionReference<
  "mutation",
  { reportId: string; outcome: LaunchOutcome },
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
  inventory: inventorySchema.optional(),
  goals: goalsSchema.optional(),
  review: reviewSchema.optional(),
});

/**
 * The report the SDK reads. The backend's view has no versions until drafting
 * writes them, so they default to none; a view that carries them wins.
 */
function toPlatformReport(view: ReportView): PlatformReport {
  return { versions: [], documentVersion: null, document: null, ...view };
}

function translateReportWrite(error: unknown): WebRouteError {
  return translateConvexWriteError(error, { resource: "Report" });
}

/** The report, or the 404 a report in another project gets too. */
async function readReport(
  convex: ConvexHttpClient,
  projectId: string,
  reportId: string,
): Promise<ReportView> {
  let view: ReportView | null;
  try {
    view = await convex.query(getReport, { reportId });
  } catch (error) {
    throw (
      redactedReadRefusalError(error, NOT_FOUND) ?? translateReportWrite(error)
    );
  }
  if (!view || view.projectId !== projectId) {
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, NOT_FOUND);
  }
  return view;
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
  return v1Resource(c, toPlatformReport(view), 201);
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
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  let rows: PlatformReportSummary[];
  try {
    rows = await convex.query(listReports, {
      projectId,
      ...(serverId !== undefined ? { serverId } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
  } catch (error) {
    throw (
      redactedReadRefusalError(error, "Project not found") ??
      translateReportWrite(error)
    );
  }
  return v1PageJson(c, rows);
});

// GET /v1/projects/:projectId/reports/:reportId
reports.get("/projects/:projectId/reports/:reportId", async (c) => {
  const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
  const reportId = requireConvexIdParam(c, "reportId", REPORT_ID);
  const version = c.req.query("version");
  if (version !== undefined && !/^[1-9][0-9]*$/.test(version)) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "version must be a whole number from 1.",
    );
  }
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  const view = await readReport(convex, projectId, reportId);
  // No version is served yet, so every version asked for is missing.
  if (version !== undefined) {
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      `This report has no version ${version}. Read it without a version to see the versions it has.`,
    );
  }
  return v1Resource(c, toPlatformReport(view));
});

// POST /v1/projects/:projectId/reports/:reportId/continue
reports.post("/projects/:projectId/reports/:reportId/continue", async (c) => {
  const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
  const reportId = requireConvexIdParam(c, "reportId", REPORT_ID);
  const { goals, review, ...answer } = parseWithSchema(
    continueSchema,
    await readJsonObjectBody(c),
  );
  const convexToken = await getConvexBearerForRequest(c);
  const convex = createConvexClient(convexToken);
  // Read first: a report in another project is a 404, and nothing changes.
  const report = await readReport(convex, projectId, reportId);
  const launching = launchesRuns(answer);
  // A launch this process started while draining could be cut off half done.
  if (launching) assertAdmitting();
  let args: ContinueReportArgs = { reportId, ...answer };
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
  // Forwarded only when sent: the backend takes it once checkpoint 3 ships.
  if (review) args = { ...args, review };
  const work = continueReport(
    args,
    launchPorts({ c, convex, convexToken, projectId }),
  );
  const view = await (launching
    ? serverDrain.track("run_group_launch", work)
    : work);
  return v1Resource(c, toPlatformReport(view));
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
      const receipt = await startHostedConformanceRun({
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
