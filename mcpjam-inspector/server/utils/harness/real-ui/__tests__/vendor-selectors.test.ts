/**
 * Every selector the claude.ai and chatgpt.com modules hand a driver parses
 * in Playwright's selector engine. One that doesn't throws before the page is
 * touched, so the run would stop as a `driver` failure on that step.
 *
 * Evidence: fixture. The modules run against a driver that records each
 * selector instead of looking for it, along paths that reach every control
 * they use; a blank page in a real browser then counts each recorded one.
 * Their approval answers also run in a real page, to show the dialog they
 * look in is the run's connector's and no other.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { chatgptWebPageModule } from "../chatgpt-web";
import { CHATGPT_COMPOSER } from "../chatgpt-controls";
import { claudeWebPageModule } from "../claude-web";
import type { PageDriver } from "../page-driver";
import { siteNoticeSays } from "../page-module";
import { createPlaywrightDriver } from "../playwright-driver";

const CONNECTOR = { name: "MCPJam fixture 0a1b2c3d", url: "https://mcp.example.com/mcp/connector-1" };
const PROMPT = "say hello";
const CTX = { timeoutMs: 1_000 };

/** What the page shows for `selector`, given how many times it was read before and what was clicked. */
type Shown = (selector: string, reads: number, clicked: readonly string[]) => string | undefined;

/**
 * Records every selector it is handed and answers reads from `shown`. A wait
 * checks its condition once and goes on, so a flow reaches each control it
 * would use without the page having to change under it.
 */
function recordingDriver(options: {
  url: string;
  shown: Shown;
  json: Record<string, unknown>;
}): PageDriver & { selectors: Set<string> } {
  let url = options.url;
  const selectors = new Set<string>();
  const reads = new Map<string, number>();
  const clicked: string[] = [];
  return {
    selectors,
    kind: "playwright",
    canEvaluate: true,
    playwrightSelectors: true,
    async navigate(next) {
      url = next;
    },
    async url() {
      return url;
    },
    // The modules evaluate only to read the vendor's own JSON API.
    async evaluate<T, A>(_fn: (arg: A) => T | Promise<T>, arg: A): Promise<T> {
      const path = new URL((arg as { url: string }).url).pathname;
      const body = Object.entries(options.json).find(([prefix]) => path.startsWith(prefix))?.[1];
      return { status: 200, text: JSON.stringify(body ?? {}) } as T;
    },
    async waitFor(condition) {
      await condition();
    },
    async click(selector) {
      selectors.add(selector);
      clicked.push(selector);
    },
    async type(selector) {
      selectors.add(selector);
    },
    async typeAtEnd(selector) {
      selectors.add(selector);
    },
    async press(_key, selector) {
      if (selector) selectors.add(selector);
    },
    async readText(selector) {
      selectors.add(selector);
      const count = reads.get(selector) ?? 0;
      reads.set(selector, count + 1);
      return options.shown(selector, count, clicked);
    },
  };
}

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser.close();
});

/** Each selector Playwright's engine rejects, with the first line of its error. */
async function unparsed(selectors: Iterable<string>): Promise<string[]> {
  const page = await browser.newPage();
  const rejected: string[] = [];
  for (const selector of selectors) {
    try {
      // A blank page matches nothing, so only a selector that doesn't parse throws.
      await page.locator(selector).count();
    } catch (error) {
      rejected.push(`${selector}: ${String(error).split("\n")[0]}`);
    }
  }
  await page.close();
  return rejected;
}

