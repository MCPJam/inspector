import { z } from "zod";
import {
  EVENTS_CHECK_IDS,
  MCPClientManager,
  runEventsConformance,
  startEventsConformanceReceiver,
  type EventsConformanceReceiverPort,
  type EventsConformanceResult,
  type EventsConformanceTargets,
  type MCPServerConfig,
} from "@mcpjam/sdk";
import {
  BETA_PROFILE_ID,
  CHATGPT_PROFILE_ID,
  DRAFT_PROFILE_ID,
  type EventsProfileId,
} from "@mcpjam/sdk/events";
import {
  createHostedEventsConformanceReceiver,
  isHostedEventsConformanceReceiverConfigured,
} from "../../services/events/conformance-receiver.js";
import { hostedMcpBaseFetch } from "../../utils/hosted-mcp-base-fetch.js";
import { logger } from "../../utils/logger.js";

const eventsProfileSchema = z.enum([
  "beta",
  "draft",
  "chatgpt",
  BETA_PROFILE_ID,
  DRAFT_PROFILE_ID,
  CHATGPT_PROFILE_ID,
]);

function normalizeEventsProfile(
  profile?: z.infer<typeof eventsProfileSchema>,
): EventsProfileId {
  if (!profile || profile === "draft") return DRAFT_PROFILE_ID;
  if (profile === "beta") return BETA_PROFILE_ID;
  if (profile === "chatgpt") return CHATGPT_PROFILE_ID;
  return profile;
}

const POLL_MODE_CHECKS = new Set<string>([
  "events-poll-null-cursor",
  "events-poll-delivery",
]);
const PUSH_MODE_CHECKS = new Set<string>([
  "events-push-delivery",
  "events-push-heartbeat",
]);
const WEBHOOK_MODE_CHECKS = new Set<string>([
  "events-subscribe-rejects-http-callback",
  "events-subscribe-rejects-invalid-secret",
  "events-subscribe-result-shape",
  "events-subscribe-idempotent",
  "events-granted-lifetime",
  "events-no-expiry-only-when-requested",
  "events-receiver-consent",
  "events-consent-failure-blocks-delivery",
  "events-no-redirect-follow",
  "events-private-callback-rejected",
  "events-delivery-signature",
  "events-webhook-id-equals-event-id",
  "events-webhook-message-id",
  "events-subscription-id-header",
  "events-delivery-content-type",
  "events-delivery-body-size",
  "events-unsubscribe-twice",
]);

function resolveSelectedCheckIds(
  body: EventsConformanceBody,
): (typeof EVENTS_CHECK_IDS)[number][] | undefined {
  if (body.checkIds) return body.checkIds;
  if (!body.modes) return undefined;
  const enabled = new Set(body.modes);
  const incompatibleCheck = normalizeEventsProfile(body.profile) === BETA_PROFILE_ID
    ? "events-webhook-id-equals-event-id"
    : "events-webhook-message-id";
  return EVENTS_CHECK_IDS.filter((id) => {
    if (id === incompatibleCheck) return false;
    if (id === "events-push-heartbeat") return false;
    if (POLL_MODE_CHECKS.has(id)) return enabled.has("poll");
    if (PUSH_MODE_CHECKS.has(id)) return enabled.has("push");
    if (WEBHOOK_MODE_CHECKS.has(id)) return enabled.has("webhook");
    return true;
  });
}

const triggerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("wait") }).strict(),
  z
    .object({
      kind: z.literal("tool"),
      toolName: z.string().min(1),
      arguments: z.record(z.string(), z.unknown()).optional(),
      delayMs: z.number().int().min(0).max(300_000).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("url"),
      url: z.string().url(),
      headers: z.record(z.string(), z.string()).optional(),
      body: z.record(z.string(), z.unknown()).optional(),
      timeoutMs: z.number().int().positive().max(30_000).optional(),
      delayMs: z.number().int().min(0).max(300_000).optional(),
    })
    .strict(),
]);

