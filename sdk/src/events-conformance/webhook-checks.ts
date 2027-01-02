/**
 * Webhook-specific conformance probes and delivery grading for Events
 * conformance. Kept in its own module so `runner.ts` stays focused on
 * orchestration and shared-trigger execution.
 */

import {
  redactWebhookSecretsInText,
  redactWebhookSecretsDeep,
} from "../mcp-client-manager/rpc-log-redaction.js";
import { needsSetupDetails } from "../conformance-input.js";
import { classifyEventsRpcError } from "../mcp-client-manager/events-ext-guards.js";
import type {
  EventDescriptorWire,
  EventsSubscribeResultWire,
} from "../mcp-client-manager/events-ext-schemas.js";
import { generateWebhookSecret } from "../mcp-client-manager/events-ext.js";
import type { MCPClientManager } from "../mcp-client-manager/MCPClientManager.js";
import type { EventsProfile } from "../events/profiles.js";
import { computeRefreshAt } from "../events/coordinator-policy.js";
import {
  sleepWithSignal,
  type watchWebhookDelivery,
} from "./delivery-watchers.js";
import type {
  EventsConformanceReceiverPort,
  ReceiverObservation,
} from "./receiver.js";
import type {
  EventsCheckId,
  EventsCheckResult,
  EventsConformanceDeliveryEvidence,
  EventsConformanceProgressEvent,
} from "./types.js";
import type { ResolvedConformanceTrigger } from "./triggers.js";

export interface ResolvedWebhookTarget {
  descriptor: EventDescriptorWire;
  arguments: Record<string, unknown>;
  trigger?: ResolvedConformanceTrigger;
  waitForEventMs?: number;
}

export interface MainWebhookState {
  target: ResolvedWebhookTarget;
  slotId: string;
  callbackUrl: string;
  secret: string;
  subscription: EventsSubscribeResultWire;
  unsubscribed: boolean;
}

export interface WebhookProbeContext {
  onHttpAccepted: () => void;
  manager: MCPClientManager;
  serverId: string;
  beta: boolean;
  profileDef: EventsProfile;
  deliveryIdCheck: EventsCheckId;
  webhookDeliveryChecks: readonly EventsCheckId[];
  selected: ReadonlySet<EventsCheckId>;
  signal?: AbortSignal;
  record: (
    id: EventsCheckId,
    status: EventsCheckResult["status"] | "violation",
    message: string,
    extras?: {
      skipReason?: EventsCheckResult["skipReason"];
      details?: Record<string, unknown>;
      startedAt?: number;
      title?: string;
    }
  ) => void;
  skipAll: (
    ids: readonly EventsCheckId[],
    message: string,
    reason: "not-applicable" | "could-not-run",
    details?: Record<string, unknown>
  ) => void;
  addCleanup: (label: string, run: () => Promise<void>) => void;
  onProgress?: (event: EventsConformanceProgressEvent) => void;
}

function errorCode(error: unknown): number | undefined {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "number" ? code : undefined;
}

const REQUESTED_TTL_MS = 60 * 60 * 1000;

async function subscribe(
  ctx: WebhookProbeContext,
  descriptor: EventDescriptorWire,
  args: Record<string, unknown>,
  url: string,
  secret: string,
  ttlMs: number | null | undefined,
  options?: Parameters<MCPClientManager["subscribeServerEvents"]>[2]
): Promise<EventsSubscribeResultWire> {
  return ctx.manager.subscribeServerEvents(
    ctx.serverId,
    {
      name: descriptor.name,
      arguments: args,
      delivery: { url, secret },
      cursor: null,
      ...(ttlMs !== undefined ? { ttlMs } : {}),
    },
    options
  );
}

