/**
 * LOCAL MCP Events routes (`/api/mcp/events/*`; mounted only when not hosted).
 *
 * Server operations (`support`, `list`, `poll`) drive the singleton
 * `MCPClientManager`; subscriptions, the feed and the development webhook
 * receiver drive the {@link LocalEventsRuntime} bound to that manager.
 *
 *   POST support                     {serverId} → {support, rawCapabilities?, protocolVersion?}
 *   POST list                        {serverId, cursor?} → EventsListResponse
 *                                    (200, `events: []`, `support.declared:
 *                                    false` for a server without events)
 *   POST poll                        EventsPollRequest → EventsPollResponse (one-off)
  *   GET  subscriptions?serverId=&projectId=  → {subscriptions}
 *   POST subscriptions               EventsCreateSubscriptionRequest (+ projectId?) → {subscription}
 *   POST subscriptions/:id/state     {desiredState} → {subscription}
 *   POST subscriptions/:id/rotate    → {subscription}
 *   GET  subscriptions/:id/slot-state  → EventsSlotStateResponse (MCPJam URL only)
 *   POST simulate                    EventsSimulateRequest → {entry}
 *   GET  feed?after=&limit=&projectId=  → {entries, nextAfter}
 *   GET  stream?after=&projectId=       SSE of EventsStreamFrame
 *   POST hooks/:serverId/i/:inboxId/s/:slotId  signed webhook delivery
 *
 * Subscriptions, the feed and the stream belong to the `projectId` the client
 * sends (the runtime's default project when it sends none), as the hosted
 * registry and inbox belong to one project.
 *
 * Errors answer `{code, message}` with the `EventsRouteErrorCode` set.
 */

import { z } from "zod";
import { MCP_PROTOCOL_VERSIONS } from "@mcpjam/sdk";
import { withLocalEventsVersion } from "./events-version.js";
import { Hono } from "hono";
import type { Context } from "hono";
import type { HttpBindings } from "@hono/node-server";
import type { MCPClientManager } from "@mcpjam/sdk";
import { describeModeRefusal, isEventDeliveryMode, subscribableModes } from "@mcpjam/sdk";
import { isEventsProfileId } from "@mcpjam/sdk/events";
import { LOCAL_EVENTS_HOOK_ROUTE } from "@/shared/local-events-hooks";
import type {
  EventsCreateSubscriptionRequest,
  EventsHostSelection,
  EventsListResponse,
  EventsPollResponse,
  EventsSupportView,
} from "@/shared/events-api";
import "../../types/hono";
import { localEventsCallbackBase } from "../../services/events/receivers.js";
import {
  maxWebhookBodyBytes,
  receiveConformanceWebhook,
  recordOversizedConformanceWebhook,
} from "../../services/events/local-conformance-receiver.js";
import {
  LocalEventsError,
  LocalEventsRuntime,
} from "../../services/events/local-runtime.js";
import { parseReceiverChoice } from "../../services/events/receivers.js";
import { classifyEventsRouteError } from "../../services/events/route-errors.js";
import { streamEventCatalogChanges } from "../../services/events/catalog-changes.js";
import { requestBearer } from "../../utils/latest-local-bearer.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";

export interface LocalEventsRouterOptions {
  /** Callback URL origin. Default `http://127.0.0.1:<SERVER_PORT>/api/mcp/events/hooks`. */
  publicOrigin?: () => string;
  /** Runtime knobs (tests). */
  runtimeOptions?: Partial<
    Omit<ConstructorParameters<typeof LocalEventsRuntime>[0], "manager" | "publicOrigin">
  >;
}

function toSupportView(
  manager: MCPClientManager,
  serverId: string,
): { support: EventsSupportView; rawCapabilities?: Record<string, unknown>; protocolVersion?: string } {
  const support = manager.getEventsSupport(serverId);
  const captured = manager.getCapturedEventsCapability(serverId);
  const protocolVersion = manager.getNegotiatedProtocolVersion?.(serverId) ?? captured?.protocolVersion;
  return {
    support: {
      handshakeObserved: support.handshakeObserved,
      declared: support.declared,
      ...(support.beta ? { beta: true } : {}),
      listChanged: support.listChanged,
      ...(support.capability ? { capability: support.capability } : {}),
      ...(support.source ? { source: support.source } : {}),
    },
    ...(captured?.rawCapabilities ? { rawCapabilities: captured.rawCapabilities } : {}),
    ...(protocolVersion ? { protocolVersion } : {}),
  };
}

