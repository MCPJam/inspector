/**
 * The dual-era fixture's Events surface: a small, real ext-events server kept
 * in memory, written against `specification/beta/events/events.mdx` in
 * `modelcontextprotocol/ext-events` at `537c03d`.
 *
 * `createMcpHandler` builds a fresh server for every request, so whatever must
 * outlive a request lives in a {@link FixtureEvents} the caller creates once
 * and passes to `buildFixtureServer({ events })`.
 *
 * The extension is defined for 2026-07-28 and later, so only the modern era
 * declares it. A 2025-era request sees no capability, and `events/*` answers
 * Method not found because nothing is registered for it.
 *
 * Served so far: `events/list`, `events/poll`, `events/stream` and the
 * `emit-fixture-event` tool, which publishes one test event. The event type
 * lists only the delivery modes that work. Timers are short so a check does
 * not wait long: a stream that names no interval gets a 200 ms heartbeat.
 */

import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export const EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";
export const FIXTURE_EVENT_NAME = "fixture.changed";
export const FIXTURE_EMIT_TOOL = "emit-fixture-event";

const SUBSCRIPTION_ID_META = "io.modelcontextprotocol/subscriptionId";

/** Codes from the spec's Error Handling table. */
const INVALID_PARAMS = -32602;
const NOT_FOUND = -32023;

const DEFAULT_MAX_EVENTS = 50;
const NEXT_POLL_MS = 250;
const DEFAULT_HEARTBEAT_MS = 200;
/** The bounds a client's suggested heartbeat interval is clamped to. */
const MIN_HEARTBEAT_MS = 50;
const MAX_HEARTBEAT_MS = 30_000;

const FIXTURE_EVENT_TYPE = {
  name: FIXTURE_EVENT_NAME,
  title: "Fixture changed",
  description: `Fires each time the ${FIXTURE_EMIT_TOOL} tool is called.`,
  delivery: ["poll", "push"],
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  payloadSchema: { type: "object", properties: { note: { type: "string" } } },
};

export interface FixtureEventOccurrence {
  eventId: string;
  name: string;
  timestamp: string;
  data: Record<string, unknown>;
}

interface StoredEvent extends FixtureEventOccurrence {
  /** 1 for the first event; a cursor names the last position already seen. */
  position: number;
}

/** What `events/poll` and `events/stream` share, plus each one's own options. */
const subscriptionParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullish(),
  maxEvents: z.number().int().positive().optional(),
  heartbeatMs: z.number().int().positive().optional(),
});

/** What an `events/stream` request gives the fixture to write its stream with. */
export interface FixtureStreamRequest {
  id: string | number;
  signal: AbortSignal;
  notify(notification: {
    method: string;
    params: Record<string, unknown>;
  }): Promise<void>;
}

export interface FixtureEventsOptions {
  /** The heartbeat interval granted to a stream that suggests none. */
  heartbeatMs?: number;
}

function fail(
  code: number,
  message: string,
  data?: Record<string, unknown>
): never {
  throw Object.assign(new Error(message), { code, ...(data ? { data } : {}) });
}

/** The events the fixture has published, and the reads over them. */
export class FixtureEvents {
  private readonly log: StoredEvent[] = [];
  /** One per open stream: called when an event is published. */
  private readonly wakeStreams = new Set<() => void>();

  constructor(private readonly options: FixtureEventsOptions = {}) {}

  private get head(): number {
    return this.log.length;
  }

  private cursorAt(position: number): string {
    return `fx:${position}`;
  }

  private positionOf(cursor: string): number {
    const match = /^fx:(\d+)$/.exec(cursor);
    const position = match ? Number(match[1]) : Number.NaN;
    // A position past the newest event was never handed out.
    if (!Number.isSafeInteger(position) || position > this.head) {
      fail(INVALID_PARAMS, "InvalidParams");
    }
    return position;
  }

  /** Publish one `fixture.changed` event. */
  emit(data: Record<string, unknown> = {}): FixtureEventOccurrence {
    const event: StoredEvent = {
      position: this.head + 1,
      eventId: randomUUID(),
      name: FIXTURE_EVENT_NAME,
      timestamp: new Date().toISOString(),
      data,
    };
    this.log.push(event);
    for (const wake of this.wakeStreams) wake();
    const { position: _position, ...occurrence } = event;
    return occurrence;
  }

