/**
 * Turns the widget host's traffic log into App activity: the App's load, the
 * tool calls it sends and the `ui/message` requests that start turns. The
 * reader looks at the method first and returns at once for any other frame,
 * and turns arguments and results into clipped text as it reads them, so it
 * never holds a large result.
 */
import {
  clipAppActivityText,
  type AppActivityEvent,
  type AppLoadEvent,
} from "@/shared/app-activity";

/** One logged view ↔ host frame, as the widget host's traffic sink gets it. */
export interface AppTrafficFrame {
  /** The tool call that opened the App. */
  widgetId: string;
  /** The server key the widget host logged: a server name or id. */
  serverId: string;
  direction: "host-to-ui" | "ui-to-host";
  /** OpenAI Apps frames carry no JSON-RPC and are not read. */
  protocol?: string;
  method: string;
  message: unknown;
}

/** A frame read into an event, with the App and server it belongs to. */
export interface ReadAppEvent {
  toolCallId: string;
  serverKey: string;
  /** A load has no tool name in the frame; the recorder fills it in. */
  event: AppActivityEvent | Omit<AppLoadEvent, "toolName">;
}

/** View requests remembered while their answers are pending. */
export const MAX_PENDING_APP_REQUESTS = 256;

const LOAD_STEPS = new Set([
  "debug/widget-content-requested",
  "debug/widget-content-ready",
  "debug/widget-content-error",
  "debug/widget-content-invalid-mimetype",
  "debug/bridge-connect-error",
  "debug/app-initialized",
]);

type Frame = { id?: unknown; method?: unknown; params?: unknown };

