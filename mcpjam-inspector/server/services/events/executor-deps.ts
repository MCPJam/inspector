/**
 * What one event run depends on (C6), and the defaults the executor uses
 * when a dependency is not injected: the owner's delegated bearer (for a
 * claim without a job token), the environment's servers, the authorized
 * connection, the model, the runtime and the turn itself. Heavy modules load
 * on first use.
 */

import type { ModelMessage, ToolSet } from "ai";
import type { MCPClientManager } from "@mcpjam/sdk";
import type { ModelDefinition } from "@/shared/types";
import { WEB_CALL_TIMEOUT_MS } from "../../config.js";
import { logger } from "../../utils/logger.js";
import type { RunBearer } from "../../utils/run-bearer.js";
import type {
  PrepareChatV2Options,
  PrepareChatV2Result,
} from "../../utils/chat-v2-orchestration.js";
import type { SyntheticModelSource } from "../../utils/org-model-config.js";
import type {
  RunUnifiedAssistantTurnOptions,
  TurnRuntime,
  UnifiedTurnResult,
} from "../../utils/turn-execution.js";
import type { EventRunClaim, EventRunInput, EventsBackendClient } from "./backend-client.js";
import type { NoScreenPresentation } from "../no-screen-presentation.js";
import type { TranscriptPort } from "./run-transcript.js";
import { shortError } from "./run-turn.js";
import {
  HostResolutionError,
  hostManagerArgs,
  loadSubscriptionHostConfig,
} from "./host-connection.js";

/**
 * Model for a trigger that names none and whose environment names none: the
 * hosted default evals use for generated suites (`DEFAULT_SUITE_MODEL` in
 * `routes/v1/agent.ts`), billed to the owner's organization like any turn.
 */
export const DEFAULT_EVENT_RUN_MODEL_ID = "anthropic/claude-haiku-4.5";

/** What the executor reads from a finished turn. */
export type EventTurnResult = Pick<
  UnifiedTurnResult,
  "messages" | "newMessages" | "toolCalls" | "toolResults" | "turnTrace" | "aborted"
>;

/** What the executor reads from a prepared chat. */
export type EventPreparedChat = Pick<PrepareChatV2Result, "allTools" | "enhancedSystemPrompt"> &
  Partial<Pick<PrepareChatV2Result, "progressivePlan" | "discoveryState">>;

export interface EventRunConnection {
  manager: MCPClientManager;
  close(): Promise<void>;
}

export interface EventExecutorDeps {
  backend: Pick<
    EventsBackendClient,
    "claimRun" | "checkpointRun" | "beginCall" | "finishCall" | "finishRun"
  >;
  /** The owner's bearer when the claim carries no job token (an older backend). */
  getBearer?: (ownerExternalId: string, organizationId: string) => Promise<string>;
  /**
   * Which servers the run connects (C6), and the host it acts as. Default:
   * environment → subscription, with the subscription's host.
   */
  resolveServers?: (args: {
    claim: EventRunClaim;
    input: EventRunInput;
    bearer: string;
  }) => Promise<EventRunScope>;
  /** `bearer` renews during the run, so a refresh after a renewal still works. */
  connect?: (args: {
    projectId: string;
    bearer: RunBearer;
    serverIds: string[];
    serverNames?: string[];
    /** The subscription's pinned OAuth connection, by server id. */
    connectionIds?: Record<string, string>;
    /** The host config to act as; absent or null is MCPJam (built-in). */
    hostConfig?: Record<string, unknown> | null;
    /** How the host config presents itself, where `client-presentation-api` is on. */
    presentation?: NoScreenPresentation;
  }) => Promise<EventRunConnection>;
  resolveModel?: (args: {
    modelId: string;
    projectId: string;
    bearer: string;
  }) => Promise<ModelDefinition>;
  /**
   * Default: `resolveTurnRuntime` with `sourceType: "event"`, attributing the
   * turn's model usage to `runId` (the backend charges the trigger's spend
   * cap from those usage records).
   */
  resolveRuntime?: (args: {
    modelDefinition: ModelDefinition;
    projectId: string;
    authHeader: string;
    runId: string;
    chatSessionId: string;
    tools: ToolSet;
    messages: ModelMessage[];
  }) => Promise<{ runtime: TurnRuntime; modelSource?: SyntheticModelSource }>;
  /**
   * Where each run's turn is appended (one chat thread per trigger). `false`
   * disables it. Default: `/ingest-chat` via `persistChatSessionToConvex`.
   */
  transcript?: TranscriptPort | false;
  runTurn?: (options: RunUnifiedAssistantTurnOptions) => Promise<EventTurnResult>;
  prepareChat?: (options: PrepareChatV2Options) => Promise<EventPreparedChat>;
}

/** What a run connects to, and as which host. */
export interface EventRunScope {
  serverIds: string[];
  serverNames?: string[];
  environmentModelId?: string;
  /** The host config the run acts as; absent or null is MCPJam (built-in). */
  hostConfig?: Record<string, unknown> | null;
  /** The environment the run resolved, which its turn records; absent without one. */
  environmentRef?: { environmentId: string; name: string; revision: number };
}

