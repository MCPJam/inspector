/**
 * Webhook delivery for the dual-era fixture's Events server: `events/subscribe`
 * and `events/unsubscribe`, the verification challenge, signed deliveries and
 * their retries. Everything is kept in memory, which suits the short grants.
 *
 * What a real deployment would decide and this server decides for tests:
 *   - The caller. The fixture has no login, so only a URL with the
 *     `eventsCaller=trusted` switch has a principal. Every other URL refuses
 *     webhook calls with Forbidden, as an unauthenticated server must.
 *   - Loopback callbacks are allowed. The spec lets a server be configured
 *     that way, and a test receiver lives on 127.0.0.1.
 *   - Timers are short: a failed delivery is tried again after 1 s and 2 s,
 *     then given up on.
 */

import { createHash, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { buildWebhookHeaders } from "../../src/events/standard-webhooks.js";
import type { FixtureEvents, StoredFixtureEvent } from "./dual-era-events.js";
import {
  failFixtureRequest,
  FIXTURE_ERROR_CODES,
} from "./dual-era-events-errors.js";

export interface FixtureWebhookOptions {
  /** The `fetch` deliveries use. A test passes one that trusts its receiver. */
  deliveryFetch?: typeof fetch;
  /** Waits before the second and later attempts of a delivery, in ms. */
  retryDelaysMs?: readonly number[];
  /** The lifetime granted to a subscription that suggests none, in ms. */
  ttlMs?: number;
}

/** One of the six words `deliveryStatus.lastError` and `data.reason` may be. */
type DeliveryErrorCategory =
  | "connection_refused"
  | "timeout"
  | "tls_error"
  | "http_4xx"
  | "http_5xx"
  | "challenge_failed";

const DEFAULT_RETRY_DELAYS_MS = [1_000, 2_000];
const ATTEMPT_TIMEOUT_MS = 5_000;
const DEFAULT_TTL_MS = 60_000;
/** A shorter suggestion is raised to this; a longer one is cut to the maximum. */
const MIN_TTL_MS = 1_000;
const MAX_TTL_MS = 60 * 60_000;
/** What the `long-grant` switch grants. */
const LONG_TTL_MS = 24 * 60 * 60_000;
/** How long a replaced secret still signs, so in-flight deliveries verify. */
const ROTATION_GRACE_MS = 5_000;

const subscribeParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: z.looseObject({ url: z.string(), secret: z.string() }),
  cursor: z.string().nullish(),
  maxAgeMs: z.number().int().nonnegative().optional(),
  ttlMs: z.number().int().positive().nullish(),
});

const unsubscribeParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: z.looseObject({ url: z.string() }),
});

interface Subscription {
  id: string;
  key: string;
  url: string;
  /** Newest first. More than one only while a rotation's grace window runs. */
  secrets: string[];
  /** ms since the epoch, or null for no expiry. */
  expiresAt: number | null;
  /** Every event at or before this position is delivered or given up on. */
  watermark: number;
  /** Positions after the watermark that are already settled. */
  settled: Set<number>;
  lastDeliveryAt: string | null;
  /** A {@link DeliveryErrorCategory}, unless a `webhook` switch breaks it. */
  lastError: string | null;
  failedSince: string | null;
  closed: boolean;
  ignoredChallenge?: boolean;
}

/** One POST as it goes on the wire. */
interface SignedPost {
  headers: Record<string, string>;
  body: string;
}

type PostOutcome =
  | { status: number; response: Response }
  | { status: undefined; category: DeliveryErrorCategory };

/** `whsec_` followed by base64 of 24 to 64 bytes, and nothing else. */
function isWebhookSecret(secret: string): boolean {
  const encoded = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret)?.[1];
  if (!encoded || encoded.length % 4 !== 0) return false;
  const bytes = Buffer.from(encoded, "base64").length;
  return bytes >= 24 && bytes <= 64;
}

/**
 * What a secret signs with. A switch that takes a malformed secret still has
 * to sign its deliveries, so that secret is hashed into a well-formed one.
 */
