import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  ErrorCode,
  WebRouteError,
  handleRoute,
  parseWithSchema,
  readJsonBody,
  createAuthorizedManager,
  callerContextFromHono,
} from "./auth.js";
import {
  getConvexBearerForRequest,
  getBackgroundRunBearerForRequest,
} from "../../utils/v1-convex-token.js";
import { WEB_STREAM_TIMEOUT_MS, HOSTED_MODE } from "../../config.js";
import { resolveXaaIssuer } from "../../services/xaa-mint.js";
import { callerContextForRun } from "../../services/run-tokens.js";
import { getRunningJourneyStreamHub } from "../../services/sessionSimulation/swarm-runner.js";
import {
  launchJourneyRun,
  showableReason,
} from "../../services/sessionSimulation/launch-journey-run.js";
import { createConvexClient } from "../../services/evals/route-helpers.js";
import {
  previewSwarmFunding,
  SwarmAgentError,
} from "../../services/swarm-agent.js";
import { upstreamRefusalRouteError } from "../../services/upstream-refusal.js";
import { refuseWhileDraining } from "../../services/lifecycle/admission.js";
import {
  refineLaunchSource,
  swarmLaunchRequestFields,
} from "../../services/swarm-launch/request.js";
import {
  isSwarmLaunchRefusal,
  launchSwarmRun,
  resumeSwarmRun,
  type SwarmLaunchDeps,
  type SwarmLaunchResult,
} from "../../services/swarm-launch/launch-swarm-run.js";
import type { SwarmStreamEvent } from "../../../shared/swarm-stream-events.js";
import { isJourneyRunTerminalStatus } from "../../../shared/journey-run-status.js";
import { logger } from "../../utils/logger.js";
import { assertBearerToken, webError, webErrorFromRoute } from "./errors.js";
import { mapWebBoundaryError } from "./boundary-error.js";

const swarmRuns = new Hono();

const sseEncoder = new TextEncoder();

function encodeSseEvent(event: SwarmStreamEvent): Uint8Array {
  return sseEncoder.encode(`data: ${JSON.stringify(event)}\n\n`);
}

/**
 * Multiplexed live stream for one journey run. Late joiners receive the
 * in-memory ring buffer then live events until `run_complete`.
 */
