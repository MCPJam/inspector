/**
 * chatgpt.com.
 *
 * Built from the HARN-129 spike's walkthrough: custom MCP servers are added
 * from Plugins ("Add custom MCP server"), MCPJam's sign-in page asks for
 * consent with an organization choice, write tools ask the person to confirm
 * by default, and a cold sign-in in a fresh hosted browser stopped at
 * OpenAI's security check.
 *
 * Observed on the live site, in a signed-in hosted browser: the composer and
 * plugin controls this module uses, and a turn that reached ChatGPT's
 * connector setup. Since then a local turn has called a tool through MCPJam's
 * plugin, and the reply signals below follow the live page: its "Stop"
 * button, and the turn it marks in progress while a reply streams. The
 * approval prompt is still unverified against the live site; a missing
 * control ends the run as `page_changed`, never as a server failure.
 *
 * ChatGPT sends no tool use id with its MCP calls, so its calls are matched
 * to the wire by time only.
 */
import {
  WEB_CLIENT_PAGE_MODULE_VERSIONS,
  WEB_CLIENT_SITES,
} from "@/shared/web-clients";
import { PageDriverError, type PageDriver } from "./page-driver.js";
import {
  ACCOUNT_ELEMENTS,
  RealUiError,
  answerRunApproval,
  cssString,
  captureSafeOn,
  commonBlocker,
  needsSignIn,
  pageChanged,
  requirePlaywrightSelectors,
  siteNoticeSays,
  type RealUiPageModule,
  type SavedConversation,
  type StepContext,
  type VendorApp,
  waitUnlessBlocked,
} from "./page-module.js";
import type { A11yNode } from "./a11y-tree.js";
import {
  VendorStatusError,
  createdSince,
  list,
  readVendorJson,
  record,
  text,
} from "./vendor-json.js";

import {
  CHATGPT_CHECKS, CHATGPT_COMPOSER as COMPOSER,
  exactRole, readChatGptAccount, waitForControl as waitVisible,
} from "./chatgpt-controls.js";
import { ensureChatGptPlugin } from "./chatgpt-plugins.js";
import {
  chatgptLatestTurn, chatgptMessages, chatgptReply, chatgptToolCalls, chatgptUserPrompt,
} from "./chatgpt-conversation.js";
import { messageAt, shownMessages } from "./chatgpt-chat.js";

const ORIGIN = "https://chatgpt.com";
/** ChatGPT web stays off the hosted browser; a hosted turn is refused before it opens one, too. */
export const CHATGPT_HOSTED_REFUSAL =
  "ChatGPT web is unavailable in hosted MCPJam. To use it, run npx @mcpjam/inspector@latest on your computer.";

/** The composer's stop control while a reply streams; the live site labels it "Stop". */
const STOP =
  'button[aria-label="Stop"], button[aria-label="Stop generating"], button[aria-label="Stop streaming"], [data-testid="stop-button"]';
/** A turn the site is still writing, as the live site marks it. */
const STREAMING = '[data-talvt-turn-state="in_progress"], [data-d-streaming-reveal]';
/** Shown once the composer holds text; the empty composer shows Start Voice. */
const SEND = '[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label="Send"]';
// Either markup chatgpt.com uses for a message.
const USER_MESSAGE = '[data-message-author-role="user"], [data-user-message-bubble="true"]';
const ASSISTANT = '[data-chatgpt-assistant-response], [data-message-author-role="assistant"]';
const CHAT_PATH = /^\/c\/([0-9a-f-]{36})$/;
/**
 * The account's own chrome, hidden from evidence: the sidebar, which holds
 * the chat history (its `nav`) and, below it, the profile button with the
 * account's name and avatar. The live site puts that button in
 * the sidebar's `aside` but outside `nav`, so the whole `aside` is hidden.
 */
const ACCOUNT_CHROME = [
  "#app-shell-sidebar",
  "aside",
  "nav",
  "#stage-slideover-sidebar",
  '[data-testid="accounts-profile-button"]',
] as const;

/**
 * chatgpt.com keeps closed dialogs in the page (one holds the chat's title),
 * so only a dialog, sign-in or code field that shows stops a capture.
 */
const SHOWN_ACCOUNT_ELEMENTS = ACCOUNT_ELEMENTS.map((selector) => `${selector} >> visible=true`);

/**
 * ChatGPT draws an App as a frame holding the App's own frame, under a status
 * that names the tool's title ("Opened Draw Diagram"), not its name. Each App
 * is the inner frame's tree, so a step's locator can't reach ChatGPT's own
 * controls; with no tool name, a step runs on the newest App.
 */
