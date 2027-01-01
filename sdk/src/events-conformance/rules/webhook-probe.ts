/**
 * What the checks of `events/subscribe` share: a callback URL of their own,
 * the normal request, and answers reduced to what the rules talk about. The
 * Lean model is `sdk/verification/Conformance/EventsWebhookProbe.lean`.
 */
import { computeRefreshAt } from "../../events/coordinator-policy.js";
import { sleepWithSignal } from "../delivery-watchers.js";
import type { ReceiverObservation } from "../receiver.js";
import {
  RuleCouldNotRun,
  type RuleContext,
  type RuleGrade,
  type RuleReply,
  type RuleTarget,
} from "./types.js";

export const INVALID_PARAMS = -32602;
export const FORBIDDEN = -32024;
export const CALLBACK_ENDPOINT_ERROR = -32027;

/** The server stopped at a limit, before it judged the request. */
const RESOURCE_EXHAUSTED = -32025;
const NOT_FOUND = -32023;

/**
 * An answer to one request. `unclear` says nothing about the request: it has
 * no JSON-RPC code, so it may come from in front of the server, or it only
 * says that a limit was reached.
 */
export type ProbeReply =
  | { kind: "accepted" }
  | { kind: "refused"; code: number }
  | { kind: "unclear" };

export function probeReply(reply: RuleReply): ProbeReply {
  if (reply.ok) return { kind: "accepted" };
  return reply.code === null || reply.code === RESOURCE_EXHAUSTED
    ? { kind: "unclear" }
    : { kind: "refused", code: reply.code };
}

/**
 * Send a request the server must refuse with `code`. Any other code may come
 * from a passing problem, so it counts only when the server repeats it.
 */
export async function probeRefusal(
  code: number,
  send: () => Promise<RuleReply>
): Promise<ProbeReply> {
  const first = probeReply(await send());
  if (first.kind !== "refused" || first.code === code) return first;
  const again = probeReply(await send());
  const same = again.kind === "refused" && again.code === first.code;
  return same || again.kind === "accepted" ? again : { kind: "unclear" };
}

/** A callback URL of the run's receiver, and the secret it verifies with. */
export interface Callback {
  slotId: string;
  url: string;
  secret: string;
  /** Subscriptions still set to be cancelled after the check. */
  open: Set<string>;
  lease?: { check(): void; stop(): Promise<void> };
}

const openKey = (target: RuleTarget, url: string) =>
  JSON.stringify([target, url]);

export async function openCallback(ctx: RuleContext): Promise<Callback> {
  ctx.signal.throwIfAborted();
  const { receiver } = ctx;
  if (!receiver) {
    throw new RuleCouldNotRun(
      "this check needs a webhook receiver, and the run has none",
      "eventsWebhookReceiver"
    );
  }
  const { slotId, callbackUrl, secret } = await receiver.allocateSlot({
    logicalSubscriptionId: `conformance_${crypto.randomUUID()}`,
    idempotencyKey: crypto.randomUUID(),
  });
  ctx.addCleanup(async () => receiver.removeSlot?.(slotId));
  ctx.signal.throwIfAborted();
  return { slotId, url: callbackUrl, secret, open: new Set() };
}

/** What a check changes in the normal subscribe request. */
export interface SubscribeChanges {
  target?: RuleTarget;
  url?: string;
  secret?: string;
  /** The params besides the event and `delivery`. */
  rest?: Record<string, unknown>;
}

/** Send `events/subscribe`, and cancel the subscription after the check. */
export async function subscribe(
  ctx: RuleContext,
  callback: Callback,
  {
    target = ctx.target,
    url = callback.url,
    secret = callback.secret,
    rest = { cursor: null },
  }: SubscribeChanges = {}
): Promise<RuleReply> {
  ctx.signal.throwIfAborted();
  const key = openKey(target, url);
  const planCleanup = () => {
    if (callback.open.has(key)) return;
    callback.open.add(key);
    ctx.addCleanup(() => unsubscribe(ctx, callback, { target, url }));
  };
  // The server may have accepted a subscription when cancellation cuts off
  // its reply. Include that URL in cleanup even if the request never settles.
  ctx.signal.addEventListener("abort", planCleanup, { once: true });
  let reply: RuleReply;
  try {
    reply = await ctx.request("events/subscribe", {
      ...target,
      delivery: { mode: "webhook", url, secret },
      ...rest,
    });
  } finally {
    ctx.signal.removeEventListener("abort", planCleanup);
  }
  if (!reply.ok) return reply;
  planCleanup();
  ctx.signal.throwIfAborted();
  if (typeof reply.result.id === "string") {
    await ctx.receiver?.reconcile(callback.slotId, reply.result.id);
  }
  return reply;
}

