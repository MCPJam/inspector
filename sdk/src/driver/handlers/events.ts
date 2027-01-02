import { z } from "zod";

import type { HostExecutor } from "../../HostExecutor.js";
import { applySubscriptionPatch } from "../../events/coordinator-policy.js";
import { EventsCoordinator } from "../../events/coordinator.js";
import { runEventStep } from "../../events/event-turn.js";
import { computeBindingKey } from "../../events/identity.js";
import { MemoryEventInbox } from "../../events/memory-inbox.js";
import {
  EventsPushRuntime,
  createManagerPushPort,
  type PushConnectionPort,
  type PushStreamHandle,
} from "../../events/push.js";
import type {
  EventsRpcPort,
  InboxPort,
  SubscriptionRecord,
} from "../../events/types.js";
import {
  startEventsConformanceReceiver,
  type EventsConformanceReceiver,
} from "../../events-conformance/receiver.js";
import { runEventsConformance } from "../../events-conformance/runner.js";
import type { MCPClientManager } from "../../mcp-client-manager/MCPClientManager.js";
import {
  eventsListResultSchema,
  eventsPollResultSchema,
  eventsSubscribeResultSchema,
} from "../../mcp-client-manager/events-ext-schemas.js";
import type { DriverContext, MethodHandlers } from "../context.js";
import {
  handleRef,
  type CallbackRef,
  type HandleRef,
} from "../protocol/common.js";
import { rpcPortAnswer, type eventsMethods } from "../protocol/events.js";
import { promptResultData } from "../wire.js";
import { EXECUTOR_KINDS } from "./host-runner.js";
import { notifier } from "./notify.js";

const unsubscribeOutcome = z.enum(["removed", "already-gone"]);

const manager = (ctx: DriverContext, ref: HandleRef) =>
  ctx.get<MCPClientManager>(ref, "MCPClientManager");
const inboxOf = (ctx: DriverContext, ref: HandleRef) =>
  ctx.get<MemoryEventInbox>(ref, "MemoryEventInbox");
const stream = (ctx: DriverContext, ref: HandleRef) =>
  ctx.get<PushStreamHandle>(ref, "EventsPushStream");
const receiver = (ctx: DriverContext, ref: HandleRef) =>
  ctx.get<EventsConformanceReceiver>(ref, "EventsConformanceReceiver");

export function eventsFromWire<T extends { receiver?: HandleRef; triggerEvent?: CallbackRef }>(
  ctx: DriverContext,
  { receiver: receiverRef, triggerEvent, ...rest }: T
) {
  const trigger = triggerEvent ? ctx.callback(triggerEvent) : undefined;
  return {
    ...rest,
    ...(receiverRef && { receiver: receiver(ctx, receiverRef) }),
    ...(trigger && {
      triggerEvent: async (name: string, args: Record<string, unknown>) => {
        await trigger(name, args);
      },
    }),
  };
}

/**
 * The coordinator's `rpc`, backed by a client callback that answers the four
 * port functions. Every answer is checked with the engine's wire schemas.
 */
function rpcFrom(
  ctx: DriverContext,
  ref: CallbackRef
): (record: SubscriptionRecord) => Promise<EventsRpcPort> {
  const resolve = ctx.callback(ref);
  return async (record) => {
    const port = rpcPortAnswer.parse(await resolve(record));
    const list = ctx.callback(port.list);
    const poll = ctx.callback(port.poll);
    const subscribe = ctx.callback(port.subscribe);
    const unsubscribe = ctx.callback(port.unsubscribe);
    return {
      list: async (params) =>
        eventsListResultSchema.parse(await list(params ?? {})),
      poll: async (params) => eventsPollResultSchema.parse(await poll(params)),
      subscribe: async (params) =>
        eventsSubscribeResultSchema.parse(await subscribe(params)),
      unsubscribe: async (params) =>
        unsubscribeOutcome.parse(await unsubscribe(params)),
    };
  };
}

/** The coordinator's `inbox`: one inbox for every record, or a callback's pick. */
function inboxFrom(
  ctx: DriverContext,
  ref: HandleRef | CallbackRef
): (record: SubscriptionRecord) => Promise<InboxPort> {
  if ("$handle" in ref) {
    const inbox = inboxOf(ctx, ref);
    return async () => inbox;
  }
  const resolve = ctx.callback(ref);
  return async (record) => inboxOf(ctx, handleRef.parse(await resolve(record)));
}

