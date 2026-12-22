/**
 * Only the persona, a script or an eval agent step acts as the user on the run
 * page: the model under test's input stays inside its App (plan V2), and the
 * persona or a script opens the sidebar's Apps (plan V1). Real Chromium.
 */
import { build } from "esbuild";
import type { Locator, Page } from "playwright";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ScriptedStep } from "@/shared/scripted-steps";
import type { HarnessPresentation, RunWorkspaceIntent } from "../../../../shared/unattended-workspace";
import {
  isChromiumInstalled,
  McpAppBrowserHarness,
  WIDGET_CHECK_OPENS_NO_APP,
  type BrowserActionSpec,
  type McpAppBrowserHarnessOptions,
} from "../../mcp-app-browser-harness";

const CHROMIUM_AVAILABLE = await isChromiumInstalled();

// One button, the App's only control, that makes a tool call when clicked.
const BUTTON_APP_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-seat", version: "1.0.0" });
(async () => {
  await app.connect();
  const b = document.createElement("button");
  b.id = "ok";
  b.textContent = "Reserve seat";
  b.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:200px;height:60px";
  b.addEventListener("click", () => {
    app.callServerTool({ name: "reserve", arguments: { seat: 12 } }).catch(() => {});
  });
  document.body.appendChild(b);
})();
`;

let appHtml = "";
beforeAll(async () => {
  const bundle = await build({
    stdin: { contents: BUTTON_APP_SRC, resolveDir: process.cwd(), loader: "ts" },
    bundle: true, format: "iife", platform: "browser", target: "es2022", write: false, logLevel: "silent",
  });
  appHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>${bundle.outputFiles[0]!.text}</script></body></html>`;
}, 60_000);

const LIBRARY = { kind: "open-app", entrypoint: "global", serverId: "parts", toolName: "library" } as const;
const DETAILS = { kind: "open-app", entrypoint: "thread", serverId: "parts", toolName: "details" } as const;
const SHARED: HarnessPresentation = {
  sharedWorkspace: { id: "workspace" },
  appCatalog: {
    servers: [{
      serverId: "parts",
      name: "Parts",
      entries: [
        { kind: "global", toolName: "library", title: "Parts library" },
        { kind: "thread", toolName: "details", title: "Part details" },
      ],
    }],
  },
};

const harnesses: McpAppBrowserHarness[] = [];
afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.dispose();
});

function makeHarness(overrides: Partial<McpAppBrowserHarnessOptions> = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const onWorkspaceIntent = vi.fn<(intent: RunWorkspaceIntent) => Promise<void>>(async () => {});
  const harness = new McpAppBrowserHarness({
    callTool: async (_serverId, name, args) => {
      calls.push({ name, args });
      return { content: [{ type: "text", text: "ok" }] };
    },
    readResource: vi.fn(),
    getWorkspacePresentation: () => SHARED,
    onWorkspaceIntent,
    canOpenWorkspaceApps: true,
    budgets: { renderTimeoutMs: 1200, settleTimeoutMs: 600, paintTimeoutMs: 800 },
    ...overrides,
  });
  harnesses.push(harness);
  return { harness, calls, onWorkspaceIntent };
}

async function renderApp(harness: McpAppBrowserHarness): Promise<Page> {
  expect(await harness.renderWidget({
    toolCallId: "app", toolName: "Seat map", serverId: "parts", html: appHtml, keepMounted: true,
  })).toMatchObject({ status: "rendered" });
  return harness["page"]!;
}

async function center(locator: Locator): Promise<[number, number]> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The control is not showing.");
  return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
}

const appButton = (page: Page) => page.frameLocator("#mcpjam-widget-root iframe:not([hidden])").locator("#ok");
const act = (harness: McpAppBrowserHarness, action: BrowserActionSpec) =>
  harness.executeAction({ toolCallId: "app", action });
const click = (coordinate: [number, number]): BrowserActionSpec => ({ action: "left_click", coordinate });
const hostClick = (role: string, name: string): ScriptedStep => ({
  kind: "click", target: { scope: "host", role: { role, name, exact: true } },
});

