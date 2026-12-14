/**
 * The MCP App whose `ui/message` started a turn: the tool call that opened
 * the App, its tool and its server. Saved with the turn's trace, so every
 * exported span of that turn names the App. Identity only: the message is the
 * turn's own user message.
 */

/** The backend's limit on each value, in UTF-16 code units. */
export const APP_MESSAGE_AT_TURN_MAX_CHARS = 256;

export interface AppMessageAtTurn {
  toolCallId: string;
  toolName?: string;
  serverId?: string;
}

const KEYS = ["toolCallId", "toolName", "serverId"] as const;

function validText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= APP_MESSAGE_AT_TURN_MAX_CHARS &&
    !/\p{Cs}/u.test(value)
  );
}

/**
 * The record as the backend's ingest takes it, or `undefined`: a tool call id,
 * and a tool and server when given, each 1 to 256 units of well-formed text.
 * Other keys are left behind.
 */
export function readAppMessageAtTurn(
  value: unknown,
): AppMessageAtTurn | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const record: Partial<AppMessageAtTurn> = {};
  for (const key of KEYS) {
    const text = raw[key];
    if (text === undefined && key !== "toolCallId") continue;
    if (!validText(text)) return undefined;
    record[key] = text;
  }
  return record.toolCallId === undefined
    ? undefined
    : { ...record, toolCallId: record.toolCallId };
}
