/**
 * Dual-era subscription fixture for the Phase 7 §15.3 subscription MUSTs.
 *
 * The base dual-era fixture advertises no `listChanged` / `subscribe`
 * capability, so a `subscriptions/listen` stream against it would carry
 * nothing — the subscription checks correctly skip there. This fixture
 * is the server that actually DOES the thing: it advertises every subscribable
 * capability and, whenever a listen stream opens, publishes real change events
 * onto the handler's bus so the stream carries the ack, then notifications
 * tagged with the subscription id, and (in the graceful variant) the
 * `subscriptions/listen` completion result.
 *
 * The conforming behavior is entirely upstream beta.4's (`createMcpHandler`
 * owns ack-first, filtering, id stamping and teardown) — the fixture only
 * supplies capabilities and publishes events. The MISBEHAVING variants
 * therefore cannot go through it: they hand-roll the listen response so a
 * check has something to catch. That is the point — a check that only ever
 * sees a conforming server is not evidence that it can fail.
 */

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import { SUBSCRIPTION_ID_META_KEY } from "../../src/mcp-client-manager/subscription-coordinator.js";
import { z } from "zod";

export const SUBSCRIPTION_FIXTURE_SERVER_INFO = {
  name: "mcpjam-subscription-fixture",
  version: "1.0.0",
} as const;

/** The one resource the fixture publishes `resources/updated` for. */
export const SUBSCRIPTION_FIXTURE_RESOURCE_URI = "test://watched";

/** How long after a listen opens the fixture publishes its change events. */
export const SUBSCRIPTION_FIXTURE_EMIT_AFTER_MS = 25;

/** How long after a listen opens the graceful variant completes the stream. */
export const SUBSCRIPTION_FIXTURE_CLOSE_AFTER_MS = 120;

/** Every notification type the conforming fixture can publish. */
export const SUBSCRIPTION_FIXTURE_EVENTS = [
  "tools",
  "prompts",
  "resources",
  "resource-updated",
] as const;

export type SubscriptionFixtureEvent =
  (typeof SUBSCRIPTION_FIXTURE_EVENTS)[number];

export interface SubscriptionFixtureOptions {
  /** Change events to publish once a listen stream is open. */
  events?: readonly SubscriptionFixtureEvent[];
  emitAfterMs?: number;
  /**
   * Complete every open subscription this long after a stream opens (the
   * server-initiated graceful close). Omitted ⇒ the stream stays open, so the graceful-close advice has nothing to report.
   */
  gracefulCloseAfterMs?: number;
  /**
   * Capability overrides. The default advertises all four subscribable
   * capabilities; a narrower set is what makes the "unrequested type" probe
   * meaningful (the check asks only for what is advertised).
   */
  capabilities?: {
    toolsListChanged?: boolean;
    promptsListChanged?: boolean;
    resourcesListChanged?: boolean;
    resourcesSubscribe?: boolean;
  };
}

const ALL_CAPABILITIES = {
  toolsListChanged: true,
  promptsListChanged: true,
  resourcesListChanged: true,
  resourcesSubscribe: true,
} as const;

/**
 * Build a fresh subscription fixture server. `createMcpHandler` calls this per
 * request, so it must register the same surface every time.
 */
export function buildSubscriptionFixtureServer(
  options: SubscriptionFixtureOptions = {}
): McpServer {
  const capabilities = { ...ALL_CAPABILITIES, ...(options.capabilities ?? {}) };
  const server = new McpServer(SUBSCRIPTION_FIXTURE_SERVER_INFO, {
    capabilities: {
      tools: { listChanged: capabilities.toolsListChanged },
      prompts: { listChanged: capabilities.promptsListChanged },
      resources: {
        listChanged: capabilities.resourcesListChanged,
        subscribe: capabilities.resourcesSubscribe,
      },
    },
  });

  server.registerTool(
    "echo",
    {
      description: "Echoes the provided message back as text.",
      inputSchema: { message: z.string() },
    },
    async (args) => ({
      content: [{ type: "text" as const, text: String(args.message) }],
    })
  );

  server.registerResource(
    "watched",
    SUBSCRIPTION_FIXTURE_RESOURCE_URI,
    {
      description: "A resource the fixture publishes updates for.",
      mimeType: "text/plain",
    },
    async () => ({
      contents: [
        {
          uri: SUBSCRIPTION_FIXTURE_RESOURCE_URI,
          mimeType: "text/plain",
          text: "watched",
        },
      ],
    })
  );

  server.registerPrompt(
    "welcome",
    { description: "A trivial welcome prompt." },
    async () => ({
      messages: [
        {
          role: "user" as const,
          content: { type: "text" as const, text: "welcome" },
        },
      ],
    })
  );

  return server;
}

/** Whether this request is a `subscriptions/listen` (the header mirrors the body). */
function isListenRequest(request: Request): boolean {
  return request.headers.get("mcp-method") === "subscriptions/listen";
}

/**
 * A conforming dual-era handler that publishes change events whenever a
 * subscription opens. `close()` completes any still-open stream, so the
 * graceful variant is just this handler closing itself on a timer.
 */
