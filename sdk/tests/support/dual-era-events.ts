/**
 * The dual-era fixture's Events surface: a small, real ext-events server kept
 * in memory, written against `specification/beta/events/events.mdx` in
 * `modelcontextprotocol/ext-events` at `537c03d`.
 *
 * `createMcpHandler` builds a fresh server for every request, so whatever must
 * outlive a request lives in a {@link FixtureEventsHub} the caller creates
 * once and passes to `buildFixtureServer({ events })`. The hub keeps one
 * {@link FixtureEvents} per switch URL (`dual-era-events-switches.ts`), each
 * with its own events, streams and webhook subscriptions.
 *
 * The extension is defined for 2026-07-28 and later, so only the modern era
 * declares it. A 2025-era request sees no capability, and `events/*` answers
 * Method not found because nothing is registered for it.
 *
 * Served: `events/list`, `events/poll`, `events/stream`, `events/subscribe`
 * and `events/unsubscribe` (`dual-era-events-webhooks.ts`), and the
 * `emit-fixture-event` tool, which publishes one test event. The server also
 * publishes a test event by itself every second while a client is around, so a
 * check never needs the tool. Timers are short so a check does not wait long.
 * No stream is granted a heartbeat interval above 250 ms, so a stream is quiet
 * for more than three intervals between two test events.
 */

import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  failFixtureRequest,
  FIXTURE_ERROR_CODES,
} from "./dual-era-events-errors.js";
import type { FixtureSwitches } from "./dual-era-events-switches.js";
import { FixtureControls } from "./dual-era-events-controls.js";
import {
  FixtureWebhooks,
  type FixtureWebhookOptions,
} from "./dual-era-events-webhooks.js";

export const EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";
export const FIXTURE_EVENT_NAME = "fixture.changed";
export const FIXTURE_EMIT_TOOL = "emit-fixture-event";

/** The event type's one argument, and the value the test user may not use. */
export const FIXTURE_PRIVATE_WORKSPACE = "private";

const SUBSCRIPTION_ID_META = "io.modelcontextprotocol/subscriptionId";

const DEFAULT_MAX_EVENTS = 50;
const NEXT_POLL_MS = 250;
const DEFAULT_HEARTBEAT_MS = 200;
/** The bounds a client's suggested heartbeat interval is clamped to. */
const MIN_HEARTBEAT_MS = 50;
const MAX_HEARTBEAT_MS = 250;
const DEFAULT_AUTO_EMIT_MS = 1_000;
/** The server stops publishing by itself this long after the last request. */
const IDLE_AFTER_MS = 30_000;
/** Events kept for replay. A cursor older than these is reset. */
const RETAINED_EVENTS = 500;
/** How many events a URL with an `eventsReplay` switch replays at most. */
const REPLAY_CAP = 2;
/** How long a stream is open before an `eventsSchema` switch adds a field. */
const SCHEMA_CHANGE_AFTER_MS = 500;

const FIXTURE_EVENT_TYPE = {
  name: FIXTURE_EVENT_NAME,
  title: "Fixture changed",
  description: `Fires every second while a client is connected, and each time the ${FIXTURE_EMIT_TOOL} tool is called.`,
  delivery: ["poll", "push", "webhook"],
  inputSchema: {
    type: "object",
    properties: {
      workspace: {
        type: "string",
        description: `Every workspace gets the same test events. The test user may use any but "${FIXTURE_PRIVATE_WORKSPACE}".`,
      },
    },
    additionalProperties: false,
  },
  payloadSchema: {
    type: "object",
    properties: { note: { type: "string" }, sequence: { type: "integer" } },
  },
};

export interface FixtureEventOccurrence {
  eventId: string;
  name: string;
  timestamp: string;
  data: Record<string, unknown>;
}

export interface StoredFixtureEvent extends FixtureEventOccurrence {
  /** 1 for the first event; a cursor names the last position already seen. */
  position: number;
}

const eventArguments = z.strictObject({ workspace: z.string().optional() });

