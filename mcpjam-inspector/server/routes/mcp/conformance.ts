import { conformanceDeadlineFields } from "../shared/conformance-deadline.js";
import { Hono } from "hono";
import { taskStepSchema } from "../shared/conformance-task-step.js";
import { z } from "zod";
import {
  MCP_PROTOCOL_VERSIONS,
  MCP_READINESS_IDS,
  MCP_OAUTH_READINESS_IDS,
  MCP_TASKS_READINESS_IDS,
  canRunConformance,
  oauthConformanceProfileSchema,
  type HttpServerConfig,
  type MCPServerConfig,
} from "@mcpjam/sdk";
import "../../types/hono";
import {
  OAUTH_SESSION_EXPIRED_MESSAGE,
  OAuthConformanceSessionFailedError,
  OAuthConformanceSessionNotFoundError,
  UnsupportedTransportError,
  assertHttpSupported,
  completeOAuthConformance,
  cancelOAuthConformance,
  runAppsConformance,
  runLocalDirectoryReadiness,
  runProtocolConformance,
  runTasksConformance,
  startOAuthConformance,
  submitOAuthConformanceCode,
} from "../shared/conformance";
import { conformanceCheckFields } from "../shared/conformance-check-fields";
import {
  appsRunFields,
  appsRunSelection,
} from "../shared/conformance-apps-tool-call";
import {
  conformanceInputResponsesSchema,
  conformanceProbeFields,
  oauthInsufficientScopeProbeSchema,
} from "../shared/conformance-probes";
import { reportRouteFailure, readRequestJson } from "../../utils/route-error-report.js";
import { checkConformanceConnection } from "../shared/conformance-connection.js";
import { deliveredCredentialBinding } from "../../utils/delivered-oauth-credential.js";
import { mockSignInAddressOf, mockTransportOf } from "../../utils/mock-servers.js";
import {
  isSharedProxyConnection,
  sharedProxyCheckRefusal,
} from "../../utils/shared-sign-in-proxy.js";

const conformance = new Hono();

// ── Helpers ─────────────────────────────────────────────────────────────

type ServerConfigResolution =
  | { config: MCPServerConfig }
  | { error: string; code: string };

function resolveServerConfig(
  mcpClientManager: any,
  serverId: string,
): ServerConfigResolution {
  const serverConfig = mcpClientManager.getServerConfig(serverId) as
    | MCPServerConfig
    | undefined;
  if (!serverConfig) {
    return { error: "Server not connected", code: "notConnected" };
  }
  if (isSharedProxyConnection(serverConfig)) {
    const { message, code } = sharedProxyCheckRefusal();
    return { error: message, code };
  }
  return { config: serverConfig };
}

function toHttpResolved(config: HttpServerConfig) {
  return {
    serverUrl: String(config.url),
    accessToken: config.accessToken,
    customHeaders: config.requestInit?.headers as
      | Record<string, string>
      | undefined,
    credentialBinding: deliveredCredentialBinding(config),
    // A mock's address is a placeholder, reached through its in-process door.
    transport: mockTransportOf(config),
  };
}

function handleUnsupportedTransport(
  c: any,
  error: unknown,
): Response | undefined {
  if (error instanceof UnsupportedTransportError) {
    return c.json(
      { success: false, error: error.message, code: error.code },
      400,
    );
  }
  return undefined;
}

const connectionCheckSchema = z.object({
    ...conformanceDeadlineFields,
  serverId: z.string().min(1),
  protocolVersion: z.enum(["auto", ...MCP_PROTOCOL_VERSIONS]),
});

