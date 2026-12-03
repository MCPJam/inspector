import { jsonSchema, type ToolSet } from "ai";
import { build } from "esbuild";
import { MCPClientManager } from "@mcpjam/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  createPersonaClientDriver,
  createPersonaWidgetToolCallPolicy,
} from "../sessionSimulation/persona-client-driver.js";
import { createBrowserSessionContext } from "../browser-session-context.js";
import {
  isChromiumInstalled,
  McpAppBrowserHarness,
} from "../../utils/mcp-app-browser-harness.js";
import { COMPUTER_CLICK_WIDGET } from "../../utils/harness/__tests__/fixtures/native-mounted-harness.js";

const HAS_CHROMIUM = await isChromiumInstalled();

describe("BrowserSession mounted App action boundary", () => {
  it.skipIf(!HAS_CHROMIUM)(
    "does not dispatch after approval when another App becomes active",
    async () => {
      const bundle = await build({
        stdin: {
          contents: COMPUTER_CLICK_WIDGET,
          sourcefile: "mounted-action.tsx",
          loader: "tsx",
          resolveDir: process.cwd(),
        },
        bundle: true,
        write: false,
        platform: "browser",
        format: "iife",
        logLevel: "silent",
      });
      const html = `<!doctype html><html><body><script>${bundle.outputFiles[0]!.text}</script></body></html>`;
      const controller = new AbortController();
      let resolveApprovalStarted!: () => void;
      const approvalStarted = new Promise<void>((resolve) => {
        resolveApprovalStarted = resolve;
      });
      let releaseApproval!: (response: string) => void;
      const heldApproval = new Promise<string>((resolve) => {
        releaseApproval = resolve;
      });
      const execute = vi.fn(async () => ({
        content: [{ type: "text" as const, text: "executed" }],
      }));
      const tools = {
        effectful: {
          inputSchema: jsonSchema({ type: "object" }),
          needsApproval: true,
          execute,
        },
      } satisfies ToolSet;
      Object.assign(tools.effectful, {
        _serverId: "srv-a",
        _mcpToolName: "effectful",
      });
      const dispatch = vi.fn(async () => ({
        content: [{ type: "text" as const, text: "dispatched" }],
      }));
      const driver = createPersonaClientDriver({
        choose: async () => {
          resolveApprovalStarted();
          return heldApproval;
        },
        turnSignal: () => controller.signal,
      });
      const policy = createPersonaWidgetToolCallPolicy({
        tools,
        selectedServerIds: ["srv-a"],
        driver,
        requireToolApproval: true,
        turnSignal: () => controller.signal,
      });
      const metadata = { ui: { resourceUri: "ui://mounted-action" } };
      const manager = new MCPClientManager();
      const executeTool = vi.spyOn(manager, "executeTool").mockResolvedValue({
        content: [{ type: "text", text: "unexpected fallback dispatch" }],
      });
      vi.spyOn(manager, "getAllToolsMetadata").mockReturnValue({
        open_app_a: metadata,
        open_app_b: metadata,
      });
      vi.spyOn(manager, "readResource").mockResolvedValue({
        contents: [
          {
            uri: "ui://mounted-action",
            mimeType: "text/html",
            text: html,
          },
        ],
      });
      vi.spyOn(manager, "listTools").mockResolvedValue({
        tools: [{ name: "effectful", inputSchema: { type: "object" } }],
      });
      const originalRenderWidget = McpAppBrowserHarness.prototype.renderWidget;
      let harness: McpAppBrowserHarness | undefined;
      const renderWidget = vi
        .spyOn(McpAppBrowserHarness.prototype, "renderWidget")
        .mockImplementation(function (this: McpAppBrowserHarness, input) {
          harness = this;
          return originalRenderWidget.call(this, input);
        });
      const context = await createBrowserSessionContext({
        mcpClientManager: manager,
        callWidgetTool: (serverId, toolName, input, isCurrentView) =>
          policy(serverId, toolName, input, dispatch, isCurrentView),
        enableViewTools: true,
        logScope: "sessionSimulation",
      });
      let action: ReturnType<typeof context.clickPersonaAppControl> | undefined;

      try {
        await context.startWorkspace({ servers: [], discoverApps: false });
        await context.renderPinnedToolResult({
          toolCallId: "app-a",
          toolName: "open_app_a",
          serverId: "srv-a",
          toolInput: {},
          output: {},
        });
        await context.renderPinnedToolResult({
          toolCallId: "app-b",
          toolName: "open_app_b",
          serverId: "srv-a",
          toolInput: {},
          output: {},
        });

        expect(harness).toBeDefined();
        expect(await harness!.showMountedApp("app-a")).toBe(true);
        const submit = (await context.listPersonaAppControls()).find(
          ({ role, name }) => role === "button" && name === "Submit",
        );
        expect(submit).toBeDefined();

        action = context.clickPersonaAppControl(submit!, controller.signal);
        await approvalStarted;
        expect(await harness!.showMountedApp("app-b")).toBe(true);
        expect(harness!.getMountedWidgetId()).toBe("app-b");
        releaseApproval('{"action":"approve"}');
        await action;

        expect(dispatch).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(executeTool).not.toHaveBeenCalled();
      } finally {
        releaseApproval('{"action":"approve"}');
        controller.abort();
        try {
          if (action) await action;
        } finally {
          try {
            await context.dispose();
          } finally {
            renderWidget.mockRestore();
          }
        }
      }
    },
    60_000,
  );
});
