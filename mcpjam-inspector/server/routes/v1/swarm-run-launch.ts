/**
 * Public v1 writes of a swarm run: launch one, plan one with nothing written,
 * stop one and resume one. The reads are in `swarm-run-reads.ts`.
 *
 *   POST /projects/:projectId/swarm-runs
 *     `launchSwarmRun`: the goals of a swarm run, of a swarm or of a list.
 *     202 once the first goal started; the rest start in the background. The
 *     `Idempotency-Key` header wins over a key in the body.
 *   POST /projects/:projectId/swarm-runs/plan
 *     `planSwarmRun`: the same request without a key, planned and priced with
 *     nothing written.
 *   POST /projects/:projectId/swarm-runs/:swarmRunId/stop
 *     `runGroupLaunches:stop`, then `journeyRuns:cancelJourneyRun` for each
 *     goal run still running, as the swarm run page's Stop does.
 *   POST /projects/:projectId/swarm-runs/:swarmRunId/resume
 *     `resumeSwarmRun`: the caller's own stopped or interrupted launch.
 *
 * A refusal answers in the v1 envelope, with the launch record in
 * `details.launch` once one was written. Launch and resume are refused while
 * this process drains, since a launch goes on after its reply. Guest-DENIED
 * by default: no GUEST_ALLOWED_V1_RULES entry matches these.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { ConvexHttpClient } from "convex/browser";
import type {
  PlatformSwarmRunStopped,
  PlatformSwarmRunStoppedRun,
} from "@mcpjam/sdk/platform";
import { createConvexClient } from "./convex-client.js";
import { mapInternalCode } from "./contract.js";
import { convexErrorData, translateConvexWriteError } from "./convex-errors.js";
import { translateConvexReadError } from "./convex-read-errors.js";
import { requireProjectIdArg } from "./convex-id-param.js";
import { v1Resource } from "./envelope.js";
import {
  toSwarmLaunchReplyDto,
  toSwarmRunLaunchDto,
  toSwarmRunPlanDto,
  type SwarmRunViewRow,
} from "./swarm-run-dto.js";
import { callerContextFromHono } from "../web/auth.js";
import {
  ErrorCode,
  WebRouteError,
  parseWithSchema,
  readJsonBody,
} from "../web/errors.js";
import { reportRunLeaseForRequest } from "../../services/report-run-lease.js";
import { HOSTED_MODE } from "../../config.js";
import { refuseWhileDraining } from "../../services/lifecycle/admission.js";
import { resolveXaaIssuer } from "../../services/xaa-mint.js";
import {
  refineLaunchSource,
  swarmLaunchRequestFields,
  swarmLaunchRequestSchema,
} from "../../services/swarm-launch/request.js";
import {
  isSwarmLaunchRefusal,
  launchSwarmRun,
  planSwarmRun,
  resumeSwarmRun,
  type SwarmLaunchDeps,
  type SwarmLaunchRefusal,
  type SwarmLaunchResult,
  type SwarmPlanResult,
} from "../../services/swarm-launch/launch-swarm-run.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import {
  getBackgroundRunBearerForRequest,
  getConvexBearerForRequest,
} from "../../utils/v1-convex-token.js";

const SCOPE = "v1.swarm-runs";
const NOT_FOUND =
  "This swarm run was not found in this project. Check the swarm run ID and try again.";

/**
 * What these routes reach in the backend through the launch module, named
 * here because the agent parity scan reads v1 route files, not the modules
 * they call. The stop route calls its functions itself, below.
 */
export const REACHED_THROUGH_LAUNCH_MODULE = [
  "swarmRuns:planSwarmLaunch",
  "runGroupLaunches:getByKey",
  "journeyRuns:estimateJourneyRunCredits",
] as const;

/** The launch request without a key: a plan writes nothing to replay. */
const planRequestSchema = z
  .strictObject(swarmLaunchRequestFields)
  .omit({ idempotencyKey: true, preapprovedMcpTools: true })
  .superRefine(refineLaunchSource);

