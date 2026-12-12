/**
 * MCPJam's connector as a ChatGPT plugin, on a simulated chatgpt.com whose
 * pages and controls are the ones a live run showed: the Manage page lists
 * installed plugins (its rows draw a moment after the page), a plugin's
 * settings page shows its URL and Connect until it's connected, Connect and
 * Delete app each confirm in a dialog, and "Add custom MCP server" needs its
 * trust checkbox ticked. The last block drives the Playwright driver's
 * `choose` and `typeAtEnd` on a real Chromium page.
 *
 * Evidence: fixture (a simulated site and a canned page), not a live vendor.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser } from "playwright";
import { isChromiumInstalled } from "../../../browser-rendering-setup";
import { ensureChatGptPlugin } from "../chatgpt-plugins";
import { pollUntil, type PageDriver } from "../page-driver";
import { createPlaywrightDriver } from "../playwright-driver";

const ctx = { timeoutMs: 1_000 };
const NAME = "MCPJam orders 1a2b3c4d";
const URL_NOW = "https://tunnel.example/mcp/abc";
const CONNECTOR = { name: NAME, url: URL_NOW, auth: "capability" as const, forwardingOrigin: "https://tunnel.example" };

const role = (kind: string, name: string) => `role=${kind}[name="${name}"s]`;
const UNTRUSTED = 'role=dialog >> role=checkbox[name="I understand and want to continue"s][checked=false]';
const CREATE = `role=dialog >> ${role("button", "Create as a plugin")}`;
const CONNECT = `main >> ${role("button", "Connect")}`;
const DELETE = `main >> ${role("button", "Delete app")}`;
const CONFIRM_DELETE = "role=dialog >> role=button[name=/^(Delete|Delete app|Uninstall)$/]";

type Plugin = { url: string; connected: boolean };

/** chatgpt.com's plugin pages as a small state machine. */
function chatgptSite(options: {
  installed?: Record<string, Plugin>;
  /** Reads of the Manage page before its rows draw. */
  rowsDrawAfter?: number;
  /** What the add form says in place of its fields: a plan wall. */
  addFormText?: string;
  /** What the add form says when it refuses Create, staying open. */
  createRefused?: string;
  canChoose?: boolean;
} = {}) {
  const installed = new Map(Object.entries(options.installed ?? {}));
  let page: "home" | "manage" | "plugins" | "settings" = "home";
  let open: string | undefined;
  let dialog: "addMenu" | "addForm" | "connect" | "delete" | undefined;
  let manageReads = 0;
  let refused = "";
  const form = { name: "", url: "", trusted: false };
  const rowsShown = () => page === "manage" && manageReads > (options.rowsDrawAfter ?? 0);
  const shown = (selector: string): string | undefined => {
    if (selector === 'main a[href^="/settings/plugins-settings/"]') {
      if (page === "manage") manageReads += 1;
      return rowsShown() && installed.size > 0 ? "row" : undefined;
    }
    if (selector === "main >> text=/haven.t installed any plugins/i") {
      return rowsShown() && installed.size === 0 ? "You haven't installed any plugins yet" : undefined;
    }
    const link = /^role=link\[name="(.+) \1"s\]$/.exec(selector)?.[1];
    if (link) return rowsShown() && installed.has(link) ? link : undefined;
    if (selector === "main" && page === "settings" && open) {
      const plugin = installed.get(open);
      return plugin ? `${open} About ${plugin.connected ? "Connected on Dec 4, 2026" : ""} URL ${plugin.url} Delete app` : undefined;
    }
    if (selector === CONNECT) return page === "settings" && open && !installed.get(open)?.connected ? "Connect" : undefined;
    if (selector === DELETE) return page === "settings" ? "Delete app" : undefined;
    if (selector === role("button", "Add")) return page === "plugins" ? "Add" : undefined;
    if (selector === role("menuitem", "Add custom MCP server")) return dialog === "addMenu" ? "Add custom MCP server" : undefined;
    if (selector === "role=dialog") {
      if (dialog === "addForm") return options.addFormText ?? `Add custom MCP server\n${refused}`;
      return dialog && dialog !== "addMenu" ? dialog : undefined;
    }
    if (dialog === "addForm" && !options.addFormText) {
      if (selector === `role=dialog >> ${role("textbox", "Name")}`) return form.name;
      if (selector === UNTRUSTED) return form.trusted ? undefined : "";
      if (selector === CREATE) return "Create as a plugin";
    }
    if (dialog === "connect" && open && selector === `role=dialog >> ${role("button", `Connect ${open}`)}`) return "Connect";
    if (dialog === "delete" && selector === CONFIRM_DELETE) return "Delete app";
    return undefined;
  };
  const driver: PageDriver = {
    kind: "playwright",
    canEvaluate: true,
    playwrightSelectors: true,
    navigate: vi.fn(async (url: string) => {
      dialog = undefined;
      page = url.endsWith("/settings/plugins-settings") ? "manage" : url.endsWith("/plugins") ? "plugins" : "home";
      manageReads = 0;
    }),
    url: async () => "https://chatgpt.com/",
    evaluate: vi.fn(),
    waitFor: (condition, wait) => pollUntil(condition, { ...wait, intervalMs: 1 }),
    click: vi.fn(async (selector: string) => {
      const link = /^role=link\[name="(.+) \1"s\]$/.exec(selector)?.[1];
      if (link) [page, open] = ["settings", link];
      else if (selector === role("button", "Add")) dialog = "addMenu";
      else if (selector === role("menuitem", "Add custom MCP server")) dialog = "addForm";
      else if (selector === UNTRUSTED) form.trusted = true;
      else if (selector === CREATE && options.createRefused) refused = options.createRefused;
      else if (selector === CREATE) {
        installed.set(form.name, { url: form.url, connected: false });
        dialog = undefined;
      }
      else if (selector === CONNECT) dialog = "connect";
      else if (open && selector === `role=dialog >> ${role("button", `Connect ${open}`)}`) {
        installed.set(open, { ...installed.get(open)!, connected: true });
        dialog = undefined;
      } else if (selector === DELETE) dialog = "delete";
      else if (selector === CONFIRM_DELETE && open) {
        installed.delete(open);
        dialog = undefined;
      }
    }),
    type: vi.fn(async (selector: string, text: string) => {
      if (selector.endsWith(role("textbox", "Name"))) form.name = text;
      if (selector.endsWith(role("textbox", "Server URL"))) form.url = text;
    }),
    press: vi.fn(async () => undefined),
    readText: async (selector) => shown(selector),
    ...(options.canChoose === false ? {} : { choose: vi.fn(async () => undefined) }),
  };
  return { driver, installed };
}

