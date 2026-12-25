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
 * Served so far: `events/list`, `events/poll` and the `emit-fixture-event`
 * tool, which publishes one test event. The event type lists only the
 * delivery modes that work.
 */

import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export const EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";
export const FIXTURE_EVENT_NAME = "fixture.changed";
export const FIXTURE_EMIT_TOOL = "emit-fixture-event";

/** Codes from the spec's Error Handling table. */
const INVALID_PARAMS = -32602;
const NOT_FOUND = -32023;

const DEFAULT_MAX_EVENTS = 50;
/** Short, so a check that waits for the next poll does not wait long. */
const NEXT_POLL_MS = 250;

const FIXTURE_EVENT_TYPE = {
  name: FIXTURE_EVENT_NAME,
  title: "Fixture changed",
  description: `Fires each time the ${FIXTURE_EMIT_TOOL} tool is called.`,
  delivery: ["poll"],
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

const pollParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullish(),
  maxEvents: z.number().int().positive().optional(),
});

function fail(code: number, message: string, data?: Record<string, unknown>): never {
  throw Object.assign(new Error(message), { code, ...(data ? { data } : {}) });
}

/** The events the fixture has published, and the reads over them. */
export class FixtureEvents {
  private readonly log: StoredEvent[] = [];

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
    const { position: _position, ...occurrence } = event;
    return occurrence;
  }

  list() {
    return { resultType: "complete", events: [FIXTURE_EVENT_TYPE] };
  }

  poll(raw: unknown) {
    const parsed = pollParams.safeParse(raw);
    if (!parsed.success) fail(INVALID_PARAMS, "InvalidParams");
    const { name, cursor, maxEvents = DEFAULT_MAX_EVENTS } = parsed.data;
    if (name !== FIXTURE_EVENT_NAME) fail(NOT_FOUND, "NotFound", { kind: "event" });
    if (Object.keys(parsed.data.arguments ?? {}).length > 0) {
      fail(INVALID_PARAMS, "InvalidParams");
    }
    // A missing cursor and `cursor: null` both mean "start from now".
    const from = cursor == null ? this.head : this.positionOf(cursor);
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
}

const anyParams = z.looseObject({});

/** Register the Events surface on a modern-era fixture server. */
export function registerFixtureEvents(server: McpServer, events: FixtureEvents): void {
  server.server.setRequestHandler("events/list", { params: anyParams }, async () =>
    events.list()
  );
  server.server.setRequestHandler("events/poll", { params: anyParams }, async (params) =>
    events.poll(params)
  );
  server.registerTool(
    FIXTURE_EMIT_TOOL,
    {
      description: `Publishes one ${FIXTURE_EVENT_NAME} test event.`,
      inputSchema: { note: z.string().optional() },
    },
    async (args) => {
      const event = events.emit(args.note === undefined ? {} : { note: args.note });
      return {
        content: [{ type: "text" as const, text: `emitted ${event.eventId}` }],
      };
    }
  );
}
