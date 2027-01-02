import { z } from "zod";

import type { EventTurnInput } from "../../events/event-turn.js";
import type { EventBinding } from "../../events/identity.js";
import type { MemoryInboxOptions } from "../../events/memory-inbox.js";
import type { EventsCoordinatorOptions } from "../../events/coordinator-policy.js";
import type { EventsPushRuntimeOptions } from "../../events/push.js";
import { MAX_TIMER_MS } from "../../events/push.js";
import type { SubscriptionRecord } from "../../events/types.js";
import type { EventsConformanceConfig } from "../../events-conformance/runner.js";
import { eventsCheckIdSchema } from "../../events-conformance/check-inputs.js";
import type {
  EventsPollParams,
  EventsSubscribeParams,
} from "../../mcp-client-manager/events-ext.js";
import {
  callbackRef,
  handleRef,
  handleResult,
  type Expect,
  type KeysCovered,
} from "./common.js";
import { requestOptions } from "./mcp-client-manager.js";

const record = z.record(z.string(), z.unknown());
const profile = z.enum([
  "beta@c77b843",
  "draft@28ec35e",
  "chatgpt@2026-11-05",
  "chatgpt@2026-09-30",
]);

/** Request options, plus the conformance probe's opt-out of the capability check. */
const eventsOptions = requestOptions
  .extend({ allowUndeclared: z.boolean().optional() })
  .meta({ id: "EventsRequestOptions" });

const pollParams = z
  .object({
    name: z.string(),
    arguments: record,
    /** `None` starts from now; no history is replayed. */
    cursor: z.string().nullable(),
    maxAgeMs: z.number().int().min(0).optional(),
    maxEvents: z.number().int().positive().optional(),
  })
  .strict()
  .meta({ id: "EventsPollParams" });

const subscribeParams = z
  .object({
    name: z.string(),
    arguments: record,
    delivery: z.object({ url: z.string(), secret: z.string() }).strict(),
    cursor: z.string().nullable(),
    maxAgeMs: z.number().int().min(0).optional(),
    ttlMs: z.number().int().positive().nullable().optional(),
  })
  .strict()
  .meta({ id: "EventsSubscribeParams" });

const unsubscribeParams = z
  .object({
    name: z.string(),
    arguments: record,
    delivery: z.object({ url: z.string() }).strict(),
  })
  .strict()
  .meta({ id: "EventsUnsubscribeParams" });

type _PollKeys = Expect<
  KeysCovered<z.infer<typeof pollParams>, EventsPollParams, never>
>;
type _SubscribeKeys = Expect<
  KeysCovered<z.infer<typeof subscribeParams>, EventsSubscribeParams, never>
>;

/** One logical subscription, as the coordinator reads and patches it. */
export const subscriptionRecord = z
  .object({
    id: z.string(),
    projectId: z.string(),
    environmentId: z.string().nullable(),
    bindingKey: z.string(),
    serverId: z.string(),
    profile: profile.optional(),
    eventName: z.string(),
    arguments: record,
    mode: z.enum(["webhook", "poll", "push"]),
    desiredState: z.enum(["active", "paused", "removed"]),
    observedState: z.enum([
      "pending",
      "active",
      "paused",
      "error",
      "terminated",
      "paused_auth",
      "removing",
      "removed",
    ]),
    generation: z.number().int(),
    nextActionAt: z.number(),
    refreshBefore: z.number().nullable().optional(),
    lastCursor: z.string().nullable().optional(),
    inboxId: z.string().optional(),
    slotId: z.string().optional(),
    callbackUrl: z.string().optional(),
    serverSubscriptionId: z.string().optional(),
    conflictingServerSubscriptionId: z.string().optional(),
    deliveryStatus: z.unknown().optional(),
    lastError: z
      .object({
        kind: z.string(),
        message: z.string(),
        at: z.number(),
        retryable: z.boolean(),
      })
      .strict()
      .optional(),
    consecutiveFailures: z.number().int().min(0),
    removalUnsubscribedAt: z.number().optional(),
    settledRemovalAt: z.number().optional(),
    rotation: z
      .object({ phase: z.enum(["requested", "rotated"]), at: z.number() })
      .strict()
      .optional(),
    lastHealthCheckAt: z.number().optional(),
    lastGapAt: z.number().optional(),
    terminatedError: z
      .object({
        code: z.number(),
        message: z.string(),
        data: z.unknown().optional(),
      })
      .strict()
      .optional(),
    maxAgeMs: z.number().int().min(0).optional(),
    ttlMs: z.number().int().positive().nullable().optional(),
  })
  .strict()
  .meta({ id: "SubscriptionRecord" });

