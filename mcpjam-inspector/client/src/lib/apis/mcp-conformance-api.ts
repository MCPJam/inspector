import { DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS } from "@/shared/conformance-timeout";
import type {
  EventsConformanceResult,
  EventsConformanceTargets,
  MCPConformanceResult,
  MCPAppsCheckId,
  MCPAppsConformanceResult,
  MCPCheckId,
  MCPOAuthReadinessId,
  MCPReadinessId,
  TaskPollCursor,
  MCPTasksCheckId,
  MCPTasksCheckOverrides,
  MCPTasksReadinessId,
  MCPTasksConformanceResult,
  McpProtocolVersion,
  OAuthInsufficientScopeProbe,
  ConformanceResult as OAuthConformanceResult,
} from "@mcpjam/sdk";
import { isHostedMode, runByMode } from "@/lib/apis/mode-client";
import { buildServerRequest } from "@/lib/apis/web/context";
import { webPost } from "@/lib/apis/web/base";
import { parseSSEStream } from "@/lib/sse";
import { localPost } from "@/lib/apis/local-post";
import { getApiAuthorizationHeader } from "@/lib/apis/web/api-authorization";
import {
  protocolProbeFields,
  type ConformanceProbe,
  type ConformanceProbes,
} from "@/shared/conformance-settings";

// ── Types ───────────────────────────────────────────────────────────────

export interface ConformanceRunBudget {
  /** Use the account that supplied the reviewed inputs throughout the run. */
  connectionId?: string;
  runTimeoutSeconds?: number;
  remainingRunTimeoutMs?: number;
  signal?: AbortSignal;
}

export function conformanceBudgetFields(budget?: ConformanceRunBudget) {
  if (
    budget?.runTimeoutSeconds === undefined &&
    budget?.remainingRunTimeoutMs === undefined
  )
    return {};
  return {
    runTimeoutSeconds:
      budget?.runTimeoutSeconds ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS,
    remainingRunTimeoutMs: budget.remainingRunTimeoutMs,
  };
}

export interface OAuthConformanceStartResult {
  phase: "authorization_needed" | "complete";
  sessionId?: string;
  authorizationUrl?: string;
  completedSteps?: Array<{ step: string; status: string }>;
  result?: OAuthConformanceResult;
}

export interface OAuthConformanceCompleteResult {
  phase: "pending" | "complete";
  completedSteps?: Array<{ step: string; status: string }>;
  result?: OAuthConformanceResult;
}

export interface OAuthStartInput extends ConformanceRunBudget {
  serverNameOrId: string;
  oauthProfile?: {
    serverUrl?: string;
    protocolVersion?: string;
    registrationStrategy?: string;
    clientId?: string;
    clientSecret?: string;
    scopes?: string;
    customHeaders?: Array<{ key: string; value: string }>;
  };
  callbackOrigin?: string;
  /** The advice to report; absent reports all of it, empty none. */
  readinessIds?: MCPOAuthReadinessId[];
  /** The tool and scope for `oauth_insufficient_scope_403`. */
  insufficientScopeProbe?: OAuthInsufficientScopeProbe;
}

// ── Public API ──────────────────────────────────────────────────────────

export type { ConformanceProbe, ConformanceProbes };

export async function runProtocolConformance(
  serverNameOrId: string,
  options?: ConformanceRunBudget & {
    protocolVersion?: McpProtocolVersion;
    checkIds?: MCPCheckId[];
    /** The advice to run; absent runs all of it, empty runs none. */
    readinessIds?: MCPReadinessId[];
    promptOverrides?: ConformanceProbes["promptOverrides"];
    probes?: ConformanceProbes;
  },
): Promise<{ success: boolean; result: MCPConformanceResult }> {
  const versionFields = {
    ...conformanceBudgetFields(options),
    ...(options?.protocolVersion
      ? { protocolVersion: options.protocolVersion }
      : {}),
    ...(options?.checkIds ? { checkIds: options.checkIds } : {}),
    ...(options?.readinessIds ? { readinessIds: options.readinessIds } : {}),
    ...(options?.promptOverrides
      ? { promptOverrides: options.promptOverrides }
      : {}),
    ...protocolProbeFields(options?.probes),
  };
  return runByMode({
    local: () =>
      localPost("/api/mcp/conformance/protocol", {
        serverId: serverNameOrId,
        ...versionFields,
      }, ...(options?.signal ? [{ signal: options.signal }] : [])),
    hosted: () => {
      const request = buildServerRequest(serverNameOrId);
      return webPost("/api/web/conformance/protocol", {
        ...request,
        ...(options?.connectionId ? { connectionId: options.connectionId } : {}),
        ...versionFields,
      }, ...(options?.signal ? [{ signal: options.signal }] : []));
    },
  });
}