/** What `events/poll` and `events/stream` share, plus each one's own options. */
const subscriptionParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullish(),
  maxAgeMs: z.number().int().nonnegative().optional(),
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

export interface FixtureEventsOptions extends FixtureWebhookOptions {
  /** The heartbeat interval granted to a stream that suggests none. */
  heartbeatMs?: number;
  /**
   * How often the server publishes a test event by itself, in ms. 0 turns it
   * off, for a test that counts events.
   */
  autoEmitMs?: number;
  /** How many events are kept for replay. Default 500. */
  retainedEvents?: number;
  /** The event type's `workspace` argument is required. */
  requiresWorkspace?: boolean;
}

/** Where a subscription starts, and whether that is later than it asked. */
export interface FixtureStart {
  from: number;
  truncated: boolean;
}

/** The events one switch URL has published, and the reads over them. */
export class FixtureEvents {
  private readonly log: StoredFixtureEvent[] = [];
  /** Events published so far, including the ones no longer kept. */
  private head = 0;
  /** One per open stream: called when an event is published. */
  private readonly wakeStreams = new Set<
    (repeat?: FixtureEventOccurrence) => void
  >();
  private repeatForPoll?: StoredFixtureEvent;
  readonly controls: FixtureControls;
  private autoEmit: ReturnType<typeof setInterval> | undefined;
  private lastRequestAt = 0;
  private sequence = 0;
  /** Optional payload fields an `eventsSchema` switch has added so far. */
  private addedFields = 0;
  readonly webhooks: FixtureWebhooks;

  constructor(
    readonly switches: FixtureSwitches = {},
    private readonly options: FixtureEventsOptions = {}
  ) {
    this.controls = new FixtureControls(switches);
    this.webhooks = new FixtureWebhooks(this, options);
  }

  /** The signed-in caller of a webhook request, when this URL has one. */
  get principal(): string | undefined {
    return this.switches.eventsCaller === "trusted"
      ? "fixture-user"
      : undefined;
  }

  get headPosition(): number {
    return this.head;
  }

  /** The cursor for a position, or null when the event type has no replay. */
  cursorAt(position: number): string | null {
    return this.switches.eventsReplay === "none" ? null : `fx:${position}`;
  }

  /** Note a request, and publish test events while requests keep coming. */
  touch(): void {
    if (this.controls.manual || this.controls.signal.aborted) return;
    this.lastRequestAt = Date.now();
    const every = this.options.autoEmitMs ?? DEFAULT_AUTO_EMIT_MS;
    if (every <= 0 || this.autoEmit) return;
    this.autoEmit = setInterval(() => {
      if (Date.now() - this.lastRequestAt > IDLE_AFTER_MS) return this.stop();
      this.sequence += 1;
      this.emit({ note: "auto", sequence: this.sequence });
    }, every);
    this.autoEmit.unref();
  }

  /** Stop publishing and delivering. A later request starts both again. */
  stop(): void {
    clearInterval(this.autoEmit);
    this.autoEmit = undefined;
  }

  snapshot() {
    return {
      ...this.controls.snapshot(),
      subscriptions: this.webhooks.activeIds(),
      streams: this.wakeStreams.size,
      published: this.head,
    };
  }

  close(): void {
    this.controls.close();
    this.stop();
    this.webhooks.close();
  }

  /** Publish one `fixture.changed` event. */
  emit(data: Record<string, unknown> = {}): FixtureEventOccurrence {
    this.head += 1;
    const event: StoredFixtureEvent = {
      position: this.head,
      eventId: randomUUID(),
      name: FIXTURE_EVENT_NAME,
      timestamp: new Date().toISOString(),
      data,
    };
    this.log.push(event);
    if (this.log.length > (this.options.retainedEvents ?? RETAINED_EVENTS)) {
      this.log.shift();
    }
    const { position: _position, ...occurrence } = event;
    this.controls.record("published", { eventId: event.eventId });
    for (const wake of this.wakeStreams) wake();
    this.webhooks.publish(event);
    const repeatAfter = this.switches.eventsDuplicateMs;
    if (repeatAfter) {
      this.controls.after(repeatAfter, () => {
        this.controls.record("duplicate", { eventId: event.eventId });
        // Repeat on the wire, including to a new listener. Keep one replay entry.
        this.repeatForPoll = event;
        for (const wake of this.wakeStreams) wake(occurrence);
        this.webhooks.publish(event, true);
      });
    }
    return occurrence;
  }