/** The request body, or `null` once it exceeds `maxBytes`. */
async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // The body is refused either way; the cancel only stops reading it.
      }
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The project a request names, if any. */
function projectIdOf(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** How the built-in host is named in messages. */
const BUILT_IN_HOST_NAME = "MCPJam (built-in)";

/**
 * A subscribe request's `host`: `null` for MCPJam (built-in), the named host
 * with the modes its saved config accepts, or `undefined` when it is missing
 * or unreadable (refused, never defaulted).
 */
function parseHostSelection(value: unknown): EventsHostSelection | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== "string" || !value.id || typeof value.name !== "string") return undefined;
  if (!Array.isArray(value.eventDeliveryModes)) return undefined;
  if (!value.eventDeliveryModes.every(isEventDeliveryMode)) return undefined;
  return { id: value.id, name: value.name, eventDeliveryModes: value.eventDeliveryModes };
}

async function readBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return isRecord(body) ? body : {};
  } catch {
    return {};
  }
}

function eventsError(
  c: Context,
  status: 400 | 404 | 409 | 500 | 502,
  code: string,
  message: string,
  details?: Record<string, unknown>,
) {
  return c.json({ code, message, ...(details ? { details } : {}) }, status);
}

/** One failure → one response: events classes first, then "unknown server". */
function respondWithError(c: Context, method: string, error: unknown, source: string) {
  if (error instanceof LocalEventsError) {
    return eventsError(c, error.status, error.code, error.message);
  }
  const classified = classifyEventsRouteError(method, error);
  if (classified) {
    return eventsError(c, classified.status, classified.code, classified.message, classified.details);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/unknown (mcp )?server|not connected|no server|is not registered/i.test(message)) {
    return eventsError(c, 404, "EVENTS_NOT_FOUND", message);
  }
  reportRouteFailure("MCP events route failed", error, {
    source,
    hop: "user_server_hop",
  });
  return eventsError(c, 500, "EVENTS_UNAVAILABLE", message);
}

