/**
 * claude.ai's saved chat, read for one turn, and the counts that keep a
 * continued chat's earlier turns out of this one's.
 *
 * A continued chat holds every earlier turn's messages, calls and Apps. The
 * turn's own are the ones after its message: the last user message on the
 * chat's current branch.
 */
import type { PageDriver } from "./page-driver.js";
import type { ConversationToolCall, SavedConversation } from "./page-module.js";
import { list, record, text } from "./vendor-json.js";

/**
 * claude.ai saves a connector's tool use as `mcp__<connector name, spaces as
 * underscores>__<tool>`, and its own tools (`ToolSearch`) by their bare name.
 */
const MCPJAM_TOOL_USE = /^mcp__MCPJam_(?:.+?_)?[0-9a-f]{8}__(.+)$/;

/** The server's own tool name for one of MCPJam's connectors; any other is the client's. */
function toolOfUse(name: string): Pick<ConversationToolCall, "toolName" | "clientTool"> {
  const own = MCPJAM_TOOL_USE.exec(name)?.[1];
  return own ? { toolName: own } : { toolName: name, clientTool: true };
}

type Message = Record<string, unknown>;

const parts = (message: Message) => list(message.content).map(record);

function textOf(message: Message): string {
  return (
    parts(message)
      .filter((part) => part.type === "text")
      .map((part) => text(part.text) ?? "")
      .join("\n")
      .trim() || (text(message.text) ?? "")
  );
}

/** A person's message, never a tool's result the site may file under them. */
const isPrompt = (message: Message) => message.sender === "human" && textOf(message) !== "";

/**
 * The chat's current branch, oldest first: from the site's current leaf up
 * its parents. A chat saved without them is read in the order given.
 */
function currentBranch(saved: Record<string, unknown>, messages: Message[]): Message[] {
  const leaf = text(saved.current_leaf_message_uuid);
  const byId = new Map<string, Message>();
  for (const message of messages) {
    const id = text(message.uuid);
    if (id) byId.set(id, message);
  }
  if (!leaf || !byId.has(leaf)) return messages;
  const branch: Message[] = [];
  for (let at = byId.get(leaf); at && branch.length <= messages.length; at = byId.get(text(at.parent_message_uuid) ?? "")) {
    branch.unshift(at);
  }
  return branch;
}

/**
 * The saved chat as one turn reads it: its first prompt (how a restart finds
 * the chat), and the reply and calls after its last prompt, the turn's own.
 */
export function claudeTurnOfConversation(
  saved: Record<string, unknown>,
  conversation: { id: string; url: string },
): SavedConversation {
  const messages = currentBranch(saved, list(saved.chat_messages).map(record));
  const first = messages.find(isPrompt);
  const lastPrompt = messages.reduce((last, message, index) => (isPrompt(message) ? index : last), -1);
  const turn = messages.slice(lastPrompt + 1);
  const toolCalls: ConversationToolCall[] = turn.flatMap((message) =>
    parts(message)
      .filter((part) => part.type === "tool_use")
      .map((part) => {
        const at = text(part.start_timestamp) ?? text(message.created_at);
        return {
          ...toolOfUse(text(part.name) ?? "unknown"),
          ...(text(part.id) ? { toolUseId: text(part.id) } : {}),
          ...(at ? { at } : {}),
        };
      }),
  );
  const assistant = turn.filter((message) => message.sender === "assistant").pop();
  return {
    conversationId: conversation.id,
    url: conversation.url,
    ...(first ? { userPrompt: textOf(first) } : {}),
    replyText: assistant ? textOf(assistant) : "",
    toolCalls,
  };
}

/** Past any chat a turn would continue; a count stops here rather than read on. */
const MAX_COUNTED = 1_000;

/** How many elements `selector` finds on the page now. */
export async function shownCount(driver: PageDriver, selector: string): Promise<number> {
  let count = 0;
  while (count < MAX_COUNTED && (await driver.readText(`${selector} >> nth=${count}`)) !== undefined) {
    count += 1;
  }
  return count;
}