  /** The kept events after `position`, oldest first. */
  eventsAfter(position: number): StoredFixtureEvent[] {
    return this.log.filter((event) => event.position > position);
  }

  /**
   * The request named this server's event type, with valid arguments the caller
   * may use. An unknown caller has no permissions to check, so a poll or a
   * stream with no login may name any workspace.
   */
  checkTarget(name: string, args: Record<string, unknown> | undefined): void {
    if (name !== FIXTURE_EVENT_NAME) {
      failFixtureRequest(FIXTURE_ERROR_CODES.NotFound, "NotFound", {
        kind: "event",
      });
    }
    const parsed = eventArguments.safeParse(args ?? {});
    if (
      !parsed.success ||
      (this.options.requiresWorkspace && !parsed.data.workspace)
    ) {
      failFixtureRequest(FIXTURE_ERROR_CODES.InvalidParams, "InvalidParams");
    }
    if (
      this.principal &&
      parsed.data.workspace === FIXTURE_PRIVATE_WORKSPACE &&
      this.switches.eventsSubscribe !== "no-permission-check"
    ) {
      failFixtureRequest(FIXTURE_ERROR_CODES.Forbidden, "Forbidden");
    }
  }

  /**
   * Where delivery starts for a cursor. A missing cursor and `cursor: null`
   * both mean "from now". A cursor this server issued but can no longer serve,
   * or one older than `maxAgeMs` allows, starts at the oldest position it may
   * and says so with `truncated`. One it never issued is invalid.
   */
  startFor(cursor: string | null | undefined, maxAgeMs?: number): FixtureStart {
    const { eventsReplay } = this.switches;
    if (cursor == null || eventsReplay === "none") {
      return { from: this.head, truncated: false };
    }
    const match = /^fx:(\d+)$/.exec(cursor);
    const asked = match ? Number(match[1]) : Number.NaN;
    if (!Number.isSafeInteger(asked) || asked > this.head) {
      failFixtureRequest(FIXTURE_ERROR_CODES.InvalidParams, "InvalidParams");
    }
    const oldestKept = this.head - this.log.length;
    let from = Math.max(
      asked,
      oldestKept,
      eventsReplay ? this.head - REPLAY_CAP : 0
    );
    if (maxAgeMs !== undefined) {
      const floor = Date.now() - maxAgeMs;
      const tooOld = this.eventsAfter(from).filter(
        (event) => Date.parse(event.timestamp) < floor
      );
      from = tooOld.at(-1)?.position ?? from;
    }
    return {
      from,
      truncated: from > asked && eventsReplay !== "capped-silent",
    };
  }

  /** The checked subscription of a poll or stream, and where it starts. */
  private read(raw: unknown) {
    const parsed = subscriptionParams.safeParse(raw);
    if (!parsed.success) {
      failFixtureRequest(FIXTURE_ERROR_CODES.InvalidParams, "InvalidParams");
    }
    this.checkTarget(parsed.data.name, parsed.data.arguments);
    return {
      ...parsed.data,
      ...this.startFor(parsed.data.cursor, parsed.data.maxAgeMs),
    };
  }

  list() {
    if (this.switches.error === "events/list") {
      failFixtureRequest(FIXTURE_ERROR_CODES.InternalError, "Internal error");
    }
    const { payloadSchema } = FIXTURE_EVENT_TYPE;
    const added = Array.from({ length: this.addedFields }, (_, index) => [
      `added${index + 1}`,
      { type: "string" },
    ]);
    return {
      resultType: "complete",
      events: [
        {
          ...FIXTURE_EVENT_TYPE,
          inputSchema: {
            ...FIXTURE_EVENT_TYPE.inputSchema,
            ...(this.options.requiresWorkspace
              ? { required: ["workspace"] }
              : {}),
          },
          payloadSchema: {
            ...payloadSchema,
            properties: {
              ...payloadSchema.properties,
              ...Object.fromEntries(added),
            },
          },
        },
      ],
    };
  }

