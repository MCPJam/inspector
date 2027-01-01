import { inheritConnectionOrigin, stampConnectionOrigin } from "@/lib/connection-origin";
import {
  serverCheckQueue,
  isServerCheckQueueError,
  ServerCheckQueueExhausted,
} from "@/lib/server-check-queue";
import { composeAbortSignals } from "@/lib/compose-abort-signals";
import { observeDesktopOperation } from "@/lib/desktop-diagnostics";
import {
  addConnectDiagnostics,
  connectErrorType,
  type ConnectFailureError,
} from "@/shared/connect-failure";
import { describeError } from "@mcpjam/sdk/browser";
import type {
  HttpServerConfig,
  MCPServerConfig,
  NormalizedError,
} from "@mcpjam/sdk/browser";
import type { LoggingLevel } from "@modelcontextprotocol/client";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { authFetch } from "@/lib/session-token";
import { HOSTED_MODE } from "@/lib/config";
import { takeOAuthFlowSummary } from "@/lib/oauth/flow-summary";
import { WebApiError } from "@/lib/apis/web/base";
import {
  validateHostedServer,
  type HostedServerValidateContext,
  type HostedServerValidateResponse,
} from "@/lib/apis/web/servers-api";
import {
  getHostedScenarioAccessVersion,
  getHostedScenarioId,
} from "@/lib/apis/web/context";
import { BootstrapNotReadyError } from "@/lib/app-ready";
import {
  readCredentialRefusal,
  withCredentialRefusal,
} from "@/lib/credential-refusal";
import type { ConnectionDefaults } from "@/shared/connection-defaults";
import {
  obtainStdioCommandApproval,
  readStdioCommandApprovalTerms,
} from "@/lib/stdio-command-approval";


/**
 * Extracts an OAuth access token from an HttpServerConfig's Authorization header.
 * Returns undefined if the config isn't an HTTP config or has no Bearer token.
 */
function extractOAuthToken(serverConfig: MCPServerConfig): string | undefined {
  const httpConfig = serverConfig as HttpServerConfig;
  const authHeader = (
    httpConfig?.requestInit?.headers as Record<string, string>
  )?.["Authorization"];
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.slice("Bearer ".length);
  }
  return undefined;
}

// Match the reducer's ErrorCard fallback without treating the route as the MCP server.
function bareInspectorError(message: string, inspectorStatus: number) {
  return { ...describeError(new Error(message)), inspectorStatus, inspectorOnly: true };
}