async function allocate(
  ctx: WebhookProbeContext,
  rx: EventsConformanceReceiverPort
): Promise<{ slotId: string; callbackUrl: string; secret: string }> {
  const allocated = await rx.allocateSlot({
    logicalSubscriptionId: `conformance_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
    idempotencyKey: crypto.randomUUID(),
    pendingTtlMs: 5 * 60 * 1000,
  });
  if (rx.removeSlot) {
    const removeSlot = rx.removeSlot.bind(rx);
    ctx.addCleanup(`remove test slot ${allocated.slotId}`, () =>
      removeSlot(allocated.slotId)
    );
  }
  return allocated;
}

async function quietUnsubscribe(
  ctx: WebhookProbeContext,
  descriptor: EventDescriptorWire,
  args: Record<string, unknown>,
  url: string
): Promise<boolean> {
  try {
    await ctx.manager.unsubscribeServerEvents(ctx.serverId, {
      name: descriptor.name,
      arguments: args,
      delivery: { url },
    });
    return true;
  } catch {
    return false;
  }
}

function markReceiverSetup(ctx: WebhookProbeContext, ids: EventsCheckId[]) {
  const message = "Set up an HTTPS receiver to test delivery.";
  ctx.skipAll(
    ids,
    message,
    "could-not-run",
    needsSetupDetails("eventsWebhookReceiver", message)
  );
}

async function probeInvalidSecret(
  ctx: WebhookProbeContext,
  target: ResolvedWebhookTarget,
  rx: EventsConformanceReceiverPort
) {
  const { descriptor, arguments: args } = target;
  if (
    ctx.selected.has("events-subscribe-rejects-invalid-secret") &&
    !ctx.signal?.aborted
  ) {
    const startedAt = Date.now();
    const slot = await allocate(ctx, rx);
    const badSecret = `whsec_${btoa("12345678")}`;
    try {
      await subscribe(
        ctx,
        descriptor,
        args,
        slot.callbackUrl,
        badSecret,
        60_000
      );
      ctx.record(
        "events-subscribe-rejects-invalid-secret",
        "violation",
        "an 8-byte secret was accepted",
        { startedAt }
      );
      await quietUnsubscribe(ctx, descriptor, args, slot.callbackUrl);
    } catch (error) {
      const code = errorCode(error);
      ctx.record(
        "events-subscribe-rejects-invalid-secret",
        code === -32602 ? "passed" : "violation",
        code === -32602
          ? "rejected with -32602"
          : `rejected with ${code ?? "no code"} instead of -32602`,
        { startedAt }
      );
    }
  }
}

export async function runWebhookSetupAndStaticProbes(
  ctx: WebhookProbeContext,
  target: ResolvedWebhookTarget,
  rx?: EventsConformanceReceiverPort
): Promise<MainWebhookState | undefined> {
  const { descriptor, arguments: args } = target;
  const mainChecks: EventsCheckId[] = [
    "events-subscribe-result-shape",
    "events-receiver-consent",
    "events-no-expiry-only-when-requested",
    "events-granted-lifetime",
    "events-subscribe-idempotent",
    "events-unsubscribe-twice",
    ...ctx.webhookDeliveryChecks,
  ];

  let acceptedHttp = false;
  if (
    ctx.selected.has("events-subscribe-rejects-http-callback") &&
    !ctx.signal?.aborted
  ) {
    const startedAt = Date.now();
    const probeUrl = `http://callback.invalid/hooks/${crypto.randomUUID()}`;
    try {
      await subscribe(
        ctx,
        descriptor,
        args,
        probeUrl,
        generateWebhookSecret(),
        60_000
      );
      acceptedHttp = true;
      ctx.onHttpAccepted();
      ctx.record(
        "events-subscribe-rejects-http-callback",
        "violation",
        "a plain-http callback URL was accepted",
        { startedAt }
      );
      await quietUnsubscribe(ctx, descriptor, args, probeUrl);
    } catch (error) {
      const code = errorCode(error);
      ctx.record(
        "events-subscribe-rejects-http-callback",
        code === -32602 ? "passed" : "skipped",
        code === -32602
          ? "rejected with -32602"
          : "could not confirm whether the server enforces HTTPS",
        {
          startedAt,
          ...(code === -32602 ? {} : { skipReason: "could-not-run" }),
        }
      );
    }
  }

  if (
    ctx.selected.has("events-private-callback-rejected") &&
    !ctx.signal?.aborted
  ) {
    const privateUrl = `https://10.255.255.1/i/private/s/${crypto.randomUUID()}`;
    try {
      await subscribe(
        ctx,
        descriptor,
        args,
        privateUrl,
        generateWebhookSecret(),
        60_000
      );
      ctx.record(
        "events-private-callback-rejected",
        "violation",
        "a private (10.0.0.0/8) callback was accepted"
      );
      await quietUnsubscribe(ctx, descriptor, args, privateUrl);
    } catch (error) {
      const code = errorCode(error);
      ctx.record(
        "events-private-callback-rejected",
        code === -32602 ? "passed" : "skipped",
        code === -32602
          ? "rejected with -32602"
          : "could not verify private callback rejection",
        code === -32602 ? {} : { skipReason: "could-not-run" }
      );
    }
  }

  const receiverChecks: EventsCheckId[] = [
    ...mainChecks,
    "events-subscribe-rejects-invalid-secret",
    "events-consent-failure-blocks-delivery",
    "events-no-redirect-follow",
  ];
  if (!receiverChecks.some((id) => ctx.selected.has(id)) || ctx.signal?.aborted)
    return;
  if (!rx) {
    markReceiverSetup(ctx, receiverChecks);
    return;
  }

  // A valid control subscription distinguishes rejection of HTTP from
  // rejection of a bad secret or a failed consent challenge.
  if (!rx.insecure) await probeInvalidSecret(ctx, target, rx);
  if (
    (!rx.insecure && !mainChecks.some((id) => ctx.selected.has(id))) ||
    ctx.signal?.aborted
  ) {
    return undefined;
  }

  const main = await allocate(ctx, rx);
  const requestedTtl = REQUESTED_TTL_MS;
  let first: EventsSubscribeResultWire;
  let accepted = false;
  const subscribedAt = Date.now();
  try {
    first = await subscribe(
      ctx,
      descriptor,
      args,
      main.callbackUrl,
      main.secret,
      requestedTtl
    );
    accepted = true;
    if (rx.insecure) {
      ctx.onHttpAccepted();
      ctx.record(
        "events-subscribe-rejects-http-callback",
        "violation",
        "the server accepted the local HTTP callback",
        { startedAt: subscribedAt }
      );
    }
    ctx.record(
      "events-subscribe-result-shape",
      "passed",
      `id ${first.id}, refreshBefore ${String(first.refreshBefore)}`,
      { startedAt: subscribedAt }
    );
  } catch (error) {
    const message = redactWebhookSecretsInText(
      error instanceof Error ? error.message : String(error),
      [main.secret]
    );
    if (accepted)
      await quietUnsubscribe(ctx, descriptor, args, main.callbackUrl);
    // The spec tells a server to refuse an `http://` URL with this code, but sets
    // no text for it, so the text can't decide.
    if (!accepted && rx.insecure && errorCode(error) === -32602) {
      if (!acceptedHttp) {
        ctx.record(
          "events-subscribe-rejects-http-callback",
          "passed",
          "rejected with -32602"
        );
      }
      markReceiverSetup(ctx, receiverChecks);
      return;
    }
    const classified = classifyEventsRpcError(
      "events/subscribe",
      error,
      ctx.beta ? "beta" : "legacy"
    );
    ctx.record(
      "events-subscribe-result-shape",
      "violation",
      `subscribe failed: ${message}`,
      {
        startedAt: subscribedAt,
        ...(classified
          ? {
              details: {
                kind: classified.kind,
                data: redactWebhookSecretsDeep(classified.data, [main.secret]),
              },
            }
          : {}),
      }
    );
    ctx.skipAll(
      rx.insecure ? receiverChecks : mainChecks,
      "the main subscription could not be created",
      "could-not-run"
    );
    return undefined;
  }

  try {
    await rx.reconcile(main.slotId, first.id);
  } catch {
    const removed = await quietUnsubscribe(
      ctx,
      descriptor,
      args,
      main.callbackUrl
    );
    ctx.skipAll(
      mainChecks,
      removed
        ? "The receiver could not register the subscription."
        : "The receiver could not register the subscription and cleanup failed.",
      "could-not-run"
    );
    return undefined;
  }

  const state: MainWebhookState = {
    target,
    slotId: main.slotId,
    callbackUrl: main.callbackUrl,
    secret: main.secret,
    subscription: first,
    unsubscribed: false,
  };
  // A later probe can fail before the caller receives the subscription.
  ctx.addCleanup(`unsubscribe ${descriptor.name}`, async () => {
    if (!state.unsubscribed) {
      await ctx.manager.unsubscribeServerEvents(ctx.serverId, {
        name: descriptor.name,
        arguments: args,
        delivery: { url: state.callbackUrl },
      });
    }
  });

  if (rx.insecure) await probeInvalidSecret(ctx, target, rx);
  if (ctx.selected.has("events-receiver-consent")) {
    const obs = await rx.getObservations(main.slotId);
    const verification = obs.find((o) => o.bodyKind === "verification");
    const firstEventIndex = obs.findIndex((o) => o.bodyKind === "event");
    const verificationIndex = obs.findIndex(
      (o) => o.bodyKind === "verification"
    );
    if (!verification) {
      ctx.record(
        "events-receiver-consent",
        "skipped",
        "no verification challenge was sent; the server may use an allowlist, out-of-band verification or the well-known document, which this run cannot observe",
        { skipReason: "not-applicable" }
      );
    } else {
      const ok =
        verification.status === 200 &&
        (firstEventIndex === -1 || verificationIndex < firstEventIndex);
      ctx.record(
        "events-receiver-consent",
        ok ? "passed" : "violation",
        ok
          ? "a signed challenge preceded every delivery"
          : "an event was delivered before consent"
      );
    }
  }

  if (
    ctx.selected.has("events-no-expiry-only-when-requested") ||
    ctx.selected.has("events-granted-lifetime")
  ) {
    if (first.refreshBefore === null) {
      ctx.record(
        "events-no-expiry-only-when-requested",
        "violation",
        "refreshBefore:null granted for a finite ttlMs"
      );
      ctx.record(
        "events-granted-lifetime",
        "skipped",
        "no finite grant to compare",
        {
          skipReason: "not-applicable",
        }
      );
    } else {
      ctx.record(
        "events-no-expiry-only-when-requested",
        "passed",
        "finite grant for a finite request"
      );
      const grantedMs = Date.parse(first.refreshBefore!) - subscribedAt;
      ctx.record(
        "events-granted-lifetime",
        grantedMs <= requestedTtl + 60_000 ? "passed" : "violation",
        `requested ${requestedTtl} ms, granted ~${grantedMs} ms` +
          (grantedMs > requestedTtl + 60_000
            ? " (longer than requested; only a clamp UP to a server minimum is sanctioned)"
            : ""),
        { details: { requestedTtlMs: requestedTtl, grantedMs } }
      );
    }
  }

  if (ctx.selected.has("events-subscribe-idempotent") && !ctx.signal?.aborted) {
    try {
      const second = await subscribe(
        ctx,
        descriptor,
        args,
        main.callbackUrl,
        main.secret,
        requestedTtl
      );
      ctx.record(
        "events-subscribe-idempotent",
        second.id === first.id ? "passed" : "violation",
        second.id === first.id
          ? "same id on re-subscribe"
          : `re-subscribe returned ${second.id}, first was ${first.id}`
      );
    } catch (error) {
      ctx.record(
        "events-subscribe-idempotent",
        "violation",
        `re-subscribe failed: ${redactWebhookSecretsInText((error as Error).message, [main.secret])}`
      );
    }
  }

  return state;
}

/** Keep the same slot alive through trigger delays and the delivery wait.
 * Join any in-flight refresh before cleanup so it cannot undo unsubscribe. */
export function keepWebhookActive(
  ctx: WebhookProbeContext,
  state: MainWebhookState
) {
  const stop = new AbortController();
  const signal = ctx.signal
    ? AbortSignal.any([ctx.signal, stop.signal])
    : stop.signal;
  const refresh = async () => {
    while (!signal.aborted && state.subscription.refreshBefore) {
      const now = Date.now();
      const expiry = Date.parse(state.subscription.refreshBefore);
      if (!Number.isFinite(expiry) || expiry <= now) return false;
      const due = computeRefreshAt({
        now,
        refreshBefore: expiry,
        healthCheckIntervalMs: 0,
      });
      // Fail an unusably short grant instead of looping or waiting past expiry.
      if (due - now < 50) return false;
      if (!(await sleepWithSignal(due - now, signal))) break;
      if (Date.now() >= expiry) return false;
      const next = await subscribe(
        ctx,
        state.target.descriptor,
        state.target.arguments,
        state.callbackUrl,
        state.secret,
        REQUESTED_TTL_MS,
        { timeout: 5_000, signal: ctx.signal }
      );
      if (next.id !== state.subscription.id) return false;
      state.subscription = next;
    }
    return true;
  };
  // The RPC error can contain the webhook secret. Only report a safe reason.
  const done = refresh().catch(() => false);
  return () => {
    stop.abort();
    return done;
  };
}

export function gradeWebhookDelivery(
  ctx: WebhookProbeContext,
  state: MainWebhookState,
  watched: Awaited<ReturnType<typeof watchWebhookDelivery>>,
  triggerDetails: Record<string, unknown>
): EventsConformanceDeliveryEvidence | undefined {
  const oversized = watched.rejections.some(
    (r) => r.reason === "body_too_large"
  );
  if (oversized && watched.status !== "cancelled") {
    ctx.record(
      "events-delivery-body-size",
      "violation",
      "The webhook exceeded the receiver size limit."
    );
  }
  const badSignature = watched.rejections.some(
    (r) => r.reason === "bad_signature" || r.reason === "stale_timestamp"
  );
  if (watched.status !== "delivered" || !watched.observation) {
    if (badSignature && watched.status !== "cancelled") {
      ctx.record(
        "events-delivery-signature",
        "violation",
        "The receiver rejected the delivery signature."
      );
    }
    const reason =
      watched.status === "cancelled"
        ? "run cancelled before webhook delivery arrived"
        : triggerDetails.triggerUncertain
          ? `no event delivery arrived in time (trigger outcome uncertain: ${String(triggerDetails.triggerNote ?? "unknown")})`
          : triggerDetails.refreshFailed
            ? "The webhook subscription could not be renewed before delivery."
            : "no event delivery arrived in time";
    ctx.skipAll(ctx.webhookDeliveryChecks, reason, "could-not-run", {
      mode: "webhook",
      eventName: state.target.descriptor.name,
      ...triggerDetails,
    });
    return undefined;
  }
  const delivery: ReceiverObservation = watched.observation;
  const evidence: EventsConformanceDeliveryEvidence = {
    mode: "webhook",
    eventName: delivery.eventName ?? state.target.descriptor.name,
    ...(delivery.eventId ? { eventId: delivery.eventId } : {}),
    ...(delivery.eventTimestamp ? { timestamp: delivery.eventTimestamp } : {}),
    receivedAt: delivery.at,
    ...(delivery.eventData ? { data: delivery.eventData } : {}),
    ...(delivery.contentType ? { contentType: delivery.contentType } : {}),
    bodyBytes: delivery.bodyBytes,
    ...(delivery.webhookId ? { webhookId: delivery.webhookId } : {}),
  };
  ctx.onProgress?.({ phase: "delivery_observed", mode: "webhook", evidence });

  const baseDetails = {
    mode: "webhook",
    eventName: evidence.eventName,
    ...(evidence.eventId ? { eventId: evidence.eventId } : {}),
    ...triggerDetails,
  };
  ctx.record(
    "events-delivery-signature",
    delivery.status === 200 && !badSignature ? "passed" : "violation",
    badSignature
      ? "The receiver rejected the delivery signature."
      : delivery.status === 200
        ? "signature verified over the raw body"
        : `receiver answered ${delivery.status}`,
    { details: baseDetails }
  );
  ctx.record(
    ctx.deliveryIdCheck,
    (
      ctx.beta
        ? /^[A-Za-z0-9_-]+$/.test(delivery.webhookId ?? "") &&
          delivery.webhookId !== delivery.eventId
        : delivery.webhookId === delivery.eventId
    )
      ? "passed"
      : "violation",
    `webhook-id ${delivery.webhookId ?? "(missing)"}, eventId ${delivery.eventId ?? "(missing)"}`,
    { details: baseDetails }
  );
  ctx.record(
    "events-subscription-id-header",
    delivery.subscriptionIdHeader === state.subscription.id
      ? "passed"
      : "violation",
    `X-MCP-Subscription-Id ${delivery.subscriptionIdHeader ?? "(missing)"}, subscription ${state.subscription.id}`,
    { details: baseDetails }
  );
  ctx.record(
    "events-delivery-content-type",
    (delivery.contentType ?? "").toLowerCase().startsWith("application/json")
      ? "passed"
      : "violation",
    `content-type ${delivery.contentType ?? "(missing)"}`,
    { details: baseDetails }
  );
  if (!oversized)
    ctx.record(
      "events-delivery-body-size",
      delivery.bodyBytes <= ctx.profileDef.maxBodyBytes.value.bytes
        ? "passed"
        : "violation",
      `${delivery.bodyBytes} bytes`,
      { details: baseDetails }
    );
  return evidence;
}

export async function runWebhookSecurityProbes(
  ctx: WebhookProbeContext,
  target: ResolvedWebhookTarget,
  rx: EventsConformanceReceiverPort
): Promise<void> {
  const { descriptor, arguments: args } = target;

  if (
    ctx.selected.has("events-consent-failure-blocks-delivery") &&
    !ctx.signal?.aborted
  ) {
    const refuse = await allocate(ctx, rx);
    await rx.refuseChallenge(refuse.slotId);
    try {
      await subscribe(
        ctx,
        descriptor,
        args,
        refuse.callbackUrl,
        refuse.secret,
        60_000
      );
      const obs = await rx.getObservations(refuse.slotId);
      const challenged = obs.some((o) => o.bodyKind === "verification");
      ctx.record(
        "events-consent-failure-blocks-delivery",
        challenged ? "violation" : "skipped",
        challenged
          ? "the subscription was accepted after the receiver refused the challenge"
          : "no challenge was sent (consent by another method)",
        challenged ? {} : { skipReason: "not-applicable" }
      );
      await quietUnsubscribe(ctx, descriptor, args, refuse.callbackUrl);
    } catch (error) {
      const classified = classifyEventsRpcError(
        "events/subscribe",
        error,
        ctx.beta ? "beta" : "legacy"
      );
      ctx.record(
        "events-consent-failure-blocks-delivery",
        classified?.kind === "CallbackEndpointError" ? "passed" : "violation",
        classified?.kind === "CallbackEndpointError"
          ? `refused with ${classified.code} (${String((classified.data as { reason?: unknown } | undefined)?.reason)})`
          : `refused, but with ${errorCode(error) ?? "no code"} instead of CallbackEndpointError`
      );
    }
  }

  if (ctx.selected.has("events-no-redirect-follow") && !ctx.signal?.aborted) {
    const trap = await allocate(ctx, rx);
    await rx.redirect(trap.slotId);
    let rejectedChallenge = false;
    try {
      await subscribe(
        ctx,
        descriptor,
        args,
        trap.callbackUrl,
        trap.secret,
        60_000
      );
      await quietUnsubscribe(ctx, descriptor, args, trap.callbackUrl);
    } catch {
      rejectedChallenge = true;
    }
    const hits = await rx.getRedirectHits(trap.slotId);
    const followed = hits.length > 0;
    if (
      !followed &&
      rx.recordsRedirectResponses &&
      !(await rx.getObservations(trap.slotId)).some((o) => o.status === 307)
    ) {
      ctx.record(
        "events-no-redirect-follow",
        "skipped",
        "The callback never received the redirect probe.",
        { skipReason: "could-not-run" }
      );
      return;
    }
    ctx.record(
      "events-no-redirect-follow",
      followed ? "violation" : "passed",
      followed
        ? "the server followed a redirect from the callback URL"
        : rejectedChallenge
          ? "the redirect was not followed and the server rejected the 3xx challenge"
          : "the redirect was not followed"
    );
  }
}