  /** What an `eventsCursor` switch makes of a poll that has no `cursor`. */
  private pollParams(raw: unknown): unknown {
    const { eventsCursor } = this.switches;
    const absent =
      typeof raw === "object" && raw !== null && !("cursor" in raw);
    if (!eventsCursor || !absent) return raw;
    if (eventsCursor === "absent-rejected") {
      failFixtureRequest(FIXTURE_ERROR_CODES.InvalidParams, "InvalidParams");
    }
    return { ...raw, cursor: this.cursorAt(this.head - this.log.length) };
  }

  poll(raw: unknown) {
    const {
      from,
      truncated,
      maxEvents = DEFAULT_MAX_EVENTS,
    } = this.read(this.pollParams(raw));
    const pending = this.eventsAfter(from);
    const page = pending.slice(0, maxEvents);
    if (
      raw &&
      typeof raw === "object" &&
      "cursor" in raw &&
      raw.cursor != null &&
      this.repeatForPoll &&
      this.repeatForPoll.position <= from &&
      !page.length
    ) {
      const { position: _position, ...repeat } = this.repeatForPoll;
      this.repeatForPoll = undefined;
      this.controls.record("poll-duplicate", { eventId: repeat.eventId });
      return {
        resultType: "complete",
        events: [repeat],
        cursor: this.cursorAt(from),
        truncated,
        hasMore: false,
        nextPollMs: NEXT_POLL_MS,
      };
    }
    this.controls.record("poll-open");
    for (const event of page)
      this.controls.record("poll", { eventId: event.eventId });
    return {
      resultType: "complete",
      events: page.map(({ position: _position, ...occurrence }) => occurrence),
      cursor: this.cursorAt(page.at(-1)?.position ?? from),
      truncated,
      hasMore: page.length < pending.length,
      nextPollMs: NEXT_POLL_MS,
    };
  }

  /**
   * Serve one push stream until the client aborts it. An invalid subscription
   * throws before anything is written, so no stream opens for it.
   */
  async stream(raw: unknown, request: FixtureStreamRequest) {
    const { from, truncated, heartbeatMs: suggested } = this.read(raw);
    const heartbeatMs = Math.min(
      MAX_HEARTBEAT_MS,
      Math.max(
        MIN_HEARTBEAT_MS,
        suggested ?? this.options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
      )
    );
    const { eventsSchema, eventsStream, eventsReplay } = this.switches;
    const meta = { [SUBSCRIPTION_ID_META]: request.id };
    let sent = from;
    let open = true;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let queue = Promise.resolve();
    let end = (): void => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    const signal = AbortSignal.any([request.signal, this.controls.signal]);
    if (signal.aborted) end();
    else signal.addEventListener("abort", end, { once: true });

    // One writer at a time, so an event and a heartbeat never interleave. A
    // write that fails means the client is gone, which ends the stream.
    const enqueue = (step: () => Promise<void>): void => {
      queue = queue.then(() => (open ? step() : undefined)).catch(end);
    };
    const send = async (kind: string, params: Record<string, unknown>) => {
      if (typeof params.eventId === "string") {
        this.controls.record("push", { eventId: params.eventId });
      }
      // The heartbeat is due once `heartbeatMs` passes with nothing else sent.
      clearTimeout(quiet);
      if (!eventsStream) {
        quiet = setTimeout(() => {
          // An open stream counts as a client being around.
          this.touch();
          enqueue(() => send("heartbeat", { cursor: this.cursorAt(sent) }));
        }, heartbeatMs);
      }
      await request.notify({
        method: `notifications/events/${kind}`,
        params: { ...params, _meta: meta },
      });
    };
    const deliver = async () => {
      for (const { position, ...occurrence } of this.eventsAfter(sent)) {
        sent = position;
        await send("event", { ...occurrence, cursor: this.cursorAt(position) });
      }
    };
    const wake = (repeat?: FixtureEventOccurrence): void =>
      enqueue(
        repeat
          ? () => send("event", { ...repeat, cursor: this.cursorAt(sent) })
          : deliver
      );

    enqueue(() =>
      send("active", {
        cursor: this.cursorAt(from),
        ...(eventsReplay === "capped-silent" ? {} : { truncated }),
        heartbeatMs,
      })
    );
    wake();
    this.wakeStreams.add(wake);
    this.controls.record("stream-open");
    const schemaChange = setTimeout(() => {
      if (!eventsSchema) return;
      this.addedFields += 1;
      if (eventsSchema !== "add-field-terminate") return;
      enqueue(async () => {
        await send("terminated", {
          error: {
            code: FIXTURE_ERROR_CODES.Unsupported,
            message: "Unsupported",
            data: { feature: "payloadSchema", reason: "schema_changed" },
          },
        });
        end();
      });
    }, SCHEMA_CHANGE_AFTER_MS);
    await ended;
    open = false;
    clearTimeout(quiet);
    clearTimeout(schemaChange);
    this.wakeStreams.delete(wake);
    this.controls.record("stream-close");
    await queue;
    return { resultType: "complete", _meta: meta };
  }
}

