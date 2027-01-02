/**
 * The webhook receiver an events conformance run delivers to (Node only).
 *
 * A conformance run needs a callback URL the server under test can reach and
 * a receiver that can do things a production inbox never does on purpose:
 * refuse a challenge, answer with a redirect, and record the RAW shape of
 * every request (headers, size) for the delivery-profile checks. Everything
 * else — slots, signature verification, the C3 acceptance table, the journal
 * — is `MemoryEventInbox`, the same rules the Durable Object implements.
 *
 * TLS: the draft makes `https` a MUST, so pass `tls: {cert, key}` (or front
 * the receiver with an https tunnel and pass `publicOrigin`). A plain-http
 * receiver is labelled for local development. The HTTPS check grades the server.
 */

import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { trimTrailingSlashes } from "../deployment/address.js";
import {
  MemoryEventInbox,
  type ReceiveResult,
} from "../events/memory-inbox.js";
import { verifyWebhookDelivery } from "../events/standard-webhooks.js";

export interface ReceiverObservation {
  /** Cursor in a remote receiver journal, when available. */
  seq?: number;
  path: string;
  slotId?: string;
  method: string;
  status: number;
  at: number;
  contentType?: string;
  webhookId?: string;
  /** The `webhook-timestamp` header as sent. */
  webhookTimestamp?: string;
  /** `webhook-signature` is right for this id, timestamp and body, whatever their age. */
  signatureValid?: boolean;
  subscriptionIdHeader?: string;
  bodyBytes: number;
  /** `type` of a control body, or `"event"` — never the body itself. */
  bodyKind?: string;
  /** For events: the body's `eventId`, to compare with `webhook-id`. */
  eventId?: string;
  /** For events: the body's `name`. */
  eventName?: string;
  /** For events: the body's `timestamp`. */
  eventTimestamp?: string;
  /** For events: the body's `data` payload when parsed. */
  eventData?: Record<string, unknown>;
}

export interface ReceiverRejection {
  slotId?: string | null;
  reason: string;
  at: number;
  /** The names of the headers the request had, in lower case. */
  headerNames?: string[];
}

/**
 * Which event deliveries to a slot get an error in place of an acceptance:
 * the first one only, every attempt to deliver the first event, or all.
 */
export type ReceiverAnswerScope =
  "first-attempt" | "first-event" | "every-event";

/**
 * Shared async receiver interface implemented by both the local Node
 * conformance receiver and the hosted `events-inbox` Worker adapter.
 */
export interface EventsConformanceReceiverPort {
  /** The origin callback URLs are minted under. */
  readonly origin: string;
  readonly insecure: boolean;
  /** Remote receivers can poll less often than the in-memory listener. */
  /** Wait for a live notification, then read the authoritative observations again. */
  waitForObservation?(
    slotId: string,
    after: number,
    deadlineMs: number,
    signal?: AbortSignal
  ): Promise<void>;
  readonly observationPollIntervalMs?: number;
  allocateSlot(args: {
    logicalSubscriptionId: string;
    idempotencyKey: string;
    pendingTtlMs?: number;
  }): Promise<{ slotId: string; callbackUrl: string; secret: string }>;
  reconcile(slotId: string, serverSubscriptionId: string): Promise<void>;
  removeSlot?(slotId: string): Promise<void>;
  /** Answer this slot's verification with the WRONG challenge. */
  refuseChallenge(slotId: string): Promise<void> | void;
  /** Answer every request to this slot with a 307 to a trap path. */
  redirect(slotId: string): Promise<void> | void;
  /**
   * Answer event deliveries to this slot with `answer`. Control bodies are
   * answered as usual. A receiver without this can only accept deliveries.
   */
  answerEvents?(
    slotId: string,
    answer: ReceiveResult,
    scope: ReceiverAnswerScope
  ): Promise<void> | void;
  /** Answer every verification challenge to this slot with `answer`. */
  answerChallenge?(slotId: string, answer: ReceiveResult): Promise<void> | void;
  /**
   * A second URL for a scripted answer to name as `location`. Only a server
   * that follows the redirect calls it, and `getRedirectHits` lists the calls.
   */
  trapUrl?(slotId: string): Promise<string> | string;
  getObservations(
    slotId?: string
  ): Promise<ReceiverObservation[]> | ReceiverObservation[];
  getRejections(
    slotId?: string
  ): Promise<ReceiverRejection[]> | ReceiverRejection[];
  /** The local listener records 307 responses as well as requests that followed them. */
  readonly recordsRedirectResponses?: boolean;
  /**
   * It sends the `statusText` of an answer. Others may not: HTTP/2 has no such
   * text, and a server in between may set the usual words.
   */
  readonly sendsStatusText?: boolean;
  getRedirectHits(slotId?: string): Promise<string[]> | string[];
  close(): Promise<void>;
}