  /** The checked subscription of a poll or stream, and where it starts. */
  private read(raw: unknown) {
    const parsed = subscriptionParams.safeParse(raw);
    if (!parsed.success) fail(INVALID_PARAMS, "InvalidParams");
    const { name, cursor } = parsed.data;
    if (name !== FIXTURE_EVENT_NAME)
      fail(NOT_FOUND, "NotFound", { kind: "event" });
    if (Object.keys(parsed.data.arguments ?? {}).length > 0) {
      fail(INVALID_PARAMS, "InvalidParams");
    }
    // A missing cursor and `cursor: null` both mean "start from now".
    const from = cursor == null ? this.head : this.positionOf(cursor);
    return { ...parsed.data, from };
  }

  list() {
    return { resultType: "complete", events: [FIXTURE_EVENT_TYPE] };
  }

  poll(raw: unknown) {
    const { from, maxEvents = DEFAULT_MAX_EVENTS } = this.read(raw);
    const pending = this.log.slice(from);
    const page = pending.slice(0, maxEvents);
    return {
      resultType: "complete",
      events: page.map(({ position: _position, ...occurrence }) => occurrence),
      cursor: this.cursorAt(from + page.length),
      // The log is never trimmed, so no replay starts later than its cursor.
      truncated: false,
      hasMore: page.length < pending.length,
      nextPollMs: NEXT_POLL_MS,
    };
  }

  /**
   * Serve one push stream until the client aborts it. An invalid subscription
   * throws before anything is written, so no stream opens for it.
   */
  async stream(raw: unknown, request: FixtureStreamRequest) {
    const { from, heartbeatMs: suggested } = this.read(raw);
    const heartbeatMs = Math.min(
      MAX_HEARTBEAT_MS,
      Math.max(
        MIN_HEARTBEAT_MS,
        suggested ?? this.options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
      )
    );
    const meta = { [SUBSCRIPTION_ID_META]: request.id };
    let sent = from;
    let open = true;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let queue = Promise.resolve();
    let end = (): void => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    if (request.signal.aborted) end();
    else request.signal.addEventListener("abort", end, { once: true });

    // One writer at a time, so an event and a heartbeat never interleave. A
    // write that fails means the client is gone, which ends the stream.
    const enqueue = (step: () => Promise<void>): void => {
      queue = queue.then(() => (open ? step() : undefined)).catch(end);
    };
    const send = async (kind: string, params: Record<string, unknown>) => {
      // The heartbeat is due once `heartbeatMs` passes with nothing else sent.
      clearTimeout(quiet);
      quiet = setTimeout(
        () => enqueue(() => send("heartbeat", { cursor: this.cursorAt(sent) })),
        heartbeatMs
      );
      await request.notify({
        method: `notifications/events/${kind}`,
        params: { ...params, _meta: meta },
      });
    };
    const deliver = async () => {
      for (const { position, ...occurrence } of this.log.slice(sent)) {
        sent = position;
        await send("event", { ...occurrence, cursor: this.cursorAt(position) });
      }
    };
    const wake = (): void => enqueue(deliver);

    enqueue(() =>
      send("active", {
        cursor: this.cursorAt(from),
        truncated: false,
        heartbeatMs,
      })
    );
    wake();
    this.wakeStreams.add(wake);
    await ended;
    open = false;
    clearTimeout(quiet);
    this.wakeStreams.delete(wake);
    await queue;
    return { resultType: "complete", _meta: meta };
  }
}

const anyParams = z.looseObject({});

/** Register the Events surface on a modern-era fixture server. */
export function registerFixtureEvents(
  server: McpServer,
  events: FixtureEvents
): void {
  server.server.setRequestHandler(
    "events/list",
    { params: anyParams },
    async () => events.list()
  );
  server.server.setRequestHandler(
    "events/poll",
    { params: anyParams },
    async (params) => events.poll(params)
  );
  server.server.setRequestHandler(
    "events/stream",
    { params: anyParams },
    (params, ctx) =>
      events.stream(params, {
        id: ctx.mcpReq.id,
        signal: ctx.mcpReq.signal,
        notify: (notification) => ctx.mcpReq.notify(notification),
      })
  );
  server.registerTool(
    FIXTURE_EMIT_TOOL,
    {
      description: `Publishes one ${FIXTURE_EVENT_NAME} test event.`,
      inputSchema: { note: z.string().optional() },
    },
    async (args) => {
      const event = events.emit(
        args.note === undefined ? {} : { note: args.note }
      );
      return {
        content: [{ type: "text" as const, text: `emitted ${event.eventId}` }],
      };
    }
  );
}