/** One {@link FixtureEvents} per switch URL, created when first asked for. */
export class FixtureEventsHub {
  private readonly states = new Map<string, FixtureEvents>();

  constructor(private readonly options: FixtureEventsOptions = {}) {}

  /** The state of the URL whose switches have this `key`. */
  for(key: string, switches: FixtureSwitches): FixtureEvents {
    let state = this.states.get(key);
    if (!state) {
      state = new FixtureEvents(switches, this.options);
      this.states.set(key, state);
    }
    return state;
  }

  reset(key: string) {
    this.states.get(key)?.close();
    this.states.delete(key);
  }

  /** Stop every timer and drop every subscription. */
  close(): void {
    for (const state of this.states.values()) state.close();
    this.states.clear();
  }
}

const anyParams = z.looseObject({});

/** Register the Events surface on a modern-era fixture server. */
export function registerFixtureEvents(
  server: McpServer,
  events: FixtureEvents
): void {
  const handle =
    <T>(run: (params: unknown) => T) =>
    async (params: unknown): Promise<Awaited<T>> => {
      events.touch();
      return await run(params);
    };
  server.server.setRequestHandler(
    "events/list",
    { params: anyParams },
    handle(() => events.list())
  );
  server.server.setRequestHandler(
    "events/poll",
    { params: anyParams },
    handle((params) => events.poll(params))
  );
  server.server.setRequestHandler(
    "events/stream",
    { params: anyParams },
    (params, ctx) => {
      events.touch();
      return events.stream(params, {
        id: ctx.mcpReq.id,
        signal: ctx.mcpReq.signal,
        notify: (notification) => ctx.mcpReq.notify(notification),
      });
    }
  );
  server.server.setRequestHandler(
    "events/subscribe",
    { params: anyParams },
    handle((params) => events.webhooks.subscribe(params))
  );
  server.server.setRequestHandler(
    "events/unsubscribe",
    { params: anyParams },
    handle((params) => events.webhooks.unsubscribe(params))
  );
  server.registerTool(
    FIXTURE_EMIT_TOOL,
    {
      description: `Publishes one ${FIXTURE_EVENT_NAME} test event.`,
      inputSchema: { note: z.string().optional() },
    },
    async (args, ctx) => {
      const text = await events.controls.trigger(
        () => events.emit(args.note === undefined ? {} : { note: args.note }),
        ctx.mcpReq.signal
      );
      return {
        content: [{ type: "text" as const, text }],
      };
    }
  );
}
