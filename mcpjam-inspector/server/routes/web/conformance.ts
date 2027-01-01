import { HOSTED_SUITE_DEADLINE_MS } from "../../../shared/conformance-timeout.js";
import { withHostedDeadline } from "./hosted-deadline.js";
import { conformanceStartLimitMessage } from "../../middleware/conformance-run-rate-limit.js";
import { mockDialForRequest } from "./mock-dial.js";
import { ConformanceDeadlineError, conformanceDeadlineFields } from "../shared/conformance-deadline.js";
import { Hono } from "hono";
import { withTasksDeadline } from "./tasks-deadline.js";
import { z } from "zod";
import {
  MCP_PROTOCOL_VERSIONS,
  MCP_OAUTH_READINESS_IDS,
  oauthConformanceProfileSchema,
  type MCPServerConfig,
} from "@mcpjam/sdk";
import { handleRoute, projectServerSchema } from "./auth.js";
import {
  ErrorCode,
  WebRouteError,
  assertBearerToken,
  readJsonBody,
  parseWithSchema,
} from "./errors.js";
import {
  OAUTH_SESSION_EXPIRED_MESSAGE,
  OAuthConformanceSessionFailedError,
  OAuthConformanceSessionNotFoundError,
  UnsupportedTransportError,
  completeOAuthConformance,
  cancelOAuthConformance,
  runAppsConformance,
  runProtocolConformance,
  runTasksConformance,
  createConformanceFetch,
  MOCK_HAS_NO_OAUTH,
  startOAuthConformance,
  submitOAuthConformanceCode,
} from "../shared/conformance";
import { appsRunSelection } from "../shared/conformance-apps-tool-call";
import { oauthInsufficientScopeProbeSchema } from "../shared/conformance-probes";
import {
  appsSchema,
  protocolSchema,
  tasksSchema,
} from "./conformance-run-schemas.js";
import { authorizeServer, toHttpConfig } from "./auth.js";
import {
  savedHeadersForConformance,
  withoutSavedAuthorization,
} from "./conformance-saved-headers.js";
import type { CredentialHeaderBinding } from "../../utils/credential-header-binding.js";
import { mockTransportOf } from "../../utils/mock-servers.js";
import { WEB_CALL_TIMEOUT_MS } from "../../config.js";
import {
  BlockedEgressTargetError,
  EgressResolutionError,
  assertAllowedHostedTargetUrl,
} from "../../utils/hosted-egress-guard.js";
import { principalKey } from "../../utils/request-principal.js";
import { toBrowserOAuthResult } from "../../utils/oauth-conformance-browser-result.js";
import { checkConformanceConnection } from "../shared/conformance-connection.js";
import { tasksSdkFields } from "../../../shared/conformance-settings.js";
import { consumeTaskStep, hostedTaskRecovery } from "./conformance-task-recovery.js";
import { createConvexClient } from "../../services/evals/route-helpers.js";
import { decodeJwt } from "jose";
import { getBackgroundRunBearerForRequest, getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import { assertCheckable } from "../../utils/shared-sign-in-proxy.js";
import {
  awaitRendezvousResult,
  createRendezvous,
  cancelRendezvous,
  isConformanceOAuthRendezvousEnabled,
  runRendezvousOnThisReplica,
  submitRendezvousCode,
} from "../../services/conformance-oauth-rendezvous.js";

const conformanceWeb = new Hono();

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Every URL these routes will dial passes through here.
 *
 * Hosted, a conformance run is an anonymous caller naming a target and our
 * cloud backend connecting to it — an SSRF primitive unless the target is
 * checked. Two inputs reach the dialer: the URL Convex resolved for the
 * authorized server row, and `oauthProfile.serverUrl`, which the OAuth suite
 * lets a caller supply directly. Neither was validated before.
 *
 * Local/desktop mode is exempt by construction (the guard no-ops outside
 * `HOSTED_MODE`): testing a server on localhost is the inspector's whole job.
 */
async function assertConformanceTarget(
  rawUrl: string,
  label: string
): Promise<void> {
  try {
    await assertAllowedHostedTargetUrl(rawUrl, label);
  } catch (error) {
    if (error instanceof BlockedEgressTargetError) {
      throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, error.message);
    }
    // We could not reach a verdict. That is our outage, not a bad request —
    // answer 503 so the caller knows it is worth trying again.
    if (error instanceof EgressResolutionError) {
      throw new WebRouteError(503, ErrorCode.SERVER_UNREACHABLE, error.message);
    }
    throw error;
  }
}

