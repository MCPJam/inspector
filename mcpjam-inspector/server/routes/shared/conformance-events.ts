import { pinSuiteVersion } from "./conformance.js";
import { z } from "zod";
import { needsEventsReceiver } from "@/shared/conformance-events-input";
import {
  EVENTS_CHECK_IDS,
  EVENTS_RULE_CHECK_CATALOG,
  EVENTS_RULE_CHECK_IDS,
  eventsCheckInputsSchema,
  MCPClientManager,
  MCP_PROTOCOL_VERSIONS,
  runEventsConformance,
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

export function normalizeEventsProfile(
  profile?: z.infer<typeof eventsProfileSchema>,
): EventsProfileId {
  if (!profile || profile === "draft") return DRAFT_PROFILE_ID;
  if (profile === "beta") return BETA_PROFILE_ID;
  if (profile === "chatgpt") return CHATGPT_PROFILE_ID;
  return profile;
}

const ORIGINAL_CHECK_IDS = new Set<string>(EVENTS_CHECK_IDS);

/**
 * The Inspector's Events flag shows only the rule checks, so a run gets those
 * unless it names the original ids, as a page loaded before the switch does.
 */
export function runsRuleChecks(
  checkIds: EventsConformanceBody["checkIds"],
): boolean {
  return !checkIds?.some((id) => ORIGINAL_CHECK_IDS.has(id));
}

/**
 * The checks a run names, or the rule checks that can use one of its delivery
 * modes. A push-only check is among those only with `conformance-events-push`.
 */
export function resolveSelectedCheckIds(
  body: EventsConformanceBody,
  pushChecks = false,
): NonNullable<EventsConformanceBody["checkIds"]> | undefined {
  if (body.checkIds) return body.checkIds;
  if (!body.modes) return undefined;
  const enabled = body.modes;
  return EVENTS_RULE_CHECK_CATALOG.filter(
    ({ modes, pushOnly }) =>
      (pushChecks || !pushOnly) && modes.some((mode) => enabled.includes(mode)),
  ).map(({ id }) => id);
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
  protocolVersion: z.enum(MCP_PROTOCOL_VERSIONS).optional(),
  profile: eventsProfileSchema.optional(),
  checkInputs: eventsCheckInputsSchema.optional(),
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
  checkIds: z
    .array(z.enum([...EVENTS_CHECK_IDS, ...EVENTS_RULE_CHECK_IDS]))
    .optional(),
  waitForEventMs: z.number().int().positive().max(300_000).optional(),
  pushHeartbeatWaitMs: z.number().int().positive().max(120_000).optional(),
  cleanupTimeoutMs: z.number().int().positive().max(30_000).optional(),
  publicOrigin: z.string().url().optional(),
  insecureLocalReceiver: z.boolean().optional(),
}).refine(body => !body.checkInputs || (!body.targets && !body.eventArguments), {
  message: "Use either checkInputs or legacy targets and eventArguments.",
});

export type EventsConformanceBody = z.infer<typeof eventsConformanceBodySchema>;

/** An original check without an event never runs. A rule check picks one itself. */
export function requiresInbox(
  body: EventsConformanceBody,
  ids = resolveSelectedCheckIds(body),
) {
  return needsEventsReceiver(
    runsRuleChecks(ids)
      ? (ids ?? EVENTS_RULE_CHECK_IDS)
      : (ids ?? []).filter(
          (id) => !body.checkInputs || body.checkInputs[id]?.eventName.trim(),
        ),
  );
}

/** The hosted app cannot hold a push stream open, so a run there leaves it out. */
const HOSTED_DELIVERY_MODES = ["poll", "webhook"] as const;

/** The rule checks that only read a push stream: `conformance-events-push` gates them. */
export function pushOnlyRuleChecks(ids: readonly string[] = []): string[] {
  return ids.filter((id) =>
    EVENTS_RULE_CHECK_CATALOG.some(
      (check) => check.id === id && check.pushOnly,
    ),
  );
}

/** Checks that only read a push stream, the original ones included. */
export function pushOnlyChecks(ids: readonly string[] = []): string[] {
  const rules = new Set(pushOnlyRuleChecks(ids));
  return ids.filter((id) => id.startsWith("events-push-") || rules.has(id));
}

export interface ExecuteHostedEventsConformanceArgs {
  serverConfig: MCPServerConfig;
  body: EventsConformanceBody;
  signal?: AbortSignal;
  triggerFetch: typeof fetch;
  mcpFetch?: typeof fetch;
  beforeTrigger?: () => Promise<void>;
  onCheckComplete?: (partial: EventsConformanceResult) => Promise<void>;
}

export async function executeHostedEventsConformance(
  args: ExecuteHostedEventsConformanceArgs,
): Promise<EventsConformanceResult> {
  const resolvedCheckIds = resolveSelectedCheckIds(args.body);
  const receiver = requiresInbox(args.body, resolvedCheckIds) && isHostedEventsConformanceReceiverConfigured()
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

  try {
    await manager.connectToServer(serverId, pinSuiteVersion(guardedServerConfig, args.body.protocolVersion));
    if (args.body.protocolVersion && manager.getNegotiatedProtocolVersion(serverId) !== args.body.protocolVersion) {
      throw new Error("The Events connection did not negotiate the selected protocol version.");
    }
    return await runEventsConformance({
      __suppressTelemetry: true,
      manager,
      serverId,
      profile: normalizeEventsProfile(args.body.profile),
      ruleChecks: runsRuleChecks(resolvedCheckIds),
      // Hosted has no push stream, whatever `conformance-events-push` says.
      pushChecks: false,
      deliveryModes: HOSTED_DELIVERY_MODES,
      ...(receiver ? { receiver } : {}),
      ...(args.body.checkInputs ? {checkInputs:args.body.checkInputs} : {}),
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
      beforeTrigger: args.beforeTrigger,
      onCheckComplete: args.onCheckComplete,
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
