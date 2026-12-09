/**
 * What evidence capture may touch: the pages a module lets be captured, with
 * the account's own chrome hidden first, the hosted browser's pointer
 * commands, and the Playwright driver's picture and pointer on a real page.
 *
 * Evidence: fixture (canned pages and the fixture vendor), not a live vendor.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser } from "playwright";
import sharp from "sharp";
import type { BrowserAgentCommand, BrowserAgentResult } from "@/shared/browser-agent-contract";
import { WEB_CLIENT_SITES } from "@/shared/web-clients";
import { isChromiumInstalled } from "../../../browser-rendering-setup";
import { startFixtureVendor, type FixtureVendor } from "../../../../test/support/web-clients/fixture-vendor";
import { chatgptWebPageModule } from "../chatgpt-web";
import { claudeWebPageModule } from "../claude-web";
import { createHostedPageDriver } from "../hosted-driver";
import { pollUntil, type PageDriver } from "../page-driver";
import type { AccountChromeCheck } from "../account-chrome";
import { createPlaywrightDriver } from "../playwright-driver";

const HIDDEN: AccountChromeCheck = { hidden: true, since: 1_000 };

/**
 * A page that answers `readText` from a map, and the account-chrome check
 * from `chrome`.
 */
function page(url: string, texts: Record<string, string> = {}, chrome: AccountChromeCheck = HIDDEN): PageDriver {
  return {
    kind: "playwright",
    canEvaluate: true,
    playwrightSelectors: true,
    navigate: vi.fn(async () => undefined),
    url: async () => url,
    evaluate: vi.fn(async () => chrome) as PageDriver["evaluate"],
    waitFor: pollUntil,
    click: vi.fn(async () => undefined),
    type: vi.fn(async () => undefined),
    press: vi.fn(async () => undefined),
    readText: async (selector) => texts[selector],
  };
}

const CHAT = "11111111-2222-3333-4444-555555555555";
const CLAUDE_COMPOSER = { '[data-testid="chat-input"]': "" };
const CHATGPT_COMPOSER = { '[contenteditable="true"][aria-label="Ask ChatGPT"]': "" };

