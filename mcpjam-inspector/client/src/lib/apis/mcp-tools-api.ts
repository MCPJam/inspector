import type {
  CallToolResult,
  ElicitRequest,
  ElicitResult,
  ListToolsResult,
} from "@modelcontextprotocol/client";
import type {
  MCPTask,
  NormalizedError,
  TaskOptions,
} from "@mcpjam/sdk/browser";
import { isNormalizedError } from "@mcpjam/sdk/browser";
import type { SerializedModelRequestTool } from "@/shared/model-request-payload";
import { authFetch } from "@/lib/session-token";
import { HostedMrtrTerminalError } from "@/lib/apis/web/mrtr-api";
import { WebApiError } from "@/lib/apis/web/base";
import {
  executeHostedTool,
  listHostedTools,
  listHostedToolsMulti,
} from "@/lib/apis/web/tools-api";
import { resolveHostedServerId } from "@/lib/apis/web/context";
import { isHostedMode, runByMode } from "@/lib/apis/mode-client";
import { attachToolMetadata } from "@/lib/apis/tool-metadata";
import {
  McpRequestError,
  authChallengeFromError,
  parseAuthChallenge,
  parseInsufficientScopeChallenge,
  type AuthChallengeSignal,
  type InsufficientScopeChallenge,
} from "@/lib/apis/insufficient-scope";
import type { ToolSecuritySchemeResolution } from "@mcpjam/sdk/browser";
import { reportPossiblyOurFailure } from "@/lib/error-reporting";
import { toolsSessionHeaders } from "@/lib/apis/tool-execution-session";

/** SEP-2549 cache-serve provenance (§11.2) — present ONLY on an actual hit. */
export type ServedFromCache = { ageMs: number };

export type ListToolsResultWithMetadata = ListToolsResult & {
  toolsMetadata?: Record<string, Record<string, any>>;
  tokenCount?: number;
  tokenCountError?: string;
  servedFromCache?: ServedFromCache;
};

export type ToolServerMap = Record<string, string>;

export type { TaskOptions };
export { attachToolMetadata };

// Re-export SDK type for task data
export type TaskData = MCPTask;

export type ToolExecutionResponse =
  | {
      status: "completed";
      result: CallToolResult;
      durationMs?: number;
      /**
       * A ChatGPT-style sign-in challenge on this completed result
       * (`_meta["mcp/www_authenticate"]`), parsed and stamped server-side with
       * the connection's effective auth method. The only input the sign-in
       * gate reads for a completed result: the browser never parses the
       * result itself for this.
       */
      authChallenge?: AuthChallengeSignal;
      /**
       * The challenged tool's `securitySchemes`, as the server resolved them
       * (the upstream client strips the field, so only the server sees it).
       * Present only beside `authChallenge`.
       */
      toolSecuritySchemes?: ToolSecuritySchemeResolution;
    }
  | {
      status: "failed";
      error: string;
      normalized?: NormalizedError;
      durationMs?: number;
      insufficientScope?: ToolInsufficientScopeChallenge;
      authChallenge?: AuthChallengeSignal;
    }
  | {
      status: "elicitation_required";
      executionId: string;
      requestId: string;
      request: ElicitRequest["params"];
      timestamp: string;
      durationMs?: number;
    }
  | {
      status: "task_created";
      wire?: "legacy" | "extension";
      task: TaskData;
      durationMs?: number;
      // Optional string for LLM hosts to return as immediate tool result while task executes
      // Per MCP Tasks spec (2025-11-25): io.modelcontextprotocol/model-immediate-response in _meta
      modelImmediateResponse?: string;
    }
  | {
      error: string;
      /**
       * When the error originated from a hosted route that carried a
       * describe-error block, surface it so consumers can render an
       * ErrorCard directly without re-classifying from `error`.
       */
      normalized?: NormalizedError;
      /**
       * SEP-2350 step-up: present when the tool call failed with a runtime
       * `403 insufficient_scope`. The server transport surfaces the
       * `WWW-Authenticate` challenge as an `InsufficientScopeError`, which the
       * `/tools/execute` route serializes onto `mcpError.insufficientScope`.
       * Consumers pass `requiredScope` into the client step-up
       * re-authorization (union of previously-requested and challenged scopes,
       * bounded per session). Untrusted resource-server input — treat as such
       * when rendering.
       */
      insufficientScope?: ToolInsufficientScopeChallenge;
      /**
       * A sign-in challenge (HTTP 401 on this call, or a 403 step-up), stamped
       * server-side with the connection's effective auth method.
       */
      authChallenge?: AuthChallengeSignal;
      /** The HTTP status of the failed request, when one was received. */
      status?: number;
      /** The server delivered a terminal tool failure in the response HTTP. */
      terminalExecutionFailure?: boolean;
    };

