/**
 * Which vendor chat each MCPJam conversation is in, so a follow-up turn goes
 * on in the same claude.ai or chatgpt.com chat the way a model client keeps
 * its thread.
 *
 * A thread is a Playground chat (its `chatSessionId`) or an eval iteration:
 * a new Playground chat, a reset, or the next iteration has a new key, so
 * it starts a new vendor chat. Only a chat one of this Inspector's own turns
 * sent to is ever remembered, so a turn never opens one of the account's
 * other chats.
 *
 * Kept in this process: after a restart, or on another replica, the chat is
 * unknown and the turn starts a new one, which it says.
 */
export type WebChatThread = {
  /** Stable for the MCPJam conversation: runtime, project and chat or iteration. */
  key: string;
  /** This turn's user message, counted from 0, in the MCPJam conversation. */
  promptIndex: number;
};

/**
 * How a turn's vendor chat began. `reopen_failed`: the remembered chat was
 * gone (deleted, or the site couldn't find it). `not_continued`: no chat
 * was remembered for this point of the conversation (a restart, an edited or
 * retried message, or a turn that stopped after it sent).
 */
export type WebChatStart = "new" | "continued" | "reopen_failed" | "not_continued";

type RememberedChat = {
  webAccountId: string;
  conversationUrl: string;
  /** User messages the vendor chat holds: the next turn's `promptIndex`. */
  turns: number;
};

/** Plenty for one Inspector's open chats; the oldest is dropped past it. */
const MAX_THREADS = 500;

export type WebChatThreads = ReturnType<typeof createWebChatThreads>;

export function createWebChatThreads(max = MAX_THREADS) {
  const chats = new Map<string, RememberedChat>();
  return {
    /**
     * The chat this turn goes on in, or why it starts a new one. A first
     * message always starts one; a later one goes on only in the chat the
     * account's last turn here sent to, when that chat holds exactly the
     * conversation's earlier messages.
     */
    recall(
      thread: WebChatThread,
      webAccountId: string,
    ): { conversationUrl: string } | { start: "new" | "not_continued" } {
      if (thread.promptIndex === 0) return { start: "new" };
      const kept = chats.get(thread.key);
      if (!kept || kept.webAccountId !== webAccountId || kept.turns !== thread.promptIndex) {
        return { start: "not_continued" };
      }
      return { conversationUrl: kept.conversationUrl };
    },
    remember(thread: WebChatThread, chat: { webAccountId: string; conversationUrl: string }) {
      chats.delete(thread.key);
      chats.set(thread.key, { ...chat, turns: thread.promptIndex + 1 });
      while (chats.size > max) {
        const oldest = chats.keys().next().value;
        if (oldest === undefined) break;
        chats.delete(oldest);
      }
    },
    /** The vendor chat no longer matches the conversation; the next turn starts anew. */
    forget(thread: WebChatThread) {
      chats.delete(thread.key);
    },
  };
}

/** This process's threads. */
export const webChatThreads = createWebChatThreads();