describe("captureSafe", () => {
  it("lets claude.ai's new-chat and chat pages be captured", async () => {
    expect(await claudeWebPageModule.captureSafe(page("https://claude.ai/new", CLAUDE_COMPOSER))).toBe(true);
    expect(await claudeWebPageModule.captureSafe(page(`https://claude.ai/chat/${CHAT}`, CLAUDE_COMPOSER))).toBe(true);
  });

  it("refuses claude.ai's plugins, sign-in, human check, password and any dialog", async () => {
    const refused = [
      page("https://claude.ai/plugins/yours", CLAUDE_COMPOSER),
      page("https://claude.ai/plugins/id/plugin_1", CLAUDE_COMPOSER),
      page("https://claude.ai/login"),
      page("https://claude.ai/new", { 'iframe[src*="challenges.cloudflare.com"]': "" }),
      page("https://claude.ai/new", { body: "Just a moment… Verify you are human" }),
      page("https://claude.ai/new", { ...CLAUDE_COMPOSER, 'input[type="password"]': "" }),
      page(`https://claude.ai/chat/${CHAT}`, { ...CLAUDE_COMPOSER, '[role="dialog"]': "Add custom connector" }),
      page("https://example.com/new", CLAUDE_COMPOSER),
    ];
    for (const driver of refused) expect(await claudeWebPageModule.captureSafe(driver)).toBe(false);
  });

  it("does the same on chatgpt.com", async () => {
    expect(await chatgptWebPageModule.captureSafe(page(`https://chatgpt.com/c/${CHAT}`, CHATGPT_COMPOSER))).toBe(true);
    expect(await chatgptWebPageModule.captureSafe(page("https://chatgpt.com/plugins", CHATGPT_COMPOSER))).toBe(false);
    expect(
      await chatgptWebPageModule.captureSafe(page("https://chatgpt.com/", { ...CHATGPT_COMPOSER, 'input[autocomplete="one-time-code"]': "" })),
    ).toBe(false);
  });

  it("captures a chatgpt.com chat past the closed dialogs it keeps in the page, never past one shown", async () => {
    // A live chat page holds a closed dialog with the chat's title in it.
    const closed = { ...CHATGPT_COMPOSER, '[role="dialog"]': "Create Excalidraw Diagram" };
    expect(await chatgptWebPageModule.captureSafe(page(`https://chatgpt.com/c/${CHAT}`, closed))).toBe(true);
    const shown = { ...closed, '[role="dialog"] >> visible=true': "Connect MCPJam orders 1a2b3c4d" };
    expect(await chatgptWebPageModule.captureSafe(page(`https://chatgpt.com/c/${CHAT}`, shown))).toBe(false);
    // claude.ai still counts every dialog in the page.
    expect(await claudeWebPageModule.captureSafe(page(`https://claude.ai/chat/${CHAT}`, { ...CLAUDE_COMPOSER, '[role="dialog"]': "" }))).toBe(false);
  });

  it("hides the account's chrome on the page before it lets a capture through", async () => {
    const claude = page(`https://claude.ai/chat/${CHAT}`, CLAUDE_COMPOSER);
    expect(await claudeWebPageModule.captureSafe(claude)).toBe(true);
    expect(claude.evaluate).toHaveBeenCalledWith(expect.any(Function), {
      sidebar: "nav",
      all: expect.stringContaining('[data-testid="user-menu-button"]'),
    });
    const chatgpt = page(`https://chatgpt.com/c/${CHAT}`, CHATGPT_COMPOSER);
    expect(await chatgptWebPageModule.captureSafe(chatgpt)).toBe(true);
    expect(chatgpt.evaluate).toHaveBeenCalledWith(expect.any(Function), {
      sidebar: "#app-shell-sidebar",
      // The profile button sits in the sidebar's aside, outside its nav.
      all: expect.stringMatching(/(^|, )aside(,|$)/),
    });
  });

  it("refuses a capture when the account's chrome can't be confirmed hidden", async () => {
    const shown = page("https://claude.ai/new", CLAUDE_COMPOSER, { hidden: false, why: "The account's sidebar isn't on the page." });
    expect(await claudeWebPageModule.captureSafe(shown)).toBe(false);
    const noScript = { ...page("https://claude.ai/new", CLAUDE_COMPOSER), canEvaluate: false };
    expect(await claudeWebPageModule.captureSafe(noScript)).toBe(false);
    const failing = {
      ...page("https://claude.ai/new", CLAUDE_COMPOSER),
      evaluate: async () => Promise.reject(new Error("Execution context was destroyed")),
    };
    expect(await claudeWebPageModule.captureSafe(failing)).toBe(false);
  });

  it("refuses a picture drawn before the chrome was hidden, and keeps one drawn after", async () => {
    const since = Date.now();
    const driver = page(`https://claude.ai/chat/${CHAT}`, CLAUDE_COMPOSER, { hidden: true, since });
    expect(await claudeWebPageModule.captureSafe(driver, { takenAt: since - 50 })).toBe(false);
    expect(await claudeWebPageModule.captureSafe(driver, { takenAt: since + 50 })).toBe(false);
    expect(await claudeWebPageModule.captureSafe(driver, { takenAt: since + 1_000 })).toBe(true);
  });

  it("keeps video frames only on the chat page, where no greeting names the account", async () => {
    const later = () => ({ takenAt: Date.now() + 1_000 });
    // The new-chat pages still take a screenshot.
    const claudeNew = page("https://claude.ai/new", CLAUDE_COMPOSER);
    expect(await claudeWebPageModule.captureSafe(claudeNew)).toBe(true);
    expect(await claudeWebPageModule.captureSafe(claudeNew, later())).toBe(false);
    const chatgptNew = page("https://chatgpt.com/", CHATGPT_COMPOSER);
    expect(await chatgptWebPageModule.captureSafe(chatgptNew)).toBe(true);
    expect(await chatgptWebPageModule.captureSafe(chatgptNew, later())).toBe(false);
    expect(await claudeWebPageModule.captureSafe(page(`https://claude.ai/chat/${CHAT}`, CLAUDE_COMPOSER), later())).toBe(true);
    expect(await chatgptWebPageModule.captureSafe(page(`https://chatgpt.com/c/${CHAT}`, CHATGPT_COMPOSER), later())).toBe(true);
  });

  it("drops a frame drawn before the chat page opened, even when it is checked after", async () => {
    let url = "https://claude.ai/new";
    const driver = { ...page(url, CLAUDE_COMPOSER), url: async () => url };
    const beforeTheChat = Date.now();
    url = `https://claude.ai/chat/${CHAT}`;
    expect(await claudeWebPageModule.captureSafe(driver, { takenAt: beforeTheChat })).toBe(false);
    expect(await claudeWebPageModule.captureSafe(driver, { takenAt: Date.now() + 1_000 })).toBe(true);
  });

  it("refuses the hosted browser's pages, which can't hide the project account's chrome yet", async () => {
    const hosted = { ...page(`https://chatgpt.com/c/${CHAT}`, CHATGPT_COMPOSER), kind: "hosted" as const, canEvaluate: false };
    expect(await chatgptWebPageModule.captureSafe(hosted)).toBe(false);
    expect(hosted.evaluate).not.toHaveBeenCalled();
  });

  it("refuses a page it can't read", async () => {
    const unreadable = { ...page("https://claude.ai/new"), url: async () => Promise.reject(new Error("gone")) };
    expect(await claudeWebPageModule.captureSafe(unreadable)).toBe(false);
  });
});

