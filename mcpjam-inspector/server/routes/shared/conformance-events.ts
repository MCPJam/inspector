import { pinSuiteVersion } from "./conformance.js";
import { z } from "zod";
import {
  conformanceDeadlineFields,
  ConformanceDeadlineError,
  runWithinConformanceDeadline,
} from "./conformance-deadline.js";
import { DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS } from "../../../shared/conformance-timeout.js";
import { CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG } from "@/shared/client-feature-flags";
import { needsEventsReceiver } from "@/shared/conformance-events-input";
import {
  EVENTS_CHECK_IDS,
  EVENTS_RULE_CHECK_CATALOG,
  EVENTS_RULE_CHECK_IDS,
  eventsCheckInputsSchema,
  interruptedEventsResult,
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
 * modes. The push-only and SHOULD ones are among those only with
 * `conformance-events-push-and-shoulds`.
 */
export function resolveSelectedCheckIds(
  body: Pick<EventsConformanceBody, "checkIds" | "modes">,
  pushAndShoulds = false,
): NonNullable<EventsConformanceBody["checkIds"]> | undefined {
  if (body.checkIds) return body.checkIds;
  if (!body.modes) return undefined;
  const enabled = body.modes;
  return EVENTS_RULE_CHECK_CATALOG.filter(
    ({ modes, pushOrShould }) =>
      (pushAndShoulds || !pushOrShould) &&
      modes.some((mode) => enabled.includes(mode)),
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
  .strict()
  .transform(({ waitForEventMs: _ignored, ...target }) => target);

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
  ...conformanceDeadlineFields,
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
const HOSTED_DELIVERY_MODES: NonNullable<EventsConformanceBody["modes"]> = [
  "poll",
  "webhook",
];

/** The rule checks that wait for `conformance-events-push-and-shoulds`. */
export function pushOrShouldChecks(ids: readonly string[] = []): string[] {
  return ids.filter((id) =>
    EVENTS_RULE_CHECK_CATALOG.some(
      (check) => check.id === id && check.pushOrShould,
    ),
  );
}

/** What both routes answer a run that names one of those while the flag is off. */
export const PUSH_AND_SHOULDS_OFF_MESSAGE = `Push-only and SHOULD Events checks are not enabled. Turn on the ${CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG} feature flag to run them in Inspector.`;

/** Checks that only read a push stream, the original ones included. */
export function pushOnlyChecks(ids: readonly string[] = []): string[] {
  return ids.filter(
    (id) =>
      id.startsWith("events-push-") ||
      EVENTS_RULE_CHECK_CATALOG.some(
        (check) => check.id === id && check.pushOnly,
      ),
  );
}

export interface EventsProgress {
  onCheckStart?: (id: string) => void;
  onTriggerUpdate?: (triggers: NonNullable<EventsConformanceResult["triggers"]>) => void;
  onCheckComplete?: (partial: EventsConformanceResult) => Promise<void>;
}

export interface EventsRunOptions extends EventsProgress {
  body: EventsConformanceBody;
  signal?: AbortSignal;
  pushAndShoulds?: boolean;
}

/** Pass only the time left after connecting to the SDK. */
export function eventsRunContext(options: EventsRunOptions, startedAt: number) {
  const { body, signal, onCheckStart, onCheckComplete, onTriggerUpdate } = options;
  const runTimeoutSeconds = body.runTimeoutSeconds ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS;
  const budget = Math.min(runTimeoutSeconds * 1000, body.remainingRunTimeoutMs ?? Infinity);
  const remainingRunTimeoutMs = budget - (Date.now() - startedAt);
  signal?.throwIfAborted();
  if (remainingRunTimeoutMs <= 0) throw new ConformanceDeadlineError();
  return {
    signal, onCheckStart, onCheckComplete, onTriggerUpdate,
    runTimeoutSeconds, remainingRunTimeoutMs,
  };
}

/** Include connection setup and teardown in the same deadline as the checks.
 * If either stalls, the host still has the last completed checks to report. */
export async function runEventsWithinDeadline(
  options: EventsRunOptions & { beforeRun?: () => Promise<void> },
  target: string,
  requestStartedAt: number,
  execute: (args: EventsRunOptions) => Promise<EventsConformanceResult>,
): Promise<EventsConformanceResult> {
  const { body, signal, pushAndShoulds } = options;
  const runTimeoutSeconds = body.runTimeoutSeconds ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS;
  const budget = Math.min(runTimeoutSeconds * 1000, body.remainingRunTimeoutMs ?? Infinity);
  const remaining = () => budget - (Date.now() - requestStartedAt);
  const startedIds = new Set<string>();
  let partial: EventsConformanceResult | undefined;
  let triggers: EventsConformanceResult["triggers"];
  let timedOut = true;
  try {
    const result = await runWithinConformanceDeadline(
      { signal, runTimeoutSeconds, remainingRunTimeoutMs: budget, requestStartedAt },
      async (runSignal) => {
        const checkDeadline = () => {
          runSignal.throwIfAborted();
          if (remaining() <= 0) throw new ConformanceDeadlineError();
        };
        await options.beforeRun?.();
        checkDeadline();
        return execute({
          signal: runSignal,
          body: { ...body, runTimeoutSeconds, remainingRunTimeoutMs: remaining() },
          pushAndShoulds,
          onCheckStart: (id) => {
            checkDeadline();
            startedIds.add(id);
            options.onCheckStart?.(id);
          },
          onTriggerUpdate: (entries) => {
            if (runSignal.aborted || remaining() <= 0) return;
            triggers = entries.map((entry) => ({ ...entry }));
            options.onTriggerUpdate?.(triggers);
          },
          onCheckComplete: async (result) => {
            checkDeadline();
            partial = result;
            await options.onCheckComplete?.(result);
          },
        });
      },
    );
    if (remaining() > 0 || result?.cancelled) return result;
  } catch (error) {
    if (signal?.aborted && error === signal.reason) {
      timedOut = signal.reason?.name === "TimeoutError" ||
        /timed out/i.test(signal.reason?.message ?? "");
    } else if (!(error instanceof ConformanceDeadlineError)) {
      throw error;
    }
  }
  return interruptedEventsResult({
    target,
    partial,
    timedOut,
    startedIds,
    triggers,
    durationMs: Math.min(budget, Date.now() - requestStartedAt),
    profile: normalizeEventsProfile(body.profile),
    checkIds: resolveSelectedCheckIds(body, pushAndShoulds) ??
      EVENTS_RULE_CHECK_CATALOG.filter((check) => pushAndShoulds || !check.pushOrShould).map(({ id }) => id),
  });
}

export interface ExecuteHostedEventsConformanceArgs extends EventsRunOptions {
  serverConfig: MCPServerConfig;
  triggerFetch: typeof fetch;
  mcpFetch?: typeof fetch;
  beforeTrigger?: () => Promise<void>;
}

export async function executeHostedEventsConformance(
  args: ExecuteHostedEventsConformanceArgs,
): Promise<EventsConformanceResult> {
  const pushAndShoulds = args.pushAndShoulds === true;
  // A run that names no check gets the ones hosted can judge. That leaves the
  // push-only ones out, whatever the flag says.
  const { checkIds, modes = HOSTED_DELIVERY_MODES } = args.body;
  const resolvedCheckIds = resolveSelectedCheckIds(
    { checkIds, modes },
    pushAndShoulds,
  );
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
    const start = Date.now();
    await manager.connectToServer(serverId, pinSuiteVersion(guardedServerConfig, args.body.protocolVersion), { signal: args.signal });
    args.signal?.throwIfAborted();
    if (args.body.protocolVersion && manager.getNegotiatedProtocolVersion(serverId) !== args.body.protocolVersion) {
      throw new Error("The Events connection did not negotiate the selected protocol version.");
    }
    return await runEventsConformance({
      __suppressTelemetry: true,
      manager,
      serverId,
      profile: normalizeEventsProfile(args.body.profile),
      ruleChecks: runsRuleChecks(resolvedCheckIds),
      pushAndShoulds,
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
      ...eventsRunContext(args, start),
      ...(args.body.pushHeartbeatWaitMs !== undefined
        ? { pushHeartbeatWaitMs: args.body.pushHeartbeatWaitMs }
        : {}),
      ...(args.body.cleanupTimeoutMs !== undefined
        ? { cleanupTimeoutMs: args.body.cleanupTimeoutMs }
        : {}),
      triggerFetch: args.triggerFetch,
      beforeTrigger: args.beforeTrigger,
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