function normalizeHostedValidationError(error: unknown): string {
  if (error instanceof BootstrapNotReadyError) {
    return "Hosted project is still loading. Please try again in a moment.";
  }

  if (
    error instanceof Error &&
    error.message.startsWith("Hosted server not found")
  ) {
    return "Hosted server metadata is still syncing. Please retry.";
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return "Hosted validation failed";
}

function hostedValidationDiagnostics(
  error: unknown,
  message: string,
  dispatched: boolean,
  flow: "connect" | "reconnect",
) {
  if (error instanceof ServerCheckQueueExhausted) return error.normalized;
  if (error instanceof WebApiError) {
    if (error.normalized) {
      const normalized: ConnectFailureError = {
        ...error.normalized,
        inspectorStatus: error.status,
      };
      // Another request is refreshing the token. The route's 429 reached
      // the error card as a quota refusal before any upstream connection.
      const info = normalized.connectFailure;
      if (
        error.status === 429 &&
        error.code === "RATE_LIMITED" &&
        error.details?.oauthUnavailableReason === "refresh_in_progress" &&
        normalized.slug === "provider/quota" &&
        info?.step === "setup" &&
        !info.primaryAttempt &&
        !info.causeSlug &&
        info.upstreamStatus === undefined
      ) {
        normalized.inspectorOnly = true;
      }
      return normalized;
    }
    return readCredentialRefusal(error.details)
      ? undefined
      : inheritConnectionOrigin(error, bareInspectorError(message, error.status));
  }

  // Match the reducer on connect and resolveConnectFailureNormalized on
  // reconnect. They interpret ambiguous messages such as HTTP 429 differently.
  const fallback = {
    ...describeError(
      new Error(message),
      flow === "reconnect" ? { surface: "mcpServer" } : undefined,
    ),
    inspectorOnly: true,
  };
  return addConnectDiagnostics(fallback, () => ({
    step: dispatched ? "connect" : "setup",
    errorType: connectErrorType(error),
  }));
}

function buildHostedValidationContext(
  serverId: string,
  options?: {
    projectId?: string;
    serverName?: string;
    connectionDefaults?: ConnectionDefaults;
    queueSignal?: AbortSignal;
  },
): HostedServerValidateContext | undefined {
  if (!options?.projectId) return undefined;

  const scenarioId = getHostedScenarioId();
  return {
    projectId: options.projectId,
    serverId,
    ...(options.queueSignal ? { queueSignal: options.queueSignal } : {}),
    ...(options.serverName ? { serverName: options.serverName } : {}),
    ...(scenarioId ? { accessScope: "chat_v2" } : {}),
    ...(scenarioId ? { scenarioId } : {}),
    ...(scenarioId ? { accessVersion: getHostedScenarioAccessVersion() } : {}),
    // Surface the resolver-path `mcpProfile.initialize.*` pins to the
    // hosted validate request. Without this the hosted branch dropped
    // them silently: `connectionDefaults` was computed by
    // `buildResolverConnectionDefaults` in `use-server-state.ts` and
    // passed through `testConnection`/`reconnectServer`, but only the
    // local-resolver path forwarded it (`buildResolverBody`). Hosted
    // connects therefore always initialized with SDK defaults even
    // when the active host profile pinned an explicit clientInfo /
    // supportedProtocolVersions.
    ...(options.connectionDefaults?.clientInfo
      ? { clientInfo: options.connectionDefaults.clientInfo }
      : {}),
    ...(options.connectionDefaults?.supportedProtocolVersions &&
    options.connectionDefaults.supportedProtocolVersions.length > 0
      ? {
          supportedProtocolVersions:
            options.connectionDefaults.supportedProtocolVersions,
        }
      : {}),
    // mcpProtocolVersion — same drop-on-the-floor bug as clientInfo /
    // supportedProtocolVersions had before being plumbed here. Without
    // this, hosted connects ignored the client-level Stateless toggle
    // and always initialized via the legacy upstream Client.
    ...(options.connectionDefaults?.mcpProtocolVersion
      ? { mcpProtocolVersion: options.connectionDefaults.mcpProtocolVersion }
      : {}),
    // SEP-2243 mirroring knob — same plumb-or-drop-silently hazard as the
    // three above. Only `false` is ever set (see `ConnectionDefaults`).
    ...(options.connectionDefaults?.mirrorToolParamHeaders === false
      ? { mirrorToolParamHeaders: false }
      : {}),
    // Sibling conformance knobs — same plumb-or-drop-silently hazard.
    ...(options.connectionDefaults?.firstPageOnly === true
      ? { firstPageOnly: true }
      : {}),
    ...(options.connectionDefaults?.supportsMrtr === false
      ? { supportsMrtr: false }
      : {}),
    ...(options.connectionDefaults?.suppressListenChannel === true
      ? { suppressListenChannel: true }
      : {}),
    ...(options.connectionDefaults?.dropToolListChanged === true
      ? { dropToolListChanged: true }
      : {}),
    ...(options.connectionDefaults?.toolCallCancellation
      ? { toolCallCancellation: options.connectionDefaults.toolCallCancellation }
      : {}),
    ...oauthFlowSummaryField(options.serverName),
  };
}

/**
 * A just-finished OAuth flow's summary rides on the server's next connect
 * while `server-canvas` is on; the server drops it otherwise. With the flag
 * off the summary stays queued, because right after an OAuth redirect the
 * flag can still hold the evaluation from before the sign-in refresh.
 */
function oauthFlowSummaryField(serverName: string | undefined) {
  const canvasOn =
    isFeatureEnabled("server-canvas", { send_event: false }) === true;
  if (!canvasOn) return {};
  const oauthFlowSummary = takeOAuthFlowSummary(serverName);
  return oauthFlowSummary ? { oauthFlowSummary } : {};
}

async function safeValidateHostedServer(
  flow: "connect" | "reconnect",
  serverId: string,
  serverConfig: MCPServerConfig,
  hostedContext?: HostedServerValidateContext,
): Promise<
  HostedServerValidateResponse & {
    error?: string;
    normalized?: NormalizedError;
    oauthServerUrl?: string;
  }
> {
  // A queued check or a failed token lookup has not sent the validate request.
  let dispatched = false;
  try {
    const oauthToken = extractOAuthToken(serverConfig);
    return await validateHostedServer(
      serverId,
      oauthToken,
      serverConfig.capabilities as Record<string, unknown> | undefined,
      hostedContext,
      undefined,
      () => {
        dispatched = true;
      },
    );
  } catch (error) {
    if (hostedContext?.queueSignal?.aborted) throw hostedContext.queueSignal.reason;
    if (hostedContext?.queueSignal && isServerCheckQueueError(error)) throw error;
    const message = normalizeHostedValidationError(error);
    const normalized = hostedValidationDiagnostics(error, message, dispatched, flow);
    // Thread the tagged-401 escalation flag through so the hosted connect
    // path can detect "needs interactive OAuth" structurally, matching the
    // local envelope's top-level `oauthRequired`.
    const oauthRequired =
      error instanceof WebApiError &&
      error.details?.oauthRequired === true;
    // Where to sign in, when it is not the row's own address (a mock's hosted address).
    const oauthServerUrl =
      oauthRequired && typeof error.details?.serverUrl === "string"
        ? error.details.serverUrl
        : undefined;
    // Same threading for a saved credential the backend refused to release
    // (a moved server, or the org's export policy).
    const credentialRefusal =
      error instanceof WebApiError
        ? readCredentialRefusal(error.details)
        : null;
    return {
      success: false,
      error: message,
      ...(normalized ? { normalized } : {}),
      ...(oauthRequired ? { oauthRequired: true } : {}),
      ...(oauthServerUrl ? { oauthServerUrl } : {}),
      ...(credentialRefusal ? { credentialRefusal } : {}),
    };
  }
}

// Helper to add timeout to authFetch requests
async function authFetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number = 10000,
) {
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () =>
      controller.abort(
        new DOMException(
          `Connection attempt timed out after ${timeoutMs / 1000} seconds. The server may not exist or is not responding.`,
          "TimeoutError",
        ),
      ),
    timeoutMs,
  );
  const { signal, dispose } = composeAbortSignals(
    options.signal ? [options.signal, controller.signal] : [controller.signal],
  );
  try {
    return await authFetch(url, { ...options, signal });
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw error;
  } finally {
    dispose();
    clearTimeout(timeoutId);
  }
}

