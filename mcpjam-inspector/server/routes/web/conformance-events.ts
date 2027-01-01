import { Hono, type Context } from "hono";
import {
  toConformanceReport,
  type EventsConformanceResult,
  type MCPServerConfig,
} from "@mcpjam/sdk";
import { conformanceStartLimitMessage } from "../../middleware/conformance-run-rate-limit.js";
import { hostedPostFetch } from "./conformance-posts.js";
import { ErrorCode } from "./errors.js";
import {
  assertBearerToken,
  projectServerSchema,
  authorizeServerAs,
  callerContextFromHono,
  handleRoute,
  parseWithSchema,
  readJsonBody,
  WebRouteError,
} from "./auth.js";
import { createConformanceFetch } from "../shared/conformance.js";
import {
  eventsConformanceBodySchema,
  executeHostedEventsConformance,
  PUSH_AND_SHOULDS_OFF_MESSAGE,
  pushOnlyChecks,
  pushOrShouldChecks,
  runEventsWithinDeadline,
} from "../shared/conformance-events.js";
import { CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG } from "../../../shared/client-feature-flags.js";
import { DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS } from "../../../shared/conformance-timeout.js";
import { resolveConformanceEventsRollout } from "../../utils/conformance-events-rollout.js";

import { z } from "zod";
import { makeFunctionReference } from "convex/server";
import { getBackgroundRunBearerForRequest } from "../../utils/v1-convex-token.js";
import { createConvexClient } from "../../services/evals/route-helpers.js";
import { startConformanceRunLifecycle } from "../../services/conformance-run-lifecycle.js";
import {
  backendFor,
  stale,
} from "../../services/conformance-autofill/backend.js";
import { readPlan } from "../../services/conformance-autofill/prepare.js";
import { markAutofilled } from "../../../shared/conformance-autofill-preview.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";

export interface EventsConformanceWebDeps {
  resolveHostedServerConfig: (
    c: Context,
    bearerToken: string,
    body: Record<string, unknown>,
    onAccount: (id: string | null) => void,
  ) => Promise<MCPServerConfig>;
}

const launchSchema = projectServerSchema.extend({
  launchId: z.string().uuid(),
  autofillPlanId: z.string().min(1).max(128).optional(),
  otherSuites: z
    .array(z.enum(["protocol", "apps", "tasks", "oauth"]))
    .max(4)
    .default([]),
});
const findLaunch = makeFunctionReference<
  "query",
  { projectId: string; externalRunId: string },
  { _id: string; serverId: string | null; requestedSuites: string[] } | null
>("conformanceRuns:getRunByExternalRunId");
const start = makeFunctionReference<
  "mutation",
  Record<string, unknown>,
  { runId: string; reused: boolean }
>("conformanceRuns:startRun");
const heartbeat = makeFunctionReference<
  "mutation",
  { runId: string; events: true },
  { ok: boolean }
>("conformanceRuns:heartbeat");
const interrupt = makeFunctionReference<
  "mutation",
  { runId: string; eventsOnly: true }
>("conformanceRuns:cancelRun");
const upload = makeFunctionReference<"action">(
  "conformanceRuns:upsertReportAction",
);

