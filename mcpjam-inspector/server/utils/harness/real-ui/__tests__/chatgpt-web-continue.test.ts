/**
 * A chatgpt.com chat continued across turns: reopening the conversation's
 * own chat (and only it), reading only the latest turn's reply and calls, and
 * waiting for this turn's reply rather than an earlier one's.
 *
 * Evidence: fixture. Canned pages and JSON in chatgpt.com's shapes, the
 * saved chat's from the live run in chatgpt-conversation.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatgptWebPageModule } from "../chatgpt-web";
import { pollUntil, type PageDriver } from "../page-driver";

const ID = "11111111-2222-3333-4444-555555555555";
const CHAT = `https://chatgpt.com/c/${ID}`;
const USER = '[data-message-author-role="user"]';
const BUBBLE = '[data-user-message-bubble="true"]';
const REPLY = '[data-message-author-role="assistant"]';
const COMPOSER = '[contenteditable="true"][aria-label="Ask ChatGPT"]';
const SESSION = { accessToken: "token-1", user: { email: "qa@example.com" } };
const PLUGIN = "MCPJam wd7ctcaj6w8gzv8 68243d90";

/**
 * A page whose reads come from `texts()` at the moment of the read, and whose
 * `fetch` answers canned JSON by path prefix (404 for any other path, or
 * `status` for the chat itself). `fetched` records every path asked for.
 */
function page(options: {
  url: string;
  texts: (url: string) => Record<string, string>;
  json?: Record<string, unknown>;
  status?: number;
  onClick?: (selector: string) => void;
  onNavigate?: (url: string) => string;
}) {
  let url = options.url;
  const fetched: string[] = [];
  vi.stubGlobal("fetch", async (target: string) => {
    const parsed = new URL(target);
    const path = parsed.pathname + parsed.search;
    fetched.push(path);
    const body = Object.entries(options.json ?? {}).find(([start]) => path.startsWith(start))?.[1];
    const status =
      body === undefined ? 404 : path.startsWith("/backend-api/conversation/") ? (options.status ?? 200) : 200;
    return new Response(JSON.stringify(body ?? {}), { status });
  });
  const driver: PageDriver = {
    kind: "playwright",
    canEvaluate: true,
    playwrightSelectors: true,
    async navigate(next) {
      url = options.onNavigate?.(next) ?? next;
    },
    async url() {
      return url;
    },
    async evaluate(fn, arg) {
      return fn(arg);
    },
    waitFor: pollUntil,
    click: vi.fn(async (selector: string) => options.onClick?.(selector)),
    type: vi.fn(async () => undefined),
    typeAtEnd: vi.fn(async () => undefined),
    press: vi.fn(async () => undefined),
    async readText(selector) {
      // A selector list matches when any of its selectors does, as in a browser.
      const texts = options.texts(url);
      if (selector in texts || selector.includes(">>")) return texts[selector];
      return selector.split(", ").map((one) => texts[one]).find((text) => text !== undefined);
    },
  };
  return { driver, fetched };
}

type Node = { message: Record<string, unknown> | null; parent?: string };

const prompt = (text: string, at: number) => ({
  author: { role: "user" },
  recipient: "all",
  content: { content_type: "text", parts: [`[$mcpjam-wd7ctcaj6w8gzv8-68243d90](app://asdk_app_2) ${text}`] },
  create_time: at,
});
const call = (tool: string, at: number) => ({
  author: { role: "assistant" },
  recipient: "api_tool.call_tool",
  content: { content_type: "code", text: JSON.stringify({ path: `/${PLUGIN}/link_1/${tool}`, args: {} }) },
  create_time: at,
});
const reply = (text: string, at: number) => ({
  author: { role: "assistant" },
  recipient: "all",
  content: { content_type: "text", parts: [text] },
  create_time: at,
});