const clicked = (driver: PageDriver) => vi.mocked(driver.click).mock.calls.map(([selector]) => selector);

describe("adding MCPJam's connector as a ChatGPT plugin", () => {
  it("creates it with no authentication, ticks the trust checkbox for MCPJam's own, and connects it", async () => {
    const { driver, installed } = chatgptSite();
    await ensureChatGptPlugin(driver, CONNECTOR, ctx);
    expect(installed.get(NAME)).toEqual({ url: URL_NOW, connected: true });
    expect(driver.choose).toHaveBeenCalledWith(`role=dialog >> ${role("combobox", "Authentication")}`, "No authentication");
    expect(clicked(driver)).toEqual([
      role("button", "Add"),
      role("menuitem", "Add custom MCP server"),
      UNTRUSTED,
      CREATE,
      role("link", `${NAME} ${NAME}`),
      CONNECT,
      `role=dialog >> ${role("button", `Connect ${NAME}`)}`,
    ]);
  });

  it.each([
    ["a name that isn't MCPJam's", { ...CONNECTOR, name: "MCPJam server" }],
    ["an address that isn't a forwarding endpoint", { ...CONNECTOR, url: "https://tunnel.example/other/abc" }],
    ["a forwarding path on a host other than the run's", { ...CONNECTOR, url: "https://elsewhere.example/mcp/abc" }],
    ["a run that names no origin of its own", { name: NAME, url: URL_NOW, auth: "capability" as const }],
  ])("leaves the trust checkbox to the person for %s", async (_what, connector) => {
    const { driver, installed } = chatgptSite();
    await expect(ensureChatGptPlugin(driver, connector, ctx)).rejects.toMatchObject({
      failure: { kind: "needs_sign_in", reason: "consent" },
    });
    expect(clicked(driver)).not.toContain(UNTRUSTED);
    expect(clicked(driver)).not.toContain(CREATE);
    expect(installed.size).toBe(0);
  });

  it("reuses a connected plugin at this run's address, and connects one that isn't", async () => {
    const ready = chatgptSite({ installed: { [NAME]: { url: URL_NOW, connected: true } } });
    await ensureChatGptPlugin(ready.driver, CONNECTOR, ctx);
    expect(ready.driver.type).not.toHaveBeenCalled();
    expect(clicked(ready.driver)).toEqual([role("link", `${NAME} ${NAME}`)]);

    const idle = chatgptSite({ installed: { [NAME]: { url: URL_NOW, connected: false } } });
    await ensureChatGptPlugin(idle.driver, CONNECTOR, ctx);
    expect(idle.installed.get(NAME)?.connected).toBe(true);
    expect(idle.driver.type).not.toHaveBeenCalled();
  });

  it("waits for the installed list to draw before deciding a plugin is missing, so it never adds one twice", async () => {
    const { driver, installed } = chatgptSite({ installed: { [NAME]: { url: URL_NOW, connected: true } }, rowsDrawAfter: 3 });
    await ensureChatGptPlugin(driver, CONNECTOR, ctx);
    expect(clicked(driver)).not.toContain(CREATE);
    expect(installed.size).toBe(1);
  });

  it("replaces its own plugin at an earlier forwarding endpoint, and refuses one it can't prove it added", async () => {
    const stale = chatgptSite({ installed: { [NAME]: { url: "https://tunnel.example/mcp/old", connected: true } } });
    await ensureChatGptPlugin(stale.driver, CONNECTOR, ctx);
    expect(clicked(stale.driver)).toEqual(expect.arrayContaining([DELETE, CONFIRM_DELETE, CREATE]));
    expect(stale.installed.get(NAME)).toEqual({ url: URL_NOW, connected: true });

    const foreign = chatgptSite({ installed: { [NAME]: { url: "https://someone.example/server", connected: true } } });
    await expect(ensureChatGptPlugin(foreign.driver, CONNECTOR, ctx)).rejects.toMatchObject({
      failure: { kind: "connector_failed", step: "connector" },
    });
    expect(clicked(foreign.driver)).not.toContain(DELETE);
    expect(foreign.installed.get(NAME)?.url).toBe("https://someone.example/server");
  });

  it("says a leftover plugin holds the name when ChatGPT won't create it, and what it says otherwise", async () => {
    const taken = chatgptSite({ createRefused: "An app with this name already exists. Choose another name" });
    await expect(ensureChatGptPlugin(taken.driver, CONNECTOR, ctx)).rejects.toMatchObject({
      failure: { kind: "connector_failed", step: "connector", message: expect.stringContaining(`already has a plugin named ${NAME}`) },
    });
    const other = chatgptSite({ createRefused: "Server URL is invalid" });
    await expect(ensureChatGptPlugin(other.driver, CONNECTOR, ctx)).rejects.toMatchObject({
      failure: { kind: "page_changed", message: expect.stringContaining("It says: Server URL is invalid") },
    });
  });

  it("stops at a plan wall in the add form", async () => {
    const { driver } = chatgptSite({ addFormText: "Upgrade your plan to add custom MCP servers" });
    await expect(ensureChatGptPlugin(driver, CONNECTOR, ctx)).rejects.toMatchObject({
      failure: { kind: "plan_limit", step: "connector" },
    });
  });

  it("keeps ChatGPT's OAuth for an OAuth connector, and stops where the browser can't set the authentication", async () => {
    const oauth = chatgptSite();
    await ensureChatGptPlugin(oauth.driver, { ...CONNECTOR, auth: "oauth" }, ctx);
    expect(oauth.driver.choose).not.toHaveBeenCalled();
    const { driver } = chatgptSite({ canChoose: false });
    await expect(ensureChatGptPlugin(driver, CONNECTOR, ctx)).rejects.toMatchObject({
      failure: { kind: "page_changed", step: "connector" },
    });
  });
});