export interface EventsConformanceReceiver extends EventsConformanceReceiverPort {
  inbox: MemoryEventInbox;
  observations: ReceiverObservation[];
  /** Requests that followed a redirect into the trap. */
  redirectHits: string[];
}

interface MountedEventsInbox extends EventsConformanceReceiver {
  rejectOversized(slotId: string, bodyBytes: number): void;
  receive(args: {
    method?: string;
    slotId: string;
    headers: Headers;
    body: Uint8Array;
  }): Promise<ReceiveResult>;
}

/** Mount an isolated test inbox on an existing signed webhook route. */
export function createEventsConformanceInbox(
  publicOrigin: string
): MountedEventsInbox {
  const origin = trimTrailingSlashes(publicOrigin);
  const inbox = new MemoryEventInbox({ publicOrigin: origin });
  /** The signing secret of each slot. */
  const allocated = new Map<string, string>();
  const observations: ReceiverObservation[] = [];
  const refusing = new Set<string>();
  const redirecting = new Set<string>();
  /** Slots whose trap path is in use. */
  const trapped = new Set<string>();
  const challengeAnswers = new Map<string, ReceiveResult>();
  const redirectHits: string[] = [];
  const answers = new Map<
    string,
    { answer: ReceiveResult; scope: ReceiverAnswerScope; firstEvent?: string }
  >();

  /** The answer a check asked for, when this delivery is one it asked about. */
  const answerFor = (
    slotId: string,
    seen: ReceiverObservation
  ): ReceiveResult | undefined => {
    if (seen.bodyKind === "verification") return challengeAnswers.get(slotId);
    const asked = answers.get(slotId);
    if (!asked || seen.bodyKind !== "event") return undefined;
    const event = seen.eventId ?? seen.webhookId ?? "";
    const first = asked.firstEvent === undefined;
    asked.firstEvent ??= event;
    const wanted =
      asked.scope === "every-event" ||
      first ||
      (asked.scope === "first-event" && asked.firstEvent === event);
    return wanted ? asked.answer : undefined;
  };

  const trapUrl = (slotId: string) => {
    trapped.add(slotId);
    return inbox.callbackUrlFor(`trap${slotId}`);
  };

  const receive: MountedEventsInbox["receive"] = async ({
    slotId,
    body,
    headers,
    method = "POST",
  }) => {
    const path = new URL(inbox.callbackUrlFor(slotId)).pathname;
    const secret = allocated.get(slotId);
    if (secret === undefined) {
      // Keep the redirect on the same tunnel, route and inbox. A trap has
      // a longer ID than any real slot and belongs to a single probe.
      const source = slotId.slice(4);
      if (
        slotId.startsWith("trap") &&
        allocated.has(source) &&
        trapped.has(source)
      ) {
        redirectHits.push(path);
        return { status: 200, body: { challenge: "trap" } };
      }
      return { status: 404, body: { error: "not_found" } };
    }
    if (method !== "POST") return { status: 404, body: { error: "not_found" } };
    const verified = await verifyWebhookDelivery({
      secrets: [secret],
      headers,
      body,
      nowSeconds: 0,
      toleranceSeconds: Infinity,
    });
    const observation: ReceiverObservation = {
      path,
      slotId,
      method: "POST",
      status: 0,
      at: Date.now(),
      contentType: headers.get("content-type") ?? undefined,
      webhookId: headers.get("webhook-id") ?? undefined,
      webhookTimestamp: headers.get("webhook-timestamp") ?? undefined,
      signatureValid: verified.ok,
      subscriptionIdHeader: headers.get("x-mcp-subscription-id") ?? undefined,
      bodyBytes: body.length,
    };
    try {
      const parsed = JSON.parse(new TextDecoder().decode(body)) as Record<
        string,
        unknown
      >;
      observation.bodyKind =
        typeof parsed.type === "string" ? parsed.type : "event";
      if (typeof parsed.eventId === "string")
        observation.eventId = parsed.eventId;
      if (typeof parsed.name === "string") observation.eventName = parsed.name;
      if (typeof parsed.timestamp === "string")
        observation.eventTimestamp = parsed.timestamp;
      if (
        parsed.data &&
        typeof parsed.data === "object" &&
        !Array.isArray(parsed.data)
      ) {
        observation.eventData = parsed.data as Record<string, unknown>;
      }
    } catch {
      // The inbox below still verifies the raw bytes of an invalid payload.
    }
    let result: ReceiveResult;
    const asked = answerFor(slotId, observation);
    if (asked) {
      result = asked;
    } else if (redirecting.has(slotId)) {
      result = { status: 307, headers: { location: trapUrl(slotId) } };
    } else if (
      refusing.has(slotId) &&
      observation.bodyKind === "verification"
    ) {
      result = { status: 200, body: { challenge: "not-the-challenge" } };
    } else {
      result = await inbox.receive({ slotId, headers, body });
    }
    observation.status = result.status;
    observations.push(observation);
    return result;
  };

  return {
    inbox,
    receive,
    rejectOversized(slotId, bodyBytes) {
      if (!allocated.has(slotId)) return;
      inbox.rejections.push({
        slotId,
        at: Date.now(),
        headerNames: [],
        bodyBytes,
        reason: "body_too_large",
      });
      if (inbox.rejections.length > 200) inbox.rejections.shift();
    },
    origin,
    insecure: !origin.startsWith("https://"),
    observations,
    async allocateSlot(args) {
      const slot = await inbox.allocateSlot({
        logicalSubscriptionId: args.logicalSubscriptionId,
        projectId: "conformance",
        environmentId: null,
        bindingKey: "conformance",
        dispatch: false,
        idempotencyKey: args.idempotencyKey,
        ...(args.pendingTtlMs !== undefined
          ? { pendingTtlMs: args.pendingTtlMs }
          : {}),
      });
      allocated.set(slot.slotId, slot.secret);
      return slot;
    },
    reconcile: async (slotId, serverSubscriptionId) => {
      await inbox.reconcile(slotId, serverSubscriptionId);
    },
    removeSlot: async (slotId) => {
      allocated.delete(slotId);
      await inbox.remove(slotId);
    },
    refuseChallenge: (slotId) => {
      refusing.add(slotId);
    },
    redirect: (slotId) => {
      redirecting.add(slotId);
      trapped.add(slotId);
    },
    answerEvents: (slotId, answer, scope) => {
      answers.set(slotId, { answer, scope });
    },
    answerChallenge: (slotId, answer) => {
      challengeAnswers.set(slotId, answer);
    },
    trapUrl,
    getObservations: (slotId) =>
      slotId === undefined
        ? [...observations]
        : observations.filter((o) => o.slotId === slotId),
    getRejections: (slotId) =>
      slotId === undefined
        ? [...inbox.rejections]
        : inbox.rejections.filter((r) => r.slotId === slotId),
    recordsRedirectResponses: true,
    getRedirectHits: (slotId) =>
      slotId === undefined
        ? [...redirectHits]
        : redirectHits.filter((hit) => hit.endsWith(`/trap${slotId}`)),
    redirectHits,
    async close() {
      const slots = [...allocated.keys()];
      allocated.clear();
      await Promise.all(slots.map((id) => inbox.remove(id)));
    },
  };
}