/** A saved chat whose nodes run in the order given, each the next one's parent. */
function saved(messages: Record<string, Record<string, unknown>>, leaf?: string) {
  const mapping: Record<string, Node> = { root: { message: null } };
  let parent = "root";
  for (const [id, message] of Object.entries(messages)) {
    mapping[id] = { message, parent };
    parent = id;
  }
  return { mapping, current_node: leaf ?? parent };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a continued chatgpt.com chat", () => {
  const ctx = { timeoutMs: 500 };
  const reopen = (driver: PageDriver, url: string) => chatgptWebPageModule.openConversation?.(driver, url, ctx);

  it("reads only the latest turn's reply and calls, and the chat's first prompt", async () => {
    const { driver } = page({
      url: CHAT,
      texts: () => ({}),
      json: {
        "/api/auth/session": SESSION,
        "/backend-api/conversation/": saved({
          p1: prompt("echo hi", 1),
          c1: call("echo", 2),
          r1: reply("It said hi.", 3),
          p2: prompt("what did echo say?", 4),
          r2: reply("Echo said hi.", 5),
        }),
      },
    });
    const turn = await chatgptWebPageModule.readConversation(driver, CHAT, ctx);
    expect(turn).toMatchObject({ userPrompt: "echo hi", replyText: "Echo said hi.", toolCalls: [] });

    const { driver: first } = page({
      url: CHAT,
      texts: () => ({}),
      json: {
        "/api/auth/session": SESSION,
        "/backend-api/conversation/": saved({ p1: prompt("echo hi", 1), c1: call("echo", 2), r1: reply("It said hi.", 3) }),
      },
    });
    const one = await chatgptWebPageModule.readConversation(first, CHAT, ctx);
    expect(one.replyText).toBe("It said hi.");
    expect(one.toolCalls).toEqual([expect.objectContaining({ toolName: "echo" })]);
  });

  it("reads the chat's current branch, not a reply it regenerated", async () => {
    const chat = saved({ p1: prompt("echo hi", 1), old: call("echo", 2), stale: reply("Old reply.", 3) });
    chat.mapping.fresh = { message: reply("New reply.", 4), parent: "p1" };
    chat.current_node = "fresh";
    const { driver } = page({
      url: CHAT,
      texts: () => ({}),
      json: { "/api/auth/session": SESSION, "/backend-api/conversation/": chat },
    });
    const turn = await chatgptWebPageModule.readConversation(driver, CHAT, ctx);
    expect(turn).toMatchObject({ replyText: "New reply.", toolCalls: [] });
  });

  it("reopens the conversation's own chat by asking for it alone, never the chat list", async () => {
    const { driver, fetched } = page({
      url: "https://chatgpt.com/",
      texts: (url) => (url === CHAT ? { [COMPOSER]: "", [`${USER} >> nth=0`]: "echo hi" } : {}),
      json: { "/api/auth/session": SESSION, "/backend-api/conversation/": { conversation_id: ID } },
    });
    expect(await reopen(driver, CHAT)).toBe(true);
    expect(await driver.url()).toBe(CHAT);
    expect(fetched.filter((path) => path.startsWith("/backend-api/"))).toEqual([`/backend-api/conversation/${ID}`]);
  });

  it("says a chat chatgpt.com no longer has is gone, without opening it", async () => {
    const { driver } = page({
      url: "https://chatgpt.com/",
      texts: () => ({ [COMPOSER]: "" }),
      json: { "/api/auth/session": SESSION, "/backend-api/conversation/": {} },
      status: 404,
    });
    expect(await reopen(driver, CHAT)).toBe(false);
    expect(await driver.url()).toBe("https://chatgpt.com/");
  });

  it("says a chat the site sends elsewhere is gone, and never opens another site's address", async () => {
    const { driver } = page({
      url: "https://chatgpt.com/",
      texts: () => ({ [COMPOSER]: "" }),
      json: { "/api/auth/session": SESSION, "/backend-api/conversation/": { conversation_id: ID } },
      onNavigate: () => "https://chatgpt.com/",
    });
    expect(await reopen(driver, CHAT)).toBe(false);
    expect(await reopen(driver, `https://example.com/c/${ID}`)).toBe(false);
  });

  it("stops rather than start a new chat when one the site has is slow to show", async () => {
    const { driver } = page({
      url: "https://chatgpt.com/",
      texts: () => ({ [COMPOSER]: "" }),
      json: { "/api/auth/session": SESSION, "/backend-api/conversation/": { conversation_id: ID } },
    });
    await expect(reopen(driver, CHAT)).rejects.toMatchObject({ code: "timeout" });
  });

  it("sends as the chat's next message and waits for a reply after the earlier ones", async () => {
    let sent = false;
    const { driver } = page({
      url: CHAT,
      texts: () => ({
        [COMPOSER]: "what did echo say?",
        // Both markups on the same message: still one prompt.
        [`${USER} >> nth=0`]: "echo hi",
        [`${BUBBLE} >> nth=0`]: "echo hi",
        [`${REPLY} >> nth=0`]: "It said hi.",
        ...(sent ? { [`${USER} >> nth=1`]: "what did echo say?" } : {}),
      }),
      onClick: () => {
        sent = true;
      },
    });
    const result = await chatgptWebPageModule.send(driver, "what did echo say?", ctx);
    expect(result).toEqual({ conversationUrl: CHAT, repliesBefore: 1 });
    // The earlier reply is on the page, finished: it is not this turn's.
    const waiting = await chatgptWebPageModule.replySignals(driver, { repliesBefore: 1 });
    expect(waiting.finished).toBe(false);
    expect(waiting.signals).not.toContain("an assistant message");
  });
});

describe("chatgpt.com's reply signals, on the live site's markup", () => {
  const REPLIED = "[data-chatgpt-assistant-response]";
  const signals = (texts: Record<string, string>) =>
    chatgptWebPageModule.replySignals(page({ url: CHAT, texts: () => texts }).driver, { repliesBefore: 0 });

  it("waits while the site shows its Stop button, though a reply has started", async () => {
    const waiting = await signals({ [COMPOSER]: "", [`${REPLIED} >> nth=0`]: "The", 'button[aria-label="Stop"]': "" });
    expect(waiting.finished).toBe(false);
    expect(waiting.signals).not.toContain("no stop button");
  });

  it("waits while the turn is still marked in progress", async () => {
    const waiting = await signals({
      [COMPOSER]: "",
      [`${REPLIED} >> nth=0`]: "The",
      '[data-talvt-turn-state="in_progress"]': "",
    });
    expect(waiting.finished).toBe(false);
    expect(waiting.signals).not.toContain("nothing streaming");
  });

  it("is finished once the reply is there and nothing streams", async () => {
    const done = await signals({ [COMPOSER]: "", [`${REPLIED} >> nth=0`]: "1\n2\n3" });
    expect(done).toEqual({
      finished: true,
      signals: ["no stop button", "nothing streaming", "an assistant message", "the composer is back"],
    });
  });
});
