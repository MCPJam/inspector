/**
 * The run page through the browser session, in real Chromium: the persona
 * opens the sidebar's Apps with or without a mounted App (plan V1), and every
 * client decision is made on the separate decision page, never on the model's.
 */
import { build } from "esbuild";
import { MCPClientManager } from "@mcpjam/sdk";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createBrowserSessionContext } from "../browser-session-context.js";
import { isChromiumInstalled, McpAppBrowserHarness } from "../../utils/mcp-app-browser-harness.js";

const HAS_CHROMIUM = await isChromiumInstalled();

const APP_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-parts", version: "1.0.0" });
(async () => {
  await app.connect();
  const b = document.createElement("button");
  b.textContent = "Reserve seat";
  b.style.cssText = "width:200px;height:60px;margin:40px";
  document.body.appendChild(b);
})();
`;

let appHtml = "";
beforeAll(async () => {
  const bundle = await build({
    stdin: { contents: APP_SRC, resolveDir: process.cwd(), loader: "ts" },
    bundle: true, format: "iife", platform: "browser", target: "es2022", write: false, logLevel: "silent",
  });
  appHtml = `<!doctype html><html><body><script>${bundle.outputFiles[0]!.text}</script></body></html>`;
}, 60_000);

/** A server with one sidebar App and one side panel App, both showing `appHtml`. */
function partsServer() {
  const manager = new MCPClientManager();
  const tools = [
    { name: "library", title: "Parts library", kind: "global" },
    { name: "details", title: "Part details", kind: "thread" },
  ].map(({ name, title, kind }) => ({
    name, title, inputSchema: { type: "object" as const },
    _meta: { ui: { resourceUri: "ui://parts" }, "openai/ui": { entrypoints: [{ type: kind }] } },
  }));
  vi.spyOn(manager, "listTools").mockResolvedValue({ tools });
  vi.spyOn(manager, "getAllToolsMetadata").mockReturnValue(Object.fromEntries(tools.map(({ name, _meta }) => [name, _meta])));
  vi.spyOn(manager, "readResource").mockResolvedValue({
    contents: [{ uri: "ui://parts", mimeType: "text/html", text: appHtml }],
  });
  const executeTool = vi.spyOn(manager, "executeTool").mockResolvedValue({ content: [{ type: "text", text: "Ready" }] });
  return { manager, executeTool };
}

const WORKSPACE = { host: { hostStyle: "chatgpt" }, servers: [{ id: "parts", name: "Parts" }], discoverApps: true };

describe.skipIf(!HAS_CHROMIUM)("the run page through the browser session", () => {
  it("lets the persona open the sidebar's Apps, with no App mounted and beside one", async () => {
    const { manager, executeTool } = partsServer();
    const ctx = await createBrowserSessionContext({ mcpClientManager: manager, logScope: "sessionSimulation" });
    try {
      await ctx.startWorkspace(WORKSPACE);
      expect(ctx.mountedWidgetToolName).toBeNull();
      const controls = await ctx.listPersonaAppControls();
      expect(controls).toEqual([
        { toolCallId: expect.any(String), role: "button", name: "Parts library", scope: "host" },
        { toolCallId: expect.any(String), role: "menuitem", name: "Part details", scope: "host" },
      ]);

      expect(await ctx.clickPersonaAppControl(controls[0]!)).toMatchObject({ ok: true });
      expect(executeTool).toHaveBeenCalledExactlyOnceWith("parts", "library", {}, expect.anything());
      expect(ctx.mountedWidgetToolName).toBe("library");
      expect(ctx.browserInteractionSteps.at(-1)).toMatchObject({
        actor: "persona", action: "left_click", ok: true,
        target: { scope: "host", role: "button", name: "Parts library" },
      });

      // With an App showing, its own controls come first, then the entries,
      // less the one that opened it, which would only show it again.
      const beside = await ctx.listPersonaAppControls();
      expect(beside.map(({ name }) => name)).toEqual(["Reserve seat", "Back to chat", "Part details"]);
      expect(await ctx.clickPersonaAppControl(beside.find(({ name }) => name === "Part details")!))
        .toMatchObject({ ok: true });
      expect(executeTool).toHaveBeenLastCalledWith("parts", "details", expect.anything(), expect.anything());
      expect(ctx.mountedWidgetToolName).toBe("details");
      // The library's entry is back once another App shows.
      expect((await ctx.listPersonaAppControls()).map(({ name }) => name)).toContain("Parts library");
      expect((await ctx.listPersonaAppControls()).map(({ name }) => name)).not.toContain("Part details");
    } finally {
      await ctx.dispose();
    }
  }, 60_000);

  it("lets a script's host step open a sidebar App with no App mounted, without waiting for one", async () => {
    const { manager, executeTool } = partsServer();
    const ctx = await createBrowserSessionContext({ mcpClientManager: manager });
    try {
      await ctx.startWorkspace(WORKSPACE);
      const started = Date.now();
      expect(await ctx.replayInteractStep("library", {
        kind: "click", target: { scope: "host", role: { role: "button", name: "Parts library", exact: true } },
      })).toMatchObject({ ok: true });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(executeTool).toHaveBeenCalledExactlyOnceWith("parts", "library", {}, expect.anything());
      expect(ctx.mountedWidgetToolName).toBe("library");
      expect(ctx.browserInteractionSteps.at(-1)).toMatchObject({ actor: "scripted", action: "left_click", ok: true });
    } finally {
      await ctx.dispose();
    }
  }, 60_000);

  it("makes a decision on the decision page, never on the model's page", async () => {
    const { manager } = partsServer();
    let modelPage: McpAppBrowserHarness | undefined;
    const deciders: McpAppBrowserHarness[] = [];
    const render = McpAppBrowserHarness.prototype.renderWidget;
    const decide = McpAppBrowserHarness.prototype.performClientAction;
    const renderSpy = vi.spyOn(McpAppBrowserHarness.prototype, "renderWidget")
      .mockImplementation(function (this: McpAppBrowserHarness, input) {
        modelPage = this;
        return render.call(this, input);
      });
    const decideSpy = vi.spyOn(McpAppBrowserHarness.prototype, "performClientAction")
      .mockImplementation(function (this: McpAppBrowserHarness, action, signal) {
        deciders.push(this);
        return decide.call(this, action, signal);
      });
    const ctx = await createBrowserSessionContext({ mcpClientManager: manager });
    try {
      await ctx.startWorkspace({ ...WORKSPACE, hasClientDecisions: true });
      await ctx.renderPinnedToolResult({ toolCallId: "app", toolName: "library", serverId: "parts", toolInput: {}, output: {} });
      expect(ctx.mountedWidgetToolName).toBe("library");

      await ctx.performClientAction({
        control: { kind: "approval", requestId: "write-1", toolName: "save_part", input: { id: 7 } },
        expected: true,
      });
      expect(deciders).toHaveLength(1);
      expect(deciders[0]).not.toBe(modelPage);
      const page = modelPage!["page"]!;
      expect(await page.evaluate(() => "__mcpjamClientControls" in globalThis)).toBe(false);
      expect(await page.getByRole("region", { name: "Pending client action" }).count()).toBe(0);
      // The decision page shows the conversation only: no App and no sidebar.
      const decisionPage = deciders[0]!["page"]!;
      expect(await decisionPage.getByRole("complementary", { name: "App sidebar" }).count()).toBe(0);
      expect(await decisionPage.locator("iframe").count()).toBe(0);
    } finally {
      try {
        await ctx.dispose();
      } finally {
        renderSpy.mockRestore();
        decideSpy.mockRestore();
      }
    }
  }, 60_000);
});
