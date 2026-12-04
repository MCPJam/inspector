/**
 * Setting a claude.ai chat to the run's model: the run's id as claude.ai
 * names it, the picker switched and checked, and a turn stopped before any
 * send when the menu doesn't offer the model or won't switch to it.
 *
 * Evidence: real Chromium against a stand-in picker built from a read-only
 * probe of the live one (button `model-selector-dropdown`, items
 * `menuitemradio`, a "More models" submenu); no live site. The effort
 * submenu's levels come from a screenshot of claude.ai's; its markup and how
 * it opens are this stand-in's guess until a live run checks them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { WEB_CLIENT_SITES } from "@/shared/web-clients";
import { isChromiumInstalled } from "../../../browser-rendering-setup";
import { claudeWebModelName, claudeWebPageModule } from "../claude-web";
import { createPlaywrightDriver } from "../playwright-driver";

describe("claude.ai's name for the run's model", () => {
  it("names Anthropic's ids by family and version", () => {
    expect(claudeWebModelName("claude-opus-5-5")).toBe("Opus 5.5");
    expect(claudeWebModelName("anthropic/claude-haiku-5-5")).toBe("Haiku 5.5");
    expect(claudeWebModelName("claude-fable-5-2")).toBe("Fable 5.2");
    expect(claudeWebModelName("claude-opus-4-1-20250805")).toBe("Opus 4.1");
    expect(claudeWebModelName("claude-sonnet-4-20250514")).toBe("Sonnet 4");
    // MCPJam's catalog writes the version with a dot.
    expect(claudeWebModelName("claude-haiku-5.5")).toBe("Haiku 5.5");
    expect(claudeWebModelName("anthropic/claude-opus-4.7")).toBe("Opus 4.7");
  });

  it("names Claude web's own ids by claude.ai's catalog, and its default by Sonnet 5.5", () => {
    expect(claudeWebModelName("claude-web/opus-5.5")).toBe("Opus 5.5");
    expect(claudeWebModelName("claude-web/fable-5.2")).toBe("Fable 5.2");
    expect(claudeWebModelName("claude-web/default")).toBe("Sonnet 5.5");
  });

  it("has no name for another vendor's model, an old-style id or an unknown Claude web id", () => {
    expect(claudeWebModelName("gpt-5")).toBeUndefined();
    expect(claudeWebModelName("claude-web/opus-9")).toBeUndefined();
    expect(claudeWebModelName("claude-3-5-sonnet-20241022")).toBeUndefined();
  });
});

/**
 * A picker whose items set the button's label, except one that needs
 * credits the account doesn't have; "Opus 4.1" sits behind More models.
 */
const PICKER = `<body>
  <div data-testid="chat-input" contenteditable="true"></div>
  <button data-testid="model-selector-dropdown" aria-haspopup="menu"
    onclick="document.getElementById('menu').hidden = false">Haiku 5.5<br>Medium</button>
  <div id="menu" role="menu" hidden>
    <div role="menuitemradio" aria-checked="false" onclick="pick('Opus 5.5')">Opus 5.5 · For complex work and everyday tasks</div>
    <div role="menuitemradio" aria-checked="true" onclick="pick('Haiku 5.5')">Haiku 5.5 · Fastest for quick answers</div>
    <div role="menuitemradio" aria-checked="false">Fable 5.2 · Requires usage credits</div>
    <div role="menuitem" aria-haspopup="menu" tabindex="0"
      onkeydown="if (event.key === 'ArrowRight') document.getElementById('more').hidden = false">More models</div>
    <div id="more" role="menu" hidden>
      <div role="menuitemradio" aria-checked="false" onclick="pick('Opus 4.1')">Opus 4.1 · Previous model</div>
    </div>
    <div role="menuitem" aria-haspopup="menu" tabindex="0"
      onkeydown="if (event.key === 'ArrowRight') document.getElementById('effort').hidden = false">Effort</div>
    <div id="effort" role="menu" hidden>
      <div role="menuitemradio" aria-checked="false" onclick="effort('Low')">Low</div>
      <div role="menuitemradio" aria-checked="true" onclick="effort('Medium')">Medium Recommended</div>
      <div role="menuitemradio" aria-checked="false" onclick="effort('High')">High</div>
      <div role="menuitemradio" aria-checked="false" onclick="effort('Extra')">Extra</div>
      <div role="menuitemradio" aria-checked="false">Max 3.5× or more usage</div>
    </div>
  </div>
  <script>
    const button = () => document.querySelector('[data-testid="model-selector-dropdown"]');
    let model = 'Haiku 5.5', level = 'Medium';
    function show() {
      button().innerHTML = model + '<br>' + level;
      for (const id of ['menu', 'more', 'effort']) document.getElementById(id).hidden = true;
    }
    function pick(name) { model = name; show(); }
    function effort(name) { level = name; show(); }
  </script>
</body>`;