function signingSecret(secret: string): string {
  return isWebhookSecret(secret)
    ? secret
    : `whsec_${createHash("sha256").update(secret).digest("base64")}`;
}

function hasProtocol(url: string, protocol: "http:" | "https:"): boolean {
  return URL.canParse(url) && new URL(url).protocol === protocol;
}

/** The spec has no word for a refused redirect; a 3xx counts with the 4xx. */
function statusCategory(status: number): DeliveryErrorCategory {
  return status >= 500 ? "http_5xx" : "http_4xx";
}

function networkCategory(error: unknown): DeliveryErrorCategory {
  const cause = error instanceof Error ? error.cause : undefined;
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? String(cause.code)
      : "";
  if (/CERT|TLS|SELF_SIGNED|VERIFY_LEAF|SSL/.test(code)) return "tls_error";
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  return "connection_refused";
}

export class FixtureWebhooks {
  private readonly subscriptions = new Map<string, Subscription>();
  /** A cached challenge failure still delays deliveries to later subscriptions. */
  private readonly ignoredChallenges = new Map<string, boolean>();
  private readonly deliveryIds = new WeakMap<
    StoredFixtureEvent,
    Map<string, string>
  >();

  constructor(
    private readonly events: FixtureEvents,
    private readonly options: FixtureWebhookOptions = {}
  ) {}

  private get broken() {
    return this.events.switches.eventsSubscribe;
  }

  private get brokenDelivery() {
    return this.events.switches.webhook;
  }

  private requirePrincipal(): string {
    if (this.events.principal) return this.events.principal;
    return this.broken === "forbidden-32600"
      ? failFixtureRequest(
          FIXTURE_ERROR_CODES.InvalidRequest,
          "Invalid Request"
        )
      : failFixtureRequest(FIXTURE_ERROR_CODES.Forbidden, "Forbidden");
  }

  /** `https` only. */
  private checkUrl(url: string): void {
    if (hasProtocol(url, "https:")) return;
    if (this.broken === "http-url" && hasProtocol(url, "http:")) return;
    if (this.broken === "http-url-32027") {
      failFixtureRequest(
        FIXTURE_ERROR_CODES.CallbackEndpointError,
        "CallbackEndpointError"
      );
    }
    failFixtureRequest(FIXTURE_ERROR_CODES.InvalidParams, "InvalidParams");
  }