export type ToolExecutionResultResponse =
  | Extract<ToolExecutionResponse, { status: "completed" | "failed" }>
  | { status: "result_too_large"; maxBytes: number; durationMs: number }
  | { status: "result_unavailable" };

// SEP-2350 challenge plumbing now lives in the surface-agnostic
// `insufficient-scope` module (shared by tools / resources / prompts). Re-export
// here under the original names so existing importers stay green.
export type ToolInsufficientScopeChallenge = InsufficientScopeChallenge;
export { parseInsufficientScopeChallenge };

export async function listTools({
  serverId,
  modelId,
  cursor,
  refresh,
}: {
  serverId?: string | undefined;
  modelId?: string | undefined;
  cursor?: string | undefined;
  /** SEP-2549: force a live refetch, bypassing any still-fresh cached entry. */
  refresh?: boolean | undefined;
}): Promise<ListToolsResultWithMetadata> {
  return runByMode({
    hosted: async () => {
      if (!serverId) {
        throw new Error("serverId is required in hosted mode");
      }
      // Hosted direct-ops always bypass the response cache server-side, so
      // there's never a `servedFromCache` to surface here.
      return attachToolMetadata(await listHostedTools({
        serverNameOrId: serverId,
        modelId,
        cursor,
      }));
    },
    local: async () => {
      const res = await authFetch("/api/mcp/tools/list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverId, modelId, cursor, refresh }),
      });
      let body: any = null;
      try {
        body = await res.json();
      } catch {}
      if (!res.ok) {
        const message = body?.error || `List tools failed (${res.status})`;
        const code = typeof body?.code === "string" ? body.code : null;
        // Preserve the backend-attached describer block. Throwing a plain
        // `Error(message)` here used to strip `normalized`, forcing the UI
        // catch to fall back to client-side classification from just the
        // message string and producing a less specific ErrorCard.
        const normalized =
          body && typeof body.normalized === "object" && body.normalized
            ? (body.normalized as NormalizedError)
            : undefined;
        throw new WebApiError(res.status, code, message, normalized);
      }
      return attachToolMetadata(body as ListToolsResultWithMetadata);
    },
  });
}

export type ListToolsForServersResult = {
  /** Keyed by the server name or id the caller passed. */
  results: Record<string, ListToolsResultWithMetadata>;
  /**
   * The error each failed server's listing threw, keyed the same way: a
   * `WebApiError` in both modes for a failure the server answered (hosted
   * rebuilds it from the batch's per-server status, code, message, details
   * and retry delay), or a name the context could not resolve. Kept as an
   * error, not a message, so `getToolsMetadata` can rethrow what a
   * single-server call would have.
   */
  errors: Record<string, unknown>;
};

/**
 * `tools/list` for a server set.
 *
 * Hosted mode sends ONE request. The passthrough limiter counts requests per
 * session token, and a 65-server workspace met it on every cold load while
 * each hook listed its servers one by one (PLB-158). Local mode keeps a
 * request per server: it has no such limit, and `/api/mcp/tools/list` resolves
 * ids and cache modes per server. Hosted listings always read the live surface
 * (see `listTools`), so `refresh` only reaches the local route.
 */
