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
import { logger } from "../../utils/logger.js";

const eventsProfileSchema = z.enum([
  BETA_PROFILE_ID,
  DRAFT_PROFILE_ID,
  CHATGPT_PROFILE_ID,
]);

const triggerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("wait") }).strict(),
  z
    .object({
      kind: z.literal("tool"),
      toolName: z.string().min(1),
      arguments: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("url"),
      url: z.string().url(),
      headers: z.record(z.string(), z.string()).optional(),
      body: z.record(z.string(), z.unknown()).optional(),
      timeoutMs: z.number().int().positive().max(30_000).optional(),
    })
    .strict(),
]);

const modeTargetSchema = z
  .object({
    eventName: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).optional(),
    trigger: triggerSchema.optional(),
  })
  .strict();

export const eventsConformanceBodySchema = z.object({
  profile: eventsProfileSchema.optional(),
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
  waitForEventMs: z.number().int().positive().max(120_000).optional(),
  pushHeartbeatWaitMs: z.number().int().positive().max(120_000).optional(),
  cleanupTimeoutMs: z.number().int().positive().max(30_000).optional(),
  publicOrigin: z.string().url().optional(),
  insecureLocalReceiver: z.boolean().optional(),
});

export type EventsConformanceBody = z.infer<typeof eventsConformanceBodySchema>;

export interface ExecuteHostedEventsConformanceArgs {
  serverConfig: MCPServerConfig;
  body: EventsConformanceBody;
  signal?: AbortSignal;
  triggerFetch: typeof fetch;
}

export async function executeHostedEventsConformance(
  args: ExecuteHostedEventsConformanceArgs,
): Promise<EventsConformanceResult> {
  const receiver = isHostedEventsConformanceReceiverConfigured()
    ? createHostedEventsConformanceReceiver()
    : undefined;
  const manager = new MCPClientManager(
    {},
    { defaultClientName: "mcpjam-hosted-events-conformance" },
  );
  const serverId = "hosted-events-conformance";

  try {
    await manager.connectToServer(serverId, args.serverConfig);
    return await runEventsConformance({
      __suppressTelemetry: true,
      manager,
      serverId,
      profile: (args.body.profile ?? DRAFT_PROFILE_ID) as EventsProfileId,
      ...(receiver ? { receiver } : {}),
      ...(args.body.targets
        ? { targets: args.body.targets as EventsConformanceTargets }
        : {}),
      ...(args.body.eventArguments
        ? { eventArguments: args.body.eventArguments }
        : {}),
      ...(args.body.checkIds ? { checkIds: args.body.checkIds } : {}),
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
        host: "127.0.0.1",
        port: 0,
        ...(args.body.publicOrigin
          ? { publicOrigin: args.body.publicOrigin }
          : {}),
      });
    }
    return await runEventsConformance({
      __suppressTelemetry: true,
      manager: args.manager,
      serverId: args.serverId,
      profile: (args.body.profile ?? DRAFT_PROFILE_ID) as EventsProfileId,
      ...(receiver ? { receiver } : {}),
      ...(args.body.targets
        ? { targets: args.body.targets as EventsConformanceTargets }
        : {}),
      ...(args.body.eventArguments
        ? { eventArguments: args.body.eventArguments }
        : {}),
      ...(args.body.checkIds ? { checkIds: args.body.checkIds } : {}),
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