export function createSubscriptionFixtureHandler(
  options: SubscriptionFixtureOptions = {}
): McpHttpHandler {
  const events = options.events ?? SUBSCRIPTION_FIXTURE_EVENTS;
  const emitAfterMs = options.emitAfterMs ?? SUBSCRIPTION_FIXTURE_EMIT_AFTER_MS;
  // Keepalive comment frames are noise for a bounded observation window and
  // would keep the probe's idle timer alive; the checks assert message frames.
  const handler = createMcpHandler(
    () => buildSubscriptionFixtureServer(options),
    { keepAliveMs: 0 }
  );
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timer.unref?.();
    timers.add(timer);
  };

  const publish = () => {
    for (const event of events) {
      switch (event) {
        case "tools":
          handler.notify.toolsChanged();
          break;
        case "prompts":
          handler.notify.promptsChanged();
          break;
        case "resources":
          handler.notify.resourcesChanged();
          break;
        case "resource-updated":
          handler.notify.resourceUpdated(SUBSCRIPTION_FIXTURE_RESOURCE_URI);
          break;
      }
    }
  };

  return {
    ...handler,
    fetch: async (request, requestOptions) => {
      const listening = isListenRequest(request);
      const response = await handler.fetch(request, requestOptions);
      if (listening) {
        later(emitAfterMs, publish);
        if (options.gracefulCloseAfterMs !== undefined) {
          later(options.gracefulCloseAfterMs, () => {
            void handler.close();
          });
        }
      }
      return response;
    },
    close: async () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      await handler.close();
    },
  };
}

/**
 * Variants of the hand-rolled listen stream. A missing final result exercises
 * graceful-close advice. The `ack-` modes acknowledge a different filter.
 */
export type MisbehavingSubscriptionMode =
  /** Emits a notification BEFORE the acknowledgement. */
  | "notification-before-ack"
  /** Emits a notification and never acknowledges. */
  | "no-ack"
  /** Opens the stream and sends nothing on it. */
  | "silent"
  /** Emits a tagged log message and never acknowledges. */
  | "log-no-ack"
  /** Emits a tagged log message, then the acknowledgement and a notification. */
  | "log-before-ack"
  /** Emits a notification type the subscription never requested. */
  | "unrequested-type"
  | "log-on-stream"
  | "progress-on-stream"
  | "cancel-listen"
  | "cancel-other-request"
  /** Emits messages without the subscription-id tag. */
  | "untagged"
  /** Ends the stream without the completion result. */
  | "close-without-completion"
  /** Acknowledges the requested filter without `promptsListChanged`. */
  | "ack-narrowed"
  /** Acknowledges the requested filter plus a resource nobody asked for. */
  | "ack-widened"
  /** Sends a tagged `elicitation/create` request after the notification. */
  | "server-request"
  /** As `server-request`, but under a custom SSE `event:` type. */
  | "server-request-named-event"
  /**
   * Sends the closing result under a custom SSE `event:` type, then a
   * tagged `elicitation/create` request as a normal event.
   */
  | "named-completion-then-request"
  /** Answers `subscriptions/listen` with HTTP 404 and JSON-RPC -32601. */
  | "method-not-found"
  /** Opens an SSE stream whose only event is a -32601 error, then closes. */
  | "method-not-found-on-stream"
  /** Opens an SSE stream whose only event is a -32602 error, then closes. */
  | "invalid-params-on-stream"
  /** As `invalid-params-on-stream`, but sent with HTTP 401. */
  | "unauthorized-error-on-stream"
  /** Answers with HTTP 503, an event-stream content type and an empty body. */
  | "error-status-stream";

/** The id of the request the `server-request` modes send. */
export const SUBSCRIPTION_FIXTURE_SERVER_REQUEST_ID = "srv-1";

/** The resource URI the `ack-widened` mode adds to its acknowledgement. */
export const SUBSCRIPTION_FIXTURE_UNREQUESTED_URI = "test://never-requested";

/** The filter a mode acknowledges, given the one the client requested. */
function acknowledgedFilter(
  mode: MisbehavingSubscriptionMode,
  requested: Record<string, unknown>
): Record<string, unknown> {
  if (mode === "ack-narrowed") {
    const { promptsListChanged: _declined, ...honored } = requested;
    return honored;
  }
  if (mode === "ack-widened") {
    const uris = Array.isArray(requested.resourceSubscriptions)
      ? requested.resourceSubscriptions
      : [];
    return {
      ...requested,
      resourceSubscriptions: [...uris, SUBSCRIPTION_FIXTURE_UNREQUESTED_URI],
    };
  }
  return requested;
}