/**
 * Resolve HTTP server URL and headers for conformance from authorized config.
 *
 * `withLogin` adds the user's login as `Authorization: Bearer`: the one saved
 * in Convex when they connected (`authorizeServer` hands it back). A token in
 * the request body is ignored. Hosted OAuth never leaves a token in the page,
 * and when the backend withholds its saved token on purpose (a repointed URL,
 * an export policy), a body token must not get past that refusal.
 */
async function resolveHostedHttpConfig(
  c: any,
  bearerToken: string,
  body: Record<string, unknown>,
  options: { withLogin: boolean }
): Promise<{
  serverUrl: string;
  accessToken?: string;
  customHeaders?: Record<string, string>;
  credentialBinding?: CredentialHeaderBinding;
  transport?: typeof fetch;
}> {
  const wsBody = parseWithSchema(projectServerSchema, body);
  const auth = await authorizeServer(
    c,
    bearerToken,
    wsBody.projectId,
    wsBody.serverId,
    {
      ...(typeof body.connectionId === "string"
        ? { connectionId: body.connectionId }
        : {}),
      accessScope: wsBody.accessScope,
      scenarioId: wsBody.scenarioId,
      accessVersion: wsBody.accessVersion,
    }
  );

  assertCheckable(auth);
  if (body.connectionId && auth.oauthCredentialId !== body.connectionId) {
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      "The selected account changed. Review your inputs again."
    );
  }
  if (auth.serverConfig.transportType !== "http") {
    throw new WebRouteError(
      400,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      "Protocol conformance requires HTTP transport"
    );
  }

  if (!auth.serverConfig.url) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Authorized server is missing URL"
    );
  }

  if (auth.serverConfig.mock) {
    // A mock's address is a placeholder: the suite reaches it through the
    // in-process door as this caller, so there is no target to guard.
    if (!options.withLogin) {
      if (auth.serverConfig.useOAuth !== true) {
        throw new WebRouteError(400, ErrorCode.FEATURE_NOT_SUPPORTED, MOCK_HAS_NO_OAUTH);
      }
      // A mock with sign-in: its issuer is graded at its hosted address (D16),
      // over the network and with no credential, like any server's.
      await assertConformanceTarget(auth.serverConfig.url, "Server URL");
      return { serverUrl: auth.serverConfig.url };
    }
    const dialed = toHttpConfig(
      auth,
      WEB_CALL_TIMEOUT_MS,
      auth.oauthAccessToken ?? undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mockDialForRequest(c, bearerToken, wsBody.projectId, wsBody.serverId, wsBody)
    );
    const transport = mockTransportOf(dialed);
    if (!transport) {
      throw new WebRouteError(
        500,
        ErrorCode.INTERNAL_ERROR,
        "This mock server could not be opened for the conformance checks. Try again, or open it from Servers."
      );
    }
    return { serverUrl: String(dialed.url), transport };
  }

  const oauthToken = options.withLogin
    ? (auth.oauthAccessToken ?? undefined)
    : undefined;
  // The OAuth suite can be pointed at a caller-chosen URL, so it never gets
  // the vaulted credential.
  const revealed = options.withLogin
    ? await savedHeadersForConformance(auth, {
        bearerToken,
        projectId: wsBody.projectId,
        serverId: wsBody.serverId,
        accessScope: wsBody.accessScope,
        scenarioId: wsBody.scenarioId,
        accessVersion: wsBody.accessVersion,
      })
    : { headers: { ...(auth.serverConfig.headers ?? {}) } };
  const saved = oauthToken ? withoutSavedAuthorization(revealed) : revealed;
  const headers = saved.headers;
  if (oauthToken) headers["Authorization"] = `Bearer ${oauthToken}`;

  await assertConformanceTarget(auth.serverConfig.url, "Server URL");

  return {
    serverUrl: auth.serverConfig.url,
    accessToken: undefined, // OAuth token goes in headers
    customHeaders: Object.keys(headers).length > 0 ? headers : undefined,
    ...(saved.binding ? { credentialBinding: saved.binding } : {}),
  };
}

