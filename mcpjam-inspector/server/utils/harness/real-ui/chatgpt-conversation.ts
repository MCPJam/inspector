/**
 * A chat as chatgpt.com's own API saves it (`/backend-api/conversation/:id`),
 * read into the turn's prompt, reply and tool calls. The shapes below are the
 * ones a live run with MCPJam's plugins saved:
 *
 *  - an MCP call is an assistant message to `api_tool.call_tool` whose text
 *    is `{"path":"/<plugin name>/<link id>/<tool>","args":{…}}`; its answer
 *    is a `tool` message after it;
 *  - the person's prompt starts with a mention per plugin chosen in the
 *    composer, as `[$<slug>](app://<app id>)`;
 *  - the reply is the last assistant `text` message, after `thoughts` and a
 *    `reasoning_recap`, and can hold `<badge>` markup around a short status;
 *  - each node names its `parent`, and `current_node` is the leaf of the
 *    branch the chat shows: a regenerated reply leaves the old one on a side
 *    branch.
 *
 * A chat continued across turns holds every earlier turn's messages. The
 * turn's own are the ones after its prompt, the last one the person sees.
 */
import { isMcpjamName } from "./mcpjam-connector.js";
import type { ConversationToolCall } from "./page-module.js";
import { list, record, text } from "./vendor-json.js";

type Message = Record<string, unknown>;

const PLUGIN_CALL = "api_tool.call_tool";
const MENTION = /^\[\$[^\]]*\]\(app:\/\/[^)]*\)\s*/;
const BADGE = /<badge\b[^>]*>([\s\S]*?)<\/badge>/g;

const roleOf = (message: Message) => text(record(message.author).role);
const contentOf = (message: Message) => record(message.content);

const isMessage = (message: Message) => Object.keys(message).length > 0;

/**
 * The messages of a saved chat's current branch, oldest first: from
 * `current_node` up its parents. A chat saved without them is read in
 * time order.
 */
export function chatgptMessages(saved: Record<string, unknown>): Message[] {
  const mapping = record(saved.mapping);
  const leaf = text(saved.current_node);
  if (leaf && leaf in mapping) {
    const branch: Message[] = [];
    const seen = new Set<string>();
    for (let id: string | undefined = leaf; id && !seen.has(id) && id in mapping; id = text(record(mapping[id]).parent)) {
      seen.add(id);
      const message = record(record(mapping[id]).message);
      if (isMessage(message)) branch.unshift(message);
    }
    return branch;
  }
  return Object.values(mapping)
    .map((node) => record(record(node).message))
    .filter(isMessage)
    .sort((a, b) => Number(a.create_time ?? 0) - Number(b.create_time ?? 0));
}

const partsText = (message: Message) =>
  list(contentOf(message).parts)
    .filter((part): part is string => typeof part === "string")
    .join("\n")
    .trim();

/** The prompt as the person typed it, without the plugin mentions ahead of it. */
export function withoutMentions(prompt: string): string {
  let rest = prompt.trimStart();
  for (let match = MENTION.exec(rest); match; match = MENTION.exec(rest)) rest = rest.slice(match[0].length);
  return rest.trim();
}

/** The call a plugin call message names: its tool, and whether the plugin is MCPJam's. */
function pluginCall(message: Message): Pick<ConversationToolCall, "toolName" | "clientTool"> | undefined {
  const body = text(contentOf(message).text);
  if (!body) return undefined;
  let path: string | undefined;
  try {
    path = text(record(JSON.parse(body)).path);
  } catch {
    // Not the JSON ChatGPT saves for a plugin call: named by its recipient below.
    return undefined;
  }
  const segments = (path ?? "").split("/").filter(Boolean);
  const [plugin, toolName] = [segments[0], segments[segments.length - 1]];
  if (!plugin || !toolName || segments.length < 2) return undefined;
  return isMcpjamName(plugin) ? { toolName } : { toolName, clientTool: true };
}

/** Each tool the assistant called, in order. Another plugin's or ChatGPT's own is a client tool. */
export function chatgptToolCalls(messages: readonly Message[]): ConversationToolCall[] {
  return messages
    .filter((message) => roleOf(message) === "assistant" && text(message.recipient) && message.recipient !== "all")
    .map((message) => {
      const recipient = String(message.recipient);
      const named =
        (recipient === PLUGIN_CALL ? pluginCall(message) : undefined) ??
        { toolName: recipient.split(".").pop() || recipient, clientTool: true as const };
      return {
        ...named,
        ...(typeof message.create_time === "number" ? { at: new Date(message.create_time * 1000).toISOString() } : {}),
      };
    });
}

/**
 * A prompt the person sees. ChatGPT files the account's custom instructions
 * as a hidden user message ahead of the first one.
 */
const isPrompt = (message: Message) =>
  roleOf(message) === "user" &&
  contentOf(message).content_type === "text" &&
  record(message.metadata).is_visually_hidden_from_conversation !== true;

/** The chat's first prompt, without its mentions: how a restart finds the chat. */
export function chatgptUserPrompt(messages: readonly Message[]): string | undefined {
  const human = messages.find(isPrompt);
  return human ? withoutMentions(partsText(human)) : undefined;
}

/** The messages after the chat's last prompt: the latest turn's calls and reply. */
export function chatgptLatestTurn(messages: readonly Message[]): Message[] {
  const last = messages.reduce((at, message, index) => (isPrompt(message) ? index : at), -1);
  return messages.slice(last + 1);
}

/** The last reply the person sees, its badges read as their text. */
export function chatgptReply(messages: readonly Message[]): string {
  const reply = [...messages]
    .reverse()
    .find(
      (message) =>
        roleOf(message) === "assistant" &&
        (!message.recipient || message.recipient === "all") &&
        contentOf(message).content_type === "text",
    );
  return reply ? partsText(reply).replace(BADGE, "$1").trim() : "";
}
