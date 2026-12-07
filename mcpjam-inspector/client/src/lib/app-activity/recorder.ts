/**
 * Buffers App activity read from the traffic log and writes it, per chat, to
 * `chatSessionAppActivity:record`. A chat registers the tool calls it owns;
 * the recorder writes each App's events under the chat that opened it, at
 * most every `intervalMs`, never while the chat's turn streams, and when the
 * page hides. A chat that leaves the page (its view unmounts, or the view
 * moves to another chat) still writes what it left buffered.
 *
 * The backend counts and enforces every limit. The recorder only stops
 * sending for an App or a chat when an answer says it is full, for a chat
 * whose write was refused, and for one whose writes fail on every attempt.
 * Nothing here may throw into the bridge.
 */
import { ConvexError } from "convex/values";
import {
  MAX_APP_ACTIVITY_EVENTS_PER_WRITE,
  type AppActivityApp,
  type AppActivityEvent,
  type RecordAppActivityArgs,
  type RecordAppActivityResult,
} from "@/shared/app-activity";
import {
  createAppFrameReader,
  type AppTrafficFrame,
  type ReadAppEvent,
} from "./frame-reader";
import { createFlushTimer } from "@/lib/flush-timer";

export type WriteAppActivity = (
  args: RecordAppActivityArgs,
) => Promise<RecordAppActivityResult | null>;

export interface AppActivityChat {
  chatSessionId: string;
  write: WriteAppActivity;
  /** The chat's tool calls, by id, with the tool each one called. */
  toolNames: ReadonlyMap<string, string>;
  /** Restored tool calls: their App reloads saved HTML, which is no load. */
  restoredToolCallIds: ReadonlySet<string>;
  /** False while a turn streams: writes wait until it is saved. */
  ready: boolean;
}

export const APP_ACTIVITY_FLUSH_INTERVAL_MS = 10_000;
/** `null` answers (the chat is not saved yet) retried before giving up. */
export const MAX_APP_ACTIVITY_RETRIES = 5;
/** One load and 100 events: what the backend keeps for one App. */
export const MAX_BUFFERED_EVENTS_PER_APP = 101;

interface Buffered {
  serverKey: string;
  events: Array<ReadAppEvent["event"]>;
}