type _RecordKeys = Expect<
  KeysCovered<z.infer<typeof subscriptionRecord>, SubscriptionRecord, never>
>;

const inboxOptions = z
  .object({
    inboxId: z.string().optional(),
    publicOrigin: z.string(),
    independentWebhookIds: z.boolean().optional(),
    pendingTtlMs: z.number().int().positive().optional(),
    overlapMs: z.number().int().min(0).optional(),
    maxUndispatched: z.number().int().positive().optional(),
  })
  .strict()
  .meta({ id: "MemoryInboxOptions" });

/**
 * Not carried: `clock` is a test seam, `resolveCallbackBase` is undocumented,
 * and `webhookSecret` is a caller-chosen signing secret for the CLI's
 * `events watch --secret-file`, which must not ride a driver protocol.
 */
type _InboxKeys = Expect<
  KeysCovered<
    z.infer<typeof inboxOptions>,
    MemoryInboxOptions,
    "clock" | "resolveCallbackBase" | "webhookSecret"
  >
>;

const coordinatorOptions = z
  .object({
    /**
     * Called with each subscription record; answers a dict of `list`, `poll`,
     * `subscribe` and `unsubscribe` functions, each a callback reference.
     */
    rpc: callbackRef,
    /** The inbox itself, or a callback that answers one for a record. */
    inbox: z.union([handleRef, callbackRef]),
    maxPagesPerStep: z.number().int().positive().optional(),
    defaultPollMs: z.number().int().positive().optional(),
    healthCheckIntervalMs: z.number().int().positive().optional(),
    lateRefreshWindowMs: z.number().int().min(0).optional(),
    maxBackoffMs: z.number().int().positive().optional(),
    maxChallengeFailures: z.number().int().positive().optional(),
    maxEventsPerPoll: z.number().int().positive().optional(),
    defaultTtlMs: z.number().int().positive().nullable().optional(),
  })
  .strict()
  .meta({ id: "EventsCoordinatorOptions" });

/** Not carried: `clock` is a test seam. */
type _CoordinatorKeys = Expect<
  KeysCovered<
    z.infer<typeof coordinatorOptions>,
    EventsCoordinatorOptions,
    "clock"
  >
>;

/** What an `rpc` callback answers: the four port functions, as callbacks. */
export const rpcPortAnswer = z
  .object({
    list: callbackRef,
    poll: callbackRef,
    subscribe: callbackRef,
    unsubscribe: callbackRef,
  })
  .strict();

const pushOptions = z
  .object({
    /** A handle from `create_manager_push_port`. */
    port: handleRef,
    /** A `MemoryEventInbox` handle. */
    inbox: handleRef,
    heartbeatIntervalMs: z.number().int().positive().optional(),
    rolloverMs: z.number().int().positive().optional(),
    maxBackoffMs: z.number().int().positive().optional(),
  })
  .strict()
  .meta({ id: "EventsPushRuntimeOptions" });

/** Not carried: `clock` is a test seam. */
type _PushKeys = Expect<
  KeysCovered<z.infer<typeof pushOptions>, EventsPushRuntimeOptions, "clock">
>;

const pushCallbacks = z
  .object({
    onCursor: callbackRef.optional(),
    onState: callbackRef.optional(),
    onOpen: callbackRef.optional(),
  })
  .strict()
  .meta({ id: "PushStreamCallbacks" });

const eventTurn = z
  .object({
    instructions: z.string(),
    event: z
      .object({
        eventId: z.string().optional(),
        name: z.string(),
        timestamp: z.string().optional(),
        data: record,
      })
      .strict(),
    source: z
      .object({
        serverName: z.string().optional(),
        subscriptionArguments: record.optional(),
      })
      .strict()
      .optional(),
    payloadSchema: record.optional(),
  })
  .strict()
  .meta({ id: "EventStepInput" });