export async function startEventsConformanceReceiver(
  options: {
    tls?: { cert: string; key: string };
    host?: string;
    port?: number;
    /** Public https origin when the receiver sits behind a tunnel. */
    publicOrigin?: string;
  } = {}
): Promise<EventsConformanceReceiver> {
  let receiver: MountedEventsInbox | undefined;
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const match = /\/i\/([a-z2-7]+)\/s\/([a-z2-7]+)$/.exec(
      (req.url ?? "").split("?")[0]!
    );
    const active = receiver;
    if (
      !active ||
      (req.method !== "POST" && req.method !== "GET") ||
      !match ||
      match[1] !== active.inbox.inboxId
    ) {
      res.writeHead(404).end();
      return;
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(key, value);
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      active
        .receive({
          method: req.method,
          slotId: match[2]!,
          headers,
          body: Buffer.concat(chunks),
        })
        .then((result) => {
          res.writeHead(result.status, result.statusText, {
            "content-type": "application/json",
            ...result.headers,
          });
          res.end(result.body === undefined ? "" : JSON.stringify(result.body));
        })
        .catch(() => res.writeHead(500).end());
    });
  };

  const server = options.tls
    ? https.createServer(
        { cert: options.tls.cert, key: options.tls.key },
        handler
      )
    : http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1");
  });
  const { port } = server.address() as AddressInfo;
  const origin =
    options.publicOrigin?.replace(/\/$/, "") ??
    `${options.tls ? "https" : "http"}://${options.host ?? "127.0.0.1"}:${port}`;
  const mounted = createEventsConformanceInbox(origin);
  receiver = mounted;
  return {
    ...mounted,
    // Whatever forwards `publicOrigin` here may send its own words.
    sendsStatusText: options.publicOrigin === undefined,
    async close() {
      receiver = undefined;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await mounted.close();
    },
  };
}