async function runBackground(
  runId: string,
  client: () => Promise<ReturnType<typeof createConvexClient>>,
  args: Parameters<typeof executeHostedEventsConformance>[0],
  refresh: () => Promise<void>,
  requestStartedAt: number,
  autofilled?: string[],
) {
  const pulse = async () =>
    (await client()).mutation(heartbeat, { runId, events: true });
  // A tool or event wait can span the entire run. The ordinary 20 s lease
  // heartbeat would leave a cancelled 10 s run connected until its deadline.
  let polling = false;
  const life = startConformanceRunLifecycle({
    intervalMs: 1_000,
    heartbeat: async () => {
      if (polling) return;
      polling = true;
      try {
        return await pulse();
      } finally {
        polling = false;
      }
    },
    onHeartbeatError: (error) =>
      reportRouteFailure("Events heartbeat failed", error, {
        source: "web.events.heartbeat",
        hop: "mcpjam_internal",
        context: { runId },
      }),
  });
  async function checkActive() {
    life.signal.throwIfAborted();
    if (!(await pulse()).ok) life.markCancelled();
    life.signal.throwIfAborted();
  }
  async function save(
    status: "running" | "completed",
    result?: EventsConformanceResult,
  ) {
    life.signal.throwIfAborted();
    await (
      await client()
    ).action(upload, {
      runId,
      suiteKind: "events",
      status,
      ...(result && {
        report: markAutofilled(toConformanceReport(result), autofilled),
        durationMs: result.durationMs,
      }),
    });
  }
  try {
    const result = await runEventsWithinDeadline(
      {
        ...args,
        signal: life.signal,
        beforeRun: () => save("running"),
        onCheckComplete: (partial) => save("running", partial),
      },
      "hosted-events-conformance",
      requestStartedAt,
      (run) =>
        executeHostedEventsConformance({
          ...args,
          ...run,
          beforeTrigger: async () => {
            run.signal?.throwIfAborted();
            await refresh();
            run.signal?.throwIfAborted();
            await checkActive();
          },
        }),
    );
    await save("completed", result);
  } catch {
    if (!life.cancelled()) {
      // A transport error may include a trigger credential. Keep only the run ID.
      reportRouteFailure(
        "Events run interrupted",
        new Error("Events run interrupted"),
        {
          source: "web.events.run",
          hop: "user_server_hop",
          context: { runId },
        },
      );
      await (await client()).mutation(interrupt, { runId, eventsOnly: true });
    }
  } finally {
    life.stop();
  }
}