type _TurnKeys = Expect<
  KeysCovered<
    z.infer<typeof eventTurn>,
    EventTurnInput & { payloadSchema?: Record<string, unknown> },
    never
  >
>;

const binding = z
  .object({
    serverId: z.string(),
    credentialOwnerUserId: z.string(),
    credentialFingerprint: z.string().nullable(),
  })
  .strict()
  .meta({ id: "EventBinding" });

type _BindingKeys = Expect<
  KeysCovered<z.infer<typeof binding>, EventBinding, never>
>;

const receiverOptions = z
  .object({
    tls: z.object({ cert: z.string(), key: z.string() }).strict().optional(),
    host: z.string().optional(),
    port: z.number().int().min(0).optional(),
    publicOrigin: z.string().optional(),
  })
  .strict()
  .meta({ id: "EventsConformanceReceiverOptions" });

const conformanceTrigger = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("wait") }).strict(),
    z
      .object({
        kind: z.literal("tool"),
        delayMs: z.number().int().min(0).max(300_000).optional(),
        toolName: z.string(),
        arguments: record.optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("url"),
        delayMs: z.number().int().min(0).max(300_000).optional(),
        url: z.string(),
        headers: z.record(z.string(), z.string()).optional(),
        body: record.optional(),
        timeoutMs: z.number().int().positive().optional(),
      })
      .strict(),
  ])
  .meta({ id: "EventsConformanceTrigger" });

const conformanceModeTarget = z
  .object({
    eventName: z.string(),
    waitForEventMs: z.number().int().min(100).max(300_000).optional(),
    replayLimit: z.number().int().min(1).max(1_000).optional(),
    arguments: record.optional(),
    trigger: conformanceTrigger.optional(),
  })
  .strict()
  .meta({ id: "EventsConformanceModeTarget" });

const conformanceTargets = z
  .object({
    webhook: conformanceModeTarget.optional(),
    poll: conformanceModeTarget.optional(),
    push: conformanceModeTarget.optional(),
  })
  .strict()
  .meta({ id: "EventsConformanceTargets" });

export const runTimeoutSeconds = z
  .number()
  .int()
  .positive()
  .max(Math.floor(MAX_TIMER_MS / 1_000));

const eventsConformanceConfig = z
  .object({
    /** A handle from `MCPClientManager.new`. */
    manager: handleRef,
    serverId: z.string(),
    profile,
    /** A handle from `start_events_conformance_receiver`. */
    receiver: handleRef.optional(),
    targets: conformanceTargets.optional(),
    checkInputs: z.record(z.string(), conformanceModeTarget).optional(),
    eventArguments: z.record(z.string(), record).optional(),
    /** Causes one matching event; called with the event name and arguments. */
    triggerEvent: callbackRef.optional(),
    runTimeoutSeconds: runTimeoutSeconds.optional(),
    waitForEventMs: z.number().int().positive().max(300_000).optional(),
    replayLimit: z.number().int().min(1).max(1_000).optional(),
    checkIds: z.array(eventsCheckIdSchema).optional(),
    pushHeartbeatWaitMs: z.number().int().positive().optional(),
    cleanupTimeoutMs: z.number().int().positive().optional(),
  })
  .strict()
  .meta({ id: "EventsConformanceConfig" });

/** The composite runner owns the connection and can infer the profile. */
export const eventsRunOptions = eventsConformanceConfig
  .omit({ manager: true, serverId: true })
  .partial({ profile: true });

/**
 * Not carried: JS-only runtime hooks, internal telemetry suppression, and
 * `ruleChecks` and `pushAndShoulds`, which a driver sets with
 * `MCPJAM_CONFORMANCE_EVENTS_ENABLED` and
 * `MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS`.
 */
type _ConformanceKeys = Expect<
  KeysCovered<
    z.infer<typeof eventsConformanceConfig>,
    EventsConformanceConfig,
    | "__suppressTelemetry"
    | "signal"
    | "triggerFetch"
    | "onProgress"
    | "onCheckStart"
    | "onTriggerUpdate"
    | "onCheckComplete"
    | "beforeTrigger"
    | "ruleChecks"
    | "pushAndShoulds"
    | "deliveryModes"
    | "remainingRunTimeoutMs"
  >
