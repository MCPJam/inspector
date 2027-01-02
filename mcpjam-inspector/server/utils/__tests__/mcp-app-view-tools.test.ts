import { build } from "esbuild";
import { chromium } from "playwright";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildWidgetToolVerbs } from "../../services/widget-tool-verbs.js";
import { readNativeAppHandoff } from "../harness/shared/app-handoff.js";
import { McpAppBrowserHarness } from "../mcp-app-browser-harness.js";
import { McpAppViewTools } from "../mcp-app-view-tools.js";
import { ViewReplacedError } from "../webmcp-view/action-queue.js";
import type { ViewToolsPageApi } from "../webmcp-view/view-tools-page.js";

declare global {
  interface Window {
    __mcpjamViewTools: ViewToolsPageApi;
    __mcpjamTestBridgeWait: () => Promise<void>;
    __mcpjamTestReplacementWait: () => Promise<void>;
    __mcpjamTestReplacementFinished: () => Promise<void>;
  }
}

let html: string;
let viewToolsPageScript: string;
const harnesses: McpAppBrowserHarness[] = [];
beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: `
    import { App } from '@modelcontextprotocol/ext-apps';
    const app = new App({name:'view-fixture',version:'1'});
    await app.connect();
    document.body.textContent = 'Board';
    if (document.modelContext) await document.modelContext.registerTool({
      name:'move',description:'Move',inputSchema:{type:'object',properties:{move:{type:'string'},delay:{type:'number'},hang:{type:'boolean'},oversize:{type:'boolean'}},required:['move']},
      execute: async (input, {signal}) => {
        if(input.hang) return new Promise(()=>{});
        if(input.delay) await new Promise(resolve => setTimeout(resolve,input.delay));
        await app.callServerTool({name:'record',arguments:{move:input.move}});
        if (input.oversize) {
          await app.sendMessage({role:'user',content:[{type:'text',text:'App follow-up'}]}).catch(error => {
            if (app.getHostCapabilities()?.message) throw error;
          });
          return {move:'x'.repeat(256 * 1024)};
        }
        return {move:input.move};
      }
    });`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  html = `<html><head></head><body><script type="module">${bundle.outputFiles[0].text}</script></body></html>`;
  const pageApiBundle = await build({
    stdin: {
      contents: `import { createViewToolsPage } from "./server/utils/webmcp-view/view-tools-page.ts"; createViewToolsPage();`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
  });
  viewToolsPageScript = pageApiBundle.outputFiles[0]!.text;
}, 60000);
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose();
});