const CHROMIUM_AVAILABLE = await isChromiumInstalled();
describe.skipIf(!CHROMIUM_AVAILABLE)("the Playwright driver's choose and typeAtEnd", { timeout: 60_000 }, () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser.close();
  });

  it("picks an option in a native select and in a custom listbox", async () => {
    const context = await browser.newContext();
    const tab = await context.newPage();
    await tab.route("https://vendor.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<label>Authentication <select aria-label="Authentication"><option>OAuth</option><option>No authentication</option></select></label>
          <button role="combobox" aria-label="Mode" onclick="document.getElementById('list').hidden=false">OAuth</button>
          <ul id="list" role="listbox" hidden><li role="option" onclick="document.title=this.textContent">No authentication</li></ul>`,
      }),
    );
    await tab.goto("https://vendor.test/");
    const driver = await createPlaywrightDriver(tab, { sites: ["https://vendor.test"] });
    await driver.choose!('role=combobox[name="Authentication"]', "No authentication");
    expect(await tab.locator("select").inputValue()).toBe("No authentication");
    await driver.choose!('role=combobox[name="Mode"]', "No authentication");
    expect(await tab.title()).toBe("No authentication");
    await context.close();
  });

  it("types after a mention the field already holds, where replacing would drop it", async () => {
    const context = await browser.newContext();
    const tab = await context.newPage();
    await tab.route("https://vendor.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<div contenteditable="true" aria-label="Ask"><p>@<span app-mention-display-name="${NAME}">${NAME}</span>&nbsp;</p></div>`,
      }),
    );
    await tab.goto("https://vendor.test/");
    const driver = await createPlaywrightDriver(tab, { sites: ["https://vendor.test"] });
    await driver.typeAtEnd!('[aria-label="Ask"]', "draw a box");
    expect(await tab.locator("[app-mention-display-name]").count()).toBe(1);
    expect((await tab.locator('[aria-label="Ask"]').innerText()).trim()).toMatch(new RegExp(`${NAME}\\s+draw a box$`));
    await context.close();
  });
});