function frameOf(message: unknown): Frame {
  return typeof message === "object" && message !== null
    ? (message as Frame)
    : {};
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function jsonText(value: unknown): { text?: string; cut: boolean } {
  if (value === undefined) return { cut: false };
  try {
    return clipAppActivityText(JSON.stringify(value));
  } catch {
    // A value JSON cannot hold (a cycle, a BigInt) is left out, not guessed.
    return { cut: true };
  }
}

interface LoadState {
  requestedAt: number;
  resourceUri?: string;
  readyAt?: number;
  /** A cached load replays saved HTML: not a load of the App. */
  cached: boolean;
  done: boolean;
}

interface PendingCall {
  toolName: string;
  argumentsJson?: string;
  argumentsCut: boolean;
  startedAt: number;
}

export function createAppFrameReader(
  options: {
    now?: () => number;
    newEventId?: () => string;
  } = {},
) {
  const now = options.now ?? Date.now;
  const newEventId = options.newEventId ?? (() => crypto.randomUUID());
  const loads = new Map<string, LoadState>();
  const pending = new Map<string, PendingCall>();

  function load(frame: AppTrafficFrame, at: number): ReadAppEvent | undefined {
    const details = record(frame.message);
    if (frame.method === "debug/widget-content-requested") {
      loads.set(frame.widgetId, {
        requestedAt: at,
        resourceUri:
          typeof details.resourceUri === "string"
            ? details.resourceUri
            : undefined,
        cached: false,
        done: false,
      });
      return undefined;
    }
    const state = loads.get(frame.widgetId);
    if (!state || state.done || state.cached) return undefined;
    let status: AppLoadEvent["status"];
    if (frame.method === "debug/widget-content-ready") {
      if (details.cached === true) state.cached = true;
      else state.readyAt = at;
      return undefined;
    } else if (frame.method === "debug/app-initialized") {
      if (state.readyAt === undefined) return undefined;
      status = "rendered";
    } else if (frame.method === "debug/bridge-connect-error") {
      status = "mount_failed";
    } else {
      status = "resource_read_failed";
    }
    state.done = true;
    return {
      toolCallId: frame.widgetId,
      serverKey: frame.serverId,
      event: {
        kind: "render",
        eventId: newEventId(),
        ts: state.requestedAt,
        status,
        ...(state.resourceUri !== undefined && {
          resourceUri: state.resourceUri,
        }),
        ...(state.readyAt !== undefined && {
          resourceReadMs: state.readyAt - state.requestedAt,
        }),
        elapsedMs: at - state.requestedAt,
        ...(status === "rendered" && { bridgeInitialized: true }),
      },
    };
  }

  function requestKey(frame: AppTrafficFrame, id: unknown) {
    return typeof id === "string" || typeof id === "number"
      ? JSON.stringify([frame.widgetId, typeof id, id])
      : undefined;
  }

  function toolCallRequest(frame: AppTrafficFrame, raw: Frame, at: number) {
    const key = requestKey(frame, raw.id);
    const params = record(raw.params);
    if (!key || typeof params.name !== "string") return;
    const args = jsonText(params.arguments ?? {});
    pending.delete(key);
    pending.set(key, {
      toolName: params.name,
      argumentsJson: args.text,
      argumentsCut: args.cut,
      startedAt: at,
    });
    if (pending.size > MAX_PENDING_APP_REQUESTS) {
      const oldest = pending.keys().next().value;
      if (oldest !== undefined) pending.delete(oldest);
    }
  }

  function toolCallAnswer(
    frame: AppTrafficFrame,
    raw: Frame,
    at: number,
  ): ReadAppEvent | undefined {
    const key = requestKey(frame, raw.id);
    const call = key ? pending.get(key) : undefined;
    if (!key || !call) return undefined;
    pending.delete(key);
    const answer = record(frame.message);
    const result = answer.result;
    const error = record(answer.error);
    const toolError = record(result).isError === true;
    const ok = answer.error === undefined && !toolError;
    const resultText = jsonText(result);
    const errorText =
      typeof error.message === "string"
        ? clipAppActivityText(error.message)
        : undefined;
    return {
      toolCallId: frame.widgetId,
      serverKey: frame.serverId,
      event: {
        kind: "tool_call",
        eventId: newEventId(),
        ts: call.startedAt,
        toolName: call.toolName,
        ok,
        elapsedMs: at - call.startedAt,
        ...(toolError && { toolError: true }),
        ...(call.argumentsJson !== undefined && {
          argumentsJson: call.argumentsJson,
        }),
        ...(resultText.text !== undefined && { resultJson: resultText.text }),
        ...(errorText && { errorText: errorText.text }),
        ...((call.argumentsCut || resultText.cut || errorText?.cut) && {
          truncated: true,
        }),
      },
    };
  }

  function message(frame: AppTrafficFrame, raw: Frame, at: number) {
    const content = record(raw.params).content;
    const blocks = Array.isArray(content) ? content : [content];
    const joined = blocks
      .map((block) => record(block))
      .filter(
        (block) => block.type === "text" && typeof block.text === "string",
      )
      .map((block) => block.text as string)
      .join("\n");
    const text = clipAppActivityText(joined);
    return {
      toolCallId: frame.widgetId,
      serverKey: frame.serverId,
      event: {
        kind: "message" as const,
        eventId: newEventId(),
        ts: at,
        text: text.text,
        ...(text.cut && { truncated: true }),
      },
    };
  }

  /** The event a frame completes, if any. */
  function read(frame: AppTrafficFrame): ReadAppEvent | undefined {
    if (!frame.widgetId || (frame.protocol && frame.protocol !== "mcp-apps")) {
      return undefined;
    }
    const at = now();
    if (LOAD_STEPS.has(frame.method)) return load(frame, at);
    const raw = frameOf(frame.message);
    if (frame.direction === "ui-to-host") {
      // A request from the view carries a method; the view's answer to the
      // host's own `tools/call` (the App's tools) does not, and is ignored.
      if (raw.method === "tools/call") toolCallRequest(frame, raw, at);
      else if (raw.method === "ui/message") return message(frame, raw, at);
      return undefined;
    }
    // The host's answer to a view request: same id, no method.
    if (raw.method === undefined) return toolCallAnswer(frame, raw, at);
    return undefined;
  }

  return { read };
}
