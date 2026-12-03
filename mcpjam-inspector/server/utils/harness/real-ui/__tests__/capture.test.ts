/**
 * What evidence capture may touch: the pages a module lets be captured, the
 * hosted browser's pointer commands, and the Playwright driver's picture and
 * pointer on a real page.
 *
 * Evidence: fixture (canned pages and the fixture vendor), not a live vendor.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser } from "playwright";
import type { BrowserAgentCommand, BrowserAgentResult } from "@/shared/browser-agent-contract";
import { WEB_CLIENT_SITES } from "@/shared/web-clients";
import { isChromiumInstalled } from "../../../browser-rendering-setup";
import { startFixtureVendor, type FixtureVendor } from "../../../../test/support/web-clients/fixture-vendor";
import { chatgptWebPageModule } from "../chatgpt-web";
import { claudeWebPageModule } from "../claude-web";
import { createHostedPageDriver } from "../hosted-driver";
import { pollUntil, type PageDriver } from "../page-driver";
import { createPlaywrightDriver } from "../playwright-driver";

/** A page that answers `readText` from a map. */
function page(url: string, texts: Record<string, string> = {}): PageDriver {
  return {
    kind: "playwright",
    canEvaluate: false,
    playwrightSelectors: true,
    navigate: vi.fn(async () => undefined),
    url: async () => url,
    evaluate: async () => {
      throw new Error("no script");
    },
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
    await expect(driver.pointer!({ verb: "click", target: { ref: "e1" } })).rejects.toMatchObject({ code: "unsupported" });
    await context.close();
  });
});