conformance.post("/connection-check", async (c) => {
  try {
    const requestStartedAt = Date.now();
    const parsed = connectionCheckSchema.safeParse(await readRequestJson(c));
    if (!parsed.success)
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    const resolved = resolveServerConfig(
      c.mcpClientManager,
      parsed.data.serverId,
    );
    if ("error" in resolved) return c.json(resolved, 400);
    assertHttpSupported("protocol", resolved.config);
    const http = toHttpResolved(resolved.config as HttpServerConfig);
    return c.json(
      await checkConformanceConnection(
        {
          url: http.serverUrl,
          accessToken: http.accessToken,
          requestInit: { headers: http.customHeaders },
          credentialSource: (resolved.config as HttpServerConfig)
            .credentialSource,
          credentialHeaderNames: (resolved.config as HttpServerConfig)
            .credentialHeaderNames,
          ...(http.transport ? { baseFetch: http.transport } : {}),
        },
        parsed.data.protocolVersion,
      { requestStartedAt, signal: c.req.raw.signal, runTimeoutSeconds: parsed.data.runTimeoutSeconds, remainingRunTimeoutMs: parsed.data.remainingRunTimeoutMs },
      ),
    );
  } catch (error) {
    const unsupported = handleUnsupportedTransport(c, error);
    if (unsupported) return unsupported;
    reportRouteFailure("[Conformance Connection Check]", error, {
      source: "mcp.conformance.connection_check",
      hop: "user_server_hop",
    });
    return c.json({ error: "Could not check the server connection." }, 500);
  }
});

// ── POST /protocol ──────────────────────────────────────────────────────

const protocolSchema = z.object({
  ...conformanceDeadlineFields,
  serverId: z.string().min(1),
  /** Pin the run to one protocol version; absent ⇒ adopt the negotiated one. */
  protocolVersion: z.enum(MCP_PROTOCOL_VERSIONS).optional(),
  /** Run only these checks, as picked before Run; absent ⇒ all of them. */
  checkIds: conformanceCheckFields.protocolCheckIds,
  /** Run only this advice; absent ⇒ all of it, empty ⇒ none. */
  readinessIds: z.array(z.enum(MCP_READINESS_IDS)).optional(),
  /** Tools named as safe for the checks that must call one. */
  ...conformanceProbeFields,
});