export async function listToolsForServers(
  serverIds: string[],
  options: { modelId?: string; refresh?: boolean } = {},
): Promise<ListToolsForServersResult> {
  return runByMode({
    hosted: async () => {
      // Resolve first, so a name the context does not know fails on its own,
      // as it did when each server was its own request, instead of failing
      // the batch. The route keys its answer by hosted server id; callers
      // think in the names they passed, and two names can share an id.
      const namesByHostedId: Record<string, string[]> = {};
      const errors: Record<string, unknown> = {};
      for (const serverId of serverIds) {
        try {
          const hostedId = resolveHostedServerId(serverId);
          (namesByHostedId[hostedId] ??= []).push(serverId);
        } catch (error) {
          errors[serverId] = error;
        }
      }
      const results: Record<string, ListToolsResultWithMetadata> = {};
      const resolvable = Object.values(namesByHostedId).flat();
      if (resolvable.length === 0) {
        return { results, errors };
      }

      // One request, whatever each server answers: the route authorizes and
      // lists each server on its own and reports a refused or failed one in
      // `errors`, so a throw here is the request's own failure.
      const body = await listHostedToolsMulti({
        serverNamesOrIds: resolvable,
        modelId: options.modelId,
      });
      for (const [hostedId, result] of Object.entries(
        (body?.results ?? {}) as Record<string, ListToolsResultWithMetadata>,
      )) {
        const attached = attachToolMetadata(result);
        for (const name of namesByHostedId[hostedId] ?? [hostedId]) {
          results[name] = attached;
        }
      }
      for (const [hostedId, failure] of Object.entries(
        (body?.errors ?? {}) as Record<
          string,
          {
            status: number;
            code: string;
            message: string;
            details?: Record<string, unknown>;
            retryAfterSeconds?: number;
          }
        >,
      )) {
        const error = new WebApiError(
          failure.status,
          failure.code,
          failure.message,
          undefined,
          failure.details,
        );
        if (failure.retryAfterSeconds !== undefined) {
          error.retryAfterMs = Math.max(0, failure.retryAfterSeconds * 1000);
        }
        for (const name of namesByHostedId[hostedId] ?? [hostedId]) {
          errors[name] = error;
        }
      }
      return { results, errors };
    },
    local: async () => {
      const results: Record<string, ListToolsResultWithMetadata> = {};
      const errors: Record<string, unknown> = {};
      await Promise.all(
        serverIds.map(async (serverId) => {
          try {
            results[serverId] = await listTools({
              serverId,
              modelId: options.modelId,
              refresh: options.refresh,
            });
          } catch (error) {
            errors[serverId] = error;
          }
        }),
      );
      return { results, errors };
    },
  });
}

/**
 * Narrow the server's `authChallenge` envelope on a completed result, and drop
 * a malformed one rather than let it reach the sign-in gate.
 */
function narrowCompletedAuthChallenge(
  response: ToolExecutionResponse,
): ToolExecutionResponse {
  if (
    !response ||
    typeof response !== "object" ||
    !("status" in response) ||
    response.status !== "completed" ||
    !("authChallenge" in response)
  ) {
    return response;
  }
  const { authChallenge: raw, toolSecuritySchemes: rawSchemes, ...rest } =
    response;
  const authChallenge = parseAuthChallenge(raw);
  if (!authChallenge) return rest;
  const toolSecuritySchemes = narrowToolSecuritySchemes(rawSchemes);
  return {
    ...rest,
    authChallenge,
    ...(toolSecuritySchemes ? { toolSecuritySchemes } : {}),
  };
}

const TOOL_SECURITY_SCHEME_SOURCES = new Set([
  "tool",
  "tool-meta",
  "server-default",
  "unresolved",
  "none",
]);

/** Shape-check the server's scheme resolution; anything else is unresolved. */
function narrowToolSecuritySchemes(
  raw: unknown,
): ToolSecuritySchemeResolution | undefined {
  if (raw === undefined) return undefined;
  const value = raw as { source?: unknown; schemes?: unknown };
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.source !== "string" ||
    !TOOL_SECURITY_SCHEME_SOURCES.has(value.source) ||
    !Array.isArray(value.schemes)
  ) {
    return { schemes: [], source: "unresolved" };
  }
  return {
    source: value.source as ToolSecuritySchemeResolution["source"],
    schemes: value.schemes
      .filter(
        (scheme): scheme is { type: string; scopes?: unknown } =>
          !!scheme &&
          typeof scheme === "object" &&
          typeof (scheme as { type?: unknown }).type === "string",
      )
      .map((scheme) => ({
        type: scheme.type,
        ...(Array.isArray(scheme.scopes)
          ? {
              scopes: scheme.scopes.filter(
                (scope): scope is string => typeof scope === "string",
              ),
            }
          : {}),
      })),
  };
}

