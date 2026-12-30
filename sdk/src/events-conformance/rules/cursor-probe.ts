/**
 * The two requests events-3 and events-4 compare: MCPJam's normal
 * `cursor: null`, and the same request with `cursor` left out. The Lean model
 * is `sdk/verification/Conformance/EventsCursorProbe.lean`.
 */
import type { DeliveryMode } from "../../events/profiles.js";
import {
  METHOD_OF,
  openStream,
  polledEvents,
  seenEvents,
  streamedEvents,
  type SeenEvent,
} from "./reading.js";
import { RuleCouldNotRun, type RuleContext, type RuleReply } from "./types.js";

/** A saved cursor, `cursor: null`, or no `cursor` at all. */
type CursorParam = { cursor: string | null } | Record<string, never>;
const CONTROL: CursorParam = { cursor: null };
const PROBE: CursorParam = {};

/** What came back for one mode's two requests. */
export interface CursorLeg<Answer> {
  mode: DeliveryMode;
  /** The answer to `cursor: null`. */
  control: Answer;
  /** The answer to the request with no `cursor`. */
  probe: Answer;
}

export interface CursorCall {
  reply: "accepted" | "refused" | "unclear";
  /** The answer had a cursor. One with none is from an event type with no replay. */
  replay: boolean;
  /** The events the call has delivered so far. */
  events(): Promise<SeenEvent[]> | SeenEvent[];
}

/** An error with no JSON-RPC code may come from in front of the server. */
function refusal(code: number | null | undefined): CursorCall {
  return {
    reply: typeof code === "number" ? "refused" : "unclear",
    replay: false,
    events: () => [],
  };
}

function accepted(cursor: unknown, events: CursorCall["events"]): CursorCall {
  return { reply: "accepted", replay: typeof cursor === "string", events };
}

function answered(reply: RuleReply, events: CursorCall["events"]): CursorCall {
  return reply.ok ? accepted(reply.result.cursor, events) : refusal(reply.code);
}

export interface WebhookSubscription {
  reply: RuleReply;
  /** The events delivered so far, in the order they arrived. */
  events(): Promise<SeenEvent[]>;
  /** Subscribe the same URL again. The answer says how far the server got. */
  refresh(): Promise<RuleReply>;
  /** Unsubscribe now. It happens after the check in any case, and only once. */
  stop(): Promise<void>;
}

/** Subscribe a new receiver URL. Undefined when the run has no receiver. */
export async function subscribe(
  ctx: RuleContext,
  cursor: CursorParam
): Promise<WebhookSubscription | undefined> {
  const { receiver } = ctx;
  if (!receiver) return undefined;
  const slot = await receiver.allocateSlot({
    logicalSubscriptionId: `conformance_${crypto.randomUUID()}`,
    idempotencyKey: crypto.randomUUID(),
  });
  const delivery = { mode: "webhook", url: slot.callbackUrl };
  let renewAt = Infinity;
  const ask = async () => {
    const answer = await ctx.request("events/subscribe", {
      ...ctx.target,
      delivery: { ...delivery, secret: slot.secret },
      ...cursor,
    });
    const until = Date.parse(String(answer.ok && answer.result.refreshBefore));
    renewAt = until > Date.now() ? (Date.now() + until) / 2 : Infinity;
    return answer;
  };
  const reply = await ask();
  let subscribed = reply.ok;
  const stop = async () => {
    if (!subscribed) return;
    subscribed = false;
    await ctx.request("events/unsubscribe", { ...ctx.target, delivery });
  };
  ctx.addCleanup(async () => {
    await stop();
    await receiver.removeSlot?.(slot.slotId);
  });
  if (reply.ok && typeof reply.result.id === "string") {
    await receiver.reconcile(slot.slotId, reply.result.id);
  }
  const events = async () => {
    // It ends at `refreshBefore` unless the client asks for it again.
    if (subscribed && Date.now() >= renewAt) await ask();
    const received = await receiver.getObservations(slot.slotId);
    return seenEvents(
      received
        .filter(({ bodyKind }) => bodyKind === "event")
        .map(({ eventId, eventTimestamp }) => ({
          eventId,
          timestamp: eventTimestamp,
        }))
    );
  };
  return { reply, events, refresh: ask, stop };
}

/** Make one call that starts a subscription in `mode`. */
async function call(
  ctx: RuleContext,
  mode: DeliveryMode,
  cursor: CursorParam
): Promise<CursorCall> {
  if (mode === "webhook") {
    const subscription = await subscribe(ctx, cursor);
    return subscription
      ? answered(subscription.reply, subscription.events)
      : refusal(undefined);
  }
  const params = { ...ctx.target, ...cursor };
  if (mode === "poll") {
    const reply = await ctx.request("events/poll", params);
    const events = reply.ok ? polledEvents(reply.result) : [];
    return answered(reply, () => events);
  }
  const { stream, active } = await openStream(ctx, params);
  if (active) {
    return accepted(active.params.cursor, () => streamedEvents(stream));
  }
  return refusal(stream.end?.kind === "error" ? stream.end.code : undefined);
}

/** The modes both requests can be sent in: webhook needs somewhere to deliver. */
export function comparableModes(ctx: RuleContext): DeliveryMode[] {
  const modes = ctx.modes.filter((mode) => mode !== "webhook" || ctx.receiver);
  if (modes.length === 0) {
    throw new RuleCouldNotRun(
      "the event type is only delivered by webhook, and the run has no webhook receiver"
    );
  }
  return modes;
}

/**
 * Send both requests in one mode. A refused probe says something about the
 * missing `cursor` only while `cursor: null` works, so both are sent again.
 */
export async function compareCursor(
  ctx: RuleContext,
  mode: DeliveryMode
): Promise<{ control: CursorCall; probe: CursorCall }> {
  const unclear = refusal(undefined);
  const control = await call(ctx, mode, CONTROL);
  if (control.reply !== "accepted") return { control, probe: unclear };
  const probe = await call(ctx, mode, PROBE);
  if (probe.reply !== "refused") return { control, probe };
  const controlAgain = await call(ctx, mode, CONTROL);
  const probeAgain = await call(ctx, mode, PROBE);
  const certain =
    controlAgain.reply === "accepted" && probeAgain.reply === "refused";
  return { control, probe: certain ? probe : unclear };
}

/** "events/poll, events/stream" */
export function methodsOf(legs: readonly { mode: DeliveryMode }[]): string {
  return legs.map(({ mode }) => METHOD_OF[mode]).join(", ");
}
