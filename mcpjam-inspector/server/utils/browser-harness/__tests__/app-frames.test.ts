/**
 * The harness finds each App by the tool call that rendered it (plan V27):
 * with two Apps showing at once, and with an App inside a sandbox proxy the
 * way the real renderer mounts it. Real Chromium.
 */
import { build } from "esbuild";
import type { Locator, Page } from "playwright";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ScriptedStep } from "@/shared/scripted-steps";
import type { HarnessPresentation } from "../../../../shared/unattended-workspace";
import {
  isChromiumInstalled,
  McpAppBrowserHarness,
  type McpAppBrowserHarnessOptions,
  type RenderWidgetInput,
} from "../../mcp-app-browser-harness";
import { APP_MOUNT_ATTRIBUTE, APP_PROXY_ATTRIBUTE, appDocument, appMount } from "../app-frames";
import { readAppControls } from "../app-controls";

const CHROMIUM_AVAILABLE = await isChromiumInstalled();

// An App that names itself (from its `<html data-app>`) in a heading, in the
// tool call its one button makes, and in its view tool's answer.
const APP_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const name = document.documentElement.dataset.app;
const app = new App({ name: "fixture-" + name, version: "1.0.0" });
(async () => {
  await app.connect();
  const heading = document.createElement("h1");
  heading.textContent = name;
  const button = document.createElement("button");
  button.id = "ok";
  button.textContent = "Reserve seat";
  button.style.cssText = "width:200px;height:60px";
  button.addEventListener("click", () => {
    app.callServerTool({ name: "reserve", arguments: { app: name } }).catch(() => {});
  });
  document.body.append(heading, button);
  await document.modelContext?.registerTool({
    name: "whoami", description: "Names this App", inputSchema: { type: "object", properties: {} },
    execute: async () => ({ app: name }),
  });
})();
`;

let appScript = "";
beforeAll(async () => {
  const bundle = await build({
    stdin: { contents: APP_SRC, resolveDir: process.cwd(), loader: "ts" },
    bundle: true, format: "iife", platform: "browser", target: "es2022", write: false, logLevel: "silent",
  });
  appScript = bundle.outputFiles[0]!.text;
}, 60_000);

const appHtml = (name: string) =>
  `<!doctype html><html data-app="${name}"><head><meta charset="utf-8"></head><body><script>${appScript}</script></body></html>`;

/**
 * A sandbox proxy as the real renderer serves one: it writes the App into its
 * one child frame and relays the App's messages to the host and back.
 */
const proxyHtml = (name: string) => `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head>
<body><script>
const inner = document.createElement("iframe");
document.body.append(inner);
addEventListener("message", (event) => {
  if (event.source === inner.contentWindow) parent.postMessage(event.data, "*");
  else if (event.source === parent) inner.contentWindow.postMessage(event.data, "*");
});
inner.contentDocument.open();
inner.contentDocument.write(${JSON.stringify(appHtml(name)).replace(/</g, "\\u003c")});
inner.contentDocument.close();
</script></body></html>`;

const SHARED: HarnessPresentation = {
  sharedWorkspace: { id: "workspace" },
  appCatalog: {
    servers: [{ serverId: "parts", name: "Parts", entries: [{ kind: "global", toolName: "library", title: "Parts library" }] }],
  },
};

const harnesses: McpAppBrowserHarness[] = [];
afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.dispose();
});

function makeHarness(overrides: Partial<McpAppBrowserHarnessOptions> = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown>; widgetId?: string }> = [];
  const harness = new McpAppBrowserHarness({
    callTool: async (_serverId, name, args, _isCurrentView, widgetId) => {
      calls.push({ name, args, widgetId });
      return { content: [{ type: "text", text: "ok" }] };
    },
    readResource: vi.fn(),
    getWorkspacePresentation: () => SHARED,
    onWorkspaceIntent: vi.fn(async () => {}),
    canOpenWorkspaceApps: true,
    budgets: { renderTimeoutMs: 3000, settleTimeoutMs: 600, paintTimeoutMs: 1000 },
    ...overrides,
  });
  harnesses.push(harness);
  return { harness, calls };
}

async function render(harness: McpAppBrowserHarness, input: Pick<RenderWidgetInput, "toolCallId" | "html" | "cspMeta">) {
  expect(await harness.renderWidget({ toolName: input.toolCallId, serverId: "parts", keepMounted: true, ...input }))
    .toMatchObject({ status: "rendered" });
  return harness["page"]!;
}

/** Marks an App's mount as a sandbox proxy, as the real renderer's mount will be. */
const markProxy = (page: Page, toolCallId: string) =>
  appMount(page, toolCallId).evaluate((mount, proxy) => mount.setAttribute(proxy, ""), APP_PROXY_ATTRIBUTE);

/** Shows every App side by side, as the client page will: inline and in the side panel. */
const showAppsSideBySide = (page: Page) => page.evaluate((mountAttribute) => {
  const api = (globalThis as typeof globalThis & {
    __mcpjamHarness: { selectWidget(widgetId: string): boolean };
  }).__mcpjamHarness;
  const select = api.selectWidget;
  const showAll = () => {
    for (const frame of document.querySelectorAll<HTMLIFrameElement>(`iframe[${mountAttribute}]`)) {
      frame.hidden = false;
      frame.style.height = "50%";
    }
  };
  api.selectWidget = (widgetId) => {
    const selected = select(widgetId);
    showAll();
    return selected;
  };
  showAll();
}, APP_MOUNT_ATTRIBUTE);

async function center(locator: Locator): Promise<[number, number]> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The control is not showing.");
  return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
}

const reserve: ScriptedStep = { kind: "click", target: { role: { role: "button", name: "Reserve seat", exact: true } } };
const textVisible = (text: string): ScriptedStep => ({ kind: "assert", assertion: { type: "textVisible", text } });

describe.skipIf(!CHROMIUM_AVAILABLE)("each App on the run page is found by its tool call", () => {
  it("reaches the App a scripted step, an ARIA read or a view-tool call names while two show at once", async () => {
    const { harness, calls } = makeHarness({ enableViewTools: true });
    await render(harness, { toolCallId: "alpha", html: appHtml("alpha") });
    const page = await render(harness, { toolCallId: "beta", html: appHtml("beta") });
    await showAppsSideBySide(page);
    // "The visible App" is no longer one App.
    expect(await page.locator("#mcpjam-widget-root iframe:not([hidden])").count()).toBe(2);

    expect(await harness.runScriptedStep({ toolCallId: "alpha", step: reserve }))
      .toMatchObject({ ok: true, widgetToolCalls: [{ name: "reserve", args: { app: "alpha" } }] });
    expect(await harness.runScriptedStep({ toolCallId: "beta", step: reserve }))
      .toMatchObject({ ok: true, widgetToolCalls: [{ name: "reserve", args: { app: "beta" } }] });
    expect(calls).toEqual([
      { name: "reserve", args: { app: "alpha" }, widgetId: "alpha" },
      { name: "reserve", args: { app: "beta" }, widgetId: "beta" },
    ]);
    expect(await harness.runScriptedStep({ toolCallId: "alpha", step: textVisible("alpha") })).toMatchObject({ ok: true });
    expect(await harness.runScriptedStep({ toolCallId: "alpha", step: textVisible("beta"), timeoutMs: 300 }))
      .toMatchObject({ ok: false, reason: 'text not visible: "beta"' });

    const beta = await harness.captureSnapshot("beta");
    expect(beta.tree).toContain('heading "beta"');
    expect(beta.tree).not.toContain("alpha");
    expect((await harness.captureSnapshot("alpha")).tree).toContain('heading "alpha"');

    // A view-tool call reaches the App it names, which the model must be shown:
    // calling a hidden App's tool would switch Apps, which only the persona may.
    await harness.showMountedApp("beta");
    expect((await harness.viewTools.list())?.viewId).toBe("beta");
    expect((await harness.viewTools.call("beta", "whoami", {})).structuredContent).toEqual({ app: "beta" });
    await expect(harness.viewTools.call("alpha", "whoami", {})).rejects.toThrow("replaced");
    await harness.showMountedApp("alpha");
    expect((await harness.viewTools.call("alpha", "whoami", {})).structuredContent).toEqual({ app: "alpha" });
  }, 60_000);

  it("acts in the App inside a sandbox proxy and hit-tests the proxy's frame", async () => {
    const { harness, calls } = makeHarness();
    const page = await render(harness, { toolCallId: "nested", html: proxyHtml("nested") });
    await markProxy(page, "nested");
    // The App is the proxy's child frame, not the mount's own document.
    expect(await appMount(page, "nested").contentFrame().locator("#ok").count()).toBe(0);
    const app = await appDocument(page, "nested");
    expect(await app.locator("#ok").count()).toBe(1);

    expect(await harness.runScriptedStep({ toolCallId: "nested", step: reserve }))
      .toMatchObject({ ok: true, widgetToolCalls: [{ name: "reserve", args: { app: "nested" } }] });
    expect(await harness.runScriptedStep({ toolCallId: "nested", step: textVisible("nested") })).toMatchObject({ ok: true });
    expect((await harness.captureSnapshot("nested")).tree).toContain('button "Reserve seat"');
    expect(await readAppControls(harness, "nested")).toContainEqual({ toolCallId: "nested", role: "button", name: "Reserve seat" });

    // The model's click over the App lands on the proxy's frame in the host
    // document, so the gate admits it; one on the sidebar is refused.
    const click = async (locator: Locator) =>
      harness.executeAction({ toolCallId: "nested", action: { action: "left_click", coordinate: await center(locator) } });
    const inside = await click(app.locator("#ok"));
    expect(inside.note).toBeUndefined();
    expect(inside.widgetToolCalls).toMatchObject([{ name: "reserve", args: { app: "nested" } }]);
    expect(await click(page.getByRole("button", { name: "Parts library", exact: true })))
      .toMatchObject({ note: "outside_app", widgetToolCalls: [] });
    expect(calls).toHaveLength(2);
  }, 40_000);

  it("lets each App's requests out under its own declared origins while another App shows", async () => {
    const ALPHA = "http://127.0.0.2:47821";
    const BETA = "http://127.0.0.3:47821";
    const METADATA = "https://169.254.169.254";
    const { harness } = makeHarness({ blockPrivateNetworks: false });
    await render(harness, { toolCallId: "alpha", html: appHtml("alpha"), cspMeta: { connect_domains: [ALPHA, METADATA] } });
    const page = await render(harness, { toolCallId: "beta", html: proxyHtml("beta"), cspMeta: { connect_domains: [BETA] } });
    await markProxy(page, "beta");
    const sent = new Set<string>();
    page.on("request", (request) => sent.add(request.url()));
    const blocked = () => harness["blockedRequests"];
    const fetchFrom = async (toolCallId: string, url: string) => {
      await (await appDocument(page, toolCallId)).locator("body")
        .evaluate((_, target) => fetch(target, { mode: "no-cors" }).then(() => undefined, () => undefined), url);
      expect(sent).toContain(url);
    };

    // Beta shows; hidden alpha's request goes out under alpha's grant.
    expect(harness.getMountedWidgetId()).toBe("beta");
    await fetchFrom("alpha", `${ALPHA}/from-alpha`);
    // The same route refuses what no App may reach, whichever App asks.
    await fetchFrom("alpha", `${METADATA}/latest`);
    expect(blocked()).toEqual([`${METADATA}/latest`]);

    // Alpha shows; the App inside beta's proxy is still beta.
    await harness.showMountedApp("alpha");
    await fetchFrom("beta", `${BETA}/from-beta`);
    expect(blocked()).toEqual([`${METADATA}/latest`]);
  }, 40_000);

  it("finds a mount whose tool call id has quotes, a backslash and a newline", async () => {
    const { harness } = makeHarness();
    await harness.showWorkspace();
    const page = harness["page"]!;
    const odd = 'call "1" \\ \n end';
    await page.evaluate(({ attribute, id }) => {
      const frame = document.createElement("iframe");
      frame.setAttribute(attribute, id);
      document.body.append(frame);
    }, { attribute: APP_MOUNT_ATTRIBUTE, id: odd });
    expect(await appMount(page, odd).count()).toBe(1);
    expect(await appMount(page, 'call "1" \\').count()).toBe(0);
  }, 20_000);
});