export async function executeToolApi(
  serverId: string,
  toolName: string,
  parameters: Record<string, unknown>,
  taskOptions?: TaskOptions,
  allowTaskResult?: boolean,
  onRequest?: (phase: "dispatch" | "cancelled") => void,
): Promise<ToolExecutionResponse> {
  const onDispatch = onRequest && (() => onRequest("dispatch"));
  return runByMode({
    hosted: async () => {
      try {
        return narrowCompletedAuthChallenge(
          (await executeHostedTool({
            serverNameOrId: serverId,
            toolName,
            parameters,
            taskOptions: taskOptions as Record<string, unknown> | undefined,
            allowTaskResult,
            ...(onDispatch && { onDispatch }),
          })) as ToolExecutionResponse,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof HostedMrtrTerminalError && error.outcome === "cancelled") {
          onRequest?.("cancelled");
        }
        // This catch swallows the throw into a `{error}` result, so nothing
        // downstream ever reports it.
        reportPossiblyOurFailure(error, {
          source: "execute_tool_hosted",
          extra: { toolName },
        });
        // Validate the WebApiError-attached block with the shared SDK
        // shape guard before forwarding it. Without this a partial
        // payload (older server, schema drift, proxy mangling) would
        // reach ResultsPanel as `normalizedError` and shadow the real
        // `error` string at render (renderer prefers normalizedError).
        const normalized =
          error instanceof WebApiError && isNormalizedError(error.normalized)
            ? error.normalized
            : undefined;
        // Hosted step-up challenge, if the route forwarded one on `details`
        // (the WebRouteError `details` block WebApiError carries). Best-effort:
        // omitted when the hosted serializer sends none.
        const insufficientScope =
          error instanceof WebApiError
            ? parseInsufficientScopeChallenge(
                (error.details as any)?.insufficientScope,
              )
            : undefined;
        const authChallenge = authChallengeFromError(error);
        return {
          error: message,
          ...(normalized ? { normalized } : {}),
          ...(insufficientScope ? { insufficientScope } : {}),
          ...(authChallenge ? { authChallenge } : {}),
          ...(error instanceof WebApiError ? { status: error.status } : {}),
        };
      }
    },
    local: async () => {
      const res = await authFetch("/api/mcp/tools/execute", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...toolsSessionHeaders(),
        },
        body: JSON.stringify({
          serverId,
          toolName,
          parameters,
          taskOptions,
          allowTaskResult,
        }),
        ...(onDispatch && { onDispatch }),
      });
      let body: any = null;
      try {
        body = await res.json();
      } catch {}
      if (!res.ok) {
        // Surface server-provided error message if present, plus the
        // server-attached describe-error block if it came back (the
        // jsonError helper in /api/mcp/tools/execute always populates it).
        const message = body?.error || `Execute tool failed (${res.status})`;
        // Shape-validate before forwarding — same rationale as the
        // hosted catch above. Bare `typeof === "object"` is not enough.
        const normalized = isNormalizedError(body?.normalized)
          ? (body.normalized as NormalizedError)
          : undefined;
        // SEP-2350: surface the step-up challenge the /tools/execute route
        // serialized onto `mcpError.insufficientScope` for a runtime
        // `403 insufficient_scope`, so consumers can drive union-scope re-auth.
        const insufficientScope = parseInsufficientScopeChallenge(
          body?.mcpError?.insufficientScope,
        );
        const authChallenge = parseAuthChallenge(
          body?.mcpError?.authChallenge,
        );
        return {
          error: message,
          ...(normalized ? { normalized } : {}),
          ...(insufficientScope ? { insufficientScope } : {}),
          ...(authChallenge ? { authChallenge } : {}),
          status: res.status,
        } as ToolExecutionResponse;
      }

      // Server now returns { status: "task_created", task: { taskId, ... } } for task-augmented requests
      // per MCP Tasks spec (2025-11-25)
      return narrowCompletedAuthChallenge(body as ToolExecutionResponse);
    },
  });
}

export async function callTool(
  serverId: string,
  toolName: string,
  parameters: Record<string, unknown>,
  options?: {
    /**
     * Told about a sign-in challenge on a COMPLETED result (a ChatGPT-style
     * `_meta` challenge), with the tool's schemes as the server resolved them.
     * The result is still returned unchanged. A failed call's challenge rides
     * on the thrown `McpRequestError` instead.
     */
    onResultAuthChallenge?: (
      challenge: AuthChallengeSignal,
      schemes: ToolSecuritySchemeResolution | undefined,
    ) => void;
  },
): Promise<CallToolResult> {
  const response = await executeToolApi(serverId, toolName, parameters);

  if ("error" in response) {
    // Keeps the challenges (step-up and sign-in) the failure carried, so a
    // widget call's host chrome can react to them; the iframe still receives
    // an ordinary error.
    throw new McpRequestError(response.error, {
      insufficientScope:
        "insufficientScope" in response ? response.insufficientScope : undefined,
      authChallenge:
        "authChallenge" in response ? response.authChallenge : undefined,
      status: typeof response.status === "number" ? response.status : undefined,
    });
  }

  if (response.status === "elicitation_required") {
    throw new Error(
      "Tool execution requires elicitation, which is not supported in the emulator yet.",
    );
  }

  if (response.status === "completed" && response.authChallenge) {
    options?.onResultAuthChallenge?.(
      response.authChallenge,
      response.toolSecuritySchemes,
    );
  }

  return (response as { result: CallToolResult }).result;
}