function buildResolverBody(
  serverId: string,
  options: {
    projectId: string;
    serverName?: string;
    connectionDefaults?: ConnectionDefaults;
    queueSignal?: AbortSignal;
  },
): Record<string, unknown> {
  return {
    projectId: options.projectId,
    serverId,
    ...(options.serverName ? { serverName: options.serverName } : {}),
    ...(options.connectionDefaults
      ? { connectionDefaults: options.connectionDefaults }
      : {}),
    ...oauthFlowSummaryField(options.serverName),
  };
}

// Only the network attempt owns a browser slot; OAuth interaction happens in
// the caller before entering this function or after it has settled.
async function localConnectionAttempt(
  url: string,
  body: Record<string, unknown>,
  queueSignal: AbortSignal | undefined,
  setStatus: (status: number) => void,
) {
  const execute = async (signal: AbortSignal) => {
    const metadata = serverCheckQueue.attemptMetadata(signal) ?? {
      requestId: crypto.randomUUID(),
      intent: "manual" as const,
    };
    const done = new AbortController();
    const { signal: promotionSignal, dispose } = composeAbortSignals([
      signal,
      done.signal,
    ]);
    const detach = serverCheckQueue.bindPromotion(signal, async () => {
      try {
        while (!promotionSignal.aborted) {
          const response = await authFetch("/api/mcp/servers/checks/promote", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ requestId: metadata.requestId }),
            signal: promotionSignal,
          });
          if (!response.ok)
            throw new Error("Could not prioritize this connection");
          const result = await response.json();
          if (result.state !== "expired") return;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      } catch (error) {
        if (!done.signal.aborted) throw error;
      }
    });
    try {
      const response = await authFetchWithTimeout(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, _serverCheck: metadata }),
          signal,
        },
        50_000,
      );
      setStatus(response.status);
      const result = await response.json();
      if (!response.ok) {
        if (result.normalized && typeof result.normalized === "object") {
          result.normalized.inspectorStatus = response.status;
          stampConnectionOrigin(url, response, result.normalized);
        } else if (typeof result.error === "string" && result.error && !readCredentialRefusal(result)) {
          result.normalized = bareInspectorError(result.error, response.status);
        }
        const error = new WebApiError(
          response.status,
          result.code ?? null,
          result.error ?? "Connection failed",
          result.normalized,
          result.details,
        );
        error.retryAfterMs =
          Number(response.headers?.get("Retry-After") ?? 2) * 1000;
        if (isServerCheckQueueError(error)) throw error;
      }
      // Read again, not from `metadata`: a click that marked this job manual
      // mid-flight (`markManual`) must be able to ask for an approval.
      const intent =
        serverCheckQueue.attemptMetadata(signal)?.intent ?? metadata.intent;
      return { result, intent };
    } finally {
      done.abort();
      detach();
      dispose();
    }
  };
  if (queueSignal) return execute(queueSignal);
  return serverCheckQueue.run(
    {
      projectId: String(body.projectId),
      serverName: String(body.serverName ?? body.serverId),
      identity: JSON.stringify(body.connectionDefaults ?? {}),
    },
    execute,
  );
}