interface WireMessage {
  jsonrpc: "2.0";
  method?: string;
  id?: number | string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

function sseFrame(message: WireMessage, event = "message"): string {
  return `event: ${event}\ndata: ${JSON.stringify(message)}\n\n`;
}

function tagged(
  message: WireMessage,
  subscriptionId: number | string,
  tag: boolean
): WireMessage {
  if (!tag) return message;
  return {
    ...message,
    params: {
      ...(message.params ?? {}),
      _meta: { [SUBSCRIPTION_ID_META_KEY]: subscriptionId },
    },
  };
}

/**
 * A handler whose `subscriptions/listen` deliberately breaks one MUST while
 * everything else is served by the real dual-era handler. The listen response
 * is hand-rolled: upstream's listen router is conforming by construction, so
 * a non-conforming stream cannot be produced through it.
 */
export function createMisbehavingSubscriptionHandler(
  mode: MisbehavingSubscriptionMode,
  options: SubscriptionFixtureOptions = {}
): McpHttpHandler {
  const handler = createSubscriptionFixtureHandler(options);

  const listenResponse = async (request: Request): Promise<Response> => {
    const body = (await request.json()) as {
      id: number | string;
      params?: { notifications?: Record<string, unknown> };
    };
    const subscriptionId = body.id;
    if (mode === "method-not-found") {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: subscriptionId,
          error: { code: -32601, message: "Method not found" },
        },
        { status: 404 }
      );
    }
    if (
      mode === "method-not-found-on-stream" ||
      mode === "invalid-params-on-stream" ||
      mode === "unauthorized-error-on-stream"
    ) {
      const error =
        mode === "method-not-found-on-stream"
          ? { code: -32601, message: "Method not found" }
          : { code: -32602, message: "Invalid params" };
      return new Response(
        sseFrame({ jsonrpc: "2.0", id: subscriptionId, error }),
        {
          status: mode === "unauthorized-error-on-stream" ? 401 : 200,
          headers: { "Content-Type": "text/event-stream" },
        }
      );
    }
    if (mode === "error-status-stream") {
      return new Response("", {
        status: 503,
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    const requested = body.params?.notifications ?? {};
    const tag = mode !== "untagged";

    const ack: WireMessage = tagged(
      {
        jsonrpc: "2.0",
        method: "notifications/subscriptions/acknowledged",
        params: { notifications: acknowledgedFilter(mode, requested) },
      },
      subscriptionId,
      tag
    );
    // `resources/updated` for a URI nobody asked for: outside the requested
    // filter whatever the requested filter happens to be.
    const notification: WireMessage = tagged(
      mode === "unrequested-type"
        ? {
            jsonrpc: "2.0",
            method: "notifications/resources/updated",
            params: { uri: SUBSCRIPTION_FIXTURE_UNREQUESTED_URI },
          }
        : { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
      subscriptionId,
      tag
    );

    const frames =
      mode === "notification-before-ack"
        ? [notification, ack]
        : mode === "no-ack"
          ? [notification]
          : mode === "silent" || mode === "log-no-ack"
            ? []
            : [ack, notification];

    let extra: WireMessage | undefined;
    switch (mode) {
      case "log-on-stream":
      case "log-before-ack":
      case "log-no-ack":
        extra = {
          jsonrpc: "2.0",
          method: "notifications/message",
          params: { level: "info", data: "hello" },
        };
        break;
      case "progress-on-stream":
        extra = {
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: { progressToken: "listen", progress: 1 },
        };
        break;
      case "cancel-listen":
      case "cancel-other-request":
        extra = {
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: {
            requestId: mode === "cancel-listen" ? subscriptionId : "other",
          },
        };
        break;
      case "server-request":
      case "server-request-named-event":
      case "named-completion-then-request":
        extra = {
          jsonrpc: "2.0",
          id: SUBSCRIPTION_FIXTURE_SERVER_REQUEST_ID,
          method: "elicitation/create",
          params: {
            message: "Which name should I greet?",
            requestedSchema: {
              type: "object",
              properties: { name: { type: "string" } },
            },
          },
        };
        break;
    }
    const tail = extra ? tagged(extra, subscriptionId, tag) : undefined;
    if (tail && mode === "log-before-ack") frames.unshift(tail);
    else if (tail) frames.push(tail);

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        if (mode === "named-completion-then-request" && tail) {
          frames.splice(frames.indexOf(tail), 0, {
            jsonrpc: "2.0",
            id: subscriptionId,
            result: { resultType: "complete" },
          });
        }
        for (const frame of frames) {
          // Sent apart from the frames before it, so a reader that stopped
          // at the custom-type close would never see it.
          if (mode === "named-completion-then-request" && frame === tail) {
            setTimeout(
              () => controller.enqueue(encoder.encode(sseFrame(frame))),
              100
            );
            continue;
          }
          const named =
            (mode === "server-request-named-event" && frame === tail) ||
            (mode === "named-completion-then-request" && frame.result);
          const event = named ? "hello-custom" : "message";
          controller.enqueue(encoder.encode(sseFrame(frame, event)));
        }
        if (mode === "close-without-completion") {
          controller.close();
          return;
        }
        // Every other mode leaves the stream open, exactly like a real
        // subscription, so only the intended MUST is under test.
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      },
    });
  };

  return {
    ...handler,
    fetch: async (request, requestOptions) =>
      isListenRequest(request)
        ? await listenResponse(request)
        : await handler.fetch(request, requestOptions),
  };
}