/** Resolve any-transport server config for Apps/Tasks conformance on hosted. */
async function resolveHostedServerConfig(
  c: any,
  bearerToken: string,
  body: Record<string, unknown>,
  onAccount?: (id: string | null) => void
): Promise<MCPServerConfig> {
  const wsBody = parseWithSchema(projectServerSchema, body);
  const auth = await authorizeServer(
    c,
    bearerToken,
    wsBody.projectId,
    wsBody.serverId,
    {
      ...(typeof body.connectionId === "string"
        ? { connectionId: body.connectionId }
        : {}),
      accessScope: wsBody.accessScope,
      scenarioId: wsBody.scenarioId,
      accessVersion: wsBody.accessVersion,
    }
  );

  assertCheckable(auth);
  if (body.connectionId && auth.oauthCredentialId !== body.connectionId) {
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      "The selected account changed. Review your inputs again."
    );
  }
  onAccount?.(auth.oauthCredentialId ?? null);
  const revealed =
    auth.serverConfig.transportType === "http" && !auth.serverConfig.mock
      ? await savedHeadersForConformance(auth, {
          bearerToken,
          projectId: wsBody.projectId,
          serverId: wsBody.serverId,
          accessScope: wsBody.accessScope,
          scenarioId: wsBody.scenarioId,
          accessVersion: wsBody.accessVersion,
        })
      : undefined;
  // toHttpConfig adds the saved login as `Authorization`.
  const saved =
    revealed && auth.oauthAccessToken
      ? withoutSavedAuthorization(revealed)
      : revealed;
  // Saved login only — see `resolveHostedHttpConfig`.
  const httpConfig = toHttpConfig(
    saved
      ? {
          ...auth,
          serverConfig: { ...auth.serverConfig, headers: saved.headers },
        }
      : auth,
    WEB_CALL_TIMEOUT_MS,
    auth.oauthAccessToken ?? undefined,
    wsBody.clientCapabilities as Record<string, unknown> | undefined,
    undefined,
    undefined,
    undefined,
    mockDialForRequest(c, bearerToken, wsBody.projectId, wsBody.serverId, wsBody)
  );

  // Apps/Tasks accept any transport, so there may be no URL to judge (a stdio
  // config never leaves the box). Guard the ones that do.
  const url = (httpConfig as { url?: unknown }).url;
  // A mock's placeholder address is served in process and never dialed.
  if (typeof url === "string" && url && !mockTransportOf(httpConfig)) {
    await assertConformanceTarget(url, "Server URL");
  }
  const ownFetch = (httpConfig as { baseFetch?: unknown }).baseFetch;
  if (saved?.binding && !ownFetch) {
    // Hold the vaulted headers to their origins across redirects.
    return {
      ...httpConfig,
      baseFetch: createConformanceFetch("MCP server", saved.binding),
    } as MCPServerConfig;
  }

  return httpConfig as MCPServerConfig;
}

