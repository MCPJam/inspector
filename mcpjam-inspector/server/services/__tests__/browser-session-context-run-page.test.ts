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
import { ClientPageSetupError, SHARED_ORIGIN_REFUSAL } from "../../utils/browser-harness/client-page-run.js";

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

  it("draws the client page with its switch on: a sidebar App in the side panel, a decision inert beside it", async () => {
    const { manager, executeTool } = partsServer();
    let modelPage: McpAppBrowserHarness | undefined;
    let drawnInert: boolean | undefined;
    const render = McpAppBrowserHarness.prototype.renderWidget;
    const decide = McpAppBrowserHarness.prototype.performClientAction;
    const renderSpy = vi
      .spyOn(McpAppBrowserHarness.prototype, "renderWidget")
      .mockImplementation(function (this: McpAppBrowserHarness, input) {
        modelPage = this;
        return render.call(this, input);
      });
    const decideSpy = vi
      .spyOn(McpAppBrowserHarness.prototype, "performClientAction")
      .mockImplementation(async function (
        this: McpAppBrowserHarness,
        action,
        signal,
      ) {
        // While the decision page decides, the model's page shows the card it can't use.
        const approve = modelPage!["page"]!.getByRole("button", {
          name: "Approve",
          includeHidden: true,
        });
        await approve.waitFor({ state: "attached" });
        drawnInert = await approve.evaluate(
          (button) => button.closest("[inert]") !== null,
        );
        return decide.call(this, action, signal);
      });
    const ctx = await createBrowserSessionContext({
      mcpClientManager: manager,
      logScope: "sessionSimulation",
      clientPage: true,
      getWorkspacePresentation: () => ({
        messages: [{ role: "user", text: "Open the parts library" }],
      }),
    });
    try {
      await ctx.startWorkspace({ ...WORKSPACE, hasClientDecisions: true });
      const [library] = await ctx.listPersonaAppControls();
      expect(await ctx.clickPersonaAppControl(library!)).toMatchObject({
        ok: true,
      });
      expect(executeTool).toHaveBeenCalledExactlyOnceWith(
        "parts",
        "library",
        {},
        expect.anything(),
      );
      const page = modelPage!["page"]!;
      expect(
        await page
          .getByRole("region", { name: "Conversation" })
          .getByText("Open the parts library")
          .count(),
      ).toBe(1);
      expect(
        await page
          .getByRole("tablist", { name: "Side panel" })
          .getByRole("tab", { name: "library" })
          .count(),
      ).toBe(1);
      // The persona reads the App's own controls inside its sandbox proxy.
      expect(
        (await ctx.listPersonaAppControls()).map(({ name }) => name),
      ).toEqual(["Reserve seat", "Part details"]);

      await ctx.performClientAction({
        control: {
          kind: "approval",
          requestId: "write-1",
          toolName: "save_part",
          input: { id: 7 },
        },
        expected: true,
      });
      expect(drawnInert).toBe(true);
      await vi.waitFor(async () =>
        expect(
          await page
            .getByRole("button", { name: "Approve", includeHidden: true })
            .count(),
        ).toBe(0),
      );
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

/** A refused call whose result asks the person to sign in. */
const CHALLENGED = {
  toolCallId: "call-3", toolName: "list_orders", serverId: "parts", isError: true, stepIndex: 0, promptIndex: 0,
  output: undefined,
  rawResult: {
    isError: true,
    content: [{ type: "text", text: "Sign in to see your orders." }],
    _meta: { "mcp/www_authenticate": ['Bearer error="invalid_token", error_description="Sign in to Parts"'] },
  },
};
// A client that prompts for a sign-in a tool result asks for, as ChatGPT does.
const PROMPTING = { ...WORKSPACE, host: { hostStyle: "chatgpt", mcpProfile: { toolResultAuthChallenge: "prompt" } } };

describe.skipIf(!HAS_CHROMIUM)("a server's sign-in and a task's input on the run page", () => {
  it("shows the client's card for a call the server refused, and the persona answers it from its controls", async () => {
    const { manager, executeTool } = partsServer();
    let modelPage: McpAppBrowserHarness | undefined;
    const show = McpAppBrowserHarness.prototype.showClientPage;
    const showSpy = vi.spyOn(McpAppBrowserHarness.prototype, "showClientPage")
      .mockImplementation(function (this: McpAppBrowserHarness) {
        modelPage = this;
        return show.call(this);
      });
    const ctx = await createBrowserSessionContext({ mcpClientManager: manager, logScope: "sessionSimulation", clientPage: true });
    try {
      await ctx.startWorkspace(PROMPTING);
      await ctx.handleEngineToolResult(CHALLENGED);
      const page = modelPage!["page"]!;
      const card = page.getByRole("region", { name: "Sign in to Parts", includeHidden: true });
      await vi.waitFor(async () => expect(await card.count()).toBe(1));
      expect(await card.evaluate((element) => element.closest("[inert]") !== null)).toBe(true);

      const controls = await ctx.listPersonaAppControls();
      expect(controls.map(({ name, scope }) => [name, scope])).toEqual([
        ["Connect", "host"], ["Not now", "host"], ["Parts library", "host"], ["Part details", "host"],
      ]);
      expect(await ctx.clickPersonaAppControl(controls[0]!)).toMatchObject({ ok: false });
      expect(await ctx.clickPersonaAppControl(controls[1]!)).toMatchObject({ ok: true });
      expect(ctx.browserInteractionSteps.at(-1)).toMatchObject({
        actor: "persona", ok: true, target: { scope: "host", role: "button", name: "Not now" },
      });
      await vi.waitFor(async () => expect(await card.count()).toBe(0));
      expect((await ctx.listPersonaAppControls()).map(({ name }) => name)).toEqual(["Parts library", "Part details"]);
      expect(executeTool).not.toHaveBeenCalled();
    } finally {
      try {
        await ctx.dispose();
      } finally {
        showSpy.mockRestore();
      }
    }
  }, 60_000);

  it("answers a task's input on the decision page while the model's page shows it inert", async () => {
    const { manager } = partsServer();
    let modelPage: McpAppBrowserHarness | undefined;
    let drawnInert: boolean | undefined;
    const show = McpAppBrowserHarness.prototype.showClientPage;
    const decide = McpAppBrowserHarness.prototype.performClientAction;
    const showSpy = vi.spyOn(McpAppBrowserHarness.prototype, "showClientPage")
      .mockImplementation(function (this: McpAppBrowserHarness) {
        modelPage = this;
        return show.call(this);
      });
    const decideSpy = vi.spyOn(McpAppBrowserHarness.prototype, "performClientAction")
      .mockImplementation(async function (this: McpAppBrowserHarness, action, signal) {
        const asked = modelPage!["page"]!.getByText("Which city should the order ship to?");
        await asked.waitFor({ state: "attached" });
        drawnInert = await asked.evaluate((element) => element.closest("[inert]") !== null);
        return decide.call(this, action, signal);
      });
    const ctx = await createBrowserSessionContext({ mcpClientManager: manager, logScope: "sessionSimulation", clientPage: true });
    try {
      await ctx.startWorkspace({ ...WORKSPACE, hasClientDecisions: true });
      await ctx.performClientAction({
        control: {
          kind: "question",
          task: true,
          request: {
            kind: "request", rendezvousId: "task-ask", serverId: "parts", mode: "form",
            message: "Which city should the order ship to?",
            requestedSchema: { type: "object", properties: { city: { type: "string" } } },
            expiresAt: Date.now() + 30_000,
          },
        },
        expected: { action: "accept", content: { city: "Lima" } },
      });
      expect(drawnInert).toBe(true);
      expect(decideSpy.mock.contexts[0]).not.toBe(modelPage);
    } finally {
      try {
        await ctx.dispose();
      } finally {
        showSpy.mockRestore();
        decideSpy.mockRestore();
      }
    }
  }, 60_000);

  it("shows nothing new with the client page's switch off", async () => {
    const { manager } = partsServer();
    const ctx = await createBrowserSessionContext({ mcpClientManager: manager, logScope: "sessionSimulation" });
    try {
      await ctx.startWorkspace(PROMPTING);
      await ctx.handleEngineToolResult(CHALLENGED);
      expect((await ctx.listPersonaAppControls()).map(({ name }) => name)).toEqual(["Parts library", "Part details"]);
    } finally {
      await ctx.dispose();
    }
  }, 60_000);
});

describe("the run page on the client page through the browser session", () => {
  it("stops the run when the client page can't show an App, rather than show it another way", async () => {
    const { manager } = partsServer();
    const renderSpy = vi
      .spyOn(McpAppBrowserHarness.prototype, "renderWidget")
      .mockRejectedValue(new ClientPageSetupError(SHARED_ORIGIN_REFUSAL));
    const ctx = await createBrowserSessionContext({
      mcpClientManager: manager,
      clientPage: true,
    });
    try {
      await expect(
        ctx.renderPinnedToolResult({
          toolCallId: "app",
          toolName: "library",
          serverId: "parts",
          toolInput: {},
          output: {},
        }),
      ).rejects.toThrow(SHARED_ORIGIN_REFUSAL);
    } finally {
      try {
        await ctx.dispose();
      } finally {
        renderSpy.mockRestore();
      }
    }
  });
});
