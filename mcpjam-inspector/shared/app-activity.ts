/**
 * What a Playground saves about each MCP App after it opens, as the backend's
 * `chatSessionAppActivity:record` takes it. The backend clips every text to
 * its own limits and counts every cap; the browser clips only to keep each
 * write small.
 */
import { clipAtCodePoint } from "./event-at-turn";

/** Events per `record` call; the backend refuses more. */
export const MAX_APP_ACTIVITY_EVENTS_PER_WRITE = 50;

/** Longest text the browser sends, in UTF-16 units. */
export const MAX_APP_ACTIVITY_TEXT = 4_095;

interface SentEvent {
  /** Minted in the browser, unique within its App. */
  eventId: string;
  /** Epoch ms on the browser's clock; the backend moves it onto its own. */
  ts: number;
}

/** The App's `ui://` read and start-up. */
export interface AppLoadEvent extends SentEvent {
  kind: "render";
  toolName: string;
  status: "rendered" | "resource_read_failed" | "mount_failed";
  resourceUri?: string;
  resourceReadMs?: number;
  elapsedMs: number;
  bridgeInitialized?: boolean;
}

/** A `tools/call` the App sent through the host. */
export interface AppToolCallEvent extends SentEvent {
  kind: "tool_call";
  toolName: string;
  ok: boolean;
  elapsedMs: number;
  /** The result had `isError: true`. */
  toolError?: boolean;
  argumentsJson?: string;
  resultJson?: string;
  errorText?: string;
  truncated?: boolean;
}

/** A `ui/message` the App sent, which starts a turn. */
export interface AppMessageEvent extends SentEvent {
  kind: "message";
  text?: string;
  truncated?: boolean;
}

export type AppActivityEvent =
  AppLoadEvent | AppToolCallEvent | AppMessageEvent;

export interface AppActivityApp {
  /** The tool call that opened the App. */
  toolCallId: string;
  /** The project server's Convex id, when the App's server resolves to one. */
  serverId?: string;
  events: AppActivityEvent[];
}

/** A type, not an interface: Convex function arguments need an index signature. */
export type RecordAppActivityArgs = {
  chatSessionId: string;
  /** First write of a page: the browser's clock now. */
  sentAt?: number;
  /** Later writes: `serverNow` minus the browser's clock when it arrived. */
  clockOffsetMs?: number;
  apps: AppActivityApp[];
};

export interface RecordAppActivityResult {
  serverNow: number;
  stored: number;
  duplicates: number;
  dropped: number;
  /** Apps whose limit is full: send nothing more for them. */
  capped: string[];
  /** Capture is off, or the session is full: send nothing more for it. */
  stopSession: boolean;
}

/** `value` cut to `MAX_APP_ACTIVITY_TEXT`, and whether anything was cut. */
export function clipAppActivityText(value: string): {
  text: string;
  cut: boolean;
} {
  const text = clipAtCodePoint(value, MAX_APP_ACTIVITY_TEXT);
  return { text, cut: text.length < value.length };
}
