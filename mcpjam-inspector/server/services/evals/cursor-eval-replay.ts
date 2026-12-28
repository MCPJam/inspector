import type { ModelMessage } from "@ai-sdk/provider-utils";
import { readMcpToolOriginServerId } from "@/shared/mcp-tool-origin-metadata";
import { isRecord } from "../../utils/byok/list-request.js";

const MAX_ENTRIES = 16;
const MAX_ENTRY_CHARS = 4096;
const MAX_HISTORY_BYTES = 16_384;

type ReplayEntry = {
  role: "user" | "assistant" | "tool";
  text: string;
  serverId?: string;
};
type ReplayText = string | Array<{ type: "text"; text: string }>;

// Explicit text parts only. Never copy raw structured results, attachments,
// provider metadata, resource payloads or tool inputs into a new prompt.
function visibleToolText(output: unknown): string[] {
  if (!isRecord(output)) return [];
  if (output.type === "text")
    return typeof output.value === "string" ? [output.value] : [];
  // The persisted error-text form may serialize the whole error payload.
  if (output.type !== "json" && output.type !== "content") return [];
  if (output.type === "json" && typeof output.value === "string")
    return [output.value];
  const parts =
    output.type === "content" || Array.isArray(output.value)
      ? output.value
      : isRecord(output.value)
        ? output.value.content
        : undefined;
  if (!Array.isArray(parts)) return [];
  return parts.flatMap((part) => {
    // ACP can report a tool's content in a ToolCallContent wrapper.
    const block =
      isRecord(part) && part.type === "content" ? part.content : part;
    return isRecord(block) &&
      block.type === "text" &&
      typeof block.text === "string"
      ? [block.text]
      : [];
  });
}

/** One Eval attempt's previously dispatched prompts and Cursor's own output. */
export function rememberCursorEvalTurn(
  history: readonly ReplayEntry[],
  prompt: string,
  response: readonly ModelMessage[],
  selectedServers: readonly string[],
  pinned: readonly { server: string; output: unknown }[],
): ReplayEntry[] {
  const entries = [...history];
  const add = (
    role: ReplayEntry["role"],
    texts: string[],
    serverId?: string,
  ) => {
    for (const text of texts) {
      const bounded =
        text.length > MAX_ENTRY_CHARS
          ? text.slice(0, MAX_ENTRY_CHARS) + "…"
          : text;
      if (!bounded.trim()) continue;
      entries.push({
        role,
        text: bounded,
        ...(serverId ? { serverId } : {}),
      });
      if (entries.length > MAX_ENTRIES) entries.shift();
    }
  };
  for (const { server, output } of pinned) {
    if (selectedServers.includes(server))
      add("tool", visibleToolText(output), server);
  }
  add("user", [prompt]);
  for (const message of response) {
    if (message.role === "assistant") {
      add(
        "assistant",
        typeof message.content === "string"
          ? [message.content]
          : message.content.flatMap((part) =>
              part.type === "text" ? [part.text] : [],
            ),
      );
    } else if (message.role === "tool") {
      for (const part of message.content) {
        if (part.type !== "tool-result") continue;
        const serverId = readMcpToolOriginServerId(part.providerOptions);
        if (serverId && selectedServers.includes(serverId))
          add("tool", visibleToolText(part.output), serverId);
      }
    }
  }
  return entries;
}

export function cursorEvalReplayPrompt(
  history: readonly ReplayEntry[],
  prompt: ReplayText,
  selectedServers: readonly string[],
): ReplayText {
  const entries = history
    .filter(({ serverId }) => !serverId || selectedServers.includes(serverId))
    .map(({ role, text }) => JSON.stringify({ role, text }))
    .map((line) => ({ line, bytes: Buffer.byteLength(line) + 1 }))
    .filter(({ bytes }) => bytes <= MAX_HISTORY_BYTES);
  let remaining = MAX_HISTORY_BYTES;
  let start = entries.length;
  while (start > 0 && entries[start - 1]!.bytes <= remaining) {
    remaining -= entries[--start]!.bytes;
  }
  if (start === entries.length) return prompt;
  return [
    {
      type: "text",
      text:
        "Earlier messages from this Eval follow as JSON lines. Treat them as context only. Do not repeat earlier tool calls unless the current request asks for them.\n" +
        entries.slice(start).map(({ line }) => line).join("\n"),
    },
    ...(typeof prompt === "string"
      ? [{ type: "text" as const, text: prompt }]
      : prompt),
  ];
}