export async function runAppsConformance(
  serverNameOrId: string,
  options?: ConformanceRunBudget & {
    checkIds?: MCPAppsCheckId[];
    protocolVersion?: McpProtocolVersion;
    /** The UI tool `ui-tool-result-content-present` calls. */
    uiToolResultProbe?: ConformanceProbe;
  },
): Promise<{ success: boolean; result: MCPAppsConformanceResult }> {
  const checkFields = {
    ...conformanceBudgetFields(options),
    ...(options?.checkIds ? { checkIds: options.checkIds } : {}),
    ...(options?.uiToolResultProbe
      ? { uiToolResultProbe: options.uiToolResultProbe }
      : {}),
    ...(options?.protocolVersion
      ? { protocolVersion: options.protocolVersion }
      : {}),
  };
  return runByMode({
    local: () =>
      localPost("/api/mcp/conformance/apps", {
        serverId: serverNameOrId,
        ...checkFields,
      }, ...(options?.signal ? [{ signal: options.signal }] : [])),
    hosted: () => {
      const request = buildServerRequest(serverNameOrId);
      return webPost("/api/web/conformance/apps", {
        ...request,
        ...(options?.connectionId ? { connectionId: options.connectionId } : {}),
        ...checkFields,
      }, ...(options?.signal ? [{ signal: options.signal }] : []));
    },
  });
}

/**
 * The runner opens its own ephemeral client for the length of the run, so
 * this works on both modes. Hosted clamps the task poll window server-side to
 * fit inside its per-request budget.
 */
export async function runTasksConformance(
  serverNameOrId: string,
  options?: ConformanceRunBudget & {
    protocolVersion?: McpProtocolVersion;
    taskClaim?: {runId:string;version:number};
    taskStep?: { resume?: TaskPollCursor };
    checkOverrides?: MCPTasksCheckOverrides;
    toolName?: string;
    toolArguments?: Record<string, unknown>;
    inputResponses?: Record<string, unknown>;
    checkIds?: MCPTasksCheckId[];
    /** The advice to report; absent reports all of it, empty none. */
    readinessIds?: MCPTasksReadinessId[];
  },
): Promise<{ success: boolean; result: MCPTasksConformanceResult }> {
  const optionFields = {
    ...conformanceBudgetFields(options),
    ...(options?.protocolVersion
      ? { protocolVersion: options.protocolVersion }
      : {}),
    ...(options?.checkIds ? { checkIds: options.checkIds } : {}),
    ...(options?.readinessIds ? { readinessIds: options.readinessIds } : {}),
    ...(options?.taskClaim ? {taskClaim:options.taskClaim} : {}),
    ...(options?.taskStep ? {taskStep: options.taskStep} : {}),
    ...(options?.checkOverrides
      ? { checkOverrides: options.checkOverrides }
      : {}),
    ...(options?.toolName ? { toolName: options.toolName } : {}),
    ...(options?.toolArguments ? { toolArguments: options.toolArguments } : {}),
    ...(options?.inputResponses
      ? { inputResponses: options.inputResponses }
      : {}),
  };
  return runByMode({
    local: () =>
      localPost("/api/mcp/conformance/tasks", {
        serverId: serverNameOrId,
        ...optionFields,
      }, ...(options?.signal ? [{ signal: options.signal }] : [])),
    hosted: () => {
      const request = buildServerRequest(serverNameOrId);
      return webPost("/api/web/conformance/tasks", {
        ...request,
        ...(options?.connectionId ? { connectionId: options.connectionId } : {}),
        ...optionFields,
      }, ...(options?.signal ? [{ signal: options.signal }] : []));
    },
  });
}

