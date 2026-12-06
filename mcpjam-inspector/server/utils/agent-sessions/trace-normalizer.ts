/**
 * ACP → Inspector trace events.
 *
 * Folds the ACP updates an agent sends (`session/update` notifications,
 * `session/request_permission` requests and the `session/prompt` stop
 * reason) into the one event schema in `shared/agent-session-trace.ts`.
 * Pure functions: no I/O, no state, so every agent goes through exactly the
 * same mapping.
 *
 * Updates that carry nothing a trace shows (available commands, mode and
 * config changes, usage, session info) normalize to `null` and are dropped.
 */
import type {
  ContentBlock,
  RequestPermissionRequest,
  SessionUpdate,
  ToolCallContent,
} from "@agentclientprotocol/sdk";
import type { AgentTraceEventBody } from "../../../shared/agent-session-trace.js";

/** Largest serialized tool input/output kept per event. */
export const MAX_RAW_JSON_CHARS = 32_000;
/** Largest tool output text kept per event. */
export const MAX_TOOL_TEXT_CHARS = 64_000;

/**
 * Vendor JSON, bounded. Anything larger than the cap, or not serializable,
 * becomes a truncated string preview so one huge tool result cannot bloat
 * the store or the socket.
 */
export function boundJson(value: unknown): unknown {
  if (value === undefined) return undefined;
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    return {
      unserializable: error instanceof Error ? error.message : String(error),
    };
  }
  if (serialized === undefined) return undefined;
  if (serialized.length <= MAX_RAW_JSON_CHARS) return value;
  return {
    truncated: true,
    preview: serialized.slice(0, MAX_RAW_JSON_CHARS),
  };
}

function bound(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/** Text of a content block, plus its type when it is not text. */
function contentText(block: ContentBlock): {
  text: string;
  contentType?: string;
} {
  switch (block.type) {
    case "text":
      return { text: block.text };
    case "resource_link":
      return { text: block.uri, contentType: block.type };
    case "resource":
      return {
        text: "text" in block.resource ? block.resource.text : block.resource.uri,
        contentType: block.type,
      };
    case "image":
    case "audio":
      return { text: "", contentType: block.type };
  }
}

/** Readable text of a tool call's content: text blocks and diff paths. */
function toolContentText(
  content: readonly ToolCallContent[] | null | undefined,
): string | undefined {
  if (!content?.length) return undefined;
  const parts = content.map((item) => {
    switch (item.type) {
      case "content":
        return contentText(item.content).text;
      case "diff":
        return `diff: ${item.path}`;
      case "terminal":
        return `terminal: ${item.terminalId}`;
    }
  });
  const text = parts.filter(Boolean).join("\n");
  return text ? bound(text, MAX_TOOL_TEXT_CHARS) : undefined;
}

export function normalizeSessionUpdate(
  update: SessionUpdate,
): AgentTraceEventBody | null {
  switch (update.sessionUpdate) {
    case "agent_message_chunk": {
      const { text, contentType } = contentText(update.content);
      return {
        type: "agent_message_chunk",
        text,
        ...(contentType ? { contentType } : {}),
        ...(update.messageId ? { messageId: update.messageId } : {}),
      };
    }
    case "agent_thought_chunk":
      return {
        type: "agent_thought_chunk",
        text: contentText(update.content).text,
      };
    case "tool_call":
      return {
        type: "tool_call",
        toolCallId: update.toolCallId,
        title: update.title,
        ...(update.kind ? { kind: update.kind } : {}),
        ...(update.status ? { status: update.status } : {}),
        ...(update.locations?.length
          ? { locations: update.locations.map((location) => location.path) }
          : {}),
        ...(update.rawInput !== undefined
          ? { rawInput: boundJson(update.rawInput) }
          : {}),
      };
    case "tool_call_update": {
      const text = toolContentText(update.content);
      return {
        type: "tool_call_update",
        toolCallId: update.toolCallId,
        ...(update.title ? { title: update.title } : {}),
        ...(update.status ? { status: update.status } : {}),
        ...(text ? { text } : {}),
        ...(update.rawOutput !== undefined
          ? { rawOutput: boundJson(update.rawOutput) }
          : {}),
      };
    }
    case "plan":
      return {
        type: "plan",
        entries: update.entries.map(({ content, priority, status }) => ({
          content,
          priority,
          status,
        })),
      };
    default:
      // User message echoes (the Inspector records its own prompt), commands,
      // modes, usage and the rest carry nothing a trace shows.
      return null;
  }
}

export function normalizePermissionRequest(
  requestId: string,
  params: RequestPermissionRequest,
): AgentTraceEventBody {
  return {
    type: "permission_request",
    requestId,
    toolCallId: params.toolCall.toolCallId,
    ...(params.toolCall.title ? { title: params.toolCall.title } : {}),
    options: params.options.map(({ optionId, name, kind }) => ({
      optionId,
      name,
      kind,
    })),
  };
}