swarmRuns.get("/runs/:runId/stream", async (c) => {
  assertBearerToken(c);
  const runId = c.req.param("runId");
  if (!runId) {
    throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, "runId required");
  }

  // AUTHORIZATION. `assertBearerToken` proves the caller is *someone*; it says
  // nothing about whether this run is theirs. Without the check below, any
  // authenticated user who knew (or guessed) a run id could subscribe to
  // another organization's live journey stream — which carries full session
  // transcripts, tool calls and tool results as they happen.
  //
  // `journeyRuns:getJourneyRun` is the authority: it resolves the run and
  // enforces project membership, so a run in someone else's project comes back
  // null (or throws) exactly like one that does not exist. Both collapse to
  // 404 here, so this route is not an existence oracle either.
  //
  // Deliberately BEFORE `getRunningJourneyStreamHub`: the hub is in-process
  // state, and subscribing first would leak events for the window between
  // subscribe and rejection.
  const bearerToken = await getConvexBearerForRequest(c);
  let authorized = false;
  // Kept from the same read: without a hub, only a status the backend has
  // settled may tell the client the run is over.
  let backendStatus: unknown;
  try {
    const run: unknown = await createConvexClient(bearerToken).query(
      "journeyRuns:getJourneyRun" as never,
      { runId } as never
    );
    authorized = run != null;
    if (typeof run === "object" && run !== null && "status" in run) {
      backendStatus = run.status;
    }
  } catch (error) {
    // Membership failure, malformed id, or Convex unreachable. Fail CLOSED —
    // a stream is not worth serving on an unverified authorization.
    //
    // LOGGED, because this branch also swallows the causes that are ours:
    // `createConvexClient` throws outright with `CONVEX_URL` unset, and an
    // unreachable Convex lands here too. Silent, both of those make every
    // stream in the deployment answer 404, which reads to an operator as "the
    // runs disappeared" rather than "the dependency is down". The response
    // stays 404 either way — only the record changes.
    logger.warn("[swarm-runs] stream authorization lookup failed", {
      runId,
      error: error instanceof Error ? error.message : String(error),
    });
    authorized = false;
  }
  if (!authorized) {
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Run not found");
  }

  const hub = getRunningJourneyStreamHub(runId);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (!hub) {
        // No runner on this process. A settled backend status means the run
        // is over and clients read history from Convex + blobs. Anything else
        // (running elsewhere, not started yet, runner lost, status unknown)
        // is not a completion, so the client keeps its durable view.
        try {
          controller.enqueue(
            encodeSseEvent({
              type: isJourneyRunTerminalStatus(backendStatus)
                ? "run_complete"
                : "run_remote",
              runId,
              hostId: "",
              chatSessionId: "",
              sessionIndex: -1,
            })
          );
          controller.close();
        } catch {
          // ignore
        }
        return;
      }

      let closed = false;
      let unsubscribe: (() => void) | undefined;
      const close = () => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
        try {
          controller.close();
        } catch {
          // ignore
        }
      };

      unsubscribe = hub.subscribe((event) => {
        if (closed) return;
        try {
          controller.enqueue(encodeSseEvent(event));
          if (event.type === "run_complete") {
            close();
          }
        } catch {
          close();
        }
      });

      c.req.raw.signal.addEventListener("abort", close, { once: true });
    },
  });

  return c.body(stream as any, 200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
});

const startRunSchema = z.object({
  projectId: z.string().min(1),
  launchKey: z.string().min(1),
  /**
   * Opaque wave id linking the sibling runs of one co-launched swarm. Optional
   * so an older client simply omits it; bounded here to match the backend's
   * own cap rather than forwarding an unbounded string.
   */
  swarmRunGroupId: z.string().min(1).max(64).optional(),
  /**
   * Per-run environment fan-out. Shape-checked here; the backend does the real
   * validation (live, in-project, duplicate-free, capped) inside the launch
   * transaction, since only it can see the project's environments.
   */
  environmentIds: z.array(z.string().min(1)).optional(),
  /**
   * Per-run iterations. Shape-checked here; the backend enforces the real
   * bounds inside the launch transaction, against the same constants a
   * journey definition write is checked with.
   */
  sessionsPerTarget: z.number().int().optional(),
  /**
   * How many of this run's conversations the caller was shown as sponsored.
   * Optional and shape-checked here; the backend compares it against the real
   * allocation and answers a typed 409 (`swarm_funding_changed`) on a mismatch.
   */
  expectedSponsored: z.number().int().min(0).optional(),
});

const fundingPreviewSchema = z.object({
  projectId: z.string().min(1),
  runs: z
    .array(
      z.object({
        journeyRefId: z.string().min(1),
        // Forwarded, never stripped: the backend resolves an omitted kind from
        // the session count, which is not how the wizard's launch resolves it.
        kind: z.enum(["swarm", "user_testing"]).optional(),
        environmentIds: z.array(z.string().min(1)).optional(),
        sessionsPerTarget: z.number().int().optional(),
      }),
    )
    // Empty is a read of the allowance alone (the usage surfaces use it).
    .max(50),
});

/**
 * How a wave's conversations would be funded: the sponsored allowance versus
 * the organization's credits. Read-only. The runner capability is asserted by
 * THIS process (never the caller), and a server without INSPECTOR_SERVICE_TOKEN
 * answers `supported: false` with nothing sponsored, so the wizard can only
 * promise what a launch from this same server can deliver.
 */