export function createEventsConformanceWebRoute(
  deps: EventsConformanceWebDeps,
): Hono {
  const route = new Hono();
  route.post("/", async (c) =>
    handleRoute(c, async () => {
      const requestStartedAt = Date.now();
      const bearer = assertBearerToken(c);
      if (!(await resolveConformanceEventsRollout(bearer))) {
        throw new WebRouteError(
          403,
          ErrorCode.FORBIDDEN,
          "Events conformance is not enabled. Turn on the conformance-events-enabled feature flag to run it in Inspector.",
        );
      }
      const raw = await readJsonBody<Record<string, unknown>>(c);
      const body = parseWithSchema(eventsConformanceBodySchema, raw);
      if (
        pushOnlyChecks(body.checkIds).length > 0 ||
        body.modes?.includes("push") ||
        body.targets?.push
      ) {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          "Push checks require local Inspector.",
        );
      }
      const pushAndShoulds = await resolveConformanceEventsRollout(
        bearer,
        CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG,
      );
      if (!pushAndShoulds && pushOrShouldChecks(body.checkIds).length > 0) {
        throw new WebRouteError(
          403,
          ErrorCode.FORBIDDEN,
          PUSH_AND_SHOULDS_OFF_MESSAGE,
        );
      }
      if (!body.checkIds?.length || !body.checkInputs || body.modes) {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          "Select Events checks and provide per-check inputs.",
        );
      }
      const launch = parseWithSchema(launchSchema, raw);
      const { projectId, serverId, launchId, otherSuites } = launch;
      let account: string | null = null;
      const config = await deps.resolveHostedServerConfig(
        c,
        bearer,
        raw,
        (id) => {
          account = id;
        },
      );
      const plan = launch.autofillPlanId
        ? await readPlan(await backendFor(c, false, {}), launch.autofillPlanId)
        : undefined;
      if (
        plan &&
        (plan.status !== "claimed" ||
          plan.draft.source !== "inspector" ||
          plan.draft.scope.projectId !== projectId ||
          plan.draft.scope.serverId !== serverId ||
          (plan.draft.scope.connectionId ?? null) !== account ||
          !plan.draft.suites.includes("events"))
      )
        stale();
      const autofilled = plan?.draft.checks
        .filter((check) => check.suite === "events" && check.source === "ai")
        .map((check) => check.checkId);
      const getBearer = await getBackgroundRunBearerForRequest(c, projectId, {
        requireFreshSessionOnUse: true,
      });
      const caller = callerContextFromHono(c);
      const client = async () =>
        createConvexClient(await getBearer(), AbortSignal.timeout(30_000));
      const externalRunId = launch.autofillPlanId
        ? `autofill:${launch.autofillPlanId}`
        : `hosted-events:${serverId}:${launchId}`;
      const requestedSuites = [...new Set(otherSuites), "events"];
      const db = await client();
      const prior = await db.query(findLaunch, { projectId, externalRunId });
      if (prior) {
        if (prior.serverId !== serverId ||
            requestedSuites.length !== prior.requestedSuites.length ||
            requestedSuites.some(suite => !prior.requestedSuites.includes(suite))) {
          throw new WebRouteError(409, ErrorCode.VALIDATION_ERROR, "This launch already used different checks.");
        }
        return { success: true, runId: prior._id, reused: true };
      }
      const limited = conformanceStartLimitMessage(c);
      if (limited) throw new WebRouteError(429, ErrorCode.RATE_LIMITED, limited);
      // Concurrent requests can both miss the lookup. Convex deduplicates the write.
      const started = await db.mutation(start, {
        projectId,
        target: { kind: "server", serverId },
        source: "ui",
        actorLabel: "Inspector UI",
        externalRunId,
        backgroundEvents: true,
        requestedSuites,
        runTimeoutSeconds: body.runTimeoutSeconds ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS,
      });
      if (!started.reused) {
        // Renew before sending, never replay a side-effecting request on 401.
        let token: string | undefined;
        let authorizedAt = Date.now();
        const refresh = async () => {
          const auth = await authorizeServerAs(
            { caller },
            await getBearer(),
            projectId,
            serverId,
            {
              connectionId: account ?? undefined,
              accessScope: launch.accessScope,
              scenarioId: launch.scenarioId,
              accessVersion: launch.accessVersion,
              signal: AbortSignal.timeout(15_000),
            },
          );
          if (
            (auth.oauthCredentialId ?? null) !== account ||
            (account && !auth.oauthAccessToken) ||
            ("url" in config &&
              String(auth.serverConfig.url) !== String(config.url))
          ) {
            throw new Error("Events target or account changed");
          }
          token = auth.oauthAccessToken ?? undefined;
          authorizedAt = Date.now();
        };
        const transport =
          ("url" in config && config.baseFetch) ||
          createConformanceFetch("Events target server");
        const mcpFetch: typeof fetch = async (input, init) => {
          if (Date.now() - authorizedAt >= 30_000) await refresh();
          init?.signal?.throwIfAborted();
          if (!token || !("url" in config)) return transport(input, init);
          const destination = new URL(
            input instanceof Request ? input.url : String(input),
          );
          if (destination.origin !== new URL(String(config.url)).origin) {
            throw new Error(
              "Events authorization is limited to the selected server",
            );
          }
          const headers = new Headers(
            init?.headers ??
              (input instanceof Request ? input.headers : undefined),
          );
          // Renew a login, never add one: `events-8` sends requests without it.
          if (headers.has("authorization")) {
            headers.set("authorization", `Bearer ${token}`);
          }
          return transport(input, { ...init, headers });
        };
        void runBackground(
          started.runId,
          client,
          {
            serverConfig:
              "url" in config ? { ...config, baseFetch: mcpFetch } : config,
            body,
            pushAndShoulds,
            triggerFetch: hostedPostFetch(
              createConformanceFetch("Events trigger URL"),
              { projectId, serverId, getBearer, inputs: body.checkInputs },
            ),
            mcpFetch,
          },
          refresh,
          requestStartedAt,
          autofilled,
        ).catch((error) =>
          reportRouteFailure("Could not record Events interruption", error, {
            source: "web.events.interrupt",
            hop: "mcpjam_internal",
            context: { runId: started.runId },
          }),
        );
      }
      return { success: true, runId: started.runId, reused: started.reused };
    }),
  );
  return route;
}