export async function respondToElicitationApi(
  executionId: string,
  requestId: string,
  response: ElicitResult,
): Promise<ToolExecutionResponse> {
  if (isHostedMode()) {
    return {
      error: "Responding to server input requests isn’t available in MCPJam’s hosted web app. To use it, run npx @mcpjam/inspector@latest on your computer or use the MCPJam desktop app.",
    };
  }

  const res = await authFetch("/api/mcp/tools/respond", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ executionId, requestId, response }),
  });
  let body: any = null;
  try {
    body = await res.json();
  } catch {}
  if (!res.ok) {
    const message = body?.error || `Respond failed (${res.status})`;
    // SEP-2350: an elicitation-resume can ALSO fail with a runtime
    // `403 insufficient_scope` (the widened-scope call happens after the
    // elicitation round-trip). The `/respond` route serializes the same
    // `mcpError.insufficientScope` / `normalized` blocks as `/execute`, so
    // mirror that narrowing here — otherwise the challenge is dropped and the
    // resume path can never drive a step-up.
    const normalized = isNormalizedError(body?.normalized)
      ? (body.normalized as NormalizedError)
      : undefined;
    const insufficientScope = parseInsufficientScopeChallenge(
      body?.mcpError?.insufficientScope,
    );
    const authChallenge = parseAuthChallenge(body?.mcpError?.authChallenge);
    const terminalExecutionFailure =
      res.headers.get("x-mcp-tools-terminal-failure") === "true";
    return {
      error: message,
      ...(normalized ? { normalized } : {}),
      ...(insufficientScope ? { insufficientScope } : {}),
      ...(authChallenge ? { authChallenge } : {}),
      ...(terminalExecutionFailure ? { terminalExecutionFailure: true } : {}),
      status: res.status,
    } as ToolExecutionResponse;
  }
  return body as ToolExecutionResponse;
}

export async function getToolElicitationStatusApi(
  executionId: string,
  requestId: string,
): Promise<{ pending: boolean }> {
  if (isHostedMode()) return { pending: false };

  const res = await authFetch(
    `/api/mcp/tools/execution/${encodeURIComponent(executionId)}/elicitation/${encodeURIComponent(requestId)}/status`,
    { headers: toolsSessionHeaders() },
  );
  if (!res.ok) {
    throw new WebApiError(
      res.status,
      null,
      "Couldn't check the tool request status. Reconnect to retry.",
    );
  }
  const body = (await res.json()) as { pending?: unknown };
  return { pending: body.pending === true };
}

export async function getToolExecutionResultApi(
  executionId: string,
  signal?: AbortSignal,
): Promise<
  | ToolExecutionResultResponse
  | { status: "pending" }
  | null
> {
  if (isHostedMode()) return null;

  const res = await authFetch(
    `/api/mcp/tools/execution/${encodeURIComponent(executionId)}/result`,
    { headers: toolsSessionHeaders(), ...(signal ? { signal } : {}) },
  );
  if (res.status === 202) return { status: "pending" };
  if (res.status === 404) return { status: "result_unavailable" };
  if (!res.ok) {
    throw new WebApiError(
      res.status,
      null,
      "Couldn't retrieve the tool result. The tool may have completed; reconnect to check the existing result.",
    );
  }
  const invalidResultResponse = () =>
    new WebApiError(
      res.status,
      null,
      "Couldn't retrieve the tool result. The tool may have completed; reconnect to check the existing result.",
    );
  let response: unknown;
  try {
    response = await res.json();
  } catch {
    throw invalidResultResponse();
  }
  if (!response || typeof response !== "object" || !("status" in response)) {
    throw invalidResultResponse();
  }
  const body = response as Record<string, unknown>;
  if (body.status === "pending") return { status: "pending" };
  if (body.status === "completed" && body.result && typeof body.result === "object") {
    return narrowCompletedAuthChallenge(
      body as ToolExecutionResponse,
    ) as Extract<ToolExecutionResultResponse, { status: "completed" }>;
  }
  if (body.status === "failed" && typeof body.error === "string") {
    const normalized = isNormalizedError(body.normalized)
      ? body.normalized
      : undefined;
    const insufficientScope = parseInsufficientScopeChallenge(
      body.insufficientScope,
    );
    const authChallenge = parseAuthChallenge(body.authChallenge);
    return {
      status: "failed",
      error: body.error,
      ...(typeof body.durationMs === "number"
        ? { durationMs: body.durationMs }
        : {}),
      ...(normalized ? { normalized } : {}),
      ...(insufficientScope ? { insufficientScope } : {}),
      ...(authChallenge ? { authChallenge } : {}),
    };
  }
  if (
    body.status === "result_too_large" &&
    typeof body.maxBytes === "number" &&
    typeof body.durationMs === "number"
  ) {
    return {
      status: "result_too_large",
      maxBytes: body.maxBytes,
      durationMs: body.durationMs,
    };
  }
  throw invalidResultResponse();
}