/** A goal run the swarm run page's Stop stops. */
const STOPPABLE = new Set(["running", "pending"]);

const swarmRunLaunch = new Hono();

// A launch this process starts while draining could not finish.
swarmRunLaunch.on(
  "POST",
  [
    "/projects/:projectId/swarm-runs",
    "/projects/:projectId/swarm-runs/:swarmRunId/resume",
  ],
  refuseWhileDraining("run_group_launch"),
);

/**
 * What a launch needs from the request, resolved before the reply while the
 * request is live: the launch goes on creating runs after it.
 */
export async function launchDeps(
  c: Context,
  projectId: string,
): Promise<SwarmLaunchDeps> {
  const bindJourneyBearer = reportRunLeaseForRequest(c, projectId);
  return {
    ...(bindJourneyBearer ? { bindJourneyBearer } : {}),
    bearerToken: await getConvexBearerForRequest(c),
    getRunBearer: await getBackgroundRunBearerForRequest(c, projectId),
    xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
    callerContext: callerContextFromHono(c),
  };
}

/**
 * A refusal from the launch module, in the v1 envelope: its code decides the
 * status, as on every v1 route, and the launch record rides in `details`.
 */
function refusalError({
  status,
  body,
  headers,
}: SwarmLaunchRefusal): WebRouteError {
  const { error, launch } = body;
  const refused = new WebRouteError(status, error.code, error.message, {
    ...error.details,
    ...(launch ? { launch: toSwarmRunLaunchDto(launch) } : {}),
  });
  return headers ? refused.withHeaders(headers) : refused;
}

function launchReply(c: Context, result: SwarmLaunchResult) {
  if (isSwarmLaunchRefusal(result)) throw refusalError(result);
  return v1Resource(c, toSwarmLaunchReplyDto(result.body), 202);
}

/**
 * For each route's first backend call: production masks a refusal of the
 * project to "Server Error", and that answers a 404, not a 502.
 */
function translateScopingError(error: unknown, notFoundMessage: string) {
  return translateConvexReadError(error, {
    scope: SCOPE,
    notFoundMessage,
    redactedIsRefusal: true,
  });
}

/** A swarm run id the backend could have stored: 1 to 64 characters. */
function swarmRunIdParam(c: Context): string {
  const swarmRunId = c.req.param("swarmRunId");
  if (!swarmRunId || swarmRunId.length > 64) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "swarmRunId must be 1 to 64 characters.",
    );
  }
  return swarmRunId;
}

/** The request body, with the `Idempotency-Key` header's key over its own. */
function withHeaderKey(c: Context, body: unknown): unknown {
  const key = c.req.header("idempotency-key")?.trim();
  if (!key || !body || typeof body !== "object" || Array.isArray(body)) {
    return body;
  }
  return { ...body, idempotencyKey: key };
}

// POST /v1/projects/:projectId/swarm-runs
swarmRunLaunch.post("/projects/:projectId/swarm-runs", async (c) => {
  const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
  const request = parseWithSchema(
    swarmLaunchRequestSchema,
    withHeaderKey(c, await readJsonBody<unknown>(c)),
  );
  const deps = await launchDeps(c, projectId);
  return launchReply(c, await launchSwarmRun({ projectId, request }, deps));
});

// POST /v1/projects/:projectId/swarm-runs/plan
swarmRunLaunch.post("/projects/:projectId/swarm-runs/plan", async (c) => {
  const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
  const request = parseWithSchema(
    planRequestSchema,
    await readJsonBody<unknown>(c),
  );
  const bearerToken = await getConvexBearerForRequest(c);
  let result: SwarmPlanResult;
  try {
    result = await planSwarmRun({ projectId, request }, { bearerToken });
  } catch (error) {
    throw translateScopingError(error, "Project not found");
  }
  if (isSwarmLaunchRefusal(result)) throw refusalError(result);
  return v1Resource(c, toSwarmRunPlanDto(result.body));
});