function toWebError(error: unknown): WebRouteError {
  if (error instanceof WebRouteError) return error;
  if (error instanceof UnsupportedTransportError) {
    return new WebRouteError(
      400,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      error.message
    );
  }
  if (error instanceof OAuthConformanceSessionNotFoundError) {
    return new WebRouteError(404, ErrorCode.NOT_FOUND, error.message);
  }
  if (error instanceof OAuthConformanceSessionFailedError) {
    return new WebRouteError(500, ErrorCode.INTERNAL_ERROR, error.message);
  }
  return new WebRouteError(
    500,
    ErrorCode.INTERNAL_ERROR,
    error instanceof Error ? error.message : "Unknown error"
  );
}

const connectionCheckSchema = z
  .object({
    ...conformanceDeadlineFields,
    protocolVersion: z.enum(["auto", ...MCP_PROTOCOL_VERSIONS]),
  })
  .passthrough();

conformanceWeb.post("/connection-check", async (c) =>
  handleRoute(c, async () => {
    const bearerToken = assertBearerToken(c);
    const requestStartedAt = Date.now();
    const body = await readJsonBody<Record<string, unknown>>(c);
    const parsed = parseWithSchema(connectionCheckSchema, body);
    const resolved = await resolveHostedHttpConfig(c, bearerToken, body, {
      withLogin: true,
    });
    return checkConformanceConnection(
      {
        url: resolved.serverUrl,
        accessToken: resolved.accessToken,
        requestInit: { headers: resolved.customHeaders },
        ...(resolved.transport ? { baseFetch: resolved.transport } : {}),
      },
      parsed.protocolVersion,
      { requestStartedAt, signal: c.req.raw.signal, runTimeoutSeconds: parsed.runTimeoutSeconds, remainingRunTimeoutMs: parsed.remainingRunTimeoutMs },
      resolved.credentialBinding,
    );
  }),
);

// ── POST /protocol ──────────────────────────────────────────────────────

/**
 * Each check gets the CLI's default limit, so a slow request costs one check
 * instead of the whole suite, and the suite gives up on a server that stops
 * answering after two checks.
 */
const HOSTED_CHECK_TIMEOUT_MS = 15_000;
function suiteDeadlineMessage(suite: string): string {
  return `The ${suite} checks took longer than the ${
    HOSTED_SUITE_DEADLINE_MS / 1000
  }-second limit for a hosted run, so no results came back. Run them again, or pick fewer checks for this suite.`;
}

conformanceWeb.post("/protocol", async (c) =>
  handleRoute(c, async () => {
    const bearerToken = assertBearerToken(c);
    const requestStartedAt = Date.now();
    const body = await readJsonBody<Record<string, unknown>>(c);
    const resolved = await resolveHostedHttpConfig(c, bearerToken, body, {
      withLogin: true,
    });
    const parsed = parseWithSchema(protocolSchema, body);

    const controller = new AbortController();
    try {
      const { result } = await withHostedDeadline(
        runProtocolConformance({
          requestStartedAt,
          runTimeoutSeconds: parsed.runTimeoutSeconds,
          remainingRunTimeoutMs: parsed.remainingRunTimeoutMs,
          ...resolved,
          signal: AbortSignal.any([controller.signal, c.req.raw.signal]),
          protocolVersion: parsed.protocolVersion,
          checkIds: parsed.checkIds,
          readinessIds: parsed.readinessIds,
          promptOverrides: parsed.promptOverrides,
          logProbe: parsed.logProbe,
          loggingCapabilityProbe: parsed.loggingCapabilityProbe,
          streamNotificationsProbe: parsed.streamNotificationsProbe,
          missingNameHeaderErrorCodeProbe:
            parsed.missingNameHeaderErrorCodeProbe,
          missingNameHeaderStatusProbe: parsed.missingNameHeaderStatusProbe,
          paramHeaderMismatchRejectedProbe:
            parsed.paramHeaderMismatchRejectedProbe,
          logLevelFilteringProbe: parsed.logLevelFilteringProbe,
          inputRequiredProbe: parsed.inputRequiredProbe,
          serverRequestsProbe: parsed.serverRequestsProbe,
          inputRequestKeysProbe: parsed.inputRequestKeysProbe,
          inputRequestKindsProbe: parsed.inputRequestKindsProbe,
          progressTokenFromActiveRequestProbe: parsed.progressTokenFromActiveRequestProbe,
          progressOnlyWhileInProgressProbe: parsed.progressOnlyWhileInProgressProbe,
          toolCallProbe: parsed.toolCallProbe,
          absentParamHeaderProbe: parsed.absentParamHeaderProbe,
          progressProbe: parsed.progressProbe,
          checkTimeout: HOSTED_CHECK_TIMEOUT_MS,
        }),
        HOSTED_SUITE_DEADLINE_MS,
        suiteDeadlineMessage("Protocol"),
        controller
      );
      return { success: true, result };
    } catch (error) {
      throw toWebError(error);
    }
  })
);