swarmRuns.post("/funding-preview", async (c) =>
  handleRoute(c, async () => {
    const bearerToken = await getConvexBearerForRequest(c);
    const body = parseWithSchema(
      fundingPreviewSchema,
      await readJsonBody<unknown>(c),
    );
    const convexHttpUrl = process.env.CONVEX_HTTP_URL;
    if (!convexHttpUrl) {
      throw new WebRouteError(
        500,
        ErrorCode.INTERNAL_ERROR,
        "Server missing CONVEX_HTTP_URL configuration",
      );
    }
    try {
      return await previewSwarmFunding(convexHttpUrl, bearerToken, body);
    } catch (err) {
      // The backend answers a preview it cannot make (iterations out of range,
      // a run it cannot read, a caller it does not know, a conflict) with a 4xx
      // and the reason as a plain `error` string. That is the request's to
      // fix, so it stays at the status it was refused with, carrying the
      // reason; rethrown as is, a 400 or a 409 surfaced as a 500, and a 403 as
      // an upstream-auth failure whose message names the deployment. The
      // Inspector does not repeat the backend's bounds, which would drift from
      // them.
      //
      // The reason is the whole of what is forwarded: no body is handed over,
      // so the backend's envelope (and whatever it carries) never rides along.
      // A 5xx is left to the default mapping, as before.
      if (err instanceof SwarmAgentError) {
        const reason = previewRejectionReason(err);
        const refusal = upstreamRefusalRouteError({
          status: err.status,
          bodyText: "",
          message: reason,
          fallbackMessage: reason,
        });
        if (refusal) throw refusal;
      }
      throw err;
    }
  }),
);

/**
 * The reason in a backend 400 body, or a sentence of ours when it has none.
 * Held to the same bar as a launch refusal's reason: one short plain sentence,
 * never markup, never a line break of any kind.
 */
function previewRejectionReason(err: SwarmAgentError): string {
  const fallback =
    "The sponsored split could not be previewed for this request.";
  try {
    const reason = (JSON.parse(err.bodyText) as { error?: unknown }).error;
    return showableReason(reason) ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * A launch from the app: the launch request and its project. The key is
 * required here, so a click retried after a failure replays its own launch.
 */
const webSwarmLaunchSchema = z
  .strictObject({
    ...swarmLaunchRequestFields,
    projectId: z.string().min(1),
    idempotencyKey: swarmLaunchRequestFields.idempotencyKey.unwrap(),
  })
  .superRefine(refineLaunchSource);

const resumeSchema = z.strictObject({ projectId: z.string().min(1) });

// A launch this process starts while draining could not finish.
swarmRuns.on(
  "POST",
  ["/swarm-runs", "/swarm-runs/:swarmRunId/resume"],
  refuseWhileDraining("run_group_launch"),
);

/**
 * What a swarm launch needs from the request, resolved before the reply while
 * the request is live: the launch goes on creating runs after it.
 */
async function swarmLaunchDeps(
  c: Context,
  projectId: string,
): Promise<SwarmLaunchDeps> {
  return {
    bearerToken: await getConvexBearerForRequest(c),
    getRunBearer: await getBackgroundRunBearerForRequest(c, projectId),
    xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
    callerContext: callerContextFromHono(c),
  };
}

function respondWithLaunch(c: Context, result: SwarmLaunchResult) {
  if (!isSwarmLaunchRefusal(result)) return c.json(result.body, result.status);
  const { error, launch } = result.body;
  return webError(c, result.status, error.code, error.message, error.details, {
    ...(launch ? { launch } : {}),
    ...(result.headers ? { responseHeaders: result.headers } : {}),
  });
}

/**
 * Launch a swarm run: every goal of a swarm run (Run again), of a swarm, or a
 * list of goals. Answers 202 with the launch record once the first goal's run
 * started, and launches the rest in the background.
 */
swarmRuns.post("/swarm-runs", async (c) => {
  try {
    const { projectId, ...request } = parseWithSchema(
      webSwarmLaunchSchema,
      await readJsonBody<unknown>(c),
    );
    const deps = await swarmLaunchDeps(c, projectId);
    return respondWithLaunch(
      c,
      await launchSwarmRun({ projectId, request }, deps),
    );
  } catch (error) {
    return webErrorFromRoute(c, mapWebBoundaryError(error));
  }
});

/**
 * Finish the caller's own stopped or interrupted launch: its goals that did
 * not start launch now, with the keys they were given, so none starts twice.
 */
swarmRuns.post("/swarm-runs/:swarmRunId/resume", async (c) => {
  try {
    const swarmRunId = c.req.param("swarmRunId");
    if (!swarmRunId || swarmRunId.length > 64) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "swarmRunId must be 1 to 64 characters.",
      );
    }
    const { projectId } = parseWithSchema(
      resumeSchema,
      await readJsonBody<unknown>(c),
    );
    const deps = await swarmLaunchDeps(c, projectId);
    return respondWithLaunch(
      c,
      await resumeSwarmRun({ projectId, swarmRunId }, deps),
    );
  } catch (error) {
    return webErrorFromRoute(c, mapWebBoundaryError(error));
  }
});