/** Stop the launch, if the swarm run was started as one. */
async function stopLaunch(
  client: ConvexHttpClient,
  projectId: string,
  swarmRunId: string,
): Promise<void> {
  try {
    await client.mutation(
      "runGroupLaunches:stop" as never,
      { projectId, runGroupId: swarmRunId } as never,
    );
  } catch (error) {
    // A swarm run started goal by goal has no launch to stop.
    if (convexErrorData(error)?.code === "not_found") return;
    throw translateScopingError(error, NOT_FOUND);
  }
}

async function readSwarmRun(
  client: ConvexHttpClient,
  projectId: string,
  swarmRunId: string,
): Promise<SwarmRunViewRow> {
  let view: SwarmRunViewRow | null;
  try {
    view = (await client.query(
      "swarmRuns:getSwarmRun" as never,
      { projectId, swarmRunId } as never,
    )) as SwarmRunViewRow | null;
  } catch (error) {
    throw translateConvexReadError(error, { scope: SCOPE });
  }
  if (!view) throw new WebRouteError(404, ErrorCode.NOT_FOUND, NOT_FOUND);
  return view;
}

/** One goal run's stop, as an outcome rather than a throw. */
async function stopGoalRun(
  client: ConvexHttpClient,
  { runId, goalId }: { runId: string; goalId: string },
): Promise<PlatformSwarmRunStoppedRun> {
  try {
    const receipt = (await client.mutation(
      "journeyRuns:cancelJourneyRun" as never,
      { journeyRunId: runId } as never,
    )) as { cleanupPending?: boolean };
    return {
      runId,
      goalId,
      outcome: "stopped",
      ...(receipt.cleanupPending ? { cleanupPending: true } : {}),
    };
  } catch (error) {
    // It settled on its own between the read and the stop.
    if (convexErrorData(error)?.code === "CONFLICT") {
      return { runId, goalId, outcome: "finished" };
    }
    const refused = translateConvexWriteError(error, {
      resource: "Goal run",
      fallbackMessage:
        "MCPJam could not stop this goal run. Stop the swarm run again to retry it.",
    });
    if (refused.status >= 500) {
      reportRouteFailure(`[${SCOPE}] a goal run did not stop`, error, {
        source: `${SCOPE}.stop`,
        hop: "mcpjam_internal",
      });
    }
    return {
      runId,
      goalId,
      outcome: "failed",
      error: {
        status: refused.status,
        code: mapInternalCode(refused.code),
        message: refused.message,
      },
    };
  }
}

// POST /v1/projects/:projectId/swarm-runs/:swarmRunId/stop
//
// The launch first, so its loop starts no more goals while the running ones
// stop. A goal whose run is being created at that moment is refused by the
// backend, which will not create a run for a stopped launch.
swarmRunLaunch.post(
  "/projects/:projectId/swarm-runs/:swarmRunId/stop",
  async (c) => {
    const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
    const swarmRunId = swarmRunIdParam(c);
    const client = createConvexClient(await getConvexBearerForRequest(c));
    await stopLaunch(client, projectId, swarmRunId);
    const view = await readSwarmRun(client, projectId, swarmRunId);
    const running = view.runs.filter(
      (run) => !run.cancelRequested && STOPPABLE.has(run.status),
    );
    const stopped: PlatformSwarmRunStopped = {
      swarmRunId: view.swarmRunId,
      launch: view.launch ? toSwarmRunLaunchDto(view.launch) : null,
      runs: await Promise.all(running.map((run) => stopGoalRun(client, run))),
    };
    return v1Resource(c, stopped);
  },
);

// POST /v1/projects/:projectId/swarm-runs/:swarmRunId/resume
swarmRunLaunch.post(
  "/projects/:projectId/swarm-runs/:swarmRunId/resume",
  async (c) => {
    const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
    const swarmRunId = swarmRunIdParam(c);
    const deps = await launchDeps(c, projectId);
    return launchReply(
      c,
      await resumeSwarmRun({ projectId, swarmRunId }, deps),
    );
  },
);

export default swarmRunLaunch;