export function createLocalEventsRouter(options: LocalEventsRouterOptions = {}): Hono {
  const router = new Hono();
  const runtimes = new WeakMap<MCPClientManager, LocalEventsRuntime>();
  const publicOrigin = options.publicOrigin ?? localEventsCallbackBase;

  const runtimeFor = (manager: MCPClientManager): LocalEventsRuntime => {
    let runtime = runtimes.get(manager);
    if (!runtime) {
      runtime = new LocalEventsRuntime({
        ...(options.runtimeOptions ?? {}),
        manager,
        publicOrigin: publicOrigin(),
      });
      runtimes.set(manager, runtime);
    }
    return runtime;
  };

  // --- Server operations ------------------------------------------------------

  router.post("/catalog-changes", async (c) => {
    const body = await readBody(c);
    const serverId = typeof body.serverId === "string" ? body.serverId : "";
    if (!serverId) return eventsError(c, 400, "EVENTS_NOT_FOUND", "serverId is required");
    return streamEventCatalogChanges(c, c.mcpClientManager, serverId);
  });

  router.post("/support", async (c) => {
    const body = await readBody(c);
    const serverId = typeof body.serverId === "string" ? body.serverId : "";
    if (!serverId) return eventsError(c, 400, "EVENTS_NOT_FOUND", "serverId is required");
    try {
      await c.mcpClientManager.ensureEventsSupport(serverId);
      return c.json(toSupportView(c.mcpClientManager, serverId));
    } catch (error) {
      return respondWithError(c, "events/list", error, "mcp.events.support");
    }
  });

  router.post("/list", async (c) => {
    const body = await readBody(c);
    const serverId = typeof body.serverId === "string" ? body.serverId : "";
    if (!serverId) return eventsError(c, 400, "EVENTS_NOT_FOUND", "serverId is required");
    const cursor = typeof body.cursor === "string" ? body.cursor : undefined;
    const pin = z.enum(MCP_PROTOCOL_VERSIONS).optional().safeParse(body.protocolVersion);
    if (!pin.success) return eventsError(c, 400, "EVENTS_INVALID_PAYLOAD", "Invalid protocol version");
    try {
      const page = await withLocalEventsVersion(
        c.mcpClientManager, serverId, pin.data, async (manager, serverId) => {
          const support = await manager.ensureEventsSupport(serverId);
          if (!support.declared) {
            // Undeclared is an answer, not an error: nothing is sent to the
            // server, and the tab shows the raw capabilities it DID declare.
            const undeclared: EventsListResponse = {
              events: [],
              ...toSupportView(manager, serverId),
            };
            return undeclared;
          }
          const result = await manager.listServerEvents(serverId, cursor ? { cursor } : undefined);
          const response: EventsListResponse = {
            events: result.events as EventsListResponse["events"],
            localCallbackBase: publicOrigin(),
            ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
            ...toSupportView(manager, serverId),
          };
          return response;
        },
        c.req.raw.signal,
      );
      return c.json(page);
    } catch (error) {
      return respondWithError(c, "events/list", error, "mcp.events.list");
    }
  });

  router.post("/poll", async (c) => {
    const body = await readBody(c);
    const serverId = typeof body.serverId === "string" ? body.serverId : "";
    const name = typeof body.name === "string" ? body.name : "";
    if (!serverId || !name) {
      return eventsError(c, 400, "EVENTS_NOT_FOUND", "serverId and name are required");
    }
    const manager = c.mcpClientManager;
    try {
      await manager.ensureEventsSupport(serverId);
      const result = await manager.pollServerEvents(serverId, {
        name,
        arguments: isRecord(body.arguments) ? body.arguments : {},
        cursor: typeof body.cursor === "string" ? body.cursor : null,
        ...(typeof body.maxAgeMs === "number" ? { maxAgeMs: body.maxAgeMs } : {}),
        ...(typeof body.maxEvents === "number" ? { maxEvents: body.maxEvents } : {}),
      });
      const response: EventsPollResponse = {
        events: result.events as EventsPollResponse["events"],
        ...(result.cursor !== undefined ? { cursor: result.cursor } : {}),
        ...(result.truncated !== undefined ? { truncated: result.truncated } : {}),
        ...(result.hasMore !== undefined ? { hasMore: result.hasMore } : {}),
        ...(result.nextPollMs !== undefined ? { nextPollMs: result.nextPollMs } : {}),
      };
      return c.json(response);
    } catch (error) {
      return respondWithError(c, "events/poll", error, "mcp.events.poll");
    }
  });

  // --- Subscriptions -------------------------------------------------------------

  router.get("/subscriptions", (c) => {
    const serverId = c.req.query("serverId") || undefined;
    const projectId = projectIdOf(c.req.query("projectId"));
    return c.json({ subscriptions: runtimeFor(c.mcpClientManager).list(serverId, projectId) });
  });

  router.post("/subscriptions", async (c) => {
    const body = await readBody(c);
    const mode = body.mode;
    if (
      typeof body.serverId !== "string" ||
      !body.serverId ||
      typeof body.eventName !== "string" ||
      !body.eventName ||
      (mode !== "poll" && mode !== "push" && mode !== "webhook") ||
      (body.profile !== undefined && !isEventsProfileId(body.profile))
    ) {
      return eventsError(
        c,
        400,
        "EVENTS_UNAVAILABLE",
        "serverId, eventName and mode (poll|push|webhook) are required, and a profile must be a known one",
      );
    }
    // The host decides which modes this subscription may use, exactly as the
    // Subscribe button does. MCPJam (built-in) is an explicit `null`: a
    // missing or unreadable host is refused, never defaulted.
    const host = parseHostSelection(body.host);
    if (host === undefined) {
      return eventsError(
        c,
        400,
        "EVENTS_HOST_REQUIRED",
        "Choose the client to subscribe as, or MCPJam (built-in).",
      );
    }
    const allowed = subscribableModes({
      host: null,
      ...(host ? { hostModes: host.eventDeliveryModes } : {}),
      runtime: "local",
    });
    if (!allowed.modes.includes(mode)) {
      return eventsError(
        c,
        400,
        "EVENTS_MODE_UNSUPPORTED",
        describeModeRefusal(mode, allowed, host?.name ?? BUILT_IN_HOST_NAME) ??
          `This client doesn't receive events by ${mode}. Pick another mode or client.`,
      );
    }
    const receiver = parseReceiverChoice(body.receiver);
    if (!receiver || (body.receiver !== undefined && mode !== "webhook")) {
      return eventsError(c, 400, "EVENTS_UNAVAILABLE", "Choose This machine, MCPJam URL or Custom URL for webhook delivery.");
    }
    const projectId = projectIdOf(body.projectId);
    const request: EventsCreateSubscriptionRequest = {
      ...(projectId ? { projectId } : {}),
      serverId: body.serverId,
      eventName: body.eventName,
      arguments: isRecord(body.arguments) ? body.arguments : {},
      mode,
      host,
      ...(mode === "webhook" ? { receiver } : {}),
      ...(isEventsProfileId(body.profile) ? { profile: body.profile } : {}),
      ...(typeof body.maxAgeMs === "number" ? { maxAgeMs: body.maxAgeMs } : {}),
      ...(typeof body.ttlMs === "number" || body.ttlMs === null
        ? { ttlMs: body.ttlMs as number | null }
        : {}),
      ...(Array.isArray(body.overrides)
        ? { overrides: body.overrides.filter((value): value is "insecure-local-receiver" => value === "insecure-local-receiver") }
        : {}),
    };
    const manager = c.mcpClientManager;
    try {
      // Advertise = enforce: a server that did not declare events gets no
      // subscription at all, rather than one that fails on its first step.
      const support = await manager.ensureEventsSupport(request.serverId);
      if (!support.declared) {
        return eventsError(
          c,
          400,
          "EVENTS_UNDECLARED",
          support.handshakeObserved
            ? `"${request.serverId}" did not declare an MCP Events capability.`
            : `The handshake with "${request.serverId}" was not observed, so its events capability is unknown.`,
          { handshakeObserved: support.handshakeObserved },
        );
      }
      const subscription = runtimeFor(manager).create(request, requestBearer(c));
      return c.json({ subscription });
    } catch (error) {
      return respondWithError(c, "events/subscribe", error, "mcp.events.subscriptions.create");
    }
  });

  router.post("/subscriptions/:id/state", async (c) => {
    const body = await readBody(c);
    const desiredState = body.desiredState;
    if (desiredState !== "active" && desiredState !== "paused" && desiredState !== "removed") {
      return eventsError(c, 400, "EVENTS_UNAVAILABLE", "desiredState must be active, paused or removed");
    }
    try {
      const subscription = runtimeFor(c.mcpClientManager).setDesiredState(
        c.req.param("id"),
        desiredState,
      );
      return c.json({ subscription });
    } catch (error) {
      return respondWithError(c, "events/subscribe", error, "mcp.events.subscriptions.state");
    }
  });

  router.post("/subscriptions/:id/rotate", async (c) => {
    try {
      const subscription = runtimeFor(c.mcpClientManager).rotate(c.req.param("id"));
      return c.json({ subscription });
    } catch (error) {
      return respondWithError(c, "events/subscribe", error, "mcp.events.subscriptions.rotate");
    }
  });

  router.get("/subscriptions/:id/slot-state", async (c) => {
    try {
      return c.json(await runtimeFor(c.mcpClientManager).hostedSlotState(c.req.param("id")));
    } catch (error) {
      return respondWithError(c, "events/subscribe", error, "mcp.events.subscriptions.slot-state");
    }
  });

  // --- Feed ----------------------------------------------------------------------

  router.post("/simulate", async (c) => {
    const body = await readBody(c);
    const event = isRecord(body.event) ? body.event : undefined;
    if (typeof body.subscriptionId !== "string" || !event || !isRecord(event.data)) {
      return eventsError(
        c,
        400,
        "EVENTS_UNAVAILABLE",
        "subscriptionId and event.data (an object) are required",
      );
    }
    try {
      const entry = await runtimeFor(c.mcpClientManager).simulate({
        subscriptionId: body.subscriptionId,
        event: {
          ...(typeof event.eventId === "string" ? { eventId: event.eventId } : {}),
          ...(typeof event.name === "string" ? { name: event.name } : {}),
          ...(typeof event.timestamp === "string" ? { timestamp: event.timestamp } : {}),
          data: event.data,
        },
      });
      return c.json({ entry });
    } catch (error) {
      return respondWithError(c, "events/poll", error, "mcp.events.simulate");
    }
  });

  router.get("/feed", (c) => {
    const after = Number(c.req.query("after") ?? 0);
    const limit = Number(c.req.query("limit") ?? 200);
    return c.json(
      runtimeFor(c.mcpClientManager).feed(
        Number.isFinite(after) && after > 0 ? Math.floor(after) : 0,
        Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 200,
        projectIdOf(c.req.query("projectId")),
      ),
    );
  });

  router.get("/stream", (c) => {
    const afterParam = Number(c.req.query("after") ?? 0);
    const after = Number.isFinite(afterParam) && afterParam > 0 ? Math.floor(afterParam) : 0;
    const projectId = projectIdOf(c.req.query("projectId"));
    const runtime = runtimeFor(c.mcpClientManager);
    const encoder = new TextEncoder();
    let cleanup: (() => void) | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const send = (frame: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
          } catch {
            close();
          }
        };
        const keepAlive = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`: keep-alive\n\n`));
          } catch {
            close();
          }
        }, 25_000);
        const opened = runtime.openStream(after, send, projectId);
        function close() {
          if (closed) return;
          closed = true;
          clearInterval(keepAlive);
          opened.close();
          try {
            controller.close();
          } catch {
            // Already closed: the client went away first.
          }
        }
        cleanup = close;
        controller.enqueue(encoder.encode(`retry: 1500\n\n`));
        send(opened.snapshot);
        for (const entry of opened.backlog) send({ type: "entry", entry });
        c.req.raw.signal?.addEventListener?.("abort", close);
      },
      cancel() {
        cleanup?.();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  });

  // --- The development receiver ----------------------------------------------------

  router.post(LOCAL_EVENTS_HOOK_ROUTE, async (c) => {
    const rejectOversized = (bytes: number) => {
      recordOversizedConformanceWebhook(c.mcpClientManager, c.req.param("serverId"),
        c.req.param("inboxId"), c.req.param("slotId"), bytes);
      return c.json({ error: "body_too_large" }, 413);
    };
    const maxBytes = maxWebhookBodyBytes(
      c.mcpClientManager, c.req.param("serverId"), c.req.param("inboxId"),
    );
    const declared = Number(c.req.header("content-length") ?? "");
    if (Number.isFinite(declared) && declared > maxBytes) {
      return rejectOversized(declared);
    }
    // The RAW bytes, before anything parses them: the signature covers
    // exactly what was sent. Read with a ceiling, so a chunked body that lies
    // about (or omits) its length cannot make this process buffer it all.
    const body = await readBoundedBody(c.req.raw, maxBytes);
    if (!body) return rejectOversized(maxBytes + 1);
    const delivery = {
      serverSegment: c.req.param("serverId"),
      inboxId: c.req.param("inboxId"),
      slotId: c.req.param("slotId"),
      headers: c.req.raw.headers,
      body,
    };
    const result = await (receiveConformanceWebhook(c.mcpClientManager, delivery) ??
      runtimeFor(c.mcpClientManager).receive(delivery));
    // `@hono/node-server` sends a response's status code and headers, not its
    // `statusText`. Node keeps a `statusMessage` set before it writes them.
    const outgoing = (c.env as Partial<HttpBindings> | undefined)?.outgoing;
    if (outgoing && result.statusText) outgoing.statusMessage = result.statusText;
    return c.json((result.body ?? {}) as Record<string, unknown>, result.status as 200, {
      ...(result.headers ?? {}),
    });
  });

  // Deliveries are POSTs. A server that follows a 302 sends a GET, and the
  // conformance checks for redirects have to see that request.
  router.get(LOCAL_EVENTS_HOOK_ROUTE, async (c) => {
    const result = await receiveConformanceWebhook(c.mcpClientManager, {
      method: "GET",
      serverSegment: c.req.param("serverId"),
      inboxId: c.req.param("inboxId"),
      slotId: c.req.param("slotId"),
      headers: c.req.raw.headers,
      body: new Uint8Array(),
    });
    return result?.status === 200
      ? c.json(result.body as Record<string, unknown>)
      : c.json({ error: "not_found" }, 404);
  });

  return router;
}

const events = createLocalEventsRouter();

export default events;