// ── POST /apps ──────────────────────────────────────────────────────────

conformanceWeb.post("/apps", async (c) =>
  handleRoute(c, async () => {
    const bearerToken = assertBearerToken(c);
    const requestStartedAt = Date.now();
    const body = await readJsonBody<Record<string, unknown>>(c);
    const config = await resolveHostedServerConfig(c, bearerToken, body);
    const parsed = parseWithSchema(appsSchema, body);

    const controller = new AbortController();
    try {
      const { result } = await withHostedDeadline(
        runAppsConformance({
          requestStartedAt,
          runTimeoutSeconds: parsed.runTimeoutSeconds,
          remainingRunTimeoutMs: parsed.remainingRunTimeoutMs,
          ...config,
          protocolVersion: parsed.protocolVersion,
          signal: AbortSignal.any([controller.signal, c.req.raw.signal]),
          ...appsRunSelection(parsed),
        }),
        HOSTED_SUITE_DEADLINE_MS,
        suiteDeadlineMessage("Apps"),
        controller,
      );
      return { success: true, result };
    } catch (error) {
      throw toWebError(error);
    }
  })
);

// ── POST /tasks ─────────────────────────────────────────────────────────

// Older callers without a run deadline still do the whole group in one request.
const HOSTED_TASKS_POLL_TIMEOUT_MS = 20_000;
/** Per-MCP-call ceiling inside a hosted tasks run (connect, list, call). */
const HOSTED_TASKS_CALL_TIMEOUT_MS = 10_000;
/** Wall-clock ceiling for the whole run, held just under the call budget. */
const HOSTED_TASKS_DEADLINE_MS = WEB_CALL_TIMEOUT_MS - 2_000;