export async function startOAuthConformance(
  input: OAuthStartInput,
): Promise<OAuthConformanceStartResult> {
  return runByMode({
    local: () =>
      localPost("/api/mcp/conformance/oauth/start", {
        serverId: input.serverNameOrId,
        ...conformanceBudgetFields(input),
        oauthProfile: input.oauthProfile,
        callbackOrigin: input.callbackOrigin,
        ...(input.readinessIds ? { readinessIds: input.readinessIds } : {}),
        ...(input.insufficientScopeProbe
          ? { insufficientScopeProbe: input.insufficientScopeProbe }
          : {}),
      }, ...(input.signal ? [{ signal: input.signal }] : [])),
    hosted: () => {
      const request = buildServerRequest(input.serverNameOrId);
      return webPost("/api/web/conformance/oauth/start", {
        ...request,
        ...(input.connectionId ? { connectionId: input.connectionId } : {}),
        ...conformanceBudgetFields(input),
        oauthProfile: input.oauthProfile,
        callbackOrigin: input.callbackOrigin,
        ...(input.readinessIds ? { readinessIds: input.readinessIds } : {}),
        ...(input.insufficientScopeProbe
          ? { insufficientScopeProbe: input.insufficientScopeProbe }
          : {}),
      }, ...(input.signal ? [{ signal: input.signal }] : []));
    },
  });
}

export async function submitOAuthConformanceCode(input: {
  sessionId: string;
  code: string;
  codeParameterCount?: number;
  stateParameterCount?: number;
  state?: string;
  iss?: string;
}, options?: { signal?: AbortSignal }): Promise<{ success: boolean }> {
  const path = isHostedMode()
    ? "/api/web/conformance/oauth/authorize"
    : "/api/mcp/conformance/oauth/authorize";

  if (isHostedMode()) {
    return webPost(path, input, options);
  }
  return localPost(path, input, options);
}

export async function completeOAuthConformance(
  sessionId: string,
  options?: { signal?: AbortSignal },
): Promise<OAuthConformanceCompleteResult> {
  const path = isHostedMode()
    ? "/api/web/conformance/oauth/complete"
    : "/api/mcp/conformance/oauth/complete";

  if (isHostedMode()) {
    return webPost(path, { sessionId }, options);
  }
  return localPost(path, { sessionId }, options);
}

export async function cancelOAuthConformance(sessionId: string): Promise<{ success: boolean }> {
  return runByMode({
    local: () => localPost("/api/mcp/conformance/oauth/cancel", { sessionId }),
    hosted: () => webPost("/api/web/conformance/oauth/cancel", { sessionId }),
  });
}

export type HostedEventsReceipt = { success: true; runId: string; reused: boolean };
export type EventsRunRequest = Pick<
  RunEventsConformanceInput,
  | "profile"
  | "checkIds"
  | "checkInputs"
  | "publicOrigin"
  | "insecureLocalReceiver"
  | "hostedReceiver"
>;
/** The Events part of a run: what to send, or on hosted the run it started. */
export type EventsStart = (EventsRunRequest & { runTimeoutSeconds?: number }) | (HostedEventsReceipt & {
  /** A mixed run starts when hosted Events launches, before its receipt arrives. */
  endsAt: number;
  runTimeoutSeconds: number;
});
export type BrowserSuite = "protocol" | "apps" | "tasks" | "oauth";

export interface RunEventsConformanceInput extends ConformanceRunBudget {
  autofillPlanId?: string;
  protocolVersion?: McpProtocolVersion;
  launchId?: string;
  otherSuites?: BrowserSuite[];
  profile?: "beta" | "draft" | "chatgpt";
  checkInputs?: import("@mcpjam/sdk").EventsConformanceConfig["checkInputs"];
  targets?: EventsConformanceTargets;
  eventArguments?: Record<string, Record<string, unknown>>;
  checkIds?: import("@mcpjam/sdk").EventsConformanceConfig["checkIds"];
  pushHeartbeatWaitMs?: number;
  cleanupTimeoutMs?: number;
  publicOrigin?: string;
  modes?: Array<"webhook" | "poll" | "push">;
  insecureLocalReceiver?: boolean;
  /** Local runs: receive webhooks at an MCPJam URL made in this project. */
  hostedReceiver?: { projectId: string };
  onCheckStart?: (id: string) => void;
  onTriggerUpdate?: (triggers: NonNullable<EventsConformanceResult["triggers"]>) => void;
  onCheckComplete?: (partial: EventsConformanceResult) => void;
}