export function createAppActivityRecorder(options: {
  resolveServer: (serverKey: string) => string | undefined;
  now?: () => number;
  newEventId?: () => string;
  intervalMs?: number;
  retryDelayMs?: (attempt: number) => number;
}) {
  const now = options.now ?? Date.now;
  const intervalMs = options.intervalMs ?? APP_ACTIVITY_FLUSH_INTERVAL_MS;
  const retryDelayMs =
    options.retryDelayMs ??
    ((attempt) => Math.min(1000 * 1.5 ** attempt, 10_000));
  const reader = createAppFrameReader({ now, newEventId: options.newEventId });
  // Each chat is read through its getter, so the recorder always sees the
  // chat's current tool calls and whether its turn is streaming.
  const chats = new Set<() => AppActivityChat>();
  // What each getter returned last, to notice when it returns another chat.
  const lastRead = new Map<() => AppActivityChat, AppActivityChat>();
  // Chats that left the page with activity still buffered, by session id.
  const leaving = new Map<string, AppActivityChat>();
  const buffers = new Map<string, Buffered>();
  const loaded = new Set<string>();
  const stoppedApps = new Set<string>();
  const stoppedChats = new Set<string>();
  const retries = new Map<string, number>();
  let clockOffsetMs: number | undefined;
  let running: Promise<void> | undefined;
  const timer = createFlushTimer(() => void flush(), intervalMs);

  /** Keeps a chat that left the page until what it buffered is written. */
  function retire(chat: AppActivityChat) {
    if (stoppedChats.has(chat.chatSessionId) || !appsFor(chat).length) return;
    // None of its turns streams on this page any more.
    leaving.set(chat.chatSessionId, { ...chat, ready: true });
    timer.arm();
  }

  /** The registered chats, as their getters return them now. */
  function live(): AppActivityChat[] {
    return [...chats].map((read) => {
      const chat = read();
      const previous = lastRead.get(read);
      if (previous && previous.chatSessionId !== chat.chatSessionId) {
        retire(previous);
      }
      lastRead.set(read, chat);
      return chat;
    });
  }

  /** The live chats, then those that left with activity still buffered. */
  function current(): AppActivityChat[] {
    const registered = live();
    const liveIds = new Set(registered.map((chat) => chat.chatSessionId));
    return [
      ...registered,
      ...[...leaving.values()].filter(
        (chat) => !liveIds.has(chat.chatSessionId),
      ),
    ];
  }

  function ownerOf(
    toolCallId: string,
    among: AppActivityChat[] = current(),
  ): AppActivityChat | undefined {
    return among.find((chat) => chat.toolNames.has(toolCallId));
  }

  function observe(frame: AppTrafficFrame): void {
    if (chats.size === 0) return;
    const read = reader.read(frame);
    if (!read || stoppedApps.has(read.toolCallId)) return;
    // Only a chat still on the page captures: one that left writes what it
    // had buffered and nothing that arrives later.
    const owner = ownerOf(read.toolCallId, live());
    if (!owner || stoppedChats.has(owner.chatSessionId)) return;
    if (read.event.kind === "render") {
      if (owner.restoredToolCallIds.has(read.toolCallId)) return;
      if (loaded.has(read.toolCallId)) return;
      loaded.add(read.toolCallId);
    }
    const buffer = buffers.get(read.toolCallId) ?? {
      serverKey: read.serverKey,
      events: [],
    };
    if (buffer.events.length >= MAX_BUFFERED_EVENTS_PER_APP) return;
    buffer.events.push(read.event);
    buffers.set(read.toolCallId, buffer);
    timer.arm();
  }

  function appsFor(chat: AppActivityChat): AppActivityApp[] {
    const apps: AppActivityApp[] = [];
    for (const [toolCallId, buffer] of buffers) {
      const toolName = chat.toolNames.get(toolCallId);
      if (toolName === undefined) continue;
      const serverId = options.resolveServer(buffer.serverKey);
      apps.push({
        toolCallId,
        ...(serverId && { serverId }),
        events: buffer.events.map((event): AppActivityEvent =>
          event.kind === "render" ? { ...event, toolName } : event,
        ),
      });
    }
    return apps;
  }

  /** Splits the apps into writes of at most 50 events. */
  function batches(apps: AppActivityApp[]): AppActivityApp[][] {
    const out: AppActivityApp[][] = [];
    let current = new Map<string, AppActivityApp>();
    let count = 0;
    for (const app of apps) {
      for (const event of app.events) {
        if (count === MAX_APP_ACTIVITY_EVENTS_PER_WRITE) {
          out.push([...current.values()]);
          current = new Map();
          count = 0;
        }
        const entry = current.get(app.toolCallId) ?? { ...app, events: [] };
        entry.events.push(event);
        current.set(app.toolCallId, entry);
        count += 1;
      }
    }
    if (count) out.push([...current.values()]);
    return out;
  }

  function forget(apps: AppActivityApp[]) {
    for (const app of apps) {
      const buffer = buffers.get(app.toolCallId);
      if (!buffer) continue;
      const sent = new Set(app.events.map((event) => event.eventId));
      buffer.events = buffer.events.filter((event) => !sent.has(event.eventId));
      if (!buffer.events.length) buffers.delete(app.toolCallId);
    }
  }

  function stopChat(chat: AppActivityChat) {
    stoppedChats.add(chat.chatSessionId);
    leaving.delete(chat.chatSessionId);
    for (const toolCallId of chat.toolNames.keys()) buffers.delete(toolCallId);
  }

  async function flushChat(chatSessionId: string): Promise<void> {
    for (;;) {
      // Read the chat again before every write: a turn can start, or the
      // chat can leave the page, while the previous write is pending.
      if (stoppedChats.has(chatSessionId)) return;
      const chat = current().find(
        (candidate) => candidate.chatSessionId === chatSessionId,
      );
      if (!chat) return;
      const [apps] = batches(appsFor(chat));
      if (!apps) return;
      // Its turn is not saved yet: look again after the interval.
      if (!chat.ready) {
        timer.arm();
        return;
      }
      const sentAt = now();
      let result: RecordAppActivityResult | null;
      let failed = false;
      try {
        result = await chat.write({
          chatSessionId: chat.chatSessionId,
          ...(clockOffsetMs === undefined ? { sentAt } : { clockOffsetMs }),
          apps,
        });
      } catch (error) {
        if (error instanceof ConvexError) {
          // Refused: not the owner, a scenario chat, no workspace, or more
          // than a write may carry. Retrying gets the same answer.
          stopChat(chat);
          return;
        }
        // Any other failure may pass: retry it as an unsaved session is.
        console.debug("[app-activity] write failed", error);
        result = null;
        failed = true;
      }
      if (result === null) {
        const attempt = (retries.get(chat.chatSessionId) ?? 0) + 1;
        retries.set(chat.chatSessionId, attempt);
        if (attempt > MAX_APP_ACTIVITY_RETRIES) {
          retries.delete(chat.chatSessionId);
          // Still failing after the last retry (a backend without this
          // function, say): the chat's next writes would fail the same way.
          if (failed) {
            stopChat(chat);
            return;
          }
          for (const toolCallId of chat.toolNames.keys()) {
            buffers.delete(toolCallId);
          }
        } else {
          timer.arm(retryDelayMs(attempt - 1));
        }
        return;
      }
      retries.delete(chat.chatSessionId);
      clockOffsetMs = result.serverNow - now();
      forget(apps);
      for (const toolCallId of result.capped) {
        stoppedApps.add(toolCallId);
        buffers.delete(toolCallId);
      }
      if (result.stopSession) {
        stopChat(chat);
        return;
      }
    }
  }

  async function flushChats(): Promise<void> {
    for (const { chatSessionId } of current()) await flushChat(chatSessionId);
    for (const [chatSessionId, chat] of leaving) {
      if (!appsFor(chat).length) leaving.delete(chatSessionId);
    }
    // An App no chat owns any more (its tool call left the chat) has no one
    // to write it.
    for (const toolCallId of [...buffers.keys()]) {
      if (!ownerOf(toolCallId)) buffers.delete(toolCallId);
    }
  }

  /** Writes what is buffered for every chat that is ready. */
  function flush(): Promise<void> {
    if (running) return running;
    timer.cancel();
    // Cleared in a later step than the pass starts in, so a pass with nothing
    // to wait on cannot leave a finished promise behind as `running`.
    const pass = flushChats().finally(() => {
      running = undefined;
      // Events that came in during the pass wait for another one. A timer
      // already armed (a retry's delay) is left as it is.
      if (buffers.size) timer.arm();
    });
    running = pass;
    return pass;
  }

  /**
   * Registers a chat, read through `read` whenever needed; returns its
   * removal. A removed chat still writes what it left buffered.
   */
  function register(read: () => AppActivityChat): () => void {
    chats.add(read);
    return () => {
      if (!chats.delete(read)) return;
      const chat = read();
      const previous = lastRead.get(read);
      lastRead.delete(read);
      if (previous && previous.chatSessionId !== chat.chatSessionId) {
        retire(previous);
      }
      retire(chat);
    };
  }

  return { observe, flush, register };
}
