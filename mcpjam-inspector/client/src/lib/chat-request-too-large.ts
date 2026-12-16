import type { UIMessage } from "ai";
import { ERROR_CATALOG } from "@mcpjam/sdk/browser";

export const REQUEST_BODY_TOO_LARGE_CODE = "request_body_too_large";
export const DEFAULT_CHAT_REQUEST_LIMIT_BYTES = 5 * 1024 * 1024;

// Conservative allowance for non-message fields sent alongside `messages[]`
// (system prompt, model config, tool metadata). When the prior history alone
// reaches `limitBytes - REQUEST_ENVELOPE_RESERVE_BYTES`, trimming only the
// latest prompt won't get the next POST under the cap.
const REQUEST_ENVELOPE_RESERVE_BYTES = 64 * 1024;

const LEGACY_BODY_LIMIT_PATTERN =
  /^(?:chat )?request body exceeds \d+(?:\.\d+)?\s*(?:b|bytes|kb|kib|mb|mib)\s+limit$/i;

export function isRequestBodyTooLargeCode(
  code: string | null | undefined,
): boolean {
  return code === REQUEST_BODY_TOO_LARGE_CODE;
}

export function isRequestBodyTooLargeMessage(
  message: string | null | undefined,
): boolean {
  if (!message) return false;
  return LEGACY_BODY_LIMIT_PATTERN.test(message.trim());
}

export function isRequestBodyTooLargeError(
  error:
    | { code?: string | null; message?: string | null; statusCode?: number }
    | null
    | undefined,
): boolean {
  if (!error) return false;
  return (
    isRequestBodyTooLargeCode(error.code) ||
    isRequestBodyTooLargeMessage(error.message)
  );
}

export function extractLimitBytesFromDetails(
  details: string | undefined,
): number {
  if (!details) return DEFAULT_CHAT_REQUEST_LIMIT_BYTES;
  try {
    const parsed = JSON.parse(details) as { limitBytes?: unknown };
    if (
      typeof parsed?.limitBytes === "number" &&
      Number.isFinite(parsed.limitBytes) &&
      parsed.limitBytes > 0
    ) {
      return parsed.limitBytes;
    }
    return DEFAULT_CHAT_REQUEST_LIMIT_BYTES;
  } catch {
    return DEFAULT_CHAT_REQUEST_LIMIT_BYTES;
  }
}

function isToolPart(part: UIMessage["parts"][number]): boolean {
  return part.type === "dynamic-tool" || part.type.startsWith("tool-");
}

function lastUserTurnIndex(messages: UIMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return i;
  }
  return -1;
}

function toolsRanAfter(messages: UIMessage[], userIndex: number): boolean {
  for (let i = userIndex + 1; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "assistant" && message.parts.some(isToolPart)) {
      return true;
    }
  }
  return false;
}

function extractUserText(message: UIMessage): string {
  return message.parts
    .filter(
      (part): part is Extract<UIMessage["parts"][number], { type: "text" }> =>
        part.type === "text",
    )
    .map((part) => part.text)
    .join("\n");
}

function serializedMessagesBytes(messages: UIMessage[]): number {
  if (messages.length === 0) return 0;
  try {
    return new TextEncoder().encode(JSON.stringify({ messages })).length;
  } catch {
    return 0;
  }
}

export interface RejectedChatTurn {
  canEditLastMessage: boolean;
  historyExceedsLimit: boolean;
  priorMessages: UIMessage[];
  draftText: string;
}

/**
 * Inspect the failed turn to decide whether shortening/editing the latest
 * message can recover, or whether earlier conversation/tool history already
 * fills the request body limit.
 */
export function extractRejectedChatTurn(
  messages: UIMessage[],
  limitBytes: number = DEFAULT_CHAT_REQUEST_LIMIT_BYTES,
): RejectedChatTurn | null {
  const index = lastUserTurnIndex(messages);
  if (index < 0) return null;

  // A single send with attached MCP prompts or skills prepends extra user
  // messages immediately before the prompt turn; drop the whole contiguous
  // trailing user-turn group so none of it lingers in history on edit.
  let turnStart = index;
  while (turnStart > 0 && messages[turnStart - 1].role === "user") {
    turnStart--;
  }

  const priorMessages = messages.slice(0, turnStart);
  const draftText = extractUserText(messages[index]);

  if (toolsRanAfter(messages, index)) {
    return {
      canEditLastMessage: false,
      historyExceedsLimit: true,
      priorMessages,
      draftText,
    };
  }

  const effectiveCeiling = Math.max(0, limitBytes - REQUEST_ENVELOPE_RESERVE_BYTES);
  const historyExceedsLimit =
    priorMessages.length > 0 &&
    serializedMessagesBytes(priorMessages) >= effectiveCeiling;

  return {
    canEditLastMessage: !historyExceedsLimit,
    historyExceedsLimit,
    priorMessages,
    draftText,
  };
}

export function describeRequestBodyTooLarge(options?: {
  historyExceedsLimit?: boolean;
}): {
  title: string;
  oneLine: string;
  nextSteps: readonly string[];
} {
  const catalogEntry = ERROR_CATALOG["chat/request_too_large"];
  if (options?.historyExceedsLimit === true) {
    return {
      title: catalogEntry.title,
      oneLine:
        "This conversation and its tool results exceed the chat size limit. Edit an earlier message or start a new chat to continue.",
      nextSteps: [],
    };
  }
  if (options?.historyExceedsLimit === false) {
    return {
      title: catalogEntry.title,
      oneLine:
        "This message exceeds the chat size limit. Shorten it or remove large attachments, then send again.",
      nextSteps: [],
    };
  }
  return {
    title: catalogEntry.title,
    oneLine: catalogEntry.oneLine,
    nextSteps: catalogEntry.nextSteps,
  };
}