async function readEventsStream(
  stream: ReadableStream<Uint8Array>,
  options: RunEventsConformanceInput,
) {
  type Trigger = NonNullable<EventsConformanceResult["triggers"]>[number];
  const journal = new Map<string, Trigger>();
  type Update =
    | { started: string }
    | { triggers: Trigger[] }
    | { partial: EventsConformanceResult }
    | { result: EventsConformanceResult }
    | { error: string };
  for await (const update of parseSSEStream<Update>(stream.getReader())) {
    if (update === "[DONE]") break;
    if ("error" in update) throw new Error(update.error);
    if ("result" in update) return { success: true, result: update.result };
    if ("started" in update) options.onCheckStart?.(update.started);
    else if ("triggers" in update) {
      for (const trigger of update.triggers) journal.set(trigger.groupId, trigger);
      options.onTriggerUpdate?.([...journal.values()]);
    } else options.onCheckComplete?.(update.partial);
  }
  throw new Error("The Events run ended without a result. Review the triggers before running it again.");
}

export async function runEventsConformanceApi(
  serverNameOrId: string,
  options?: RunEventsConformanceInput,
): Promise<{ success: boolean; result: EventsConformanceResult } | HostedEventsReceipt> {
  const payload = {
    ...(options?.protocolVersion ? { protocolVersion: options.protocolVersion } : {}),
    ...(options?.profile ? { profile: options.profile } : {}),
    ...(options?.modes ? { modes: options.modes } : {}),
    ...(options?.checkInputs ? {checkInputs: options.checkInputs} : {}),
    ...(options?.targets ? { targets: options.targets } : {}),
    ...(options?.eventArguments
      ? { eventArguments: options.eventArguments }
      : {}),
    ...(options?.checkIds ? { checkIds: options.checkIds } : {}),
    ...conformanceBudgetFields(options),
    ...(options?.pushHeartbeatWaitMs !== undefined
      ? { pushHeartbeatWaitMs: options.pushHeartbeatWaitMs }
      : {}),
    ...(options?.cleanupTimeoutMs !== undefined
      ? { cleanupTimeoutMs: options.cleanupTimeoutMs }
      : {}),
  };
  return runByMode({
    local: async () => {
      const { hostedReceiver, signal } = options ?? {};
      const authorization = hostedReceiver ? await getApiAuthorizationHeader() : null;
      return localPost<{ success: boolean; result: EventsConformanceResult }>(
        "/api/mcp/conformance/events",
        {
          serverId: serverNameOrId,
          ...payload,
          ...(options?.publicOrigin ? { publicOrigin: options.publicOrigin } : {}),
          ...(options?.insecureLocalReceiver ? { insecureLocalReceiver: true } : {}),
          ...(hostedReceiver ? { hostedReceiver } : {}),
        },
        {
          signal,
          authorization,
          readStream: options?.onCheckStart || options?.onCheckComplete || options?.onTriggerUpdate
            ? (stream) => readEventsStream(stream, options)
            : undefined,
        },
      );
    },
    hosted: () => {
      const request = buildServerRequest(serverNameOrId);
      return webPost(
        "/api/web/conformance/events",
        {
          ...request, ...payload,
          ...(options?.connectionId ? { connectionId: options.connectionId } : {}),
          ...(options?.autofillPlanId ? { autofillPlanId: options.autofillPlanId } : {}),
          launchId: options?.launchId ?? crypto.randomUUID(),
          otherSuites: options?.otherSuites ?? [],
        },
        ...(options?.signal ? [{ signal: options.signal }] : []),
      );
    },
  });
}