export async function defaultResolveServers(args: {
  claim: EventRunClaim;
  input: EventRunInput;
  bearer: string;
}): Promise<EventRunScope> {
  const environmentId =
    args.input.trigger.environmentId ?? args.input.subscription.environmentId ?? null;
  // A run scheduled before the backend recorded the host names none: it acts
  // as it always did, as MCPJam (built-in).
  const recordsHost = args.input.subscription.hostId !== undefined;
  const hostId = args.input.subscription.hostId ?? null;
  if (!environmentId) {
    return {
      serverIds: [args.input.subscription.serverId],
      hostConfig: await loadSubscriptionHostConfig({ hostId, bearer: args.bearer }),
    };
  }
  const [
    { createConvexClient },
    {
      EVAL_LAUNCH_SERVER_SOURCE,
      environmentServerIds,
      environmentServerNames,
      resolveEnvironmentForLaunch,
    },
  ] = await Promise.all([
    import("../evals/route-helpers.js"),
    import("../environments/resolve.js"),
  ]);
  // The environment's closed server set and nothing else — the same rule an
  // eval launch applies, for the same reason: the run must be what the
  // environment says it is.
  const resolved = await resolveEnvironmentForLaunch(createConvexClient(args.bearer), {
    projectId: String(args.claim.run.projectId),
    environmentId,
    serverSource: EVAL_LAUNCH_SERVER_SOURCE,
  });
  // The run acts as the subscription's host, which was checked against its
  // delivery mode. An environment repinned to another host since then would
  // make it act as a host nobody checked.
  if (recordsHost && resolved.hostId !== hostId) {
    throw new HostResolutionError("environment_host_changed");
  }
  return {
    serverIds: environmentServerIds(resolved),
    serverNames: environmentServerNames(resolved),
    environmentRef: {
      environmentId: resolved.environmentRef.environmentId,
      name: resolved.environmentRef.name,
      revision: resolved.environmentRef.revision,
    },
    ...(resolved.effectiveModelId ? { environmentModelId: resolved.effectiveModelId } : {}),
    hostConfig: await loadSubscriptionHostConfig({
      hostId,
      bearer: args.bearer,
      ...(resolved.hostConfigId ? { expectedHostConfigId: resolved.hostConfigId } : {}),
    }),
  };
}

export async function defaultConnect(args: {
  projectId: string;
  bearer: RunBearer;
  serverIds: string[];
  serverNames?: string[];
  connectionIds?: Record<string, string>;
  hostConfig?: Record<string, unknown> | null;
  presentation?: NoScreenPresentation;
}): Promise<EventRunConnection> {
  const { createAuthorizedManager } = await import("../../routes/web/auth.js");
  const host = args.hostConfig
    ? hostManagerArgs(args.hostConfig, WEB_CALL_TIMEOUT_MS, args.presentation)
    : undefined;
  const options = {
    ...(args.serverNames && args.serverNames.length > 0
      ? { serverNames: args.serverNames }
      : {}),
    ...(args.connectionIds ? { connectionIds: args.connectionIds } : {}),
    ...(host?.options ?? {}),
  };
  const { manager } = await createAuthorizedManager(
    {},
    args.bearer,
    args.projectId,
    args.serverIds,
    host?.timeoutMs ?? WEB_CALL_TIMEOUT_MS,
    undefined,
    host?.clientCapabilities,
    Object.keys(options).length > 0 ? options : undefined,
  );
  return {
    manager,
    close: async () => {
      try {
        await manager.disconnectAllServers();
      } catch (error) {
        // The run is already settled; a transport that will not close
        // cleanly changes nothing about it.
        logger.debug("[events-executor] disconnect failed", { error: shortError(error) });
      }
    },
  };
}

export async function defaultResolveModel(args: {
  modelId: string;
  projectId: string;
  bearer: string;
}): Promise<ModelDefinition> {
  const { resolveHostModelDefinition } = await import("../../utils/org-model-config.js");
  return resolveHostModelDefinition({
    modelId: args.modelId,
    projectId: args.projectId,
    auth: { bearerToken: args.bearer },
  });
}

export async function defaultResolveRuntime(args: {
  modelDefinition: ModelDefinition;
  projectId: string;
  authHeader: string;
  runId: string;
  chatSessionId: string;
  tools: ToolSet;
  messages: ModelMessage[];
}) {
  const { resolveTurnRuntime } = await import("../../utils/resolve-turn-runtime.js");
  return resolveTurnRuntime({
    modelDefinition: args.modelDefinition,
    projectId: args.projectId,
    authHeader: args.authHeader,
    sourceType: "event",
    // Every billed model call names the run, on the hosted `/stream` body and
    // on the local-runtime usage writeback alike: the backend charges the
    // trigger's daily spend cap from those usage records (C6).
    extraBodyFields: { eventRunId: args.runId },
    attribution: { eventRunId: args.runId },
    chatSessionId: args.chatSessionId,
    tools: args.tools,
    messages: args.messages,
  });
}

export async function defaultGetBearer(ownerExternalId: string, organizationId: string) {
  const { getConvexBearerForDelegation } = await import("../../utils/v1-convex-token.js");
  return getConvexBearerForDelegation(ownerExternalId, organizationId);
}

export async function defaultPrepareChat(
  options: PrepareChatV2Options,
): Promise<EventPreparedChat> {
  return (await import("../../utils/chat-v2-orchestration.js")).prepareChatV2(options);
}

export async function defaultRunTurn(
  options: RunUnifiedAssistantTurnOptions,
): Promise<EventTurnResult> {
  return (await import("../../utils/turn-execution.js")).runUnifiedAssistantTurn(options);
}