export const eventsHandlers: MethodHandlers<keyof typeof eventsMethods> = {
  async "MCPClientManager.ensureEventsSupport"({ self, serverId }, ctx) {
    return manager(ctx, self).ensureEventsSupport(serverId);
  },
  async "MCPClientManager.listServerEvents"(
    { self, serverId, params, options },
    ctx
  ) {
    return manager(ctx, self).listServerEvents(serverId, params, options);
  },
  async "MCPClientManager.pollServerEvents"(
    { self, serverId, params, options },
    ctx
  ) {
    return manager(ctx, self).pollServerEvents(serverId, params, options);
  },
  async "MCPClientManager.subscribeServerEvents"(
    { self, serverId, params, options },
    ctx
  ) {
    return manager(ctx, self).subscribeServerEvents(serverId, params, options);
  },
  async "MCPClientManager.unsubscribeServerEvents"(
    { self, serverId, params, options },
    ctx
  ) {
    return manager(ctx, self).unsubscribeServerEvents(
      serverId,
      params,
      options
    );
  },
  async "MemoryEventInbox.new"({ options }, ctx) {
    return {
      handle: ctx.handles.put(
        "MemoryEventInbox",
        new MemoryEventInbox(options)
      ),
    };
  },
  async "MemoryEventInbox.read"({ self, after, limit }, ctx) {
    return inboxOf(ctx, self).read(after, limit);
  },
  async "EventsCoordinator.new"({ options }, ctx) {
    const { rpc, inbox, ...rest } = options;
    const coordinator = new EventsCoordinator({
      ...rest,
      rpc: rpcFrom(ctx, rpc),
      inbox: inboxFrom(ctx, inbox),
    });
    return { handle: ctx.handles.put("EventsCoordinator", coordinator) };
  },
  async "EventsCoordinator.step"({ self, record }, ctx) {
    return ctx.get<EventsCoordinator>(self, "EventsCoordinator").step(record);
  },
  async "functions.applySubscriptionPatch"({ record, outcome }) {
    return applySubscriptionPatch(record, outcome);
  },
  async "functions.computeBindingKey"({ binding }) {
    return computeBindingKey(binding);
  },
  async "functions.createManagerPushPort"({ manager: ref, serverId }, ctx) {
    const port = createManagerPushPort(manager(ctx, ref), serverId);
    return { handle: ctx.handles.put("EventsPushPort", port) };
  },
  async "EventsPushRuntime.new"({ options }, ctx) {
    const { port, inbox, ...rest } = options;
    const runtime = new EventsPushRuntime({
      ...rest,
      port: ctx.get<PushConnectionPort>(port, "EventsPushPort"),
      inbox: inboxOf(ctx, inbox),
    });
    return { handle: ctx.handles.put("EventsPushRuntime", runtime) };
  },
  async "EventsPushRuntime.start"({ self, record, callbacks }, ctx) {
    const { onCursor, onState, onOpen } = callbacks ?? {};
    const started = ctx
      .get<EventsPushRuntime>(self, "EventsPushRuntime")
      .start(record, {
        ...(onCursor && { onCursor: notifier(ctx, onCursor, "onCursor") }),
        ...(onState && { onState: notifier(ctx, onState, "onState") }),
        ...(onOpen && { onOpen: notifier(ctx, onOpen, "onOpen") }),
      });
    return { handle: ctx.handles.put("EventsPushStream", started) };
  },
  async "EventsPushRuntime.close"({ self }, ctx) {
    ctx.get<EventsPushRuntime>(self, "EventsPushRuntime").close();
    return null;
  },
  async "EventsPushRuntime.openStreamCount"({ self }, ctx) {
    return ctx
      .get<EventsPushRuntime>(self, "EventsPushRuntime")
      .openStreamCount();
  },
  async "EventsPushStream.stop"({ self }, ctx) {
    stream(ctx, self).stop();
    return null;
  },
  async "EventsPushStream.cursor"({ self }, ctx) {
    return stream(ctx, self).cursor;
  },
  async "EventsPushStream.requestId"({ self }, ctx) {
    return stream(ctx, self).requestId ?? null;
  },
  async "functions.runEventStep"({ executor, step }, ctx) {
    const result = await runEventStep(
      ctx.get<HostExecutor>(executor, ...EXECUTOR_KINDS),
      step
    );
    return {
      handle: ctx.handles.put("PromptResult", result),
      data: promptResultData(result),
    };
  },
  async "functions.startEventsConformanceReceiver"({ options }, ctx) {
    const started = await startEventsConformanceReceiver(options ?? {});
    return {
      handle: ctx.handles.put("EventsConformanceReceiver", started),
      data: { origin: started.origin, insecure: started.insecure },
    };
  },
  async "EventsConformanceReceiver.close"({ self }, ctx) {
    await receiver(ctx, self).close();
    return null;
  },
  async "EventsConformanceReceiver.observations"({ self }, ctx) {
    return receiver(ctx, self).observations;
  },
  async "EventsConformanceReceiver.redirectHits"({ self }, ctx) {
    return receiver(ctx, self).redirectHits;
  },
  async "EventsConformanceReceiver.refuseChallenge"({ self, slotId }, ctx) {
    receiver(ctx, self).refuseChallenge(slotId);
    return null;
  },
  async "EventsConformanceReceiver.redirect"({ self, slotId }, ctx) {
    receiver(ctx, self).redirect(slotId);
    return null;
  },
  async "functions.runEventsConformance"({ config }, ctx, signal) {
    const { manager: ref, ...rest } = config;
    return runEventsConformance({
      ...eventsFromWire(ctx, rest),
      manager: manager(ctx, ref),
      signal,
    });
  },
};