>;

const serverCall = { self: handleRef, serverId: z.string() };
const query = {
  params: z.object({ self: handleRef }).strict(),
  result: z.unknown(),
};
const withSlot = {
  params: z.object({ self: handleRef, slotId: z.string() }).strict(),
  result: z.unknown(),
};

export const eventsMethods = {
  "MCPClientManager.ensureEventsSupport": {
    params: z.object(serverCall).strict(),
    result: z.unknown(),
  },
  "MCPClientManager.listServerEvents": {
    params: z
      .object({
        ...serverCall,
        params: z.object({ cursor: z.string().optional() }).strict().optional(),
        options: eventsOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "MCPClientManager.pollServerEvents": {
    params: z
      .object({
        ...serverCall,
        params: pollParams,
        options: eventsOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "MCPClientManager.subscribeServerEvents": {
    params: z
      .object({
        ...serverCall,
        params: subscribeParams,
        options: eventsOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "MCPClientManager.unsubscribeServerEvents": {
    params: z
      .object({
        ...serverCall,
        params: unsubscribeParams,
        options: eventsOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "MemoryEventInbox.new": {
    params: z.object({ options: inboxOptions }).strict(),
    result: handleResult,
  },
  "MemoryEventInbox.read": {
    params: z
      .object({
        self: handleRef,
        after: z.number().int().min(0).optional(),
        limit: z.number().int().positive().optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "EventsCoordinator.new": {
    params: z.object({ options: coordinatorOptions }).strict(),
    result: handleResult,
  },
  "EventsCoordinator.step": {
    params: z.object({ self: handleRef, record: subscriptionRecord }).strict(),
    result: z.unknown(),
  },
  "functions.applySubscriptionPatch": {
    params: z
      .object({
        record: subscriptionRecord,
        outcome: z.object({ patch: record, nextActionAt: z.number() }).loose(),
      })
      .strict(),
    result: z.unknown(),
  },
  "functions.computeBindingKey": {
    params: z.object({ binding }).strict(),
    result: z.string(),
  },
  /** Answers `{ handle }`: an `EventsPushPort` over the manager's connection. */
  "functions.createManagerPushPort": {
    params: z.object({ manager: handleRef, serverId: z.string() }).strict(),
    result: handleResult,
  },
  "EventsPushRuntime.new": {
    params: z.object({ options: pushOptions }).strict(),
    result: handleResult,
  },
  /** Answers `{ handle }`: an `EventsPushStream` to read and stop. */
  "EventsPushRuntime.start": {
    params: z
      .object({
        self: handleRef,
        record: subscriptionRecord,
        callbacks: pushCallbacks.optional(),
      })
      .strict(),
    result: handleResult,
  },
  "EventsPushRuntime.close": query,
  "EventsPushRuntime.openStreamCount": query,
  "EventsPushStream.stop": query,
  "EventsPushStream.cursor": query,
  "EventsPushStream.requestId": query,
  /** Answers a `PromptResult` as `{ handle, data }`, as `HostExecutor.run` does. */
  "functions.runEventStep": {
    params: z.object({ executor: handleRef, step: eventTurn }).strict(),
    result: z.unknown(),
  },
  /** Answers `{ handle, data }`; `data` holds `origin` and `insecure`. */
  "functions.startEventsConformanceReceiver": {
    params: z.object({ options: receiverOptions.optional() }).strict(),
    result: z.unknown(),
  },
  "EventsConformanceReceiver.close": query,
  "EventsConformanceReceiver.observations": query,
  "EventsConformanceReceiver.redirectHits": query,
  "EventsConformanceReceiver.refuseChallenge": withSlot,
  "EventsConformanceReceiver.redirect": withSlot,
  "functions.runEventsConformance": {
    params: z.object({ config: eventsConformanceConfig }).strict(),
    result: z.unknown(),
  },
} as const;

/** Compile-time drift checks; see `KeysCovered`. */
export type EventsDriftChecks = [
  _PollKeys,
  _SubscribeKeys,
  _RecordKeys,
  _InboxKeys,
  _CoordinatorKeys,
  _PushKeys,
  _TurnKeys,
  _BindingKeys,
  _ConformanceKeys,
];