// A connect the device has not yet approved (a project stdio server's
// command) is refused with the terms it would run. The dialog runs
// BETWEEN attempts, never inside one: an attempt holds a browser slot in the
// check queue, and a dialog must not hold it (a caller that passes its own
// `queueSignal` still holds ITS slot while the dialog is open). Auto-connect
// never prompts: the card shows the refusal, and the user's own Connect click
// (or an eval Start) is what asks. Bounded because a command edited between
// the approval and the retry is refused again with new terms.
const MAX_STDIO_APPROVAL_ROUNDS = 3;

async function localConnectionRequest(
  url: string,
  body: Record<string, unknown>,
  queueSignal: AbortSignal | undefined,
  setStatus: (status: number) => void,
) {
  for (let round = 0; ; round++) {
    const { result, intent } = await localConnectionAttempt(
      url,
      body,
      queueSignal,
      setStatus,
    );
    const terms =
      intent === "manual" && round < MAX_STDIO_APPROVAL_ROUNDS
        ? readStdioCommandApprovalTerms(result)
        : null;
    if (!terms) return result;
    const approved = await obtainStdioCommandApproval({
      projectId: String(body.projectId),
      serverName: String(body.serverName ?? body.serverId),
      terms,
    });
    if (!approved) return result;
  }
}

export async function testConnection(
  serverConfig: MCPServerConfig,
  serverId: string,
  options?: {
    projectId?: string;
    serverName?: string;
    connectionDefaults?: ConnectionDefaults;
    queueSignal?: AbortSignal;
  },
) {
  return observeDesktopOperation("connect", async (setStatus) => {
    if (HOSTED_MODE) {
      return withCredentialRefusal(
        await safeValidateHostedServer(
          "connect",
          serverId,
          serverConfig,
          buildHostedValidationContext(serverId, options),
        ),
        options?.serverName,
      );
    }

    if (!options?.projectId) {
      throw new Error(
        "projectId is required for testConnection in local mode (server must be synced to Convex first)",
      );
    }

    const body = buildResolverBody(serverId, {
      projectId: options.projectId,
      serverName: options.serverName,
      connectionDefaults: options.connectionDefaults,
    });

    return withCredentialRefusal(
      await localConnectionRequest("/api/mcp/connect", body, options.queueSignal, setStatus),
      options.serverName,
    );
  });
}