describe.skipIf(!CHROMIUM_AVAILABLE)("the model under test acts only inside its App", () => {
  it("applies its click inside the App and refuses the sidebar and the side panel's +, without spending its steps", async () => {
    const { harness, calls, onWorkspaceIntent } = makeHarness({
      budgets: { renderTimeoutMs: 1200, settleTimeoutMs: 600, paintTimeoutMs: 800, maxBrowserStepsPerWidget: 2 },
    });
    const page = await renderApp(harness);
    const sidebarEntry = await center(page.getByRole("button", { name: "Parts library", exact: true }));
    const showPanel = await center(page.getByRole("button", { name: "Show side panel" }));
    for (const coordinate of [sidebarEntry, showPanel, sidebarEntry]) {
      expect(await act(harness, click(coordinate))).toMatchObject({ note: "outside_app", widgetToolCalls: [] });
    }
    // The person opens the side panel; the model still can't use its +.
    await page.getByRole("button", { name: "Show side panel" }).click();
    const plus = await center(page.getByRole("button", { name: "Open a panel" }));
    expect(await act(harness, click(plus))).toMatchObject({ note: "outside_app", widgetToolCalls: [] });
    expect(await page.getByRole("menuitem").count()).toBe(0);
    expect(onWorkspaceIntent).not.toHaveBeenCalled();
    expect(calls).toEqual([]);

    // The App's own tool call, made by the model's click inside it, goes through.
    const inside = await act(harness, click(await center(appButton(page))));
    expect(inside.note).toBeUndefined();
    expect(inside.widgetToolCalls.map(({ name }) => name)).toEqual(["reserve"]);
    expect(calls).toEqual([{ name: "reserve", args: { seat: 12 } }]);
    // Two steps allowed: the four refusals spent none of them.
    expect((await act(harness, { action: "screenshot" })).note).toBeUndefined();
    expect((await act(harness, { action: "screenshot" })).note).toBe("step_budget_exceeded");
  }, 40_000);

  it("refuses a click on host chrome drawn over the App", async () => {
    const { harness, calls } = makeHarness();
    const page = await renderApp(harness);
    const point = await center(appButton(page));
    await page.evaluate(([x, y]) => {
      const cover = document.createElement("div");
      cover.id = "cover";
      cover.style.cssText = `position:fixed;left:${x - 40}px;top:${y - 40}px;width:80px;height:80px;z-index:50`;
      document.body.append(cover);
    }, point);
    expect(await act(harness, click(point))).toMatchObject({ note: "outside_app" });
    expect(await act(harness, { action: "scroll", coordinate: point, scrollDirection: "down" })).toMatchObject({ note: "outside_app" });
    expect(calls).toEqual([]);
    await page.evaluate(() => document.getElementById("cover")?.remove());
    expect((await act(harness, click(point))).widgetToolCalls).toHaveLength(1);
  }, 30_000);

  it("keeps keys inside the App: typing outside it is refused, and Tab then Enter can't reach host chrome", async () => {
    const { harness, calls, onWorkspaceIntent } = makeHarness();
    const page = await renderApp(harness);
    // Nothing in the App has focus yet.
    expect(await act(harness, { action: "type", text: "hello" })).toMatchObject({ note: "outside_app" });
    // Focus on host chrome, as Tab out of the App leaves it.
    await page.getByRole("button", { name: "Parts library", exact: true }).focus();
    expect(await act(harness, { action: "key", text: "Enter" })).toMatchObject({ note: "outside_app" });
    expect(onWorkspaceIntent).not.toHaveBeenCalled();

    expect((await act(harness, click(await center(appButton(page))))).widgetToolCalls).toHaveLength(1);
    // From inside the App, Tab applies and takes focus past the App's only control.
    expect((await act(harness, { action: "key", text: "Tab" })).note).toBeUndefined();
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("IFRAME");
    expect(await act(harness, { action: "key", text: "Enter" })).toMatchObject({ note: "outside_app" });
    // A click inside the App gives focus back, so its keys apply again.
    expect((await act(harness, click(await center(appButton(page))))).widgetToolCalls).toHaveLength(1);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
    // Shift+Tab from inside it lands on the host control before it, the App tab's close button.
    expect((await act(harness, { action: "key", text: "Shift+Tab" })).note).toBeUndefined();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Close Seat map");
    expect(await act(harness, { action: "key", text: "Enter" })).toMatchObject({ note: "outside_app" });
    expect(harness.isWidgetMounted("app")).toBe(true);
    expect(onWorkspaceIntent).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
  }, 30_000);

  it("shows the App the persona hid before the model acts in it", async () => {
    const { harness, calls } = makeHarness({ getWorkspacePresentation: undefined });
    const page = await renderApp(harness);
    const point = await center(appButton(page));
    expect(await harness.runScriptedStep({ toolCallId: "app", step: hostClick("button", "Back to chat") }))
      .toMatchObject({ ok: true });
    expect(await harness.visibleHostAppControl()).toBe("Show app");
    // The model clicks where it last saw its App.
    expect((await act(harness, click(point))).note).toBeUndefined();
    expect(calls).toEqual([{ name: "reserve", args: { seat: 12 } }]);
    expect(await harness.visibleHostAppControl()).toBe("Back to chat");
  }, 30_000);

  it("refuses the bindings that act as the user while a model action runs, and lets the App's call finish", async () => {
    const held = Promise.withResolvers<void>();
    const callTool = vi.fn(async () => {
      await held.promise;
      return { content: [{ type: "text", text: "held" }] };
    });
    const { harness, onWorkspaceIntent } = makeHarness({
      callTool,
      budgets: { renderTimeoutMs: 1200, settleTimeoutMs: 600, paintTimeoutMs: 800, appCallTimeoutMs: 10_000 },
    });
    const page = await renderApp(harness);
    type HostBindings = typeof globalThis & {
      __mcpjamSessionIntent(payload: unknown): Promise<void>;
      __mcpjamAppTab(payload: unknown): Promise<void>;
    };
    const openLibrary = () => page.evaluate((intent) =>
      (globalThis as HostBindings).__mcpjamSessionIntent({ workspaceId: "workspace", intent }), LIBRARY);
    const closeApp = () => page.evaluate(() =>
      (globalThis as HostBindings).__mcpjamAppTab({ workspaceId: "workspace", action: "close", id: "app" }));

    const running = act(harness, click(await center(appButton(page))));
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledOnce());
    await openLibrary();
    await closeApp();
    expect(onWorkspaceIntent).not.toHaveBeenCalled();
    expect(harness.isWidgetMounted("app")).toBe(true);
    held.resolve();
    expect((await running).widgetToolCalls).toMatchObject([{ name: "reserve", ok: true }]);

    // Once the model's action ends, host chrome acts for the person again.
    await openLibrary();
    expect(onWorkspaceIntent).toHaveBeenCalledExactlyOnceWith(LIBRARY);
  }, 30_000);
});