conformanceWeb.post("/tasks", async (c) =>
  handleRoute(c, async () => {
    const bearerToken = assertBearerToken(c);
    const requestStartedAt = Date.now();
    const body = await readJsonBody<Record<string, unknown>>(c);
    let authorizedConnectionId: string | null = null;
    const config = await resolveHostedServerConfig(c, bearerToken, body, (id) => {
      authorizedConnectionId = id;
    });
    let budgetStartedAt = requestStartedAt;
    let recovery: ReturnType<typeof hostedTaskRecovery> | undefined;
    let continuation = false;
    let parsed = parseWithSchema(tasksSchema, body);
    if (parsed.taskClaim) {
      const bearer = await getConvexBearerForRequest(c);
      const client = createConvexClient(bearer, c.req.raw.signal);
      const identity = {
        projectId: String(body.projectId),
        serverId: String(body.serverId),
        ...parsed.taskClaim,
      };
      const checkpointStep = !("command" in config) &&
        body.accessScope !== "chat_v2" && !body.scenarioId;
      // Verified guest tokens cannot be renewed. Leave the step unclaimed if
      // the request and its checkpoint could outlive this token.
      if (checkpointStep && c.get("guestId") &&
          (decodeJwt(bearer).exp ?? 0) * 1000 <= Date.now() + 100_000) {
        throw new WebRouteError(401, ErrorCode.UNAUTHORIZED, "Refresh your guest session and try again.");
      }
      const getCheckpointBearer = checkpointStep
        ? await getBackgroundRunBearerForRequest(c, identity.projectId, {
            requireFreshSessionOnUse: true,
          })
        : undefined;
      const claim = await client.mutation(consumeTaskStep, {
        ...identity, authorizedConnectionId, checkpointStep,
      });
      if (!claim) throw new WebRouteError(409,ErrorCode.VALIDATION_ERROR,"This Tasks step is no longer active.");
      // Convex already deducted authorization time. Compare both budgets
      // at the claim, then only charge work done after that point.
      budgetStartedAt = Date.now();
      const browserRemaining = parsed.remainingRunTimeoutMs === undefined
        ? claim.remaining
        : parsed.remainingRunTimeoutMs - (budgetStartedAt - requestStartedAt);
      const remaining = Math.min(browserRemaining, claim.remaining);
      if (remaining <= 0) throw new WebRouteError(504, ErrorCode.TIMEOUT,
        "The run timed out. Check the task status before running the checks again.");
      parsed = parseWithSchema(tasksSchema, {
        ...JSON.parse(claim.request),
        runTimeoutSeconds: parsed.runTimeoutSeconds,
        remainingRunTimeoutMs: remaining,
      });
      if (getCheckpointBearer && claim.state && parsed.taskStep && parsed.checkIds) {
        recovery = hostedTaskRecovery(
          getCheckpointBearer, identity, claim.state, parsed.checkIds
        );
      }
      // Only a consumed, account-bound HTTP read can continue a task.
      // Stdio starts a process and the undeclared creation probe calls a tool.
      continuation = !!parsed.taskStep?.resume && !("command" in config) &&
        !!parsed.checkIds && !parsed.checkIds.includes("tasks-undeclared-creation-refused");
    } else if (parsed.taskStep?.resume) {
      throw new WebRouteError(400,ErrorCode.VALIDATION_ERROR,"A hosted task continuation requires a claim.");
    }

    if (!continuation) {
      const message = conformanceStartLimitMessage(c);
      if (message) throw new WebRouteError(429, ErrorCode.RATE_LIMITED, message);
    }
    try {
      const bounded = parsed.runTimeoutSeconds !== undefined || parsed.remainingRunTimeoutMs !== undefined;
      const run = (signal: AbortSignal) => runTasksConformance({
        ...config, requestStartedAt: budgetStartedAt, signal,
        runTimeoutSeconds: parsed.runTimeoutSeconds,
        remainingRunTimeoutMs: parsed.remainingRunTimeoutMs,
        protocolVersion: parsed.protocolVersion,
        timeout: HOSTED_TASKS_CALL_TIMEOUT_MS,
        ...tasksSdkFields(parsed),
        taskStep: parsed.taskStep,
        pollTimeoutMs: bounded ? parsed.pollTimeoutMs :
          Math.min(parsed.pollTimeoutMs ?? HOSTED_TASKS_POLL_TIMEOUT_MS, HOSTED_TASKS_POLL_TIMEOUT_MS),
      });
      // Leave room for cleanup before the proxy closes this request.
      const requestBudget = bounded ? 90_000 : HOSTED_TASKS_DEADLINE_MS;
      const {result} = await withTasksDeadline(
        // Finish only the claimed step after disconnect. Future polls still
        // require the browser to claim the next step.
        signal => run(recovery ? signal : AbortSignal.any([signal, c.req.raw.signal])),
        Math.max(1, requestBudget - (Date.now() - requestStartedAt)),
        `Tasks conformance exceeded the hosted request budget (${requestBudget}ms)`,
      );
      await recovery?.save(result);
      return { success: true, result };
    } catch (error) {
      if (error instanceof ConformanceDeadlineError)
        throw new WebRouteError(504, ErrorCode.TIMEOUT,
          "The run timed out. Check the task status before running the checks again.");
      throw toWebError(error);
    }
  })
);