/** Keep one confirmed callback alive through a slow trigger and delivery. */
export async function subscribeForDelivery(
  ctx: RuleContext,
  callback: Callback
): Promise<RuleReply> {
  const ttlMs = Math.ceil(ctx.eventWaitMs);
  const until = Date.now() + ttlMs;
  const reply = await subscribe(ctx, callback, {
    rest: { cursor: null, ttlMs },
  });
  if (!reply.ok) return reply;
  const { id, refreshBefore } = reply.result;
  let expiry = Date.parse(String(refreshBefore));
  if (!Number.isFinite(expiry) || expiry >= until) return reply;

  // A server can grant less than requested. Refresh only that same subscription.
  const stop = new AbortController();
  const signal = AbortSignal.any([ctx.signal, stop.signal]);
  const refresh = async () => {
    while (!signal.aborted && expiry < until) {
      const now = Date.now();
      const due = computeRefreshAt({
        now,
        refreshBefore: expiry,
        healthCheckIntervalMs: 0,
      });
      if (due - now < 50 || !(await sleepWithSignal(due - now, signal))) return;
      if (signal.aborted || Date.now() >= expiry) return;
      const next = await ctx.request(
        "events/subscribe",
        {
          ...ctx.target,
          delivery: {
            mode: "webhook",
            url: callback.url,
            secret: callback.secret,
          },
          cursor: null,
          ttlMs: Math.ceil(ctx.eventWaitMs),
        },
        signal
      );
      if (!next.ok) continue;
      if (next.result.id !== id) {
        expiry = 0;
        return;
      }
      expiry =
        next.result.refreshBefore === null
          ? Infinity
          : Date.parse(String(next.result.refreshBefore));
    }
  };
  const done = refresh().catch(() => {
    // Transport errors can contain the signing secret.
    expiry = 0;
  });
  callback.lease = {
    check() {
      if (!(Date.now() < expiry)) {
        throw new RuleCouldNotRun(
          "the webhook subscription could not be renewed"
        );
      }
    },
    stop() {
      stop.abort();
      return done;
    },
  };
  return reply;
}

/** Cancel a subscription that is still open: now, instead of after the check. */
export async function unsubscribe(
  ctx: RuleContext,
  callback: Callback,
  {
    target = ctx.target,
    url = callback.url,
  }: Pick<SubscribeChanges, "target" | "url"> = {}
): Promise<void> {
  const key = openKey(target, url);
  if (!callback.open.has(key)) return;
  if (callback.lease) await callback.lease.stop();
  const delivery = { mode: "webhook", url };
  const reply = await ctx.request("events/unsubscribe", {
    ...target,
    delivery,
  });
  if (!reply.ok && reply.code !== NOT_FOUND) {
    throw new RuleCouldNotRun(
      `events/unsubscribe failed with ${reply.code ?? "no answer"}`
    );
  }
  // A failed explicit stop must still be retried during final cleanup.
  callback.open.delete(key);
}

/** The challenges with which the server asked this endpoint to confirm its URL. */
export async function challengesTo(
  ctx: RuleContext,
  { slotId }: Callback
): Promise<ReceiverObservation[]> {
  const seen = (await ctx.receiver?.getObservations(slotId)) ?? [];
  return seen.filter(({ bodyKind }) => bodyKind === "verification");
}

export async function wasChallenged(
  ctx: RuleContext,
  callback: Callback
): Promise<boolean> {
  return (await challengesTo(ctx, callback)).length > 0;
}

/**
 * A webhook receiver that did not give the answer a check set has shown
 * nothing about the server. Without this, one that just says OK would make
 * every server pass.
 */
export function requireAnswer(
  ctx: RuleContext,
  what: string,
  { status }: ReceiverObservation,
  asked: number
): void {
  if (status !== asked) {
    throw new RuleCouldNotRun(
      `the webhook receiver at ${ctx.receiver?.origin} answered ${what} with ${status}, not with the ${asked} this check needs`
    );
  }
}

/** What a refusal of the normal request most likely means. */
const REFUSAL_HINTS = new Map([
  [
    INVALID_PARAMS,
    "The server may only take an https webhook URL, or need other arguments",
  ],
  [
    CALLBACK_ENDPOINT_ERROR,
    "The server could not reach the webhook URL, or could not verify it",
  ],
]);

/** Why a probe shows nothing when the normal request got no result either. */
export function controlProblem(control: ProbeReply): RuleGrade | undefined {
  if (control.kind === "accepted") return undefined;
  const hint =
    control.kind === "refused" ? REFUSAL_HINTS.get(control.code) : undefined;
  const why =
    control.kind === "unclear"
      ? "got no clear answer"
      : `was refused with ${control.code}${hint ? `. ${hint}` : ""}`;
  return {
    verdict: "could-not-run",
    message: `a normal events/subscribe ${why}`,
  };
}

/** Judge an answer to a request that the server must refuse with `code`. */
export function gradeRefusal(
  what: string,
  code: number,
  reply: ProbeReply
): RuleGrade {
  if (reply.kind === "accepted") {
    return { verdict: "failed", message: `${what} was accepted` };
  }
  if (reply.kind === "unclear") {
    return {
      verdict: "could-not-run",
      message: `${what} got no clear answer`,
    };
  }
  return reply.code === code
    ? { verdict: "passed", message: `${what} was refused with ${code}` }
    : {
        verdict: "failed",
        message: `${what} was refused with ${reply.code} instead of ${code}`,
      };
}

/**
 * One verdict for a rule that several requests must all keep: one failure
 * decides, and a pass needs every part. The rule does not apply when it does
 * not apply to any part that is left. Lean model: `gradeAll`.
 */
export function gradeAll(
  grades: readonly RuleGrade[],
  passed: string
): RuleGrade {
  const failed = grades.filter((grade) => grade.verdict === "failed");
  const open = grades.filter((grade) => grade.verdict !== "passed");
  const deciding = failed.length > 0 ? failed : open;
  if (deciding.length === 0 && grades.length > 0) {
    return { verdict: "passed", message: passed };
  }
  const beside =
    open.length > 0 &&
    open.every((grade) => grade.verdict === "not-applicable");
  const messages = new Set(deciding.map((grade) => grade.message));
  return {
    verdict:
      failed.length > 0
        ? "failed"
        : beside
          ? "not-applicable"
          : "could-not-run",
    message: [...messages].join("; ") || "nothing was sent",
  };
}