/**
 * Launch a multi-host swarm (journey-execution) run (PR 3d).
 *
 * Creates a journey run (the backend pins the journey's full host set — no
 * `maxHosts` cap; a backend rejection such as a hard host-count ceiling or a
 * journey with no hosts surfaces as a 4xx), then starts the fan-out runner
 * fire-and-forget and returns HTTP 202 with the runId. This is the route the
 * enabled "Run journey" button in the UI calls.
 */
swarmRuns.post("/journeys/:journeyId/runs", async (c) =>
  handleRoute(
    c,
    async () => {
      // `/journey-execution/*` (like every Convex HTTP action) is JWT-only.
      // A WorkOS API-key caller (`sk_…`) accepted by the route middleware has
      // no usable JWT, so forward the delegated short-lived JWT the rest of the
      // `/api/v1`-reachable surface uses — `getConvexBearerForRequest` returns
      // the original bearer verbatim for session/guest JWTs and mints a
      // delegated JWT for API-key callers. Without this, an API-key launch
      // forwards the raw `sk_…` and every downstream action 401s.
      const bearerToken = await getConvexBearerForRequest(c);
      const journeyId = c.req.param("journeyId");
      if (!journeyId) {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          "journeyId required",
        );
      }
      const body = parseWithSchema(
        startRunSchema,
        await readJsonBody<unknown>(c),
      );
      // Authorize renewable delegation before creating the durable run; the
      // original browser token may expire shortly after this request ends.
      // With `MCPJAM_TOKEN_EXCHANGE` on, that is a grant the run ends.
      const getRunBearer = await getBackgroundRunBearerForRequest(
        c,
        body.projectId,
        { run: { kind: "swarm_run", id: body.launchKey } },
      );
      return launchJourneyRun(
        {
          bearerToken,
          getRunBearer,
          // Resolved HERE, while the request Context is still live: it reads
          // `x-forwarded-proto`, and the runner that needs it runs after the
          // 202, by which point the Context may be finalized.
          xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
          callerContext: callerContextForRun(
            callerContextFromHono(c),
            getRunBearer,
          ),
        },
        {
          projectId: body.projectId,
          journeyRefId: journeyId,
          launchKey: body.launchKey,
          ...(body.swarmRunGroupId ? { waveId: body.swarmRunGroupId } : {}),
          ...(body.environmentIds?.length
            ? { environmentIds: body.environmentIds }
            : {}),
          ...(body.sessionsPerTarget !== undefined
            ? { sessionsPerTarget: body.sessionsPerTarget }
            : {}),
          ...(body.expectedSponsored !== undefined
            ? { expectedSponsored: body.expectedSponsored }
            : {}),
        }
      );
    },
    202
  )
);

export default swarmRuns;
