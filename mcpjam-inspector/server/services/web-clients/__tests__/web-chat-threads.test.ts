/**
 * Which vendor chat a conversation's next turn goes on in.
 *
 * Evidence: unit.
 */
import { describe, expect, it } from "vitest";
import { createWebChatThreads } from "../web-chat-threads";

const CHAT = "https://claude.ai/chat/1";
const thread = (promptIndex: number, key = "claude-web:p:chat:a") => ({ key, promptIndex });

describe("web chat threads", () => {
  it("starts a conversation's first message in a new chat, and its next in the same one", () => {
    const threads = createWebChatThreads();
    expect(threads.recall(thread(0), "acct")).toEqual({ start: "new" });
    threads.remember(thread(0), { webAccountId: "acct", conversationUrl: CHAT });
    expect(threads.recall(thread(1), "acct")).toEqual({ conversationUrl: CHAT });
    threads.remember(thread(1), { webAccountId: "acct", conversationUrl: CHAT });
    expect(threads.recall(thread(2), "acct")).toEqual({ conversationUrl: CHAT });
  });

  it("never continues another conversation's chat, another account's, or one out of step", () => {
    const threads = createWebChatThreads();
    threads.remember(thread(0), { webAccountId: "acct", conversationUrl: CHAT });
    expect(threads.recall(thread(1, "claude-web:p:chat:b"), "acct")).toEqual({ start: "not_continued" });
    expect(threads.recall(thread(1), "other")).toEqual({ start: "not_continued" });
    // An edited or retried message: the chat holds a different number of turns.
    expect(threads.recall(thread(2), "acct")).toEqual({ start: "not_continued" });
    // A reset or new chat begins at 0, which always starts anew.
    expect(threads.recall(thread(0), "acct")).toEqual({ start: "new" });
  });

  it("starts anew once a turn's chat no longer matches, and keeps only the newest threads", () => {
    const threads = createWebChatThreads(2);
    threads.remember(thread(0), { webAccountId: "acct", conversationUrl: CHAT });
    threads.forget(thread(1));
    expect(threads.recall(thread(1), "acct")).toEqual({ start: "not_continued" });
    threads.remember(thread(0, "a"), { webAccountId: "acct", conversationUrl: CHAT });
    threads.remember(thread(0, "b"), { webAccountId: "acct", conversationUrl: CHAT });
    threads.remember(thread(0, "c"), { webAccountId: "acct", conversationUrl: CHAT });
    expect(threads.recall(thread(1, "a"), "acct")).toEqual({ start: "not_continued" });
    expect(threads.recall(thread(1, "c"), "acct")).toEqual({ conversationUrl: CHAT });
  });
});