  private checkSecret(secret: string): void {
    if (isWebhookSecret(secret) || this.broken === "any-secret") return;
    if (
      this.broken === "any-length-secret" &&
      /^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)
    ) {
      return;
    }
    if (this.broken === "secret-32600") {
      failFixtureRequest(FIXTURE_ERROR_CODES.InvalidRequest, "Invalid Request");
    }
    failFixtureRequest(FIXTURE_ERROR_CODES.InvalidParams, "InvalidParams");
  }

  /** No expiry only when the client asked for it with `ttlMs: null`. */
  private expiryFor(ttlMs: number | null | undefined): number | null {
    if (ttlMs === null) return null;
    if (this.broken === "null-grant" && ttlMs !== undefined) return null;
    if (this.broken === "null-default" && ttlMs === undefined) return null;
    if (this.broken === "long-grant") return Date.now() + LONG_TTL_MS;
    const max = this.broken === "short-grant" ? DEFAULT_TTL_MS : MAX_TTL_MS;
    const asked = ttlMs ?? this.options.ttlMs ?? DEFAULT_TTL_MS;
    return Date.now() + Math.min(max, Math.max(MIN_TTL_MS, asked));
  }

  activeIds(): string[] {
    return [...this.subscriptions.values()]
      .filter((subscription) => this.live(subscription))
      .map(({ id }) => id);
  }

  /** Sign `body` for the moment it is sent. */
  private async sign(
    subscription: Subscription,
    webhookId: string,
    body: string
  ): Promise<SignedPost> {
    const headers = await buildWebhookHeaders({
      secrets: subscription.secrets.map(signingSecret),
      webhookId,
      timestampSeconds: Math.floor(Date.now() / 1000),
      body,
      subscriptionId:
        this.brokenDelivery === "wrong-subscription-id"
          ? "sub_0000000000000000"
          : subscription.id,
    });
    if (this.brokenDelivery === "no-signature") {
      delete headers["webhook-signature"];
    }
    if (this.brokenDelivery === "no-subscription-id") {
      delete headers["x-mcp-subscription-id"];
    }
    return { headers, body };
  }

  /**
   * One POST. Resolves with the status, or the reason none came. Neither a
   * delivery nor the challenge follows a redirect, unless a switch says so.
   */
  private async post(
    url: string,
    signed: SignedPost,
    followWith: "follow-redirect" | "follow-challenge-redirect"
  ): Promise<PostOutcome> {
    try {
      const response = await (this.options.deliveryFetch ?? fetch)(url, {
        method: "POST",
        ...signed,
        redirect: this.brokenDelivery === followWith ? "follow" : "manual",
        signal: AbortSignal.any([
          AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
          this.events.controls.signal,
        ]),
      });
      return { status: response.status, response };
    } catch (error) {
      return { status: undefined, category: networkCategory(error) };
    }
  }

  /** Prove the endpoint wants deliveries before the first one is sent. */
  private async verify(principal: string, subscription: Subscription) {
    const proof = `${principal} ${subscription.url}`;
    if (this.brokenDelivery === "no-challenge") return;
    const ignored = this.ignoredChallenges.get(proof);
    if (ignored !== undefined) {
      subscription.ignoredChallenge = ignored;
      return;
    }
    const challenge = randomBytes(16).toString("hex");
    const outcome = await this.post(
      subscription.url,
      await this.sign(
        subscription,
        `msg_verification_${randomBytes(9).toString("base64url")}`,
        JSON.stringify({ type: "verification", challenge })
      ),
      "follow-challenge-redirect"
    );
    let reason: DeliveryErrorCategory | undefined;
    if (outcome.status === undefined) {
      // The one switch that takes a plain-http callback also gets the URLs of
      // receivers that speak only https. Nobody can answer there.
      if (!hasProtocol(subscription.url, "https:")) return;
      reason = outcome.category;
    } else {
      const answer: unknown = await outcome.response.json().catch(() => null);
      const echoed =
        typeof answer === "object" && answer !== null && "challenge" in answer
          ? answer.challenge
          : undefined;
      const accepted = outcome.status >= 200 && outcome.status < 300;
      if (!accepted || echoed !== challenge) reason = "challenge_failed";
    }
    if (reason && this.brokenDelivery !== "ignore-challenge") {
      failFixtureRequest(
        FIXTURE_ERROR_CODES.CallbackEndpointError,
        "CallbackEndpointError",
        { reason }
      );
    }
    subscription.ignoredChallenge = !!reason;
    this.ignoredChallenges.set(proof, subscription.ignoredChallenge);
  }

  private settle(subscription: Subscription, position: number): void {
    subscription.settled.add(position);
    while (subscription.settled.delete(subscription.watermark + 1)) {
      subscription.watermark += 1;
    }
  }

  private live(subscription: Subscription): boolean {
    if (subscription.closed) return false;
    if (
      subscription.expiresAt !== null &&
      Date.now() > subscription.expiresAt
    ) {
      this.drop(subscription);
      return false;
    }
    return true;
  }

  private drop(subscription: Subscription): void {
    subscription.closed = true;
    this.subscriptions.delete(subscription.key);
    this.events.controls.record("closed", { subscriptionId: subscription.id });
  }

  /** What a retry really sends: the same as `signed`, unless a switch breaks it. */
  private retryOf(first: SignedPost, signed: SignedPost): SignedPost {
    if (this.brokenDelivery === "retry-stale") return first;
    if (this.brokenDelivery !== "retry-old-signature") return signed;
    const old = first.headers["webhook-signature"]!;
    return {
      ...signed,
      headers: { ...signed.headers, "webhook-signature": old },
    };
  }

  /** What `deliveryStatus.lastError` says about a failed attempt. */
  private async lastErrorFor(outcome: PostOutcome): Promise<string> {
    if (this.brokenDelivery === "error-other-word") return "server_error";
    if (outcome.status === undefined) return outcome.category;
    if (this.brokenDelivery === "error-raw-body") {
      return await outcome.response.text();
    }
    return this.brokenDelivery === "error-status-line"
      ? `HTTP/1.1 ${outcome.status} ${outcome.response.statusText}`
      : statusCategory(outcome.status);
  }

  /** 410 and 413 are final for one delivery; the subscription lives on. */
  private isFinal(status: number | undefined): boolean {
    if (this.brokenDelivery === "no-retry") return true;
    return (
      (status === 410 && this.brokenDelivery !== "retry-410") ||
      (status === 413 && this.brokenDelivery !== "retry-413")
    );
  }

  /** Random for each event and subscription, unless a switch breaks it. */
  private webhookIdFor(
    { eventId }: StoredFixtureEvent,
    subscription: Subscription
  ): string {
    if (this.brokenDelivery === "id-from-event") return eventId;
    if (this.brokenDelivery === "id-event-changed") {
      return `${eventId.replaceAll("-", "")}_${subscription.id}`;
    }
    return this.brokenDelivery === "id-event-hash"
      ? `msg_${createHash("sha256").update(eventId).digest("base64url")}`
      : `msg_${randomBytes(18).toString("base64url")}`;
  }

  /** Deliver one event, trying again after each retryable failure. */
  private async deliver(
    subscription: Subscription,
    event: StoredFixtureEvent,
    duplicate = false
  ): Promise<void> {
    const ids = this.deliveryIds.get(event) ?? new Map<string, string>();
    const webhookId =
      ids.get(subscription.id) ?? this.webhookIdFor(event, subscription);
    if (this.events.switches.eventsDuplicateMs) {
      ids.set(subscription.id, webhookId);
      this.deliveryIds.set(event, ids);
    }
    const { position, ...occurrence } = event;
    if (this.brokenDelivery === "large-body") {
      const note = "x".repeat(256 * 1024);
      occurrence.data = { ...occurrence.data, note };
    }
    const delays = this.options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    let first: SignedPost | undefined;
    for (let attempt = 0; this.live(subscription); attempt += 1) {
      // The cursor is this event's own position only once nothing before it
      // is still in flight; until then it is the watermark.
      const safe =
        subscription.watermark === position - 1
          ? position
          : subscription.watermark;
      const signed = await this.sign(
        subscription,
        webhookId,
        JSON.stringify({ ...occurrence, cursor: this.events.cursorAt(safe) })
      );
      const details = {
        subscriptionId: subscription.id,
        eventId: event.eventId,
      };
      this.events.controls.record("delivery", details);
      const outcome = await this.post(
        subscription.url,
        first ? this.retryOf(first, signed) : signed,
        "follow-redirect"
      );
      this.events.controls.record("response", {
        ...details,
        status: outcome.status,
      });
      if (duplicate || !this.live(subscription)) return;
      first ??= signed;
      const now = new Date().toISOString();
      if (
        outcome.status !== undefined &&
        outcome.status >= 200 &&
        outcome.status < 300
      ) {
        subscription.lastDeliveryAt = now;
        subscription.lastError = null;
        subscription.failedSince = null;
        break;
      }
      subscription.lastError = await this.lastErrorFor(outcome);
      subscription.failedSince ??= now;
      if (outcome.status === 410 && this.brokenDelivery === "drop-410") {
        this.drop(subscription);
      }
      const wait = delays[attempt];
      if (this.isFinal(outcome.status) || wait === undefined) break;
      const signal = this.events.controls.signal;
      try {
        await delay(wait, undefined, { signal, ref: false });
      } catch (error) {
        if (!signal.aborted) throw error;
        return;
      }
    }
    this.settle(subscription, position);
  }

  /** Called for every published event. */
  publish(event: StoredFixtureEvent, duplicate = false): void {
    for (const subscription of [...this.subscriptions.values()]) {
      if (!this.live(subscription)) continue;
      if (!duplicate && event.position <= subscription.watermark) continue;
      this.dispatch(subscription, event, duplicate);
    }
  }

  private dispatch(
    subscription: Subscription,
    event: StoredFixtureEvent,
    duplicate = false
  ) {
    const wait = this.events.switches.eventsForbiddenDelayMs;
    const send = () => void this.deliver(subscription, event, duplicate);
    if (wait && subscription.ignoredChallenge)
      this.events.controls.after(wait, send);
    else send();
  }

  async subscribe(raw: unknown) {
    const principal = this.requirePrincipal();
    const parsed = subscribeParams.safeParse(raw);
    if (!parsed.success) {
      failFixtureRequest(FIXTURE_ERROR_CODES.InvalidParams, "InvalidParams");
    }
    const { name, delivery, cursor, maxAgeMs, ttlMs } = parsed.data;
    const args = parsed.data.arguments ?? {};
    this.checkUrl(delivery.url);
    this.checkSecret(delivery.secret);
    this.events.checkTarget(name, args);
    const key = JSON.stringify([principal, delivery.url, name, args]);
    const existing = this.subscriptions.get(key);
    const refresh = existing !== undefined && this.live(existing);
    const start = refresh
      ? { from: existing.watermark, truncated: false }
      : this.events.startFor(cursor, maxAgeMs);
    const subscription: Subscription = refresh
      ? existing
      : {
          id: `sub_${createHash("sha256").update(key).digest("hex").slice(0, 16)}`,
          key,
          url: delivery.url,
          secrets: [delivery.secret],
          expiresAt: null,
          watermark: start.from,
          settled: new Set(),
          lastDeliveryAt: null,
          lastError: null,
          failedSince: null,
          closed: false,
        };
    if (refresh && subscription.secrets[0] !== delivery.secret) {
      // Sign with both secrets for a short while, then only the new one.
      subscription.secrets = [delivery.secret, subscription.secrets[0]!];
      this.events.controls.after(ROTATION_GRACE_MS, () => {
        subscription.secrets = subscription.secrets.slice(0, 1);
      });
    }
    await this.verify(principal, subscription);
    this.events.controls.signal.throwIfAborted();

    subscription.expiresAt = this.expiryFor(ttlMs);
    if (!refresh) {
      this.subscriptions.set(key, subscription);
      this.events.controls.record("subscribed", {
        subscriptionId: subscription.id,
      });
      for (const event of this.events.eventsAfter(start.from)) {
        this.dispatch(subscription, event);
      }
    }
    return {
      resultType: "complete",
      id: subscription.id,
      refreshBefore:
        subscription.expiresAt === null
          ? null
          : new Date(subscription.expiresAt).toISOString(),
      cursor: this.events.cursorAt(subscription.watermark),
      truncated: start.truncated,
      ...(refresh && this.brokenDelivery !== "no-status"
        ? {
            deliveryStatus: {
              active: true,
              lastDeliveryAt: subscription.lastDeliveryAt,
              lastError: subscription.lastError,
              ...(subscription.failedSince
                ? { failedSince: subscription.failedSince }
                : {}),
            },
          }
        : {}),
    };
  }

  unsubscribe(raw: unknown) {
    const principal =
      this.broken === "open-unsubscribe"
        ? (this.events.principal ?? "anonymous")
        : this.requirePrincipal();
    const parsed = unsubscribeParams.safeParse(raw);
    if (!parsed.success) {
      failFixtureRequest(FIXTURE_ERROR_CODES.InvalidParams, "InvalidParams");
    }
    const { name, delivery } = parsed.data;
    const key = JSON.stringify([
      principal,
      delivery.url,
      name,
      parsed.data.arguments ?? {},
    ]);
    const subscription = this.subscriptions.get(key);
    if (!subscription || !this.live(subscription)) {
      failFixtureRequest(FIXTURE_ERROR_CODES.NotFound, "NotFound", {
        kind: "subscription",
      });
    }
    this.drop(subscription);
    return { resultType: "complete" };
  }

  /** Drop every subscription and cancel every pending retry. */
  close(): void {
    for (const subscription of this.subscriptions.values()) {
      subscription.closed = true;
    }
    this.subscriptions.clear();
    this.ignoredChallenges.clear();
  }
}