describe("the hosted driver's pointer", () => {
  it("sends click, hover and scroll by coordinates or ref, and offers no picture it can't take", async () => {
    const send = vi.fn(async (_command: BrowserAgentCommand): Promise<BrowserAgentResult> => ({
      status: "executed",
      commandId: "c",
      ok: true,
    }));
    const driver = createHostedPageDriver(send, { sites: WEB_CLIENT_SITES.claude });
    await driver.pointer!({ verb: "click", target: { x: 10, y: 20 } });
    await driver.pointer!({ verb: "hover", target: { ref: "e7" } });
    await driver.pointer!({ verb: "scroll", target: { x: 5, y: 5 }, deltaY: 300 });
    expect(send.mock.calls.map(([command]) => command)).toEqual([
      { op: "act", verb: "click", target: { coordinates: [10, 20] }, observeAfter: "none" },
      { op: "act", verb: "hover", target: { ref: "e7" }, observeAfter: "none" },
      { op: "act", verb: "scroll", target: { coordinates: [5, 5] }, value: "300", observeAfter: "none" },
    ]);
    expect(driver.screenshot).toBeUndefined();
  });

  it("reports a pointer that hit nothing", async () => {
    const send = vi.fn(async (): Promise<BrowserAgentResult> => ({
      status: "executed",
      commandId: "c",
      ok: false,
      error: { code: "stale_ref", message: "The ref is gone." },
    }) as BrowserAgentResult);
    const driver = createHostedPageDriver(send, { sites: WEB_CLIENT_SITES.claude });
    await expect(driver.pointer!({ verb: "click", target: { ref: "e1" } })).rejects.toMatchObject({ code: "not_found" });
  });
});

const CHROMIUM_AVAILABLE = await isChromiumInstalled();
describe.skipIf(!CHROMIUM_AVAILABLE)("the Playwright driver's picture and pointer", { timeout: 60_000 }, () => {
  let browser: Browser;
  let vendor: FixtureVendor;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    vendor = await startFixtureVendor();
  });
  afterAll(async () => {
    await vendor.close();
    await browser.close();
  });

  it("takes a JPEG of the page and clicks where it is told", async () => {
    const context = await browser.newContext();
    const tab = await context.newPage();
    await tab.goto(`${vendor.url}/sign-in?as=runner@example.com`);
    const driver = await createPlaywrightDriver(tab, { sites: [vendor.url] });
    const shot = await driver.screenshot!();
    expect(shot.mediaType).toBe("image/jpeg");
    expect([...shot.data.slice(0, 2)]).toEqual([0xff, 0xd8]);
    const box = await tab.locator('[data-testid="composer"]').boundingBox();
    await driver.pointer!({ verb: "click", target: { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 } });
    expect(await tab.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("composer");
    await expect(driver.pointer!({ verb: "click", target: { ref: "e1]" } })).rejects.toMatchObject({ code: "not_found" });
    await context.close();
  });

  it("hides claude.ai's sidebar from a picture, and leaves the App's frame alone", async () => {
    const context = await browser.newContext({ viewport: { width: 800, height: 400 } });
    const tab = await context.newPage();
    const app = `<nav id="app-nav" style="background:#00f;color:#fff">The App's own nav</nav>`;
    await tab.route("https://claude.ai/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<body style="margin:0;background:#fff">
          <nav style="position:fixed;left:0;top:0;bottom:0;width:240px;background:#f00;color:#fff;font:32px sans-serif">
            Recents: Secret chat title<button data-testid="user-menu-button">Account Name</button>
          </nav>
          <main style="margin-left:260px"><p>The reply</p>
            <iframe srcdoc="${app.replace(/"/g, "&quot;")}" width="300" height="100"></iframe>
            <div data-testid="chat-input" contenteditable="true">Reply</div></main></body>`,
      }),
    );
    await tab.goto(`https://claude.ai/chat/${CHAT}`);
    const driver = await createPlaywrightDriver(tab, { sites: WEB_CLIENT_SITES.claude });
    const sidebar = async () => {
      const shot = await driver.screenshot!();
      // `stats` reads its input, so the sidebar is cut out first.
      return sharp(await sharp(shot.data).extract({ left: 0, top: 0, width: 240, height: 400 }).toBuffer()).stats();
    };
    // Red with white text before: the account's chats show.
    expect((await sidebar()).channels[1]!.mean).toBeLessThan(100);

    expect(await claudeWebPageModule.captureSafe(driver)).toBe(true);
    // Plain page background after: no red, and no text drawn on it.
    const hidden = await sidebar();
    for (const channel of hidden.channels.slice(0, 3)) {
      expect(channel.mean).toBeGreaterThan(250);
      expect(channel.stdev).toBeLessThan(2);
    }
    const frame = tab.frames().find((each) => each.url() === "about:srcdoc")!;
    expect(await frame.evaluate(() => getComputedStyle(document.getElementById("app-nav")!).opacity)).toBe("1");
    expect(await tab.evaluate(() => getComputedStyle(document.querySelector("main")!).opacity)).toBe("1");

    // A page the site replaced without the sidebar can't be confirmed, so it isn't captured.
    await tab.evaluate(() => document.querySelector("nav")!.remove());
    expect(await claudeWebPageModule.captureSafe(driver)).toBe(false);
    await context.close();
  });
});