const CHROMIUM_AVAILABLE = await isChromiumInstalled();
describe.skipIf(!CHROMIUM_AVAILABLE)("claude.ai's model picker", { timeout: 60_000 }, () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser.close();
  });

  async function pickerPage() {
    const context = await browser.newContext();
    const tab = await context.newPage();
    await tab.route("https://claude.ai/**", (route) => route.fulfill({ contentType: "text/html", body: PICKER }));
    await tab.goto("https://claude.ai/new");
    const driver = await createPlaywrightDriver(tab, { sites: WEB_CLIENT_SITES.claude });
    return { context, driver };
  }

  const ctx = { timeoutMs: 3_000 };
  const module = claudeWebPageModule;

  it("reads the chat's model and switches it to the run's", async () => {
    const { context, driver } = await pickerPage();
    expect(await module.currentModel?.(driver)).toBe("Haiku 5.5");
    await module.selectModel?.(driver, "Opus 5.5", ctx);
    expect(await module.currentModel?.(driver)).toBe("Opus 5.5");
    await context.close();
  });

  it("leaves a chat already on the run's model as it is", async () => {
    const { context, driver } = await pickerPage();
    await module.selectModel?.(driver, "Haiku 5.5", ctx);
    expect(await module.currentModel?.(driver)).toBe("Haiku 5.5");
    await context.close();
  });

  it("finds a model behind More models", async () => {
    const { context, driver } = await pickerPage();
    await module.selectModel?.(driver, "Opus 4.1", ctx);
    expect(await module.currentModel?.(driver)).toBe("Opus 4.1");
    await context.close();
  });

  it("stops before any send when the menu doesn't offer the model, and says which it does", async () => {
    const { context, driver } = await pickerPage();
    const stopped = module.selectModel?.(driver, "Sonnet 5.5", ctx);
    await expect(stopped).rejects.toMatchObject({ failure: { kind: "page_changed", step: "new_chat" } });
    await expect(stopped).rejects.toThrow(/It offers Opus 5\.5, Haiku 5\.5, Fable 5\.2/);
    await context.close();
  });

  it("reads the chat's effort and sets it from the effort submenu", async () => {
    const { context, driver } = await pickerPage();
    expect(module.effortNameFor?.("xhigh")).toBe("Extra");
    expect(await module.currentEffort?.(driver)).toBe("Medium");
    await module.selectModel?.(driver, "Opus 5.5", ctx);
    await module.selectEffort?.(driver, "Extra", ctx);
    expect(await module.currentModel?.(driver)).toBe("Opus 5.5");
    expect(await module.currentEffort?.(driver)).toBe("Extra");
    await context.close();
  });

  it("stops at the plan's limit when the effort won't switch", async () => {
    const { context, driver } = await pickerPage();
    await expect(module.selectEffort?.(driver, "Max", ctx)).rejects.toMatchObject({
      failure: { kind: "plan_limit", step: "new_chat" },
    });
    await context.close();
  });

  it("stops at the plan's limit when the model won't switch", async () => {
    const { context, driver } = await pickerPage();
    await expect(module.selectModel?.(driver, "Fable 5.2", ctx)).rejects.toMatchObject({
      failure: { kind: "plan_limit", step: "new_chat" },
    });
    await context.close();
  });
});