function fixture(enabled = true, allowMessages = true) {
  const calls: string[] = [];
  const followUps: string[] = [];
  const harness = new McpAppBrowserHarness({
    enableViewTools: enabled,
    ...(allowMessages ? {} : { hostCapabilities: { serverTools: {} } }),
    onFollowUp: async (text) => { followUps.push(text); },
    getWorkspacePresentation: () => ({ hostStyle: "chatgpt" }),
    readResource: async () => ({ contents: [] }),
    callTool: async (_server, _name, args) => {
      calls.push(String(args.move));
      return { content: [] };
    },
    budgets: {
      paintTimeoutMs: 1000,
      renderTimeoutMs: 3000,
      settleTimeoutMs: 500,
    },
  });
  harnesses.push(harness);
  const render = (id: string) =>
    harness.renderWidget({
      toolCallId: id,
      toolName: "board",
      serverId: "server",
      html,
      keepMounted: true,
    });
  return { harness, calls, followUps, render };
}
describe("harness view tools", () => {
  it("lists, validates, executes and attributes real view tools", async () => {
    const { harness, calls, render } = fixture();
    expect((await render("A")).status).toBe("rendered");
    expect(
      (await harness.viewTools.list())?.tools.map((tool) => tool.name),
    ).toEqual(["move"]);
    await expect(harness.viewTools.call("A", "move", {})).rejects.toThrow(
      "arguments",
    );
    expect(calls).toEqual([]);
    const privateMove = "private-view-tool-payload";
    const result = await harness.viewTools.call("A", "move", { move: privateMove });
    expect(result.structuredContent).toEqual({ move: privateMove });
    expect(calls).toEqual([privateMove]);
    const observed = await render("A");
    expect(observed.pluginWorkspace?.events.filter((event) => event.kind === "call-completed")).toHaveLength(2);
    expect(JSON.stringify(observed.pluginWorkspace)).not.toMatch(/view-fixture|move|record/);
    expect(JSON.stringify(observed.pluginWorkspace)).not.toContain(privateMove);
    expect(calls).toEqual([privateMove]);
    expect(harness.viewTools.drainRecords()).toMatchObject([
      {
        viewId: "A",
        rawName: "move",
        ok: true,
        widgetToolCalls: [{ name: "record" }],
      },
    ]);
  }, 30000);
  it.each([true, false])("keeps an admitted App message when the result is oversized (admitted: %s)", async (allowMessages) => {
    const { harness, calls, followUps, render } = fixture(true, allowMessages);
    expect((await render("A")).status).toBe("rendered");
    const execute = buildWidgetToolVerbs(() => harness, true).widget_call_tool.execute!;
    const call = () => execute({
      viewId: "A", name: "move", arguments: { move: "once", oversize: true },
    }, { toolCallId: "call", messages: [], context: undefined });
    expect(readNativeAppHandoff(await call())).toEqual({
      queued: allowMessages,
      result: {
        isError: true,
        content: [{ type: "text", text: expect.stringMatching(/256 KiB|limit/i) }],
      },
    });
    expect(harness.viewTools.drainRecords()).toMatchObject([{ ok: false, followUps }]);
    expect(followUps).toEqual(allowMessages ? ["App follow-up"] : []);
    await render("B");
    await expect(call()).rejects.toThrow("replaced");
    expect(calls).toEqual(["once"]);
  }, 30_000);
  it("serializes two calls and refuses old views after replacement", async () => {
    const { harness, calls, render } = fixture();
    await render("A");
    await harness.viewTools.list();
    await Promise.all([
      harness.viewTools.call("A", "move", { move: "first", delay: 100 }),
      harness.viewTools.call("A", "move", { move: "second" }),
    ]);
    expect(calls).toEqual(["first", "second"]);
    const records = harness.viewTools.drainRecords();
    expect(
      records.map((record) =>
        record.widgetToolCalls.map((call) => call.args.move),
      ),
    ).toEqual([["first"], ["second"]]);
    await render("B");
    await expect(
      harness.viewTools.call("A", "move", { move: "stale" }),
    ).rejects.toThrow("replaced");
    expect(calls).toEqual(["first", "second"]);
  }, 30000);
  it("defers a listing invalidated before the replacement mounts", async () => {
    const { harness, render } = fixture();
    await render("A");
    const listing = harness.viewTools.list();
    const replacement = render("B");

    await expect(listing).rejects.toBeInstanceOf(ViewReplacedError);
    expect((await replacement).status).toBe("rendered");
    expect((await harness.viewTools.list())?.viewId).toBe("B");
  }, 30000);
  it("classifies only a replaced page target and preserves other page failures", async () => {
    const browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const page = await browser.newPage();
      await page.setContent(`<script>${viewToolsPageScript}</script>`);
      const createTools = (
        mount: () => { viewId: string; serverId: string } | null,
        dismiss: (viewId: string) => Promise<void> = async () => {},
      ) =>
        new McpAppViewTools({
          enabled: true,
          page: () => page,
          mount,
          dismiss,
          beginAction: () => {},
          drain: async () => ({ widgetToolCalls: [], followUps: [] }),
        });

      let replacementReads = 0;
      const replacementTools = createTools(() => {
        replacementReads++;
        return {
          viewId: replacementReads < 3 ? "A" : "B",
          serverId: "server",
        };
      });
      await expect(replacementTools.list()).rejects.toBeInstanceOf(
        ViewReplacedError,
      );

      let closedReads = 0;
      const closedTools = createTools(() => {
        closedReads++;
        return closedReads < 3 ? { viewId: "A", serverId: "server" } : null;
      });
      await expect(closedTools.list()).rejects.not.toBeInstanceOf(
        ViewReplacedError,
      );

      let releaseReplacement!: () => void;
      const replacementGate = new Promise<void>((resolve) => {
        releaseReplacement = resolve;
      });
      let signalReplacementStarted!: () => void;
      const replacementStarted = new Promise<void>((resolve) => {
        signalReplacementStarted = resolve;
      });
      let signalReplacementFinished!: () => void;
      const replacementFinished = new Promise<void>((resolve) => {
        signalReplacementFinished = resolve;
      });
      await page.exposeFunction("__mcpjamTestReplacementWait", async () => {
        signalReplacementStarted();
        await replacementGate;
      });
      await page.exposeFunction("__mcpjamTestReplacementFinished", () => {
        signalReplacementFinished();
      });
      await page.evaluate(() => {
        window.__mcpjamViewTools.list = async () => {
          await window.__mcpjamTestReplacementWait();
          await window.__mcpjamTestReplacementFinished();
          return { kind: "result", result: { tools: [] } };
        };
      });
      let currentView = "A";
      const dismissed: string[] = [];
      const interruptedTools = createTools(
        () => ({ viewId: currentView, serverId: "server" }),
        async (viewId) => {
          dismissed.push(viewId);
        },
      );
      const interruptedListing = interruptedTools.list();
      await replacementStarted;
      currentView = "B";
      interruptedTools.invalidate("replaced");
      await expect(interruptedListing).rejects.toBeInstanceOf(ViewReplacedError);
      releaseReplacement();
      await replacementFinished;
      expect(dismissed).toEqual([]);

      let releaseList!: () => void;
      const blocked = new Promise<void>((resolve) => {
        releaseList = resolve;
      });
      let signalListStarted!: () => void;
      const listStarted = new Promise<void>((resolve) => {
        signalListStarted = resolve;
      });
      await page.exposeFunction("__mcpjamTestBridgeWait", async () => {
        signalListStarted();
        await blocked;
      });
      await page.evaluate(() => {
        window.__mcpjamViewTools.list = async () => {
          await window.__mcpjamTestBridgeWait();
          throw new Error("browser bridge failed");
        };
      });
      currentView = "A";
      const unrelatedTools = createTools(
        () => ({ viewId: currentView, serverId: "server" }),
        async (viewId) => {
          dismissed.push(viewId);
        },
      );
      const unrelatedListing = unrelatedTools.list();
      await listStarted;
      currentView = "B";
      releaseList();
      await expect(unrelatedListing).rejects.toThrow(
        "page.evaluate: Error: browser bridge failed",
      );
      expect(dismissed).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30000);
  it("rejects in-flight work when a replacement mounts and keeps its results separate", async () => {
    const { harness, calls, render } = fixture();
    await render("A");
    await harness.viewTools.list();
    const outcome = harness.viewTools.call("A", "move", { move: "old", delay: 500 }).catch(error => error);
    await new Promise(resolve => setTimeout(resolve, 50));
    await render("B");
    expect(await outcome).toBeInstanceOf(Error);
    expect((await harness.viewTools.list())?.viewId).toBe("B");
    await harness.viewTools.call("B", "move", { move: "new" });
    expect(calls).toEqual(["new"]);
  }, 30000);
  it("aborts a hung handler, dismisses its view and settles the caller", async () => {
    const { harness, render } = fixture();
    await render("A");
    await harness.viewTools.list();
    const controller = new AbortController();
    const call = harness.viewTools.call(
      "A",
      "move",
      { move: "e4", hang: true },
      controller.signal,
    );
    setTimeout(() => controller.abort(new Error("cancelled")), 100);
    await expect(call).rejects.toThrow("cancelled");
    expect(harness.getMountedWidgetId()).toBeNull();
  }, 30000);
  it("keeps the non-opted-in harness without view tools", async () => {
    const { harness, render } = fixture(false);
    await render("A");
    expect(await harness.viewTools.list()).toBeNull();
    expect(harness.viewTools.available).toBe(false);
  }, 30000);
});