// ── POST /oauth/start ───────────────────────────────────────────────────

const oauthStartSchema = z
  .object({
    ...conformanceDeadlineFields,
    oauthProfile: oauthConformanceProfileSchema.optional(),
    callbackOrigin: z.string().optional(),
    /** Report only this advice; absent ⇒ all of it, empty ⇒ none. */
    readinessIds: z.array(z.enum(MCP_OAUTH_READINESS_IDS)).optional(),
    insufficientScopeProbe: oauthInsufficientScopeProbeSchema.optional(),
  })
  .passthrough(); // project/guest fields pass through to resolveHostedHttpConfig

conformanceWeb.post("/oauth/start", async (c) =>
  handleRoute(c, async () => {
    const bearerToken = assertBearerToken(c);
    const requestStartedAt = Date.now();
    const body = await readJsonBody<Record<string, unknown>>(c);
    // No login here: the OAuth suite grades the server from an
    // unauthenticated request and runs its own fresh authorization. Its probes
    // merge these headers, so a bearer would make the server answer 200 and
    // the suite would grade OAuth as not required.
    const resolved = await resolveHostedHttpConfig(c, bearerToken, body, {
      withLogin: false,
    });
    const parsed = parseWithSchema(oauthStartSchema, body);

    if (!parsed.callbackOrigin) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "callbackOrigin is required to run OAuth conformance"
      );
    }

    // The profile's `serverUrl` OVERRIDES the Convex-resolved one inside the
    // suite, so authorizing the server row is not enough — this string is
    // caller-controlled and must clear the same bar.
    if (parsed.oauthProfile?.serverUrl) {
      await assertConformanceTarget(
        parsed.oauthProfile.serverUrl,
        "OAuth profile server URL"
      );
    }

    // Prod runs several replicas with no sticky sessions: the run stays here,
    // but the code and the result cross over through Convex (see
    // services/conformance-oauth-rendezvous.ts).
    const convexBearer = isConformanceOAuthRendezvousEnabled()
      ? await getConvexBearerForRequest(c)
      : undefined;

    try {
      const started = await startOAuthConformance({
      requestStartedAt,
      runTimeoutSeconds: parsed.runTimeoutSeconds,
      remainingRunTimeoutMs: parsed.remainingRunTimeoutMs,
        defaultServerUrl: resolved.serverUrl,
        defaultCustomHeaders: resolved.customHeaders,
        redirectUrl: `${parsed.callbackOrigin.replace(
          /\/$/,
          ""
        )}/oauth/callback/debug`,
        oauthProfile: parsed.oauthProfile,
        readinessIds: parsed.readinessIds,
        insufficientScopeProbe: parsed.insufficientScopeProbe,
        owner: principalKey(c),
        ...(convexBearer
          ? {
              onAuthorizationNeeded: async (session) => {
                try {
                  await createRendezvous(convexBearer, session.id);
                } catch (error) {
                  reportRouteFailure(
                    "conformance OAuth rendezvous not created",
                    error,
                    {
                      source: "web.conformance.oauth.start.rendezvous",
                      hop: "mcpjam_internal",
                    }
                  );
                  throw new WebRouteError(
                    503,
                    ErrorCode.INTERNAL_ERROR,
                    "Couldn't start the OAuth checks. Run the checks again."
                  );
                }
                runRendezvousOnThisReplica(session);
              },
            }
          : {}),
      });
      return started.phase === "complete"
        ? { ...started, result: toBrowserOAuthResult(started.result) }
        : started;
    } catch (error) {
      throw toWebError(error);
    }
  })
);

// ── POST /oauth/authorize ───────────────────────────────────────────────

