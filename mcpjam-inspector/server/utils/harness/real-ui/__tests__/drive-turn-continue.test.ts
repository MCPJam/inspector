/**
 * A turn told to go on in its conversation's chat: it reopens that chat
 * rather than open a new one, opens a new one and says so when the chat is
 * gone, and waits for a reply after the ones the chat already showed.
 *
 * Evidence: fixture. A stub page module that records what the turn asked.
 */
import { describe, expect, it, vi } from "vitest";
import { WEB_CLIENT_SITES } from "@/shared/web-clients";
import { createMemorySendJournal, driveRealUiTurn } from "../drive-turn";
import type { RealUiPageModule } from "../page-module";
import { pollUntil, type PageDriver } from "../page-driver";

const CHAT = "https://claude.ai/chat/11111111-2222-3333-4444-555555555555";

const driver: PageDriver = {
  kind: "playwright",
  canEvaluate: false,
  playwrightSelectors: true,
  navigate: async () => undefined,
  url: async () => CHAT,
  waitFor: pollUntil,
  click: async () => undefined,
  type: async () => undefined,
  press: async () => undefined,
  readText: async () => undefined,
};

function stubModule(reopens: boolean | undefined) {
  const calls: string[] = [];
  const since: Array<{ repliesBefore: number } | undefined> = [];
  const module: RealUiPageModule = {
    id: "stub",
    version: "test",
    sites: WEB_CLIENT_SITES.claude,
    signedIn: async () => ({ email: "runner@example.com" }),
    blocker: async () => undefined,
    ensureConnector: async () => undefined,
    openNewChat: async () => {
      calls.push("openNewChat");
    },
    ...(reopens === undefined
      ? {}
      : {
          openConversation: async (_driver: PageDriver, url: string) => {
            calls.push(`openConversation ${url}`);
            return reopens;
          },
        }),
    enableConnector: async () => {
      calls.push("enableConnector");
    },
    send: async () => {
      calls.push("send");
      return { conversationUrl: CHAT, repliesBefore: 2 };
    },
    findSent: async () => undefined,
    answerApproval: async () => false,
    replySignals: async (_driver, after) => {
      since.push(after);
      return { finished: true, signals: ["done"] };
    },
    readConversation: async (_driver, url) => ({ conversationId: "1", url, replyText: "done", toolCalls: [] }),
  };
  return { module, calls, since };
}

function turn(module: RealUiPageModule, overrides: Partial<Parameters<typeof driveRealUiTurn>[0]> = {}) {
  return driveRealUiTurn({
    module,
    driver,
    connectors: [{ name: "MCPJam echo 1a2b3c4d", url: "https://inspector.example/mcp/c" }],
    prompt: "what did echo say?",
    journal: createMemorySendJournal(),
    turnKey: "turn-2",
    stepTimeoutMs: 500,
    replyTimeoutMs: 500,
    ...overrides,
  });
}

describe("driveRealUiTurn in a continued chat", () => {
  it("reopens the conversation's chat, sends there, and waits past its earlier replies", async () => {
    const { module, calls, since } = stubModule(true);
    const result = await turn(module, { continueConversationUrl: CHAT });
    expect(result.chatStart).toBe("continued");
    expect(calls).toEqual([`openConversation ${CHAT}`, "enableConnector", "send"]);
    expect(since).toEqual([{ repliesBefore: 2 }]);
  });

  it("opens a new chat and says so when the conversation's chat is gone", async () => {
    const { module, calls } = stubModule(false);
    const result = await turn(module, { continueConversationUrl: CHAT });
    expect(result.chatStart).toBe("reopen_failed");
    expect(calls.slice(0, 2)).toEqual([`openConversation ${CHAT}`, "openNewChat"]);
  });

  it("opens a new chat on a site whose chats can't be continued, without calling the earlier one gone", async () => {
    const { module, calls } = stubModule(undefined);
    const result = await turn(module, { continueConversationUrl: CHAT });
    expect(result.chatStart).toBe("new");
    expect(calls[0]).toBe("openNewChat");
  });

  it("resumes a retried turn in its chat, past the replies shown before its send, and says how that chat began", async () => {
    const journal = createMemorySendJournal();
    const first = stubModule(true);
    // The first attempt's reply never finishes.
    const failed = await turn(
      { ...first.module, replySignals: async () => ({ finished: false, signals: [] }) },
      { continueConversationUrl: CHAT, journal },
    ).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    const retry = stubModule(true);
    const result = await turn(retry.module, { journal });
    expect(result).toMatchObject({ resumed: true, chatStart: "continued" });
    expect(retry.calls).not.toContain("send");
    expect(retry.since).toEqual([{ repliesBefore: 2 }]);
  });

  it("opens a new chat when the turn names none to go on in", async () => {
    const { module, calls } = stubModule(true);
    const result = await turn(module);
    expect(result.chatStart).toBe("new");
    expect(calls[0]).toBe("openNewChat");
  });

  it("awaits its before-send step before the click", async () => {
    const { module, calls } = stubModule(true);
    const beforeSend = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      calls.push("beforeSend done");
    });
    await turn(module, { continueConversationUrl: CHAT, beforeSend });
    expect(calls.indexOf("beforeSend done")).toBe(calls.indexOf("send") - 1);
  });
});