export interface ToolsMetadataAggregate {
  metadata: Record<string, Record<string, any>>;
  /** Bare-name → serverId. Collision-prone (last-seen wins) — see `scopedMetadata` for unambiguous lookups. */
  toolServerMap: ToolServerMap;
  /** `${serverId}:${toolName}` → metadata. Multi-server collision-safe. */
  scopedMetadata: Record<string, Record<string, unknown>>;
  /** Bare tool names that appear on more than one server. */
  collidingToolNames: string[];
  tokenCounts: Record<string, number> | null;
  tokenCountErrors: Record<string, string> | null;
  /**
   * Tool schemas advertised to the model (name + description + inputSchema),
   * keyed by bare tool name. Used by the Raw view when rendering rehydrated
   * sessions that never replayed `request_payload`. Last-seen wins on name
   * collisions, mirroring `toolServerMap`.
   */
  serializedTools: Record<string, SerializedModelRequestTool>;
}

export function getToolServerId(
  toolName: string,
  map: ToolServerMap,
): string | undefined {
  return map[toolName];
}

export function scopedToolKey(serverId: string, toolName: string): string {
  return `${serverId}:${toolName}`;
}

export async function getToolsMetadata(
  serverIds: string[],
  modelId?: string,
): Promise<ToolsMetadataAggregate> {
  const aggregate: ToolsMetadataAggregate = {
    metadata: {},
    toolServerMap: {},
    scopedMetadata: {},
    collidingToolNames: [],
    tokenCounts: modelId ? {} : null,
    tokenCountErrors: modelId ? {} : null,
    serializedTools: {},
  };
  // Track which servers have seen each tool name so we can surface collisions
  // to callers (e.g. the Playground tools pane uses this to disambiguate via
  // a server badge).
  const seenOn = new Map<string, Set<string>>();

  const { results, errors } = await listToolsForServers(serverIds, {
    modelId,
  });
  // One failing server still fails the whole aggregate, with the error its
  // own request would have thrown, as it did when each server was its own
  // request: the chat clears every tool on this error rather than offering
  // the model a partial set, and reads the status off it.
  const failed = Object.values(errors)[0];
  if (failed !== undefined) {
    throw failed;
  }

  for (const [serverId, data] of Object.entries(results)) {
    const toolsMetadata = data.toolsMetadata ?? {};

    for (const [toolName, meta] of Object.entries(toolsMetadata)) {
      aggregate.metadata[toolName] = meta as Record<string, unknown>;
      aggregate.toolServerMap[toolName] = serverId;
      aggregate.scopedMetadata[scopedToolKey(serverId, toolName)] =
        meta as Record<string, unknown>;
      const servers = seenOn.get(toolName) ?? new Set<string>();
      servers.add(serverId);
      seenOn.set(toolName, servers);
    }

    for (const tool of data.tools ?? []) {
      aggregate.serializedTools[tool.name] = {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as Record<string, unknown> | undefined,
      };
    }

    // Collect token counts if modelId was provided
    if (modelId && data.tokenCount !== undefined && aggregate.tokenCounts) {
      aggregate.tokenCounts[serverId] = data.tokenCount;
    }
    if (modelId && data.tokenCountError && aggregate.tokenCountErrors) {
      aggregate.tokenCountErrors[serverId] = data.tokenCountError;
    }
  }

  aggregate.collidingToolNames = Array.from(seenOn.entries())
    .filter(([, servers]) => servers.size > 1)
    .map(([name]) => name);

  return aggregate;
}