const oauthAuthorizeSchema = z.object({
  sessionId: z.string().min(1),
  code: z.string().min(1),
  codeParameterCount: z.number().int().nonnegative().optional(),
  stateParameterCount: z.number().int().nonnegative().optional(),
  state: z.string().optional(),
  iss: z.string().optional(),
});

conformanceWeb.post("/oauth/authorize", async (c) =>
  handleRoute(c, async () => {
    const body = await readJsonBody<Record<string, unknown>>(c);
    const parsed = parseWithSchema(oauthAuthorizeSchema, body);

    if (isConformanceOAuthRendezvousEnabled()) {
      // The run may live on another replica: leave the code in Convex for it.
      const bearer = await getConvexBearerForRequest(c);
      let outcome: "accepted" | "gone";
      try {
        outcome = await submitRendezvousCode(bearer, parsed);
      } catch (error) {
        reportRouteFailure("conformance OAuth code not submitted", error, {
          source: "web.conformance.oauth.authorize.rendezvous",
          hop: "mcpjam_internal",
        });
        throw new WebRouteError(
          503,
          ErrorCode.INTERNAL_ERROR,
          "Couldn't send the sign-in code to the OAuth checks. Run the checks again."
        );
      }
      if (outcome === "gone") {
        throw new WebRouteError(
          404,
          ErrorCode.NOT_FOUND,
          OAUTH_SESSION_EXPIRED_MESSAGE
        );
      }
      return { success: true };
    }

    const delivered = submitOAuthConformanceCode({
      ...parsed,
      owner: principalKey(c),
    });
    if (!delivered) {
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        OAUTH_SESSION_EXPIRED_MESSAGE
      );
    }
    return { success: true };
  })
);

conformanceWeb.post("/oauth/cancel", async (c) =>
  handleRoute(c, async () => {
    assertBearerToken(c);
    const body = await readJsonBody<Record<string, unknown>>(c);
    const parsed = parseWithSchema(z.object({ sessionId: z.string().min(1) }), body);
    try {
      if (isConformanceOAuthRendezvousEnabled()) {
        await cancelRendezvous(await getConvexBearerForRequest(c), parsed.sessionId);
      }
    } finally {
      cancelOAuthConformance({ sessionId: parsed.sessionId, owner: principalKey(c) });
    }
    return { success: true };
  })
);

// ── POST /oauth/complete ────────────────────────────────────────────────

const oauthCompleteSchema = z.object({
  sessionId: z.string().min(1),
});

conformanceWeb.post("/oauth/complete", async (c) =>
  handleRoute(c, async () => {
    const body = await readJsonBody<Record<string, unknown>>(c);
    const parsed = parseWithSchema(oauthCompleteSchema, body);

    if (isConformanceOAuthRendezvousEnabled()) {
      // Written by whichever replica ran the checks, already shaped for the
      // browser.
      const outcome = await awaitRendezvousResult(
        await getConvexBearerForRequest(c),
        parsed.sessionId
      );
      switch (outcome.phase) {
        case "complete":
          return { phase: "complete" as const, result: outcome.result };
        case "pending":
          return { phase: "pending" as const, completedSteps: [] };
        case "failed":
          throw new WebRouteError(500, ErrorCode.INTERNAL_ERROR, outcome.error);
        case "gone":
          throw new WebRouteError(
            404,
            ErrorCode.NOT_FOUND,
            OAUTH_SESSION_EXPIRED_MESSAGE
          );
      }
    }

    try {
      const completed = await completeOAuthConformance({
        ...parsed,
        owner: principalKey(c),
      });
      return completed.phase === "complete"
        ? { ...completed, result: toBrowserOAuthResult(completed.result) }
        : completed;
    } catch (error) {
      throw toWebError(error);
    }
  })
);

import { createEventsConformanceWebRoute } from "./conformance-events.js";

conformanceWeb.route(
  "/events",
  createEventsConformanceWebRoute({ resolveHostedServerConfig }),
);

export default conformanceWeb;