conformance.post("/protocol", async (c) => {
  try {
    const requestStartedAt = Date.now();
    const body = await readRequestJson(c);
    const parsed = protocolSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? "Invalid request",
        },
        400,
      );
    }

    const resolved = resolveServerConfig(c.mcpClientManager, parsed.data.serverId);
    if ("error" in resolved) {
      return c.json({ success: false, ...resolved }, 400);
    }

    assertHttpSupported("protocol", resolved.config);
    const { result } = await runProtocolConformance({
      requestStartedAt,
      signal: c.req.raw.signal,
      runTimeoutSeconds: parsed.data.runTimeoutSeconds,
      remainingRunTimeoutMs: parsed.data.remainingRunTimeoutMs,
      ...toHttpResolved(resolved.config as HttpServerConfig),
      protocolVersion: parsed.data.protocolVersion,
      checkIds: parsed.data.checkIds,
      readinessIds: parsed.data.readinessIds,
      promptOverrides: parsed.data.promptOverrides,
      logProbe: parsed.data.logProbe,
      loggingCapabilityProbe: parsed.data.loggingCapabilityProbe,
      streamNotificationsProbe: parsed.data.streamNotificationsProbe,
      missingNameHeaderErrorCodeProbe:
        parsed.data.missingNameHeaderErrorCodeProbe,
      missingNameHeaderStatusProbe: parsed.data.missingNameHeaderStatusProbe,
      paramHeaderMismatchRejectedProbe:
        parsed.data.paramHeaderMismatchRejectedProbe,
      logLevelFilteringProbe: parsed.data.logLevelFilteringProbe,
      inputRequiredProbe: parsed.data.inputRequiredProbe,
      serverRequestsProbe: parsed.data.serverRequestsProbe,
      inputRequestKeysProbe: parsed.data.inputRequestKeysProbe,
      inputRequestKindsProbe: parsed.data.inputRequestKindsProbe,
      progressTokenFromActiveRequestProbe: parsed.data.progressTokenFromActiveRequestProbe,
      progressOnlyWhileInProgressProbe: parsed.data.progressOnlyWhileInProgressProbe,
      toolCallProbe: parsed.data.toolCallProbe,
      absentParamHeaderProbe: parsed.data.absentParamHeaderProbe,
      progressProbe: parsed.data.progressProbe,
    });
    return c.json({ success: true, result });
  } catch (error) {
    const unsupported = handleUnsupportedTransport(c, error);
    if (unsupported) return unsupported;
    reportRouteFailure("[Conformance Protocol]", error, {
      // Conformance probes EXIST to make a user's server misbehave. Paging
      // on that would be paging on the feature working.
      source: "mcp.conformance.protocol",
      hop: "user_server_hop",
    });
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

// ── POST /apps ──────────────────────────────────────────────────────────

const appsSchema = z.object({
  ...conformanceDeadlineFields,
  protocolVersion: z.enum(MCP_PROTOCOL_VERSIONS).optional(),
  serverId: z.string().min(1),
  ...appsRunFields,
});

conformance.post("/apps", async (c) => {
  try {
    const requestStartedAt = Date.now();
    const body = await readRequestJson(c);
    const parsed = appsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? "Invalid request",
        },
        400,
      );
    }

    const resolved = resolveServerConfig(c.mcpClientManager, parsed.data.serverId);
    if ("error" in resolved) {
      return c.json({ success: false, ...resolved }, 400);
    }

    // MCPClientManager stores `url` as a URL object; the SDK expects a string.
    const serverConfig = { ...resolved.config } as MCPServerConfig;
    if ("url" in serverConfig && serverConfig.url) {
      (serverConfig as any).url = String(serverConfig.url);
    }

    const { result } = await runAppsConformance({
      requestStartedAt,
      signal: c.req.raw.signal,
      runTimeoutSeconds: parsed.data.runTimeoutSeconds,
      remainingRunTimeoutMs: parsed.data.remainingRunTimeoutMs,
      ...serverConfig,
      protocolVersion: parsed.data.protocolVersion,
      ...appsRunSelection(parsed.data),
    });
    return c.json({ success: true, result });
  } catch (error) {
    reportRouteFailure("[Conformance Apps]", error, {
      // Conformance probes EXIST to make a user's server misbehave. Paging
      // on that would be paging on the feature working.
      source: "mcp.conformance.apps",
      hop: "user_server_hop",
    });
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

// ── POST /tasks ─────────────────────────────────────────────────────────

const tasksSchema = z.object({
  ...conformanceDeadlineFields,
  protocolVersion: z.enum(MCP_PROTOCOL_VERSIONS).optional(),
  serverId: z.string().min(1),
  /** Tool used to provoke a task; required on the extension wire, where tools
   *  carry no task metadata to pick from. */
  toolName: z.string().min(1).optional(),
  toolArguments: z.record(z.string(), z.unknown()).optional(),
  inputResponses: conformanceInputResponsesSchema,
  checkOverrides: conformanceCheckFields.tasksCheckOverrides,
  taskStep: taskStepSchema,
  pollTimeoutMs: z.number().int().positive().max(120_000).optional(),
  /** Run only these checks, as picked before Run; absent ⇒ all of them. */
  checkIds: conformanceCheckFields.tasksCheckIds,
  /** Report only this advice; absent ⇒ all of it, empty ⇒ none. */
  readinessIds: z.array(z.enum(MCP_TASKS_READINESS_IDS)).optional(),
});

conformance.post("/tasks", async (c) => {
  try {
    const requestStartedAt = Date.now();
    const body = await readRequestJson(c);
    const parsed = tasksSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? "Invalid request",
        },
        400,
      );
    }

    const { serverId, ...runOptions } = parsed.data;
    const resolved = resolveServerConfig(c.mcpClientManager, serverId);
    if ("error" in resolved) {
      return c.json({ success: false, ...resolved }, 400);
    }

    // MCPClientManager stores `url` as a URL object; the SDK expects a string.
    const serverConfig = { ...resolved.config } as MCPServerConfig;
    if ("url" in serverConfig && serverConfig.url) {
      (serverConfig as any).url = String(serverConfig.url);
    }

    const { result } = await runTasksConformance({
      requestStartedAt,
      signal: c.req.raw.signal,
      ...serverConfig,
      ...runOptions,
    });
    return c.json({ success: true, result });
  } catch (error) {
    reportRouteFailure("[Conformance Tasks]", error, {
      // Conformance probes EXIST to make a user's server misbehave. Paging
      // on that would be paging on the feature working.
      source: "mcp.conformance.tasks",
      hop: "user_server_hop",
    });
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

// ── POST /oauth/start ───────────────────────────────────────────────────

const oauthStartSchema = z.object({
  ...conformanceDeadlineFields,
  serverId: z.string().min(1),
  oauthProfile: oauthConformanceProfileSchema.optional(),
  callbackOrigin: z.string().optional(),
  /** Report only this advice; absent ⇒ all of it, empty ⇒ none. */
  readinessIds: z.array(z.enum(MCP_OAUTH_READINESS_IDS)).optional(),
  insufficientScopeProbe: oauthInsufficientScopeProbeSchema.optional(),
});

conformance.post("/oauth/start", async (c) => {
  try {
    const requestStartedAt = Date.now();
    const body = await readRequestJson(c);
    const parsed = oauthStartSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? "Invalid request",
        },
        400,
      );
    }

    const { serverId, oauthProfile, callbackOrigin, readinessIds } =
      parsed.data;
    const resolved = resolveServerConfig(c.mcpClientManager, serverId);
    if ("error" in resolved) {
      return c.json({ success: false, ...resolved }, 400);
    }

    assertHttpSupported("oauth", resolved.config);
    // A mock with sign-in is graded at its hosted address with no credential.
    const signInAddress = mockSignInAddressOf(resolved.config);
    const http = signInAddress
      ? { serverUrl: signInAddress, customHeaders: undefined, credentialBinding: undefined }
      : toHttpResolved(resolved.config as HttpServerConfig);

    if (!callbackOrigin) {
      return c.json(
        {
          success: false,
          error:
            "callbackOrigin is required to run OAuth conformance (browser redirect target)",
          code: "missingCallbackOrigin",
        },
        400,
      );
    }

    const result = await startOAuthConformance({
      requestStartedAt,
      runTimeoutSeconds: parsed.data.runTimeoutSeconds,
      remainingRunTimeoutMs: parsed.data.remainingRunTimeoutMs,
      defaultServerUrl: http.serverUrl,
      defaultCustomHeaders: http.customHeaders,
      credentialBinding: http.credentialBinding,
      redirectUrl: `${callbackOrigin.replace(/\/$/, "")}/oauth/callback/debug`,
      oauthProfile,
      readinessIds,
      insufficientScopeProbe: parsed.data.insufficientScopeProbe,
    });
    return c.json(result);
  } catch (error) {
    const unsupported = handleUnsupportedTransport(c, error);
    if (unsupported) return unsupported;
    reportRouteFailure("[Conformance OAuth Start]", error, {
      // Conformance probes EXIST to make a user's server misbehave. Paging
      // on that would be paging on the feature working.
      source: "mcp.conformance.oauth.start",
      hop: "user_server_hop",
    });
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

// ── POST /oauth/authorize ───────────────────────────────────────────────

const oauthAuthorizeSchema = z.object({
  sessionId: z.string().min(1),
  code: z.string().min(1),
  codeParameterCount: z.number().int().nonnegative().optional(),
  stateParameterCount: z.number().int().nonnegative().optional(),
  state: z.string().optional(),
  iss: z.string().optional(),
});

conformance.post("/oauth/authorize", async (c) => {
  try {
    const body = await readRequestJson(c);
    const parsed = oauthAuthorizeSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? "Invalid request",
        },
        400,
      );
    }

    const delivered = submitOAuthConformanceCode(parsed.data);
    if (!delivered) {
      return c.json(
        {
          success: false,
          error: OAUTH_SESSION_EXPIRED_MESSAGE,
        },
        404,
      );
    }
    return c.json({ success: true });
  } catch (error) {
    reportRouteFailure("[Conformance OAuth Authorize]", error, {
      // Unlike its siblings, this handler contacts nothing: it parses the
      // request and hands the code to a local conformance session. A failure
      // is our session bookkeeping.
      source: "mcp.conformance.oauth.authorize",
      hop: "mcpjam_internal",
    });
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

conformance.post("/oauth/cancel", async (c) => {
  const parsed = z.object({ sessionId: z.string().min(1) }).safeParse(await readRequestJson(c));
  if (!parsed.success) return c.json({ success: false, error: "Invalid session" }, 400);
  cancelOAuthConformance(parsed.data);
  return c.json({ success: true });
});

// ── POST /oauth/complete ────────────────────────────────────────────────

const oauthCompleteSchema = z.object({
  sessionId: z.string().min(1),
});

conformance.post("/oauth/complete", async (c) => {
  try {
    const body = await readRequestJson(c);
    const parsed = oauthCompleteSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? "Invalid request",
        },
        400,
      );
    }

    const result = await completeOAuthConformance(parsed.data);
    return c.json(result);
  } catch (error) {
    if (error instanceof OAuthConformanceSessionNotFoundError) {
      return c.json({ success: false, error: error.message }, 404);
    }
    if (error instanceof OAuthConformanceSessionFailedError) {
      return c.json({ success: false, error: error.message }, 500);
    }
    reportRouteFailure("[Conformance OAuth Complete]", error, {
      // Conformance probes EXIST to make a user's server misbehave. Paging
      // on that would be paging on the feature working.
      source: "mcp.conformance.oauth.complete",
      hop: "user_server_hop",
    });
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

// ── POST /readiness/:publisher ──────────────────────────────────────────

/**
 * The LOCAL, deterministic, free readiness grade.
 *
 * `includeLlmObservations` is deliberately absent from this schema rather than
 * accepted and refused. Model observations need a lease, a payer and a broker,
 * none of which a local run has — so the honest surface is one that cannot ask
 * for them, and a caller that wants them uses the hosted start endpoint. A
 * flag here would suggest the capability exists on this path and is merely
 * switched off.
 */
const readinessSchema = z.object({
  serverId: z.string().min(1),
  /**
   * The DECLARED submission shape, required for OpenAI.
   *
   * Never inferred: inference reads a forgotten package as "MCP-only", which
   * reports the package lane `not-applicable` — a missing input becoming a
   * clean bill of health.
   */
  submissionMode: z
    .enum([
      "skills-only",
      "mcp-only",
      "mcp-imported-skills",
      "mcp-uploaded-skills",
    ])
    .optional(),
});

conformance.post("/readiness/:publisher", async (c) => {
  const publisher = c.req.param("publisher");
  if (
    publisher !== "claude" &&
    publisher !== "openai" &&
    publisher !== "muse"
  ) {
    return c.json(
      { success: false, error: "publisher must be claude, openai or muse" },
      400,
    );
  }

  try {
    const body = await readRequestJson(c);
    const parsed = readinessSchema.safeParse(body);
    if (!parsed.success) {
      // One stable code for every shape rejection, so a caller can branch on
      // "my request was malformed" without parsing the human sentence. The
      // sentence names WHICH field; the code says only that the body lost at
      // the door, before any server was resolved or dialled.
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? "Invalid request",
          code: "invalidRequest",
        },
        400,
      );
    }
    if (publisher === "openai" && !parsed.data.submissionMode) {
      return c.json(
        {
          success: false,
          error:
            "An OpenAI readiness run must declare its submission mode; it is never inferred from the inputs supplied.",
          code: "submissionModeRequired",
        },
        400,
      );
    }

    const resolved = resolveServerConfig(
      c.mcpClientManager,
      parsed.data.serverId,
    );
    if ("error" in resolved) {
      return c.json({ success: false, ...resolved }, 400);
    }

    if (mockTransportOf(resolved.config)) {
      return c.json(
        {
          success: false,
          error:
            "Directory readiness grades a connector a host can reach, and a mock server is served only to you. Run it on the server the mock is based on.",
          code: "unsupportedTransport",
        },
        400,
      );
    }
    const support = canRunConformance("protocol", resolved.config);
    if (!support.supported) {
      // Readiness grades what a HOST would see, and every host in question
      // reaches a server over HTTP. A stdio server is not a connector these
      // directories can list, so this is a wrong-shape refusal rather than a
      // gap in the run.
      return c.json(
        {
          success: false,
          error:
            support.reason ??
            "Directory readiness grades HTTP connectors; this server uses a different transport.",
          code: "unsupportedTransport",
        },
        400,
      );
    }

    const http = toHttpResolved(resolved.config as HttpServerConfig);
    const { result } = await runLocalDirectoryReadiness({
      publisher,
      target: http.serverUrl,
      submissionMode: parsed.data.submissionMode,
      accessToken: http.accessToken,
      customHeaders: http.customHeaders,
      credentialBinding: http.credentialBinding,
    });
    return c.json({ success: true, result });
  } catch (error) {
    reportRouteFailure("[Conformance Readiness]", error, {
      // Readiness probes EXIST to find problems on a user's server. Paging on
      // that would be paging on the feature working.
      source: "mcp.conformance.readiness",
      hop: "user_server_hop",
    });
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

import eventsConformanceLocal from "./conformance-events.js";

conformance.route("/events", eventsConformanceLocal);

export default conformance;