export function chatgptAppFrames(tree: readonly A11yNode[]): VendorApp[] {
  const apps: VendorApp[] = [];
  const visit = (nodes: readonly A11yNode[]) => {
    for (const node of nodes) {
      const inner = node.children[0];
      if (node.role === "iframe" && node.children.length === 1 && inner?.role === "iframe") {
        apps.push({ root: inner });
        continue;
      }
      visit(node.children);
    }
  };
  visit(tree);
  return apps;
}

/** A plugin mentioned in the composer, as choosing it in the menu puts it there. */
const mention = (name: string) => `${COMPOSER} [app-mention-display-name="${cssString(name)}"]`;

/**
 * The text ends with `prompt`, after any plugin mentions ChatGPT shows ahead
 * of it ("@\nMCPJam … 2bd68d84 <prompt>").
 */
export function holdsPrompt(text: string | undefined, prompt: string): boolean {
  if (text === undefined) return false;
  const shown = text.trim();
  const wanted = prompt.trim();
  return shown === wanted || (shown.endsWith(wanted) && /\s$/.test(shown.slice(0, shown.length - wanted.length)));
}

const PLAN_LIMIT =
  /you(?:'|’)ve (?:reached|hit) (?:the|your) .*(?:limit|cap)|usage cap/i;

/** ChatGPT's own API takes the session's access token, read from the page. */
async function session(driver: PageDriver): Promise<Record<string, unknown>> {
  return record(await readVendorJson(driver, `${ORIGIN}/api/auth/session`));
}

/**
 * The chat as the page shows it, for a browser that can't run a script in
 * the page (the hosted one): ChatGPT's own API takes the session's token in a
 * header, which only a script can send. The page shows no tool call times,
 * so the turn's calls come from MCPJam's record of the wire alone.
 */
async function readShownConversation(
  driver: PageDriver,
  id: string,
  ctx: StepContext,
): Promise<SavedConversation> {
  const url = `${ORIGIN}/c/${id}`;
  if ((await driver.url()) !== url) await driver.navigate(url);
  await waitVisible(driver, ASSISTANT, ctx, "the saved reply", "read_conversation");
  // A person can take the browser to another chat between these reads and
  // hand it back. What was read then belongs to that chat, not this id.
  const stillShown = async () => {
    const shown = new URL(await driver.url());
    if (shown.origin === ORIGIN && CHAT_PATH.exec(shown.pathname)?.[1] === id) return;
    throw new RealUiError({
      kind: "driver",
      step: "read_conversation",
      message: "The browser moved to another chat while the reply was read. Run it again.",
    });
  };
  const userPrompt = await driver.readText(USER_MESSAGE);
  await stillShown();
  const replyText = (await driver.readText(`${ASSISTANT} >> nth=-1`)) ?? "";
  await stillShown();
  return {
    conversationId: id,
    url,
    ...(userPrompt ? { userPrompt } : {}),
    replyText,
    toolCalls: [],
  };
}

/** ChatGPT's home as a signed-out visitor sees it: a login link or a "Log in" button. */
async function signedOutHome(driver: PageDriver): Promise<boolean> {
  if ((await driver.readText('[data-testid="login-button"], a[href^="/auth/login"]')) !== undefined) return true;
  return (await driver.readText('role=button[name="Log in"]')) !== undefined;
}

export const chatgptWebPageModule: RealUiPageModule = {
  id: "chatgpt-web",
  version: WEB_CLIENT_PAGE_MODULE_VERSIONS.chatgpt,
  sites: WEB_CLIENT_SITES.chatgpt,

  async signedIn(driver, ctx) {
    await driver.navigate(`${ORIGIN}/`);
    const blocked = await this.blocker(driver);
    if (blocked) throw new RealUiError({ ...blocked, step: "sign_in_check" });
    if (new URL(await driver.url()).origin !== ORIGIN) {
      throw needsSignIn("signed_out", "sign_in_check", "The ChatGPT account is signed out.");
    }
    // A signed-out home can show neither the composer nor a login link, only a
    // "Log in" button, so wait for whichever comes first.
    await waitUnlessBlocked(
      driver,
      async () => (await signedOutHome(driver)) || (await driver.readText(COMPOSER)) !== undefined,
      ctx,
      { ...CHATGPT_CHECKS, what: "the chat composer", step: "sign_in_check" },
    );
    if (await signedOutHome(driver)) {
      throw needsSignIn("signed_out", "sign_in_check", "The ChatGPT account is signed out.");
    }
    if (!driver.canEvaluate) return readChatGptAccount(driver, ctx);
    const current = await session(driver);
    const user = record(current.user);
    if (!text(user.email)) {
      throw needsSignIn("signed_out", "sign_in_check", "The ChatGPT account is signed out.");
    }
    return {
      email: text(user.email),
      workspace: text(record(current.account).name) ?? text(record(current.account).planType),
    };
  },

  async captureSafe(driver, picture) {
    return captureSafeOn(driver, {
      origin: ORIGIN,
      newChatPaths: ["/"],
      chatPath: CHAT_PATH,
      blocker: (page) => this.blocker(page),
      accountChrome: ACCOUNT_CHROME,
      // A browser that reads CSS only can't tell a shown dialog from a closed one.
      ...(driver.playwrightSelectors ? { accountElements: SHOWN_ACCOUNT_ELEMENTS } : {}),
    }, picture);
  },

  appFrames: chatgptAppFrames,

  async blocker(driver) {
    const found = await commonBlocker(driver, { ...CHATGPT_CHECKS, step: "reply" });
    if (found) return found;
    // Only ChatGPT's own notice: the chat can quote a usage cap's words.
    return (await siteNoticeSays(driver, PLAN_LIMIT))
      ? { kind: "plan_limit", step: "reply", message: "The ChatGPT account has reached its plan's limit." }
      : undefined;
  },

  async ensureConnector(driver, connector, ctx) {
    requirePlaywrightSelectors(driver, "connector", "chatgpt.com");
    // The prompt goes in after the plugin's mention, which only a browser
    // that can type at the end of a field keeps. One that can't is refused
    // here, before any plugin on the account changes.
    if (!driver.typeAtEnd) {
      throw new RealUiError({ kind: "driver", step: "connector", message: CHATGPT_HOSTED_REFUSAL });
    }
    await ensureChatGptPlugin(driver, connector, ctx);
  },

  async openNewChat(driver, ctx) {
    await driver.navigate(`${ORIGIN}/`);
    await waitVisible(driver, COMPOSER, ctx, "a new chat", "new_chat");
    if ((await driver.readText(USER_MESSAGE)) !== undefined) {
      throw pageChanged("new_chat", "chatgpt.com did not open an empty chat.");
    }
  },

  async openConversation(driver, conversationUrl, ctx) {
    const url = new URL(conversationUrl);
    const id = CHAT_PATH.exec(url.pathname)?.[1];
    if (url.origin !== ORIGIN || !id) return false;
    // Asked of this one chat only: the account's others are never listed. A
    // browser that can't ask finds out by opening it.
    if (driver.canEvaluate) {
      const token = text((await session(driver)).accessToken);
      if (!token) throw needsSignIn("signed_out", "new_chat", "The ChatGPT account is signed out.");
      try {
        await readVendorJson(driver, `${ORIGIN}/backend-api/conversation/${id}`, {
          authorization: `Bearer ${token}`,
        });
      } catch (error) {
        if (error instanceof VendorStatusError && (error.status === 404 || error.status === 403)) return false;
        throw error;
      }
    }
    await driver.navigate(`${ORIGIN}/c/${id}`);
    // The site sends a chat it can't show to a new one, or shows no messages.
    let open = false;
    try {
      await driver.waitFor(
        async () => {
          const blocked = await commonBlocker(driver, { ...CHATGPT_CHECKS, step: "new_chat" });
          if (blocked) throw new RealUiError(blocked);
          const shown = new URL(await driver.url());
          if (shown.origin !== ORIGIN || CHAT_PATH.exec(shown.pathname)?.[1] !== id) return true;
          open =
            (await driver.readText(COMPOSER)) !== undefined &&
            (await messageAt(driver, USER_MESSAGE, 0)) !== undefined;
          return open;
        },
        { timeoutMs: ctx.timeoutMs, signal: ctx.signal, what: "the chat to reopen" },
      );
    } catch (error) {
      // A chat the site just confirmed it has is slow, not gone: starting a
      // new one would lose the conversation.
      if (driver.canEvaluate || !(error instanceof PageDriverError && error.code === "timeout")) throw error;
    }
    return open;
  },

  async enableConnector(driver, name, ctx) {
    // Choosing a plugin in the composer's menu mentions it in the prompt,
    // which is what makes ChatGPT use it in this chat.
    await driver.click(exactRole("button", "Add files and more"));
    const plugin = exactRole("button", `${name} ${name}`);
    await waitVisible(driver, plugin, ctx, "the installed plugin in the composer", "enable_connector");
    await driver.click(plugin);
    await waitVisible(driver, mention(name), ctx, "the plugin's mention in the composer", "enable_connector");
  },

  async send(driver, prompt, ctx) {
    // A continued chat already shows earlier turns: the prompt is the next
    // message, and the reply the next one after those.
    const promptsBefore = await shownMessages(driver, USER_MESSAGE);
    const repliesBefore = await shownMessages(driver, ASSISTANT);
    // After the plugins' mentions, which replacing the field would drop.
    if (driver.typeAtEnd) await driver.typeAtEnd(COMPOSER, prompt);
    else await driver.type(COMPOSER, prompt);
    if (!holdsPrompt(await driver.readText(COMPOSER), prompt)) {
      throw pageChanged("send", "The composer did not take the exact prompt; nothing was sent.");
    }
    await driver.click(SEND);
    let conversationUrl: string | undefined;
    await driver.waitFor(
      async () => {
        const url = new URL(await driver.url());
        if (!CHAT_PATH.test(url.pathname)) return false;
        if (!holdsPrompt(await messageAt(driver, USER_MESSAGE, promptsBefore), prompt)) return false;
        conversationUrl = `${url.origin}${url.pathname}`;
        return true;
      },
      { timeoutMs: ctx.timeoutMs, signal: ctx.signal, what: "chatgpt.com to open the chat" },
    );
    return { conversationUrl, repliesBefore };
  },

  async findSent(driver, prompt, _ctx, since) {
    // Without a script the chat list can't be read, so the send stays
    // ambiguous rather than being guessed.
    if (!driver.canEvaluate) return undefined;
    const token = text((await session(driver)).accessToken);
    if (!token) return undefined;
    const page = record(
      await readVendorJson(driver, `${ORIGIN}/backend-api/conversations?offset=0&limit=10`, {
        authorization: `Bearer ${token}`,
      }),
    );
    for (const item of list(page.items)) {
      const id = text(record(item).id);
      // Only a chat chatgpt.com created since the send began can be this turn's.
      if (!id || !createdSince(record(item).create_time, since)) continue;
      const saved = await this.readConversation(driver, `${ORIGIN}/c/${id}`, { timeoutMs: 15_000 });
      if (saved.userPrompt === prompt) return { conversationUrl: saved.url };
    }
    return undefined;
  },

  async answerApproval(driver, connectorNames) {
    return answerRunApproval(driver, {
      site: "chatgpt.com",
      connectorNames,
      answers: ["Always allow", "Allow", "Confirm"],
    });
  },

  async replySignals(driver, since) {
    const signals: string[] = [];
    // In a continued chat an earlier turn's reply is already there, finished.
    const reply = await messageAt(driver, ASSISTANT, since?.repliesBefore ?? 0);
    if ((await driver.readText(STOP)) === undefined) signals.push("no stop button");
    if ((await driver.readText(STREAMING)) === undefined) signals.push("nothing streaming");
    if (reply !== undefined) signals.push("an assistant message");
    if ((await driver.readText(COMPOSER)) !== undefined) signals.push("the composer is back");
    return { finished: signals.length === 4, signals };
  },

  async readConversation(driver, conversationUrl, ctx) {
    const id = CHAT_PATH.exec(new URL(conversationUrl).pathname)?.[1];
    if (!id) throw pageChanged("read_conversation", "The chat's address has no conversation id.");
    if (!driver.canEvaluate) return readShownConversation(driver, id, ctx);
    const token = text((await session(driver)).accessToken);
    if (!token) throw needsSignIn("signed_out", "read_conversation", "The ChatGPT account is signed out.");
    const saved = record(
      await readVendorJson(driver, `${ORIGIN}/backend-api/conversation/${id}`, {
        authorization: `Bearer ${token}`,
      }),
    );
    const messages = chatgptMessages(saved);
    const userPrompt = chatgptUserPrompt(messages);
    // The chat's first prompt, and the reply and calls of its latest turn.
    const turn = chatgptLatestTurn(messages);
    return {
      conversationId: id,
      url: `${ORIGIN}/c/${id}`,
      ...(userPrompt !== undefined ? { userPrompt } : {}),
      replyText: chatgptReply(turn),
      toolCalls: chatgptToolCalls(turn),
    };
  },
};