describe.skipIf(!CHROMIUM_AVAILABLE)("the persona or a script opens the sidebar's Apps", () => {
  it("opens a sidebar or side panel entry with no App mounted, through the sidebar's intent path", async () => {
    const { harness, onWorkspaceIntent } = makeHarness();
    await harness.showWorkspace();
    expect(harness.workspaceEntries()).toEqual([
      { role: "button", name: "Parts library", intent: LIBRARY },
      { role: "menuitem", name: "Part details", intent: DETAILS },
    ]);
    expect(harness.getMountedWidgetId()).toBeNull();

    const opened = await harness.runScriptedStep({ toolCallId: "workspace", step: hostClick("button", "Parts library") });
    expect(opened).toMatchObject({ ok: true, widgetToolCalls: [] });
    expect(opened.screenshotBase64?.length).toBeGreaterThan(0);
    expect(onWorkspaceIntent).toHaveBeenLastCalledWith(LIBRARY);
    expect(await harness.runScriptedStep({ toolCallId: "workspace", step: hostClick("menuitem", "Part details") }))
      .toMatchObject({ ok: true });
    expect(onWorkspaceIntent).toHaveBeenLastCalledWith(DETAILS);

    onWorkspaceIntent.mockRejectedValueOnce(new Error("Close an App before opening another one."));
    expect(await harness.runScriptedStep({ toolCallId: "workspace", step: hostClick("button", "Parts library") }))
      .toMatchObject({ ok: false, reason: "Close an App before opening another one." });
    // Any other host target still needs its App.
    expect(await harness.runScriptedStep({ toolCallId: "workspace", step: hostClick("button", "Settings") }))
      .toMatchObject({ ok: false, note: "no_rendered_widget" });
    expect(onWorkspaceIntent).toHaveBeenCalledTimes(3);
  }, 30_000);

  it("refuses a widget check's click on an entry, which would wait on the launch running the check", async () => {
    const { harness, onWorkspaceIntent } = makeHarness();
    expect(await harness.runScriptedStep({
      toolCallId: "app", step: hostClick("button", "Parts library"), widgetCheck: true,
    })).toMatchObject({ ok: false, reason: WIDGET_CHECK_OPENS_NO_APP, widgetToolCalls: [] });
    expect(onWorkspaceIntent).not.toHaveBeenCalled();
  });

  it("lists no entries where the page can't open Apps", async () => {
    const { harness } = makeHarness({ canOpenWorkspaceApps: false });
    expect(harness.workspaceEntries()).toEqual([]);
    expect(makeHarness({ getWorkspacePresentation: () => ({ appCatalog: SHARED.appCatalog }) }).harness.workspaceEntries())
      .toEqual([]);
  });
});