describe("vendor page module selectors", { timeout: 60_000 }, () => {
  it("claude.ai: every selector from sign-in to the reply parses", async () => {
    // The connector is listed but not connected, so it is removed; adding it
    // then meets the plan's limit (read while waiting and again to check it)
    // until the other MCPJam connector, on the run's endpoint, goes too. The
    // connector is added "Not connected", so Connect connects it.
    const OTHER = "MCPJam other 1a2b3c4d";
    const REMOVE = ":is([role=dialog], [role=alertdialog]) >> role=button[name=/^(Remove|Delete)$/]";
    const ADD = 'role=dialog >> role=button[name="Add"s]';
    const CONTINUE = 'role=dialog >> role=button[name="Continue"s]';
    const CONNECT = '.dframe-pane-primary >> role=button[name="Connect"s] >> nth=-1';
    const driver = recordingDriver({
      url: "https://claude.ai/new",
      json: {
        "/api/account": { email_address: "runner@example.com" },
        "/api/organizations": [{ uuid: "org-1", name: "Team", capabilities: ["chat"] }],
      },
      shown: (selector, reads, clicked) => {
        const added = clicked.includes(ADD);
        const connected = clicked.includes(CONNECT);
        if (selector === "role=dialog") {
          if (added) return undefined;
          return reads <= 1 ? "Upgrade to add more connectors" : "Add custom connector";
        }
        if (selector.includes("name=/^View")) return `View ${OTHER}`;
        if (selector.includes(`View ${CONNECTOR.name}`)) {
          return !clicked.includes(REMOVE) || added ? `View ${CONNECTOR.name}` : undefined;
        }
        if (selector.includes("Disconnect") || selector.endsWith('text="Connected"')) {
          return connected ? "on" : undefined;
        }
        if (selector.includes("[checked=true]")) return reads === 0 ? undefined : "on";
        // The add form's fields, while its dialog is open.
        if (selector.startsWith("role=dialog >> role=textbox")) return added ? undefined : "";
        if (selector === CONTINUE) return added ? undefined : "Continue";
        if (selector === `${ADD}` || selector.includes("Step 2 of 2")) return "Add";
        if (selector.includes("plugins-tabbed-list-mine") || selector.endsWith('text="Not connected"')) return "";
        if (selector === ".dframe-pane-primary") return `${CONNECTOR.name} ${CONNECTOR.url}`;
        if (selector === '[data-testid="chat-input"]') return PROMPT;
        return undefined;
      },
    });
    const claude = claudeWebPageModule;
    await claude.signedIn(driver, CTX);
    await claude.ensureConnector(driver, CONNECTOR, CTX);
    await claude.openNewChat(driver, CTX);
    await claude.enableConnector(driver, CONNECTOR.name, CTX);
    await claude.send(driver, PROMPT, CTX);
    await claude.answerApproval(driver, [CONNECTOR.name]);
    await claude.replySignals(driver);
    // The flow went through removing both connectors, adding one and connecting it.
    for (const visited of [
      `.dframe-pane-primary >> role=button[name="More actions for ${CONNECTOR.name}"]`,
      `.dframe-pane-primary >> role=button[name="More actions for ${OTHER}"]`,
      REMOVE,
      CONTINUE,
      ADD,
      CONNECT,
    ]) {
      expect(driver.selectors).toContain(visited);
    }
    expect(await unparsed(driver.selectors)).toEqual([]);
  });

  it("chatgpt.com: every selector from sign-in to the reply parses", async () => {
    const json = {
      "/api/auth/session": { accessToken: "token", user: { email: "runner@example.com" } },
    };
    // A server ChatGPT doesn't list yet is added; one it lists is reused.
    // A plugin is listed once created (or from the start), connected, at the
    // run's address; the composer holds the typed prompt after its mention.
    const chatgptPage = (listed: boolean): Shown => (selector, _count, clicked) => {
      if (selector === CHATGPT_COMPOSER) return PROMPT;
      if (selector.includes("haven.t installed")) return listed ? undefined : "none";
      const created = listed || clicked.some((each) => each.includes("Create as a plugin"));
      if (selector.includes(`${CONNECTOR.name} ${CONNECTOR.name}`) || selector.startsWith("main a[href")) return created ? CONNECTOR.name : undefined;
      if (selector === "main") return `URL ${CONNECTOR.url} Connected on Dec 4`;
      if (selector.includes("app-mention-display-name")) return CONNECTOR.name;
      if (/textbox\[name="Name"|button\[name="Add"s\]|menuitem/.test(selector)) return "";
      return undefined;
    };
    const fresh = recordingDriver({ url: "https://chatgpt.com/", json, shown: chatgptPage(false) });
    const listed = recordingDriver({ url: "https://chatgpt.com/", json, shown: chatgptPage(true) });
    const chatgpt = chatgptWebPageModule;
    await chatgpt.signedIn(fresh, CTX);
    await chatgpt.ensureConnector(fresh, CONNECTOR, CTX);
    await chatgpt.ensureConnector(listed, CONNECTOR, CTX);
    await chatgpt.openNewChat(fresh, CTX);
    await chatgpt.enableConnector(fresh, CONNECTOR.name, CTX);
    await chatgpt.send(fresh, PROMPT, CTX);
    await chatgpt.answerApproval(fresh, [CONNECTOR.name]);
    await chatgpt.replySignals(fresh);
    expect(await unparsed([...fresh.selectors, ...listed.selectors])).toEqual([]);
  });
});

describe("vendor approval prompts in a real page", { timeout: 60_000 }, () => {
  /** A dialog asking to approve a tool from `connector`; a click on an answer titles the page with it. */
  const prompt = (connector: string, answers: string[]) =>
    `<div role="dialog"><p>Allow echo from ${connector}?</p>${answers
      .map((answer) => `<button onclick="document.title = this.textContent">${answer}</button>`)
      .join("")}</div>`;

  it("answers the dialog that names the run's connector, and no other", async () => {
    const page = await browser.newPage();
    const driver = await createPlaywrightDriver(page, { sites: ["https://claude.ai", "https://chatgpt.com"] });
    for (const [module, answers] of [
      [claudeWebPageModule, ["Always allow", "Allow once"]],
      [chatgptWebPageModule, ["Confirm"]],
    ] as const) {
      await page.setContent(prompt("Team Drive", [...answers]));
      await expect(module.answerApproval(driver, [CONNECTOR.name])).rejects.toMatchObject({
        failure: { kind: "connector_failed", step: "reply" },
      });
      expect(await page.title()).toBe("");
      await page.setContent(prompt(CONNECTOR.name, [...answers]));
      expect(await module.answerApproval(driver, [CONNECTOR.name])).toBe(true);
      expect(await page.title()).toBe(answers[0]);
    }
    await page.close();
  });

  it("answers claude.ai's approval card in the chat, which is no dialog, only for the run's connector", async () => {
    const page = await browser.newPage();
    const driver = await createPlaywrightDriver(page, { sites: ["https://claude.ai"] });
    const card = (connector: string) =>
      `<div data-approval-card-root><p>Claude wants to use echo from ${connector}</p>${["Always allow", "Allow once", "Deny"]
        .map((answer) => `<button onclick="document.title = this.textContent">${answer}</button>`)
        .join("")}</div>`;
    await page.setContent(card("Team Drive"));
    await expect(claudeWebPageModule.answerApproval(driver, [CONNECTOR.name])).rejects.toMatchObject({
      failure: { kind: "connector_failed", step: "reply" },
    });
    expect(await page.title()).toBe("");
    await page.setContent(card(CONNECTOR.name));
    expect(await claudeWebPageModule.answerApproval(driver, [CONNECTOR.name])).toBe(true);
    expect(await page.title()).toBe("Always allow");
    await page.close();
  });

  it("reads a plan wall in any of the site's alerts, not only the first", async () => {
    const page = await browser.newPage();
    const driver = await createPlaywrightDriver(page, { sites: ["https://claude.ai"] });
    const wall = /usage limit/;
    await page.setContent(
      '<div role="alert">Copied to clipboard</div><div role="alert">You\'ve reached your usage limit until 3 PM</div>',
    );
    expect(await siteNoticeSays(driver, wall)).toBe(true);
    await page.setContent('<div role="alert">Copied to clipboard</div>');
    expect(await siteNoticeSays(driver, wall)).toBe(false);
    await page.close();
  });
});