export async function deleteServer(serverId: string) {
  if (HOSTED_MODE) {
    void serverId;
    return { success: true };
  }

  const res = await authFetch(
    `/api/mcp/servers/${encodeURIComponent(serverId)}`,
    {
      method: "DELETE",
    },
  );
  return res.json();
}

export async function disconnectAllRuntimeServers() {
  if (HOSTED_MODE) {
    return { success: true, servers: [] };
  }

  const result = await listServers();
  if (!result?.success || !Array.isArray(result.servers)) {
    return result;
  }

  const listedServers = result.servers as Array<{
    id?: unknown;
    name?: unknown;
  }>;
  const serverIds: string[] = listedServers.reduce(
    (ids: string[], server) => {
      if (typeof server.id === "string" && server.id) {
        ids.push(server.id);
      } else if (typeof server.name === "string" && server.name) {
        ids.push(server.name);
      }
      return ids;
    },
    [] as string[],
  );

  const disconnectResults = await Promise.allSettled(
    serverIds.map((serverId) => deleteServer(serverId)),
  );
  const failures = disconnectResults.filter((disconnectResult) => {
    if (disconnectResult.status === "rejected") {
      return true;
    }
    return disconnectResult.value?.success === false;
  });

  return {
    success: failures.length === 0,
    servers: result.servers,
    ...(failures.length > 0
      ? { error: `Failed to disconnect ${failures.length} server(s)` }
      : {}),
  };
}

export async function listServers() {
  if (HOSTED_MODE) {
    return { success: true, servers: [] };
  }

  const res = await authFetch("/api/mcp/servers");
  return res.json();
}

export async function reconnectServer(
  serverId: string,
  serverConfig: MCPServerConfig,
  options?: {
    projectId?: string;
    serverName?: string;
    connectionDefaults?: ConnectionDefaults;
    queueSignal?: AbortSignal;
  },
) {
  return observeDesktopOperation("reconnect", async (setStatus) => {
    if (HOSTED_MODE) {
      return withCredentialRefusal(
        await safeValidateHostedServer(
          "reconnect",
          serverId,
          serverConfig,
          buildHostedValidationContext(serverId, options),
        ),
        options?.serverName,
      );
    }

    if (!options?.projectId) {
      throw new Error(
        "projectId is required for reconnectServer in local mode (server must be synced to Convex first)",
      );
    }

    const body = buildResolverBody(serverId, {
      projectId: options.projectId,
      serverName: options.serverName,
      connectionDefaults: options.connectionDefaults,
    });

    return withCredentialRefusal(
      await localConnectionRequest("/api/mcp/servers/reconnect", body, options.queueSignal, setStatus),
      options.serverName,
    );
  });
}

export async function getInitializationInfo(serverId: string) {
  if (HOSTED_MODE) {
    // In hosted mode, init info is returned inline from /validate.
    // This fallback only runs if the validate response lacked initInfo.
    return { success: true, initInfo: null };
  }

  const res = await authFetch(
    `/api/mcp/servers/init-info/${encodeURIComponent(serverId)}`,
  );
  return res.json();
}

export async function setServerLoggingLevel(
  serverId: string,
  // `null` opts out of the modern per-request mechanism (absent `_meta` key
  // on the wire). Not meaningful for the legacy `logging/setLevel`
  // mechanism — the server route rejects it there.
  level: LoggingLevel | null,
) {
  if (HOSTED_MODE) {
    void serverId;
    void level;
    return {
      success: false,
      error: "Changing the server logging level isn’t available in MCPJam’s hosted web app. To use it, run npx @mcpjam/inspector@latest on your computer or use the MCPJam desktop app.",
    };
  }

  const res = await authFetch("/api/mcp/log-level", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverId, level }),
  });
  return res.json();
}