const modeTargetSchema = z
  .object({
    eventName: z.string(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    trigger: triggerSchema.optional(),
    waitForEventMs: z.number().int().min(100).max(300_000).optional(),
  })
  .strict();

export const eventsConformanceBodySchema = z.object({
  profile: eventsProfileSchema.optional(),
  modes: z.array(z.enum(["webhook", "poll", "push"])).optional(),
  targets: z
    .object({
      webhook: modeTargetSchema.optional(),
      poll: modeTargetSchema.optional(),
      push: modeTargetSchema.optional(),
    })
    .strict()
    .optional(),
  eventArguments: z
    .record(z.string(), z.record(z.string(), z.unknown()))
    .optional(),
  checkIds: z.array(z.enum(EVENTS_CHECK_IDS)).optional(),
  waitForEventMs: z.number().int().positive().max(300_000).optional(),
  pushHeartbeatWaitMs: z.number().int().positive().max(120_000).optional(),
  cleanupTimeoutMs: z.number().int().positive().max(30_000).optional(),
  publicOrigin: z.string().url().optional(),
  listenHost: z.string().min(1).optional(),
  listenPort: z.number().int().min(0).max(65535).optional(),
  insecureLocalReceiver: z.boolean().optional(),
});

export type EventsConformanceBody = z.infer<typeof eventsConformanceBodySchema>;

export interface ExecuteHostedEventsConformanceArgs {
  serverConfig: MCPServerConfig;
  body: EventsConformanceBody;
  signal?: AbortSignal;
  triggerFetch: typeof fetch;
  mcpFetch?: typeof fetch;
}

export async function executeHostedEventsConformance(
  args: ExecuteHostedEventsConformanceArgs,
): Promise<EventsConformanceResult> {
  const receiver = isHostedEventsConformanceReceiverConfigured()
    ? createHostedEventsConformanceReceiver()
    : undefined;
  const manager = new MCPClientManager(
    {},
    {
      defaultClientName: "mcpjam-hosted-events-conformance",
      baseFetch: hostedMcpBaseFetch(),
    },
  );
  const serverId = "hosted-events-conformance";
  const guardedServerConfig: MCPServerConfig =
    args.mcpFetch && "url" in args.serverConfig && !args.serverConfig.baseFetch
      ? { ...args.serverConfig, baseFetch: args.mcpFetch }
      : args.serverConfig;
  const resolvedCheckIds = resolveSelectedCheckIds(args.body);

  try {
    await manager.connectToServer(serverId, guardedServerConfig);
    return await runEventsConformance({
      __suppressTelemetry: true,
      manager,
      serverId,
      profile: normalizeEventsProfile(args.body.profile),
      ...(receiver ? { receiver } : {}),
      ...(args.body.targets
        ? { targets: args.body.targets as EventsConformanceTargets }
        : {}),
      ...(args.body.eventArguments
        ? { eventArguments: args.body.eventArguments }
        : {}),
      ...(resolvedCheckIds ? { checkIds: resolvedCheckIds } : {}),
      ...(args.body.waitForEventMs !== undefined
        ? { waitForEventMs: args.body.waitForEventMs }
        : {}),
      ...(args.body.pushHeartbeatWaitMs !== undefined
        ? { pushHeartbeatWaitMs: args.body.pushHeartbeatWaitMs }
        : {}),
      ...(args.body.cleanupTimeoutMs !== undefined
        ? { cleanupTimeoutMs: args.body.cleanupTimeoutMs }
        : {}),
      ...(args.signal ? { signal: args.signal } : {}),
      triggerFetch: args.triggerFetch,
    });
  } finally {
    await manager.disconnectAllServers().catch((error) => {
      logger.warn("[conformance.events] hosted manager cleanup failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    if (receiver) {
      await receiver.close().catch((error) => {
        logger.warn("[conformance.events] hosted receiver cleanup failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }
}

export interface ExecuteLocalEventsConformanceArgs {
  manager: MCPClientManager;
  serverId: string;
  body: EventsConformanceBody;
  signal?: AbortSignal;
}

export async function executeLocalEventsConformance(
  args: ExecuteLocalEventsConformanceArgs,
): Promise<EventsConformanceResult> {
  let receiver:
    | (EventsConformanceReceiverPort & { close(): Promise<void> })
    | undefined;
  try {
    if (args.body.publicOrigin || args.body.insecureLocalReceiver) {
      receiver = await startEventsConformanceReceiver({
        host: args.body.listenHost ?? "127.0.0.1",
        port: args.body.listenPort ?? 0,
        ...(args.body.publicOrigin
          ? { publicOrigin: args.body.publicOrigin }
          : {}),
      });
    }
    const resolvedCheckIds = resolveSelectedCheckIds(args.body);
    return await runEventsConformance({
      __suppressTelemetry: true,
      manager: args.manager,
      serverId: args.serverId,
      profile: normalizeEventsProfile(args.body.profile),
      ...(receiver ? { receiver } : {}),
      ...(args.body.targets
        ? { targets: args.body.targets as EventsConformanceTargets }
        : {}),
      ...(args.body.eventArguments
        ? { eventArguments: args.body.eventArguments }
        : {}),
      ...(resolvedCheckIds ? { checkIds: resolvedCheckIds } : {}),
      ...(args.body.waitForEventMs !== undefined
        ? { waitForEventMs: args.body.waitForEventMs }
        : {}),
      ...(args.body.pushHeartbeatWaitMs !== undefined
        ? { pushHeartbeatWaitMs: args.body.pushHeartbeatWaitMs }
        : {}),
      ...(args.body.cleanupTimeoutMs !== undefined
        ? { cleanupTimeoutMs: args.body.cleanupTimeoutMs }
        : {}),
      ...(args.signal ? { signal: args.signal } : {}),
    });
  } finally {
    if (receiver) {
      await receiver.close().catch((error) => {
        logger.warn("[conformance.events] local receiver cleanup failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }
}
