/**
 * A claude.ai chat continued across turns: reopening the conversation's own
 * chat (and only it), reading only the latest turn's reply and calls, and
 * waiting for this turn's reply rather than an earlier one's.
 *
 * Evidence: fixture. Canned pages and JSON in claude.ai's shapes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeWebPageModule } from "../claude-web";
import { pollUntil, type PageDriver } from "../page-driver";

const ID = "11111111-2222-3333-4444-555555555555";
const CHAT = `https://claude.ai/chat/${ID}`;
const ORGS = [{ uuid: "org-1", name: "Team", capabilities: ["chat"] }];
const USER = '[data-testid="user-message"]';
const REPLY = "[data-is-streaming]";
const COMPOSER = '[data-testid="chat-input"]';

/**
 * A page whose reads come from `texts()` at the moment of the read, and whose
 * `fetch` answers canned JSON by path prefix (404 for any other path).
 * `fetched` records every path asked for.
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
    const status = body === undefined ? 404 : path.startsWith("/api/organizations/") ? (options.status ?? 200) : 200;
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
    press: vi.fn(async () => undefined),
    async readText(selector) {
      return options.texts(url)[selector];
    },
  };
  return { driver, fetched };
}

const human = (uuid: string, parent: string | null, text: string) => ({
  uuid,
  parent_message_uuid: parent,
  sender: "human",
  content: [{ type: "text", text }],
});
const assistant = (uuid: string, parent: string, text: string, tool?: { id: string; name: string }) => ({
  uuid,
  parent_message_uuid: parent,
  sender: "assistant",
  created_at: "2026-12-04T10:00:00Z",
  content: [
    ...(tool ? [{ type: "tool_use", id: tool.id, name: `mcp__MCPJam_echo_1a2b3c4d__${tool.name}`, input: {} }] : []),
    { type: "text", text },
  ],
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a continued claude.ai chat", () => {
  const ctx = { timeoutMs: 500 };
  const reopen = (driver: PageDriver, url: string, _ctx: typeof ctx) =>
    claudeWebPageModule.openConversation?.(driver, url, _ctx);

  it("reads only the latest turn's reply and calls, and the chat's first prompt", async () => {
    const { driver } = page({
      url: CHAT,
      texts: () => ({}),
      json: {
        "/api/organizations/org-1/chat_conversations/": {
          current_leaf_message_uuid: "a3",
          chat_messages: [
            human("h1", null, "echo hi"),
            assistant("a1", "h1", "It said hi.", { id: "toolu_1", name: "echo" }),
            human("h2", "a1", "draw a box"),
            assistant("a2", "h2", "Here is a box.", { id: "toolu_2", name: "create_view" }),
            human("h3", "a2", "what did echo say?"),
            assistant("a3", "h3", "Echo said hi."),
          ],
        },
        "/api/organizations": ORGS,
      },
    });
    const saved = await claudeWebPageModule.readConversation(driver, CHAT, ctx);
    expect(saved).toMatchObject({ userPrompt: "echo hi", replyText: "Echo said hi.", toolCalls: [] });

    const { driver: second } = page({
      url: CHAT,
      texts: () => ({}),
      json: {
        "/api/organizations/org-1/chat_conversations/": {
          current_leaf_message_uuid: "a2",
          chat_messages: [
            human("h1", null, "echo hi"),
            assistant("a1", "h1", "It said hi.", { id: "toolu_1", name: "echo" }),
            human("h2", "a1", "draw a box"),
            assistant("a2", "h2", "Here is a box.", { id: "toolu_2", name: "create_view" }),
          ],
        },
        "/api/organizations": ORGS,
      },
    });
    const two = await claudeWebPageModule.readConversation(second, CHAT, ctx);
    expect(two.replyText).toBe("Here is a box.");
    expect(two.toolCalls).toEqual([expect.objectContaining({ toolName: "create_view", toolUseId: "toolu_2" })]);
  });

  it("reads the chat's current branch, not a reply it replaced", async () => {
    const { driver } = page({
      url: CHAT,
      texts: () => ({}),
      json: {
        "/api/organizations/org-1/chat_conversations/": {
          current_leaf_message_uuid: "a1b",
          chat_messages: [
            human("h1", null, "echo hi"),
            assistant("a1a", "h1", "Old reply.", { id: "toolu_old", name: "echo" }),
            assistant("a1b", "h1", "New reply."),
          ],
        },
        "/api/organizations": ORGS,
      },
    });
    const saved = await claudeWebPageModule.readConversation(driver, CHAT, ctx);
    expect(saved).toMatchObject({ replyText: "New reply.", toolCalls: [] });
  });

  it("reopens the conversation's own chat by asking for it alone, never the chat list", async () => {
    const { driver, fetched } = page({
      url: "https://claude.ai/new",
      texts: (url) => (url === CHAT ? { [COMPOSER]: "", [USER]: "echo hi" } : {}),
      json: { "/api/organizations/org-1/chat_conversations/": { uuid: ID }, "/api/organizations": ORGS },
    });
    expect(await reopen(driver, CHAT, ctx)).toBe(true);
    expect(await driver.url()).toBe(CHAT);
    expect(fetched.filter((path) => path.includes("chat_conversations"))).toEqual([
      `/api/organizations/org-1/chat_conversations/${ID}`,
    ]);
  });

  it("says a chat claude.ai no longer has is gone, without opening it", async () => {
    const { driver } = page({
      url: "https://claude.ai/new",
      texts: () => ({ [COMPOSER]: "" }),
      json: { "/api/organizations/org-1/chat_conversations/": {}, "/api/organizations": ORGS },
      status: 404,
    });
    expect(await reopen(driver, CHAT, ctx)).toBe(false);
    expect(await driver.url()).toBe("https://claude.ai/new");
  });

  it("says a chat the site sends elsewhere is gone, and never opens another site's address", async () => {
    const { driver } = page({
      url: "https://claude.ai/new",
      texts: () => ({ [COMPOSER]: "" }),
      json: { "/api/organizations/org-1/chat_conversations/": { uuid: ID }, "/api/organizations": ORGS },
      onNavigate: () => "https://claude.ai/new",
    });
    expect(await reopen(driver, CHAT, ctx)).toBe(false);
    expect(await reopen(driver, `https://example.com/chat/${ID}`, ctx)).toBe(false);
  });

  it("sends as the chat's next message and waits for a reply after the earlier ones", async () => {
    let sent = false;
    const { driver } = page({
      url: CHAT,
      texts: () => ({
        [COMPOSER]: "what did echo say?",
        [`${USER} >> nth=0`]: "echo hi",
        [`${REPLY} >> nth=0`]: "It said hi.",
        ...(sent ? { [`${USER} >> nth=1`]: "what did echo say?" } : {}),
      }),
      onClick: () => {
        sent = true;
      },
    });
    const result = await claudeWebPageModule.send(driver, "what did echo say?", ctx);
    expect(result).toEqual({ conversationUrl: CHAT, repliesBefore: 1 });
    // The earlier reply is on the page, finished: it is not this turn's.
    const waiting = await claudeWebPageModule.replySignals(driver, { repliesBefore: 1 });
    expect(waiting.finished).toBe(false);
    expect(waiting.signals).not.toContain("an assistant message");
  });
});
