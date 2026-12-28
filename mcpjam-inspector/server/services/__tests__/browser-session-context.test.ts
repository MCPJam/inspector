/**
 * browser-session-context.test.ts — shared browser session context.
 *
 * Covers the attachment surface every "mock a user session" runner (eval
 * iterations, synthetic scenario sessions) wires into its turn driver:
 * Computer Use tool construction (wire format), the advertised-tool gate,
 * both render hooks (engine `onToolResult` + local AI-SDK
 * `onToolResultChunk`), input caching, prompt-index stamping, incremental
 * artifact draining, and disposal.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PluginWorkspaceRecorder } from "../../utils/plugin-workspace-recorder.js";
import { ViewReplacedError } from "../../utils/webmcp-view/action-queue.js";
import {
  NATIVE_APP_HANDOFF,
  readNativeAppHandoff,
} from "../../utils/harness/shared/app-handoff.js";

const renderMcpAppToolResult = vi.fn();
const isRenderableMcpAppTool = vi.fn();

vi.mock("../../utils/mcp-app-render-observation", () => ({
  renderMcpAppToolResult: async (...args: unknown[]) => {
    const result = await renderMcpAppToolResult(...args);
    const params = args[0] as {
      harness?: { onFollowUp?: (text: string) => Promise<void> | void };
    };
    if (result && typeof result === "object" && "followUps" in result && Array.isArray(result.followUps)) {
      for (const text of result.followUps) {
        if (typeof text === "string") await params.harness?.onFollowUp?.(text);
      }
    }
    return result;
  },
  isRenderableMcpAppTool: (...args: unknown[]) =>
    isRenderableMcpAppTool(...args),
}));

// Capability lookup is network-backed (OpenRouter catalog) — stub it. Claude
// ids never reach it (offline fast path); the default `false` preserves the
// "no computer tools" behavior for unknown drivers.
const modelSupportsComputerUse = vi.fn();

vi.mock("../../utils/model-capabilities", () => ({
  modelSupportsComputerUse: (...args: unknown[]) =>
    modelSupportsComputerUse(...args),
}));

const harnessInstances: Array<{
  getMountedWidgetId: ReturnType<typeof vi.fn>;
  viewTools: {
    list: ReturnType<typeof vi.fn>;
    call: ReturnType<typeof vi.fn>;
    callForCheck: ReturnType<typeof vi.fn>;
    available: boolean;
  };
  dismissWidget: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  executeAction: ReturnType<typeof vi.fn>;
  waitForFollowUpReceipts: ReturnType<typeof vi.fn>;
  // Delegates to the shared `runScriptedStepImpl` rather than being its own
  // mock, so a test can set a scripted verdict BEFORE the render that creates
  // this instance.
  runScriptedStep: (...args: unknown[]) => unknown;
  getRecordingStartedAt: ReturnType<typeof vi.fn>;
  captureSnapshot: ReturnType<typeof vi.fn>;
  visibleHostAppControl: ReturnType<typeof vi.fn>;
  captureLiveThumbnail?: ReturnType<typeof vi.fn>;
}> = [];

// Shared across all (lazily-created) harness instances so a test can control a
// scripted step's pass/fail BEFORE the render that creates the harness.
const runScriptedStepImpl = vi.fn();

vi.mock("../../utils/mcp-app-browser-harness", async () => {
  const actual = await vi.importActual<
    typeof import("../../utils/mcp-app-browser-harness")
  >("../../utils/mcp-app-browser-harness");
  return {
    ...actual,
    McpAppBrowserHarness: vi.fn().mockImplementation(function (options: {
      onFollowUp?: (text: string) => Promise<void> | void;
    }) {
      const instance = {
        onFollowUp: options.onFollowUp,
        getModelContexts: () => [{ content: [{ type: "text", text: "context marker" }] }],
        getMountedWidgetId: vi.fn().mockReturnValue(null),
        viewTools: {
          list: vi.fn().mockResolvedValue(null),
          call: vi.fn(),
          callForCheck: vi.fn(),
          available: false,
        },
        dismissWidget: vi.fn().mockResolvedValue(undefined),
        dispose: vi.fn().mockResolvedValue(undefined),
        waitForFollowUpReceipts: vi.fn().mockResolvedValue(undefined),
        showWorkspace: vi.fn().mockResolvedValue(undefined),
        hasRetainedAppCapacity: vi.fn().mockReturnValue(true),
        showMountedApp: vi.fn().mockResolvedValue(true),
        isWidgetMounted: vi.fn().mockReturnValue(true),
        executeAction: vi.fn(),
        captureSnapshot: vi.fn(),
        visibleHostAppControl: vi.fn().mockResolvedValue(undefined),
        workspaceEntries: vi.fn().mockReturnValue([]),
        runScriptedStep: async (...args: unknown[]) => {
          const result = await runScriptedStepImpl(...args);
          if (result && typeof result === "object" && "followUps" in result && Array.isArray(result.followUps)) {
            for (const text of result.followUps) {
              if (typeof text === "string") await options.onFollowUp?.(text);
            }
          }
          return result;
        },
        // Recording-start origin for `videoOffsetMs`. Null (no recording) is
        // the default, matching a harness that never launched Chromium.
        getRecordingStartedAt: vi.fn().mockReturnValue(null),
      };
      harnessInstances.push(instance);
      return instance;
    }),
  };
});

import {
  createBrowserSessionContext,
  boundFollowUpsForArtifact,
} from "../browser-session-context";
import { MCPClientManager } from "@mcpjam/sdk";
import { McpAppBrowserHarness, type WidgetToolCall } from "../../utils/mcp-app-browser-harness";
import type { LiveBrowserFrame } from "@/shared/browser-live-frame";

const CLAUDE_MODEL = "claude-haiku-4-5";
const NON_CLAUDE_MODEL = "gpt-5-mini";

function stubManager() {
  return {
    executeTool: vi.fn(),
    getAllToolsMetadata: vi.fn().mockReturnValue({}),
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  harnessInstances.length = 0;
  isRenderableMcpAppTool.mockReturnValue(false);
  modelSupportsComputerUse.mockResolvedValue(false);
  // Default: every scripted step passes; failure tests override.
  runScriptedStepImpl.mockResolvedValue({
    ok: true,
    widgetToolCalls: [],
    followUps: [],
    elapsedMs: 1,
  });
});

it.each([undefined, true, false])("gates eval context at the next turn with delivery %s", async (contextDelivery) => {
  const ctx = await createBrowserSessionContext({
    model: CLAUDE_MODEL,
    enableComputerUse: true,
    mcpClientManager: new MCPClientManager(),
    hostCapabilities: { updateModelContext: {} },
    contextDelivery,
  });
  try {
    const options = vi.mocked(McpAppBrowserHarness).mock.calls[0][0];
    expect(options.hostCapabilities).toEqual({ updateModelContext: {} });
    if (contextDelivery === false) expect(ctx.getModelContext()).toBeUndefined();
    else expect(JSON.stringify(ctx.getModelContext())).toContain("context marker");
    // Only context that was sent is recorded for the checks and the judge.
    expect(ctx.viewContext).toEqual(contextDelivery === false ? [] : [{ promptIndex: 0, text: "context marker" }]);
  } finally {
    await ctx.dispose();
  }
});

it("forwards profile capabilities and reads through the session manager", async () => {
  const manager = new MCPClientManager();
  const read = vi.spyOn(manager, "readResource").mockResolvedValue({ contents: [] });
  const caps = { serverResources: {}, serverTools: {} };
  const ctx = await createBrowserSessionContext({
    model: CLAUDE_MODEL,
    enableComputerUse: true,
    mcpClientManager: manager,
    hostCapabilities: caps,
  });
  const options = vi.mocked(McpAppBrowserHarness).mock.calls[0][0];
  expect(options.hostCapabilities).toBe(caps);
  await options.readResource?.("box-origin", { uri: "box://fixture/document" });
  expect(read).toHaveBeenCalledWith("box-origin", { uri: "box://fixture/document" });
  await ctx.dispose();
});

it("opens only an admitted launcher and coalesces a second open into a tab selection", async () => {
  const manager = new MCPClientManager();
  const meta = { ui: { resourceUri: "ui://library" }, "openai/ui": { entrypoints: [{ type: "global" }] } };
  const tool = { name: "library", inputSchema: { type: "object" as const }, _meta: meta };
  vi.spyOn(manager, "listTools").mockResolvedValue({ tools: [tool] });
  vi.spyOn(manager, "getAllToolsMetadata").mockReturnValue({ library: meta });
  const execute = vi.spyOn(manager, "executeTool").mockResolvedValue({ content: [{ type: "text", text: "Ready" }] });
  isRenderableMcpAppTool.mockReturnValue(true);
  renderMcpAppToolResult.mockImplementation(async ({ toolCallId, toolName, serverId }) => ({
    toolCallId, toolName, serverId, ts: Date.now(), elapsedMs: 4, status: "rendered",
  }));

  const ctx = await createBrowserSessionContext({ model: CLAUDE_MODEL, mcpClientManager: manager });
  try {
    await ctx.startWorkspace({ host: { hostStyle: "chatgpt" }, servers: [{ id: "allowed", name: "Parts" }], discoverApps: true });
    const [{ onWorkspaceIntent }] = vi.mocked(McpAppBrowserHarness).mock.calls[0];
    const intent = { kind: "open-app", serverId: "allowed", toolName: "library", entrypoint: "global" } as const;
    await onWorkspaceIntent?.({ ...intent, serverId: "outside" });
    await expect(onWorkspaceIntent?.({ ...intent, toolName: "unlisted" })).rejects.toThrow(/unavailable/);
    expect(execute).not.toHaveBeenCalled();
    await Promise.all([onWorkspaceIntent?.(intent), onWorkspaceIntent?.(intent)]);
    expect(execute).toHaveBeenCalledOnce();
    expect(renderMcpAppToolResult).toHaveBeenCalledOnce();
    expect(ctx.drainNewArtifacts().observations).toEqual([expect.objectContaining({ toolName: "library", status: "rendered" })]);
  } finally {
    await ctx.dispose();
  }
});

describe("opening an App for an eval step", () => {
  const meta = {
    ui: { resourceUri: "ui://library" },
    "openai/ui": { entrypoints: [{ type: "global" }, { type: "thread" }] },
  };
  async function workspace(entrypoints: Array<{ type: string }>, discoverApps = true) {
    const manager = new MCPClientManager();
    const tool = {
      name: "library", inputSchema: { type: "object" as const },
      _meta: { ...meta, "openai/ui": { entrypoints } },
    };
    vi.spyOn(manager, "listTools").mockResolvedValue({ tools: [tool] });
    vi.spyOn(manager, "getAllToolsMetadata").mockReturnValue({ library: tool._meta });
    const execute = vi.spyOn(manager, "executeTool");
    isRenderableMcpAppTool.mockReturnValue(true);
    renderMcpAppToolResult.mockImplementation(async ({ toolCallId, toolName, serverId }) => ({
      toolCallId, toolName, serverId, ts: Date.now(), elapsedMs: 4, status: "rendered",
    }));
    const policy = vi.fn(async (_serverId: string, name: string): Promise<unknown> =>
      ({ content: [{ type: "text", text: `${name} ready` }] }));
    const ctx = await createBrowserSessionContext({ mcpClientManager: manager, callWidgetTool: policy });
    await ctx.startWorkspace({ host: { hostStyle: "chatgpt" }, servers: [{ id: "parts", name: "Parts" }], discoverApps });
    return { ctx, execute, policy };
  }
  const intent = (entrypoint: "global" | "thread") =>
    ({ kind: "open-app", serverId: "parts", toolName: "library", entrypoint }) as const;

  it.each(["global", "thread"] as const)(
    "opens it from the %s entry point through the run's tool policy and resolves once it mounts",
    async (entrypoint) => {
      const { ctx, execute, policy } = await workspace([{ type: entrypoint }]);
      try {
        expect(ctx.appCatalog?.servers[0]?.entries).toEqual([
          expect.objectContaining({ kind: entrypoint, toolName: "library" }),
        ]);
        const calls: unknown[] = [];
        const id = await ctx.openApp(intent(entrypoint), (call) => calls.push(call));
        expect(policy).toHaveBeenCalledExactlyOnceWith("parts", "library", {});
        expect(execute).not.toHaveBeenCalled();
        expect(calls).toEqual([{ toolCallId: id, arguments: {}, result: { content: [{ type: "text", text: "library ready" }] } }]);
        expect(renderMcpAppToolResult).toHaveBeenCalledWith(expect.objectContaining({ toolCallId: id, entrypoint, keepMounted: true }));
        expect(ctx.widgetRenderObservations).toEqual([expect.objectContaining({ toolCallId: id, status: "rendered" })]);
      } finally {
        await ctx.dispose();
      }
      expect(ctx.appCatalog).toBeUndefined();
    },
  );

  it("refuses an entry point the tool doesn't declare without calling it", async () => {
    const { ctx, policy } = await workspace([{ type: "global" }]);
    try {
      await expect(ctx.openApp(intent("thread"))).rejects.toThrow("This App is unavailable.");
      expect(policy).not.toHaveBeenCalled();
      expect(renderMcpAppToolResult).not.toHaveBeenCalled();
    } finally {
      await ctx.dispose();
    }
  });

  it("lists no Apps and opens none while plugin extensions are off", async () => {
    const { ctx, policy } = await workspace([{ type: "global" }], false);
    try {
      expect(ctx.appCatalog).toBeUndefined();
      await expect(ctx.openApp(intent("global"))).rejects.toThrow("This App is unavailable.");
      expect(policy).not.toHaveBeenCalled();
    } finally {
      await ctx.dispose();
    }
  });

  it("shows no App whose opening call the run's tool policy blocked", async () => {
    const { ctx, policy } = await workspace([{ type: "global" }]);
    policy.mockResolvedValueOnce({ content: [{ type: "text", text: "Call blocked by tool policy: denyList" }], mcpjamPolicyBlock: true });
    try {
      await expect(ctx.openApp(intent("global"))).rejects.toThrow("The tool policy blocked this App's tool. Allow it in the tool policy to open the App.");
      expect(renderMcpAppToolResult).not.toHaveBeenCalled();
    } finally {
      await ctx.dispose();
    }
  });
});

describe("boundFollowUpsForArtifact (R1 durable-artifact bounds)", () => {
  it("passes short follow-ups through unchanged", () => {
    expect(boundFollowUpsForArtifact(["Show my cart"])).toEqual([
      "Show my cart",
    ]);
  });

  it("caps the number of follow-ups per step at 10", () => {
    const many = Array.from({ length: 25 }, (_, i) => `msg ${i}`);
    expect(boundFollowUpsForArtifact(many)).toHaveLength(10);
  });

  it("truncates an over-long follow-up string", () => {
    const huge = "x".repeat(10_000);
    const [bounded] = boundFollowUpsForArtifact([huge]);
    expect(bounded.length).toBe(5_000);
  });
});

describe("createBrowserSessionContext — Computer Use surface", () => {
  // Computer Use is OPT-IN (default off, reserved for session simulation). These
  // tests pass `enableComputerUse: true` to exercise the capability machinery.
  it("stays off by default (no opt-in) even for a capable driver", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      mcpClientManager: stubManager(),
    });

    expect(ctx.computerUseSupported).toBe(false);
    expect(ctx.computerUseVersion).toBeNull();
    expect(ctx.computerWidgetTools).toEqual({});
    expect(ctx.prepareAdvertisedTools).toBeUndefined();
  });

  it("builds wire-format computer tools + gate for Claude drivers", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });

    expect(ctx.computerUseSupported).toBe(true);
    expect(ctx.computerUseVersion).toBe("20250124");
    // Claude ids resolve offline — the catalog lookup is never consulted.
    expect(modelSupportsComputerUse).not.toHaveBeenCalled();
    expect(Object.keys(ctx.computerWidgetTools).sort()).toEqual([
      "computer",
      "finish_widget",
    ]);
    // Wire format: NOT the provider-defined factory output.
    expect(
      (ctx.computerWidgetTools.computer as { id?: string }).id
    ).toBeUndefined();
    expect(ctx.prepareAdvertisedTools).toBeDefined();
  });

  it("builds no computer tools and no gate for capability-less drivers", async () => {
    const ctx = await createBrowserSessionContext({
      model: NON_CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });

    expect(ctx.computerUseSupported).toBe(false);
    expect(ctx.computerUseVersion).toBeNull();
    expect(ctx.computerWidgetTools).toEqual({});
    expect(ctx.prepareAdvertisedTools).toBeUndefined();
    // No harness eagerly constructed either.
    expect(harnessInstances).toHaveLength(0);
  });

  it("builds computer tools for non-Claude drivers with vision + tool calling", async () => {
    modelSupportsComputerUse.mockResolvedValue(true);
    const ctx = await createBrowserSessionContext({
      model: NON_CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });

    expect(modelSupportsComputerUse).toHaveBeenCalledWith(NON_CLAUDE_MODEL);
    expect(ctx.computerUseSupported).toBe(true);
    // No provider-native version — wire format doesn't need one.
    expect(ctx.computerUseVersion).toBeNull();
    expect(Object.keys(ctx.computerWidgetTools).sort()).toEqual([
      "computer",
      "finish_widget",
    ]);
    expect(ctx.prepareAdvertisedTools).toBeDefined();
    expect(harnessInstances).toHaveLength(1);
  });

  it("gate hides computer tools until a widget is mounted, then reveals", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });
    const harness = harnessInstances[0]!;
    const names = ["search", "computer", "finish_widget"];

    expect(
      ctx.prepareAdvertisedTools!({ stepIndex: 0, defaultToolNames: names })
    ).toEqual(["search"]);

    harness.getMountedWidgetId.mockReturnValue("tc-1");
    expect(
      ctx.prepareAdvertisedTools!({ stepIndex: 1, defaultToolNames: names })
    ).toEqual(names);
  });
});

describe("createBrowserSessionContext — render hook", () => {
  const baseEvent = {
    toolCallId: "tc-1",
    toolName: "show_widget",
    output: { type: "json", value: { scrubbed: true } },
    rawResult: { content: [], structuredContent: { full: true } },
    isError: false,
    stepIndex: 0,
    promptIndex: 0,
    serverId: "srv-1",
  };

  it("renders renderable MCP App results with the raw output and caches input", async () => {
    const manager = {
      executeTool: vi.fn(),
      getAllToolsMetadata: vi
        .fn()
        .mockReturnValue({ show_widget: { "mcpjam/widget": true } }),
    } as never;
    isRenderableMcpAppTool.mockReturnValue(true);
    renderMcpAppToolResult.mockResolvedValue({
      toolCallId: "tc-1",
      toolName: "show_widget",
      serverId: "srv-1",
      status: "rendered",
      elapsedMs: 5,
      ts: 123,
    });

    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: manager,
      injectOpenAiCompat: true,
    });
    ctx.setActivePromptIndex(2);
    ctx.noteToolCallInput({ toolCallId: "tc-1", input: { city: "lisbon" } });

    await ctx.handleEngineToolResult(baseEvent);

    expect(renderMcpAppToolResult).toHaveBeenCalledTimes(1);
    const params = renderMcpAppToolResult.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    // Raw result (not the scrubbed LLM view) feeds the widget shim.
    expect(params.output).toBe(baseEvent.rawResult);
    expect(params.toolInput).toEqual({ city: "lisbon" });
    expect(params.injectOpenAiCompat).toBe(true);
    // Claude driver → keep the widget mounted for Computer Use.
    expect(params.keepMounted).toBe(true);

    expect(ctx.widgetRenderObservations).toEqual([
      expect.objectContaining({
        toolCallId: "tc-1",
        status: "rendered",
        // Stamped from setActivePromptIndex, not the engine event.
        promptIndex: 2,
      }),
    ]);
  });

  it("skips events without serverId, error results, and non-renderable tools", async () => {
    const manager = {
      executeTool: vi.fn(),
      getAllToolsMetadata: vi.fn().mockReturnValue({ show_widget: {} }),
    } as never;
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      mcpClientManager: manager,
    });

    await ctx.handleEngineToolResult({ ...baseEvent, serverId: undefined });
    await ctx.handleEngineToolResult({ ...baseEvent, isError: true });
    isRenderableMcpAppTool.mockReturnValue(false);
    await ctx.handleEngineToolResult(baseEvent);

    expect(renderMcpAppToolResult).not.toHaveBeenCalled();
    expect(ctx.widgetRenderObservations).toEqual([]);
  });

  it("a throwing render is contained (no observation, no throw)", async () => {
    const manager = {
      executeTool: vi.fn(),
      getAllToolsMetadata: vi
        .fn()
        .mockReturnValue({ show_widget: { "mcpjam/widget": true } }),
    } as never;
    isRenderableMcpAppTool.mockReturnValue(true);
    renderMcpAppToolResult.mockRejectedValue(new Error("chromium exploded"));

    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      mcpClientManager: manager,
    });

    await expect(
      ctx.handleEngineToolResult(baseEvent)
    ).resolves.toBeUndefined();
    expect(ctx.widgetRenderObservations).toEqual([]);
  });

  it("releases the cached tool input once the call's result has been handled", async () => {
    const manager = {
      executeTool: vi.fn(),
      getAllToolsMetadata: vi
        .fn()
        .mockReturnValue({ show_widget: { "mcpjam/widget": true } }),
    } as never;
    isRenderableMcpAppTool.mockReturnValue(true);
    renderMcpAppToolResult.mockResolvedValue({
      toolCallId: "tc-1",
      toolName: "show_widget",
      serverId: "srv-1",
      status: "rendered",
      elapsedMs: 5,
      ts: 123,
    });

    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      mcpClientManager: manager,
    });
    ctx.noteToolCallInput({ toolCallId: "tc-1", input: { city: "lisbon" } });

    await ctx.handleEngineToolResult(baseEvent);
    expect(
      (renderMcpAppToolResult.mock.calls[0]![0] as { toolInput?: unknown })
        .toolInput
    ).toEqual({ city: "lisbon" });

    // The entry was consumed; a second result for the same id no longer
    // sees the input (cache stays bounded over long sessions).
    await ctx.handleEngineToolResult(baseEvent);
    expect(
      (renderMcpAppToolResult.mock.calls[1]![0] as { toolInput?: unknown })
        .toolInput
    ).toBeUndefined();
  });

  it.each([false, true])("renders without Computer Use; view-tool retention enabled: %s", async (enableViewTools) => {
    const manager = {
      executeTool: vi.fn(),
      getAllToolsMetadata: vi
        .fn()
        .mockReturnValue({ show_widget: { "mcpjam/widget": true } }),
    } as never;
    isRenderableMcpAppTool.mockReturnValue(true);
    renderMcpAppToolResult.mockResolvedValue({
      toolCallId: "tc-1",
      toolName: "show_widget",
      serverId: "srv-1",
      status: "rendered",
      elapsedMs: 5,
      ts: 123,
    });

    const ctx = await createBrowserSessionContext({
      model: NON_CLAUDE_MODEL,
      mcpClientManager: manager,
      enableViewTools,
    });
    await ctx.handleEngineToolResult(baseEvent);

    expect(ctx.widgetRenderObservations).toHaveLength(1);
    // View-tool discovery needs a live view even when Computer Use is disabled.
    expect(
      (renderMcpAppToolResult.mock.calls[0]![0] as { keepMounted?: boolean })
        .keepMounted
    ).toBe(enableViewTools);
  });
});

describe("createBrowserSessionContext — interaction steps", () => {
  it("collects browserInteractionSteps from computer-tool actions with per-widget step ordinals", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-w");
    harness.executeAction.mockResolvedValue({
      action: { action: "left_click", coordinate: [10, 20] },
      screenshotBase64: "img",
      widgetToolCalls: [],
      elapsedMs: 3,
    });

    ctx.setActivePromptIndex(1);
    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "left_click", coordinate: [10, 20] }, {});
    await computer.execute({ action: "left_click", coordinate: [10, 20] }, {});

    expect(ctx.browserInteractionSteps).toEqual([
      expect.objectContaining({
        toolCallId: "tc-w",
        stepIndex: 0,
        promptIndex: 1,
        action: "left_click",
        coordinateX: 10,
        coordinateY: 20,
        screenshotBase64: "img",
      }),
      expect.objectContaining({ stepIndex: 1 }),
    ]);
  });

  it("narrows unknown harness notes instead of dropping the step", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-w");
    harness.executeAction.mockResolvedValue({
      action: { action: "screenshot" },
      widgetToolCalls: [],
      elapsedMs: 1,
      note: "some_future_note_literal",
    });

    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "screenshot" }, {});

    expect(ctx.browserInteractionSteps).toHaveLength(1);
    expect(ctx.browserInteractionSteps[0]!.note).toBeUndefined();
  });

  it("records a model action refused outside its App, with its note", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-w");
    harness.executeAction.mockResolvedValue({
      action: { action: "left_click", coordinate: [10, 10] },
      widgetToolCalls: [],
      elapsedMs: 1,
      note: "outside_app",
    });

    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "left_click", coordinate: [10, 10] }, {});

    expect(ctx.browserInteractionSteps).toMatchObject([
      { toolCallId: "tc-w", action: "left_click", actor: "model", note: "outside_app", widgetToolCalls: [] },
    ]);
  });

  it("stamps videoOffsetMs on a Computer Use step once recording is live", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-w");
    harness.executeAction.mockResolvedValue({
      action: { action: "left_click", coordinate: [1, 2] },
      screenshotBase64: "img",
      widgetToolCalls: [],
      elapsedMs: 3,
    });
    // Recording started 5s before this step lands.
    const now = Date.now();
    harness.getRecordingStartedAt.mockReturnValue(now - 5_000);

    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "left_click", coordinate: [1, 2] }, {});

    // Computer Use is the SWARM mode, and only the scripted path used to get
    // this — without it the replay filmstrip can't seek the `.webm` to the
    // frame a click produced.
    const step = ctx.browserInteractionSteps[0]!;
    expect(step.videoOffsetMs).toBeGreaterThanOrEqual(5_000);
    // Derived from the SAME `ts` the row carries, so the two can't drift.
    expect(step.videoOffsetMs).toBe(step.ts - (now - 5_000));
  });

  it("leaves videoOffsetMs absent when nothing is recording", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-w");
    harness.executeAction.mockResolvedValue({
      action: { action: "screenshot" },
      widgetToolCalls: [],
      elapsedMs: 1,
    });

    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "screenshot" }, {});

    expect(ctx.browserInteractionSteps[0]!.videoOffsetMs).toBeUndefined();
  });
});

describe("createBrowserSessionContext — live browser frames", () => {
  function armedHarness(screenshotBase64?: string) {
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-w");
    harness.executeAction.mockResolvedValue({
      action: { action: "left_click", coordinate: [7, 9] },
      ...(screenshotBase64 ? { screenshotBase64 } : {}),
      widgetToolCalls: [],
      elapsedMs: 4,
    });
    return harness;
  }

  it("emits a frame as each action COMPLETES, not at drain time", async () => {
    const frames: LiveBrowserFrame[] = [];
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
      onBrowserAction: (frame) => frames.push(frame),
    });
    // A tiny screenshot: already under the live cap, so it is reused as-is and
    // no second capture is taken.
    const harness = armedHarness("iVBORw0KGgo=");
    ctx.setActivePromptIndex(2);

    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "left_click", coordinate: [7, 9] }, {});

    // The frame is here BEFORE any drain — that's the whole point.
    expect(ctx.drainNewArtifacts().steps).toHaveLength(1);
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(frames[0]).toMatchObject({
      sequence: 1,
      promptIndex: 2,
      toolCallId: "tc-w",
      stepIndex: 0,
      action: "left_click",
      coordinateX: 7,
      coordinateY: 9,
      thumbnailBase64: "iVBORw0KGgo=",
      thumbnailMediaType: "image/png",
    });
  });

  it("numbers frames monotonically so a consumer can drop stale ones", async () => {
    const frames: LiveBrowserFrame[] = [];
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
      onBrowserAction: (frame) => frames.push(frame),
    });
    armedHarness("iVBORw0KGgo=");
    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "left_click", coordinate: [7, 9] }, {});
    await computer.execute({ action: "left_click", coordinate: [7, 9] }, {});
    // Ordered by ACTION, not by whichever thumbnail finished encoding first: the
    // sequence is taken synchronously, at the moment the action completed.
    await vi.waitFor(() => expect(frames).toHaveLength(2));
    expect(frames.map((f) => f.sequence)).toEqual([1, 2]);
  });

  it("coalesces a burst to the latest frame instead of queueing every encode", async () => {
    const frames: LiveBrowserFrame[] = [];
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
      onBrowserAction: (frame) => frames.push(frame),
    });
    const harness = armedHarness("A".repeat(200_000));
    // Hold every re-encode open so three actions land while one is in flight.
    let releaseCaptures!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseCaptures = resolve;
    });
    const captureLiveThumbnail = vi.fn(async () => {
      await gate;
      return "jpeg";
    });
    harness.captureLiveThumbnail = captureLiveThumbnail;

    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "left_click", coordinate: [7, 9] }, {});
    await computer.execute({ action: "left_click", coordinate: [7, 9] }, {});
    await computer.execute({ action: "left_click", coordinate: [7, 9] }, {});
    releaseCaptures();

    // Frames 1 and 3 — the one already encoding and the newest. Frame 2 is
    // deliberately dropped: the channel is latest-wins at every hop, so making a
    // burst of clicks queue up encodes would only push the viewer further behind
    // the agent. Every durable step is still persisted; this is the live preview.
    await vi.waitFor(() => expect(frames).toHaveLength(2));
    expect(frames.map((f) => f.sequence)).toEqual([1, 3]);
    expect(captureLiveThumbnail).toHaveBeenCalledTimes(2);
    // All three actions are still on the record the replay is built from.
    expect(ctx.browserInteractionSteps).toHaveLength(3);
  });

  it("re-encodes a thumbnail when the step screenshot is over the live cap", async () => {
    const frames: LiveBrowserFrame[] = [];
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
      onBrowserAction: (frame) => frames.push(frame),
    });
    const harness = armedHarness("A".repeat(200_000));
    harness.captureLiveThumbnail = vi
      .fn()
      .mockResolvedValue("small-jpeg");

    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "left_click", coordinate: [7, 9] }, {});

    // A 200 KB base64 must never go on the wire per click.
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(frames[0].thumbnailBase64).toBe("small-jpeg");
    expect(frames[0].thumbnailMediaType).toBe("image/jpeg");
  });

  it("still emits the action when no thumbnail can be produced", async () => {
    const frames: LiveBrowserFrame[] = [];
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
      onBrowserAction: (frame) => frames.push(frame),
    });
    const harness = armedHarness();
    harness.captureLiveThumbnail = vi.fn().mockResolvedValue(null);

    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "left_click", coordinate: [7, 9] }, {});

    // Metadata is still worth delivering; the viewer keeps its last image.
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(frames[0].thumbnailBase64).toBeUndefined();
  });

  it("a throwing sink can never break the action it previews", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
      onBrowserAction: () => {
        throw new Error("sink exploded");
      },
    });
    armedHarness("iVBORw0KGgo=");
    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await expect(
      computer.execute({ action: "left_click", coordinate: [7, 9] }, {}),
    ).resolves.toBeDefined();
    expect(ctx.browserInteractionSteps).toHaveLength(1);
    // The queued emission rejects into the context's own containment, never out.
    await vi.waitFor(() => expect(ctx.browserInteractionSteps).toHaveLength(1));
  });

  it("does no thumbnail work at all without a sink (flag off)", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });
    const harness = armedHarness("A".repeat(200_000));
    const captureLiveThumbnail = vi.fn().mockResolvedValue("x");
    harness.captureLiveThumbnail = captureLiveThumbnail;

    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await computer.execute({ action: "left_click", coordinate: [7, 9] }, {});

    // A true no-op: not even the extra JPEG shot the live path would take.
    await vi.waitFor(() => expect(ctx.browserInteractionSteps).toHaveLength(1));
    expect(captureLiveThumbnail).not.toHaveBeenCalled();
    expect(ctx.browserInteractionSteps).toHaveLength(1);
  });
});

describe("createBrowserSessionContext — lifecycle", () => {
  it("dismissCarriedWidget dismisses only when a widget is mounted", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });
    const harness = harnessInstances[0]!;

    await ctx.dismissCarriedWidget();
    expect(harness.dismissWidget).not.toHaveBeenCalled();

    harness.getMountedWidgetId.mockReturnValue("tc-carried");
    await ctx.dismissCarriedWidget();
    expect(harness.dismissWidget).toHaveBeenCalledWith("tc-carried");
  });

  it("dispose tears down the harness; no-op when never constructed", async () => {
    const claudeCtx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: stubManager(),
    });
    await claudeCtx.dispose();
    expect(harnessInstances[0]!.dispose).toHaveBeenCalledTimes(1);

    const plainCtx = await createBrowserSessionContext({
      model: NON_CLAUDE_MODEL,
      mcpClientManager: stubManager(),
    });
    await expect(plainCtx.dispose()).resolves.toBeUndefined();
  });

  it("noteToolCallInput ignores non-object inputs", async () => {
    const manager = {
      executeTool: vi.fn(),
      getAllToolsMetadata: vi
        .fn()
        .mockReturnValue({ show_widget: { "mcpjam/widget": true } }),
    } as never;
    isRenderableMcpAppTool.mockReturnValue(true);
    renderMcpAppToolResult.mockResolvedValue({
      toolCallId: "tc-1",
      toolName: "show_widget",
      serverId: "srv-1",
      status: "rendered",
      elapsedMs: 5,
      ts: 1,
    });

    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      mcpClientManager: manager,
    });
    ctx.noteToolCallInput({ toolCallId: "tc-1", input: "not-an-object" });

    await ctx.handleEngineToolResult({
      toolCallId: "tc-1",
      toolName: "show_widget",
      output: {},
      rawResult: {},
      isError: false,
      stepIndex: 0,
      promptIndex: 0,
      serverId: "srv-1",
    });

    expect(
      (renderMcpAppToolResult.mock.calls[0]![0] as { toolInput?: unknown })
        .toolInput
    ).toBeUndefined();
  });
});

describe("createBrowserSessionContext — direct (local AI-SDK) render hook", () => {
  const baseChunk = {
    toolCallId: "tc-1",
    toolName: "show_widget",
    input: { city: "porto" },
    output: { content: [], structuredContent: { full: true } },
    serverId: "srv-1",
  };

  it("renders renderable results with the chunk's inline input (no cache)", async () => {
    const manager = {
      executeTool: vi.fn(),
      getAllToolsMetadata: vi
        .fn()
        .mockReturnValue({ show_widget: { "mcpjam/widget": true } }),
    } as never;
    isRenderableMcpAppTool.mockReturnValue(true);
    renderMcpAppToolResult.mockResolvedValue({
      toolCallId: "tc-1",
      toolName: "show_widget",
      serverId: "srv-1",
      status: "rendered",
      elapsedMs: 5,
      ts: 123,
    });

    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: manager,
    });
    ctx.setActivePromptIndex(3);

    await ctx.handleDirectToolResultChunk(baseChunk);

    expect(renderMcpAppToolResult).toHaveBeenCalledTimes(1);
    const params = renderMcpAppToolResult.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(params.toolInput).toEqual({ city: "porto" });
    expect(params.output).toBe(baseChunk.output);
    expect(params.keepMounted).toBe(true);
    expect(ctx.widgetRenderObservations).toEqual([
      expect.objectContaining({ toolCallId: "tc-1", promptIndex: 3 }),
    ]);
  });

  it("skips chunks without serverId and contains a throwing render", async () => {
    const manager = {
      executeTool: vi.fn(),
      getAllToolsMetadata: vi
        .fn()
        .mockReturnValue({ show_widget: { "mcpjam/widget": true } }),
    } as never;
    isRenderableMcpAppTool.mockReturnValue(true);
    renderMcpAppToolResult.mockRejectedValue(new Error("chromium exploded"));

    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      mcpClientManager: manager,
    });

    await ctx.handleDirectToolResultChunk({
      ...baseChunk,
      serverId: undefined,
    });
    expect(renderMcpAppToolResult).not.toHaveBeenCalled();

    await expect(
      ctx.handleDirectToolResultChunk(baseChunk)
    ).resolves.toBeUndefined();
    expect(ctx.widgetRenderObservations).toEqual([]);
  });
});

describe("createBrowserSessionContext — drainNewArtifacts", () => {
  it("returns only rows appended since the previous drain; arrays stay intact", async () => {
    const manager = {
      executeTool: vi.fn(),
      getAllToolsMetadata: vi
        .fn()
        .mockReturnValue({ show_widget: { "mcpjam/widget": true } }),
    } as never;
    isRenderableMcpAppTool.mockReturnValue(true);
    renderMcpAppToolResult.mockImplementation(
      async (args: { toolCallId: string }) => ({
        toolCallId: args.toolCallId,
        toolName: "show_widget",
        serverId: "srv-1",
        status: "rendered",
        elapsedMs: 5,
        ts: 123,
      })
    );

    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      mcpClientManager: manager,
    });
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-a");
    harness.executeAction.mockResolvedValue({
      action: { action: "screenshot" },
      widgetToolCalls: [],
      elapsedMs: 1,
    });
    const computer = ctx.computerWidgetTools.computer as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };

    // Nothing yet.
    expect(ctx.drainNewArtifacts()).toEqual({ observations: [], steps: [] });

    await ctx.handleDirectToolResultChunk({
      toolCallId: "tc-a",
      toolName: "show_widget",
      input: {},
      output: {},
      serverId: "srv-1",
    });
    await computer.execute({ action: "screenshot" }, {});

    const first = ctx.drainNewArtifacts();
    expect(first.observations.map((o) => o.toolCallId)).toEqual(["tc-a"]);
    expect(first.steps.map((s) => s.stepIndex)).toEqual([0]);

    // A second drain with nothing new is empty.
    expect(ctx.drainNewArtifacts()).toEqual({ observations: [], steps: [] });

    await computer.execute({ action: "screenshot" }, {});
    const second = ctx.drainNewArtifacts();
    expect(second.observations).toEqual([]);
    expect(second.steps.map((s) => s.stepIndex)).toEqual([1]);

    // End-of-run consumers still see everything.
    expect(ctx.widgetRenderObservations).toHaveLength(1);
    expect(ctx.browserInteractionSteps).toHaveLength(2);
  });
});

describe("createBrowserSessionContext — widget interaction checks", () => {
  function managerWithWidget() {
    return {
      executeTool: vi.fn(),
      getAllToolsMetadata: vi
        .fn()
        .mockReturnValue({ create_view: { "mcpjam/widget": true } }),
    } as never;
  }
  function rendered(status = "rendered") {
    isRenderableMcpAppTool.mockReturnValue(true);
    renderMcpAppToolResult.mockResolvedValue({
      toolCallId: "tc-1",
      toolName: "create_view",
      serverId: "srv-1",
      status,
      elapsedMs: 5,
      ts: 1,
    });
  }
  const renderArgs = {
    toolCallId: "tc-1",
    toolName: "create_view",
    serverId: "srv-1",
    toolInput: {},
    output: {},
  };

  it("runs a group when its widget renders and records scripted steps", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    ctx.setActiveWidgetChecks([
      {
        toolName: "create_view",
        steps: [{ kind: "assert", assertion: { type: "textVisible", text: "Hi" } }],
      },
    ]);
    await ctx.renderPinnedToolResult(renderArgs);

    const scripted = ctx.browserInteractionSteps.filter(
      (s) => s.source === "scripted",
    );
    expect(scripted).toHaveLength(1);
    expect(scripted[0]!.assertion).toMatchObject({
      type: "textVisible",
      passed: true,
    });
    expect(ctx.scriptedCheckFailures).toHaveLength(0);
  });

  it("records persona clicks on named, unambiguous controls", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({ mcpClientManager: managerWithWidget() });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-1");
    harness.captureSnapshot.mockResolvedValue({
      elements: [
        { role: { role: "button", name: "Save" } },
        { role: { role: "button", name: "Duplicate" }, ambiguous: true },
        { role: { role: "textbox", name: "Title" } },
      ],
    });

    const controls = await ctx.listPersonaAppControls();
    expect(controls).toEqual([{ toolCallId: "tc-1", role: "button", name: "Save" }]);
    await expect(ctx.clickPersonaAppControl(controls[0]!)).resolves.toEqual({
      ok: true,
      traceNote: 'The click on "Save" made no app tool call',
    });
    expect(runScriptedStepImpl).toHaveBeenCalledWith({
      toolCallId: "tc-1",
      step: { kind: "click", target: { role: { role: "button", name: "Save", exact: true } } },
      priorWidgetToolCalls: [],
    });
    expect(ctx.browserInteractionSteps).toMatchObject([{
      toolCallId: "tc-1",
      action: "left_click",
      actor: "persona",
      target: { role: "button", name: "Save" },
      elapsedMs: 1,
      ok: true,
    }]);

    harness.visibleHostAppControl.mockResolvedValue("Show app");
    const [showApp] = await ctx.listPersonaAppControls();
    expect(showApp).toEqual({
      toolCallId: "tc-1", role: "button", name: "Show app", scope: "host",
    });
    await ctx.clickPersonaAppControl(showApp!);
    expect(ctx.browserInteractionSteps[1]).toMatchObject({
      actor: "persona",
      target: { role: "button", name: "Show app", scope: "host" },
    });
  });

  it("lists an app's fields for an agent step and records the shown text instead of the typed one", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({ mcpClientManager: managerWithWidget() });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-1");
    harness.captureSnapshot.mockResolvedValue({
      tree: '- text: Your account\n- button "Sign in"\n- textbox "Password": hunter2-value',
      elements: [
        { role: { role: "button", name: "Sign in" } },
        { role: { role: "textbox", name: "Password" } },
      ],
    });

    expect(await ctx.listAppControls("another_tool")).toBeNull();
    expect(await ctx.readAppText("another_tool")).toBeNull();
    // A field's value, even a password's, stays out of the text the agent reads.
    expect(await ctx.readAppText("create_view")).toBe('- text: Your account\n- button "Sign in"\n- textbox "Password"');
    const controls = await ctx.listAppControls("create_view");
    expect(controls).toEqual([
      { toolCallId: "tc-1", role: "button", name: "Sign in" },
      { toolCallId: "tc-1", role: "textbox", name: "Password" },
    ]);
    await ctx.typeInAppControl(controls![1]!, "hunter2-value", "{{secret:PW}}");
    expect(runScriptedStepImpl).toHaveBeenLastCalledWith(expect.objectContaining({
      step: { kind: "type", target: { role: { role: "textbox", name: "Password", exact: true } }, text: "hunter2-value" },
    }));
    expect(ctx.browserInteractionSteps.at(-1)).toMatchObject({
      action: "type", actor: "persona", text: "{{secret:PW}}", target: { role: "textbox", name: "Password" },
    });
    expect(JSON.stringify(ctx.browserInteractionSteps)).not.toContain("hunter2-value");

    // The app's own tool calls run inside the context an agent step sets.
    const { callTool } = vi.mocked(McpAppBrowserHarness).mock.calls[0]![0] as {
      callTool: (serverId: string, name: string, args: Record<string, unknown>) => Promise<unknown>;
    };
    const context = vi.fn(<R,>(call: () => R) => call());
    ctx.runAppToolCallsIn(context);
    await callTool("srv-1", "hold_seat", {});
    ctx.runAppToolCallsIn(null);
    await callTool("srv-1", "hold_seat", {});
    expect(context).toHaveBeenCalledTimes(1);
  });

  it("keeps an agent step's secret out of the app calls, follow-ups, screenshots and video it records", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({ mcpClientManager: managerWithWidget() });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);
    const harness = harnessInstances[0]! as (typeof harnessInstances)[number] & { collectVideo?: unknown };
    harness.getMountedWidgetId.mockReturnValue("tc-1");
    harness.collectVideo = vi.fn().mockResolvedValue(Buffer.from("webm"));
    const secret = "pin-7d2f9c41";
    ctx.protectSecrets([{ name: "PIN", value: secret }]);
    const field = { toolCallId: "tc-1", role: "textbox", name: "Loyalty PIN" };

    // Before anything is typed, screenshots are kept.
    runScriptedStepImpl.mockResolvedValueOnce({ ok: true, widgetToolCalls: [], followUps: [], elapsedMs: 1, screenshotBase64: "before" });
    await ctx.clickPersonaAppControl({ toolCallId: "tc-1", role: "button", name: "Sign in" });
    expect(ctx.browserInteractionSteps.at(-1)?.screenshotBase64).toBe("before");

    runScriptedStepImpl.mockResolvedValueOnce({ ok: true, widgetToolCalls: [], followUps: [], elapsedMs: 1, screenshotBase64: "typed" });
    await ctx.typeInAppControl(field, secret, "{{secret:PIN}}");
    runScriptedStepImpl.mockResolvedValueOnce({
      ok: true,
      widgetToolCalls: [{ name: "hold_seat", args: { pin: secret }, ok: true, elapsedMs: 1, result: { echo: `pin ${secret}` } }],
      followUps: [`Signed in with ${secret}`],
      elapsedMs: 1,
      screenshotBase64: "after",
    });
    const outcome = await ctx.clickPersonaAppControl({ toolCallId: "tc-1", role: "button", name: "Hold" });

    expect(outcome.widgetToolCalls?.[0]?.args).toEqual({ pin: "{{secret:PIN}}" });
    expect(await ctx.drainFollowUps()).toEqual(["Signed in with {{secret:PIN}}"]);
    const recorded = ctx.browserInteractionSteps.slice(-2);
    expect(recorded.map((step) => step.screenshotBase64)).toEqual([undefined, undefined]);
    expect(JSON.stringify(ctx.browserInteractionSteps)).not.toContain(secret);
    // A later agent step scrubs what its model reads with the same values.
    expect(ctx.scrubSecrets(`Confirm ${secret}`)).toBe("Confirm {{secret:PIN}}");
    expect(await ctx.collectVideo()).toBeNull();
    expect(harness.collectVideo).toHaveBeenCalledOnce();
  });

  it("keeps no screenshot or video once a saved reply can send a protected value", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({ mcpClientManager: managerWithWidget() });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);
    const harness = harnessInstances[0]! as (typeof harnessInstances)[number] & { collectVideo?: unknown };
    harness.getMountedWidgetId.mockReturnValue("tc-1");
    harness.collectVideo = vi.fn().mockResolvedValue(Buffer.from("webm"));
    ctx.protectSecrets([{ name: "PIN", value: "pin-7d2f9c41" }], true);

    runScriptedStepImpl.mockResolvedValueOnce({ ok: true, widgetToolCalls: [], followUps: [], elapsedMs: 1, screenshotBase64: "shows-the-pin" });
    await ctx.clickPersonaAppControl({ toolCallId: "tc-1", role: "button", name: "Sign in" });

    expect(ctx.browserInteractionSteps.at(-1)?.screenshotBase64).toBeUndefined();
    expect(await ctx.collectVideo()).toBeNull();
  });

  it("publishes no live frame captured while an agent step types a secret", async () => {
    rendered();
    const frames: LiveBrowserFrame[] = [];
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
      onBrowserAction: (frame) => frames.push(frame),
    });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-1");
    const secret = "pin-7d2f9c41";
    ctx.protectSecrets([{ name: "PIN", value: secret }]);
    // The click's screenshot is over the live cap, so its frame is shot from
    // the live page, and that capture is still running when the typing starts.
    let shoot!: (thumbnail: string) => void;
    harness.captureLiveThumbnail = vi.fn(() => new Promise<string>((resolve) => { shoot = resolve; }));
    runScriptedStepImpl.mockResolvedValueOnce({ ok: true, widgetToolCalls: [], followUps: [], elapsedMs: 1, screenshotBase64: "A".repeat(200_000) });
    await ctx.clickPersonaAppControl({ toolCallId: "tc-1", role: "button", name: "Sign in" });
    expect(harness.captureLiveThumbnail).toHaveBeenCalledOnce();

    runScriptedStepImpl.mockImplementationOnce(async () => {
      // The page is shot while the field fills.
      shoot("frame-with-the-pin");
      await vi.waitFor(() => expect(frames).toHaveLength(1));
      return { ok: true, widgetToolCalls: [], followUps: [], elapsedMs: 1 };
    });
    await ctx.typeInAppControl({ toolCallId: "tc-1", role: "textbox", name: "PIN" }, secret, "{{secret:PIN}}");

    expect(frames[0]).toMatchObject({ action: "left_click", sequence: 1 });
    expect(frames[0]).not.toHaveProperty("thumbnailBase64");
  });

  it("notes a click the app made no tool call for, with how long it waited, for agent and scripted clicks alike", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({ mcpClientManager: managerWithWidget() });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);
    harnessInstances[0]!.getMountedWidgetId.mockReturnValue("tc-1");
    const noCall = { ok: true, widgetToolCalls: [], followUps: [], elapsedMs: 2_300, appCallWaitMs: 2_050 };
    const holdSeat = { toolCallId: "tc-1", role: "button", name: "Hold seat" };

    runScriptedStepImpl.mockResolvedValueOnce(noCall);
    expect(await ctx.clickPersonaAppControl(holdSeat)).toEqual({
      ok: true,
      traceNote: 'The click on "Hold seat" made no app tool call within 2050 ms',
    });
    runScriptedStepImpl.mockResolvedValueOnce(noCall);
    const scripted = await ctx.replayInteractStep("create_view", { kind: "click", target: { css: "#map" } });
    expect(scripted.traceNote).toBe("The click on css=#map made no app tool call within 2050 ms");

    // A click the app answered with a call, a failed click and typing are not noted.
    runScriptedStepImpl.mockResolvedValueOnce({
      ...noCall,
      widgetToolCalls: [{ name: "hold_seat", args: {}, ok: true, elapsedMs: 1 }],
    });
    expect((await ctx.clickPersonaAppControl(holdSeat)).traceNote).toBeUndefined();
    runScriptedStepImpl.mockResolvedValueOnce({ ...noCall, ok: false, reason: "not found" });
    expect((await ctx.clickPersonaAppControl(holdSeat)).traceNote).toBeUndefined();
    runScriptedStepImpl.mockResolvedValueOnce(noCall);
    expect((await ctx.typeInAppControl({ ...holdSeat, role: "textbox" }, "x", "x")).traceNote).toBeUndefined();
  });

  it("notes app tool calls an action made that were still running when the step stopped waiting", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({ mcpClientManager: managerWithWidget() });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);
    const holdSeat = { toolCallId: "tc-1", role: "button", name: "Hold seat" };
    const base = { ok: true, widgetToolCalls: [], followUps: [], elapsedMs: 32_000, appCallWaitMs: 32_000 };

    runScriptedStepImpl.mockResolvedValueOnce({ ...base, appCallsRunning: [{ name: "hold_seat", elapsedMs: 30_040 }] });
    expect(await ctx.clickPersonaAppControl(holdSeat)).toEqual({
      ok: true,
      traceNote: 'The click on "Hold seat" made app tool call "hold_seat", still running after 30040 ms',
    });
    runScriptedStepImpl.mockResolvedValueOnce({
      ...base,
      appCallsRunning: [{ name: "search", elapsedMs: 30_100 }, { name: "suggest", elapsedMs: 30_020 }],
    });
    expect((await ctx.typeInAppControl({ ...holdSeat, role: "textbox", name: "From" }, "LAX", "LAX")).traceNote).toBe(
      'Typing into "From" made app tool calls "search", "suggest", still running after 30100 ms',
    );

    // The earlier click's call ends during this one and comes with it, but is not this click's call.
    const held = { name: "hold_seat", args: {}, ok: true, elapsedMs: 31_000 };
    runScriptedStepImpl.mockResolvedValueOnce({ ...base, widgetToolCalls: [held], earlierAppCalls: 1, appCallWaitMs: 120 });
    expect(await ctx.clickPersonaAppControl(holdSeat)).toEqual({
      ok: true,
      widgetToolCalls: [held],
      traceNote: 'The click on "Hold seat" made no app tool call within 120 ms',
    });
  });

  it("forwards prior widget tool calls across separate unified steps (widgetToolCalled sees an earlier interact's call)", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    // Keep the widget mounted across render so the unified replay path is
    // eligible (otherwise the widget is dismissed after render).
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);
    harnessInstances[0]!.getMountedWidgetId.mockReturnValue("tc-1");

    const checkoutCall = {
      name: "checkout",
      args: { cartId: "c1" },
      ok: true,
      elapsedMs: 1,
    };
    // Step 1 (interact: a click) triggers a widget→host call...
    runScriptedStepImpl.mockResolvedValueOnce({
      ok: true,
      widgetToolCalls: [checkoutCall],
      followUps: [],
      elapsedMs: 1,
    });
    await ctx.replayInteractStep("create_view", {
      kind: "click",
      target: { role: { role: "button", name: "Checkout" } },
    });
    // Step 2 (a SEPARATE assert) must see the call the click triggered.
    await ctx.evaluateWidgetAssertion("create_view", {
      kind: "widgetToolCalled",
      toolName: "create_view",
      calledToolName: "checkout",
    });

    // The assert's runScriptedStep call must receive the accumulated calls.
    const assertCallArg = runScriptedStepImpl.mock.calls.at(-1)?.[0];
    expect(assertCallArg.priorWidgetToolCalls).toEqual([checkoutCall]);
  });

  it("runs a view tool check against the tool's App, scrubbing a protected secret from its answer", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);
    ctx.protectSecrets([{ name: "PIN", value: "4417-9921" }]);
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId.mockReturnValue("tc-1");
    harness.viewTools.list.mockResolvedValue({
      viewId: "tc-1",
      tools: [{ name: "read_view", description: "Read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }],
    });
    harness.viewTools.callForCheck.mockResolvedValue({ content: [], structuredContent: { pin: "4417-9921" } });
    runScriptedStepImpl.mockClear();
    await expect(
      ctx.evaluateWidgetAssertion("create_view", {
        kind: "viewToolReturned",
        toolName: "create_view",
        viewToolName: "read_view",
        contains: "Checkout",
      }),
    ).resolves.toEqual({
      ok: false,
      reason: 'read_view\'s answer doesn\'t contain "Checkout". The App answered {"pin":"{{secret:PIN}}"}.',
    });
    expect(harness.viewTools.callForCheck).toHaveBeenCalledWith("tc-1", "read_view", {}, expect.any(AbortSignal));
    expect(harness.viewTools.call).not.toHaveBeenCalled();
    expect(runScriptedStepImpl).not.toHaveBeenCalled();
    expect(ctx.viewToolCalls).toEqual([]);
  });

  it("waits up to 15 s for a late app before an interact step, then fails", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);
    const harness = harnessInstances[0]!;
    const click = { kind: "click", target: { role: { role: "button", name: "Checkout" } } } as const;
    vi.useFakeTimers();
    try {
      const late = ctx.replayInteractStep("create_view", click);
      await vi.advanceTimersByTimeAsync(3_000);
      harness.getMountedWidgetId.mockReturnValue("tc-1");
      await vi.advanceTimersByTimeAsync(200);
      await expect(late).resolves.toMatchObject({ ok: true });
      // The click's target keeps the rest of the 15 s.
      expect(runScriptedStepImpl.mock.calls.at(-1)?.[0]).toMatchObject({
        toolCallId: "tc-1",
        timeoutMs: 15_000 - 3_200,
      });

      harness.getMountedWidgetId.mockReturnValue(null);
      const never = ctx.replayInteractStep("create_view", click);
      await vi.advanceTimersByTimeAsync(14_800);
      expect(runScriptedStepImpl).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(200);
      await expect(never).resolves.toMatchObject({
        ok: false,
        reason: expect.stringContaining('no mounted widget for tool "create_view"'),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("drains a widget's render-time ui/message follow-up as a model turn", async () => {
    // Auto-send-on-render: a widget that emits ui/message during its initial
    // render must continue the model turn, not be silently dropped.
    rendered();
    renderMcpAppToolResult.mockResolvedValue({
      toolCallId: "tc-1",
      toolName: "create_view",
      serverId: "srv-1",
      status: "rendered",
      elapsedMs: 5,
      ts: 1,
      followUps: ["auto-sent on render"],
    });
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);

    expect(await ctx.drainFollowUps()).toEqual(["auto-sent on render"]);
    // The trace observation stays a pure render record (no followUps leak).
    const obs = ctx.widgetRenderObservations.find(
      (o) => o.toolCallId === "tc-1",
    );
    expect(obs).toBeDefined();
    expect((obs as Record<string, unknown>).followUps).toBeUndefined();
  });

  it("truncates an oversized render follow-up before it drives a model turn", async () => {
    rendered();
    const huge = "x".repeat(200_000);
    renderMcpAppToolResult.mockResolvedValue({
      toolCallId: "tc-1",
      toolName: "create_view",
      serverId: "srv-1",
      status: "rendered",
      elapsedMs: 5,
      ts: 1,
      followUps: [huge],
    });
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    ctx.setKeepWidgetsMountedForSteps(true);
    await ctx.renderPinnedToolResult(renderArgs);

    const drained = await ctx.drainFollowUps();
    expect(drained).toHaveLength(1);
    expect(drained[0]!.length).toBeLessThan(huge.length);
  });

  it("records a failure when a scripted assertion fails", async () => {
    rendered();
    runScriptedStepImpl.mockResolvedValue({
      ok: false,
      reason: 'text not visible: "Hi"',
      widgetToolCalls: [],
      elapsedMs: 1,
    });
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    ctx.setActiveWidgetChecks([
      {
        toolName: "create_view",
        steps: [{ kind: "assert", assertion: { type: "textVisible", text: "Hi" } }],
      },
    ]);
    await ctx.renderPinnedToolResult(renderArgs);

    expect(ctx.scriptedCheckFailures).toHaveLength(1);
    expect(ctx.scriptedCheckFailures[0]).toMatchObject({
      toolName: "create_view",
    });
  });

  it("stamps ok=true on a successful pure action step (no assertion field)", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    ctx.setActiveWidgetChecks([
      {
        toolName: "create_view",
        steps: [
          {
            kind: "click",
            target: { role: { role: "button", name: "Add to cart" } },
          },
        ],
      },
    ]);
    await ctx.renderPinnedToolResult(renderArgs);

    const scripted = ctx.browserInteractionSteps.filter(
      (s) => s.source === "scripted",
    );
    expect(scripted).toHaveLength(1);
    expect(scripted[0]!.ok).toBe(true);
    expect(scripted[0]!.assertion).toBeUndefined();
    expect(ctx.scriptedCheckFailures).toHaveLength(0);
  });

  it("stamps ok=false on a failed action and still fails closed", async () => {
    rendered();
    runScriptedStepImpl.mockResolvedValue({
      ok: false,
      reason: 'locator not found: button "Add to cart"',
      widgetToolCalls: [],
      elapsedMs: 1,
    });
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    ctx.setActiveWidgetChecks([
      {
        toolName: "create_view",
        steps: [
          {
            kind: "click",
            target: { role: { role: "button", name: "Add to cart" } },
          },
        ],
      },
    ]);
    await ctx.renderPinnedToolResult(renderArgs);

    const scripted = ctx.browserInteractionSteps.filter(
      (s) => s.source === "scripted",
    );
    expect(scripted[0]!.ok).toBe(false);
    expect(ctx.scriptedCheckFailures).toHaveLength(1);
  });

  it("fails closed when a group's widget never renders (flush)", async () => {
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    // A group for a tool that the turn never renders.
    ctx.setActiveWidgetChecks([
      {
        toolName: "never_rendered",
        steps: [{ kind: "assert", assertion: { type: "textVisible", text: "x" } }],
      },
    ]);
    ctx.flushActiveWidgetChecks();
    expect(ctx.scriptedCheckFailures).toHaveLength(1);
    expect(ctx.scriptedCheckFailures[0]!.toolName).toBe("never_rendered");
  });

  it("fails closed when a tool renders a second widget in one turn (v1 invariant)", async () => {
    rendered();
    const ctx = await createBrowserSessionContext({
      mcpClientManager: managerWithWidget(),
    });
    ctx.setActiveWidgetChecks([
      {
        toolName: "create_view",
        steps: [{ kind: "assert", assertion: { type: "textVisible", text: "Hi" } }],
      },
    ]);
    // First render runs the group; a second render of the same tool can't be
    // targeted by toolName → fail closed (not a silent re-run).
    await ctx.renderPinnedToolResult({ ...renderArgs, toolCallId: "tc-a" });
    await ctx.renderPinnedToolResult({ ...renderArgs, toolCallId: "tc-b" });

    expect(
      ctx.scriptedCheckFailures.some((f) =>
        /multiple widgets for tool/i.test(f.reason),
      ),
    ).toBe(true);
  });
});


describe("view tool carry", () => {
  it.each([
    [CLAUDE_MODEL, true, true],
    [CLAUDE_MODEL, true, false],
    [NON_CLAUDE_MODEL, false, true],
    [NON_CLAUDE_MODEL, false, false],
  ])("keeps the view only while it exposes tools: %s / %s / %s", async (model, enableComputerUse, hasTools) => {
    const ctx = await createBrowserSessionContext({ model, enableComputerUse, enableViewTools: true, mcpClientManager: stubManager() });
    await ctx.viewTools.widget_tools.execute!({}, { toolCallId: "list", messages: [], context: undefined });
    const harness = harnessInstances[0];
    harness.getMountedWidgetId.mockReturnValue("A");
    harness.viewTools.list.mockResolvedValue({ viewId: "A", tools: hasTools ? [{ name: "move" }] : [] });
    await ctx.dismissCarriedWidget();
    expect(harness.dismissWidget).toHaveBeenCalledTimes(hasTools ? 0 : 1);
    await ctx.dispose();
  });
  it("leaves repeated replacements mounted for the next turn to discover", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      enableViewTools: true,
      mcpClientManager: stubManager(),
    });
    await ctx.viewTools.widget_tools.execute!({}, {
      toolCallId: "initial-list",
      messages: [],
      context: undefined,
    });
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId
      .mockReturnValueOnce("view-a")
      .mockReturnValue("view-b");
    harness.dismissWidget.mockImplementation(async () => {
      harness.getMountedWidgetId.mockReturnValue(null);
    });
    harness.viewTools.list.mockReset()
      .mockImplementationOnce(async () => {
        harness.getMountedWidgetId.mockReturnValue("view-b");
        throw new ViewReplacedError();
      })
      .mockRejectedValueOnce(new ViewReplacedError())
      .mockResolvedValueOnce({ viewId: "view-b", tools: [{ name: "continue" }] });

    await expect(ctx.dismissCarriedWidget()).resolves.toBeUndefined();
    expect(harness.getMountedWidgetId()).toBe("view-b");
    expect(harness.dismissWidget).not.toHaveBeenCalled();
    expect(harness.viewTools.call).not.toHaveBeenCalled();

    await expect(ctx.dismissCarriedWidget()).resolves.toBeUndefined();
    expect(harness.dismissWidget).not.toHaveBeenCalled();
    expect(harness.viewTools.call).not.toHaveBeenCalled();

    const view = await ctx.viewTools.widget_tools.execute!({}, {
      toolCallId: "next-turn-list",
      messages: [],
      context: undefined,
    });
    expect(view).toMatchObject({
      viewId: "view-b",
      tools: [{ name: "continue" }],
    });
    expect(harness.getMountedWidgetId()).toBe("view-b");
    expect(harness.dismissWidget).not.toHaveBeenCalled();
    expect(harness.viewTools.call).not.toHaveBeenCalled();
    await ctx.dispose();
  });
  it("propagates unrelated view-list errors during cleanup", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      enableViewTools: true,
      mcpClientManager: stubManager(),
    });
    await ctx.viewTools.widget_tools.execute!({}, {
      toolCallId: "initial-list",
      messages: [],
      context: undefined,
    });
    const harness = harnessInstances[0]!;
    harness.getMountedWidgetId
      .mockReturnValueOnce("view-a")
      .mockReturnValue("view-b");
    harness.viewTools.list.mockImplementationOnce(async () => {
      harness.getMountedWidgetId.mockReturnValue("view-b");
      throw new Error("browser bridge failed");
    });

    await expect(ctx.dismissCarriedWidget()).rejects.toThrow("browser bridge failed");
    expect(harness.getMountedWidgetId()).toBe("view-b");
    expect(harness.dismissWidget).not.toHaveBeenCalled();
    await ctx.dispose();
  });
  it("routes a registered widget action into the shared follow-up queue once", async () => {
    const followUp = "continue from the current view";
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      enableViewTools: true,
      mcpClientManager: stubManager(),
      hostCapabilities: { message: {} },
    });
    const harness = harnessInstances[0]!;
    harness.viewTools.call.mockImplementationOnce(async () => {
      await harness.onFollowUp?.(followUp);
      return { viewId: "view-a", followUps: [followUp] };
    });

    await ctx.viewTools.widget_call_tool.execute!({
      viewId: "view-a",
      name: "continue",
      arguments: {},
    }, { toolCallId: "webmcp-action", messages: [], context: undefined });

    const queued = await ctx.drainFollowUps();
    expect(queued).toHaveLength(1);
    expect(queued[0] === followUp).toBe(true);
    expect(harness.viewTools.call).toHaveBeenCalledTimes(1);
    await ctx.dispose();
  });

  it("signals a native handoff only for the App action that queued the message", async () => {
    const followUp = "continue with the private fixture transition";
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      enableViewTools: true,
      yieldNativeTurnOnAppMessage: true,
      mcpClientManager: stubManager(),
      hostCapabilities: { message: {} },
    });
    const harness = harnessInstances[0]!;
    const appResult = { content: [{ type: "text", text: "Action completed." }] };
    harness.viewTools.call.mockResolvedValue(appResult);
    harness.waitForFollowUpReceipts.mockResolvedValue(true);
    const call = () => ctx.viewTools.widget_call_tool.execute!({
      viewId: "view-a",
      name: "continue",
      arguments: {},
    }, { toolCallId: "webmcp-action", messages: [], context: undefined });

    expect(readNativeAppHandoff(await call())).toEqual({ queued: false, result: appResult });
    harness.viewTools.call.mockImplementationOnce(
      async (_viewId, _name, _args, _signal, onFollowUpQueued) => {
        await harness.onFollowUp?.(followUp);
        onFollowUpQueued();
        return appResult;
      },
    );
    const result = await call();
    expect(readNativeAppHandoff(result)).toEqual({ queued: true, result: appResult });
    expect(JSON.stringify(result)).not.toContain(followUp);
    expect(readNativeAppHandoff(await call())).toEqual({ queued: false, result: appResult });
    expect(readNativeAppHandoff({
      ...appResult,
      [NATIVE_APP_HANDOFF]: { queued: true, result: appResult },
    })).toBeUndefined();
    expect(await ctx.drainFollowUps()).toEqual([followUp]);
    expect(await ctx.drainFollowUps()).toEqual([]);
    await ctx.dispose();
  });

  it("preserves a mounted call rejection with a receipt and propagates Stop", async () => {
    const ctx = await createBrowserSessionContext({
      model: CLAUDE_MODEL,
      enableComputerUse: true,
      enableViewTools: true,
      yieldNativeTurnOnAppMessage: true,
      mcpClientManager: stubManager(),
    });
    const harness = harnessInstances[0]!;
    const failure = new Error("WebMCP app tool result exceeds the 256 KiB limit");
    const execute = ctx.viewTools.widget_call_tool.execute!;
    const call = (abortSignal?: AbortSignal) => execute(
      { viewId: "view-a", name: "continue", arguments: {} },
      { toolCallId: "mounted-action", messages: [], context: undefined, abortSignal },
    );

    harness.viewTools.call.mockImplementationOnce(async (_viewId, _name, _args, _signal, queued) => {
      queued();
      throw failure;
    });
    expect(readNativeAppHandoff(await call())).toEqual({
      queued: true,
      result: { isError: true, content: [{ type: "text", text: failure.message }] },
    });

    harness.viewTools.call.mockRejectedValueOnce(failure);
    await expect(call()).rejects.toBe(failure);

    const stop = new AbortController();
    harness.viewTools.call.mockImplementationOnce(async (_viewId, _name, _args, _signal, queued) => {
      queued();
      stop.abort();
      throw stop.signal.reason;
    });
    await expect(call(stop.signal)).rejects.toBe(stop.signal.reason);
    await ctx.dispose();
  });

  it("records a view tool call as it ended, with a protected secret scrubbed", async () => {
    const ctx = await createBrowserSessionContext({ model: CLAUDE_MODEL, enableComputerUse: true, enableViewTools: true, mcpClientManager: stubManager() });
    const secret = "pin-7d2f9c41";
    ctx.protectSecrets([{ name: "PIN", value: secret }]);
    const { onViewToolCall } = vi.mocked(McpAppBrowserHarness).mock.calls[0]![0];
    // The harness reports the call as it starts, then fills its record in.
    const record = { viewId: "tc-1", serverId: "srv-1", rawName: "hold", arguments: { pin: secret }, ok: false, widgetToolCalls: [] as WidgetToolCall[], followUps: [] as string[] };
    onViewToolCall!(record);
    Object.assign(record, {
      ok: true,
      widgetToolCalls: [{ name: "hold_seat", args: { pin: secret }, ok: true, elapsedMs: 1 }],
      followUps: [`Held with ${secret}`],
    });

    expect(ctx.viewToolCalls).toEqual([{
      promptIndex: 0,
      call: {
        ...record,
        arguments: { pin: "{{secret:PIN}}" },
        widgetToolCalls: [{ name: "hold_seat", args: { pin: "{{secret:PIN}}" }, ok: true, elapsedMs: 1 }],
        followUps: ["Held with {{secret:PIN}}"],
      },
    }]);
    expect(JSON.stringify(ctx.viewToolCalls)).not.toContain(secret);
    await ctx.dispose();
  });
  it("uses the installed policy for every later widget server call", async () => {
    const manager = new MCPClientManager();
    const execute = vi.spyOn(manager, "executeTool");
    const ctx = await createBrowserSessionContext({ model: CLAUDE_MODEL, enableComputerUse: true, enableViewTools: true, mcpClientManager: manager });
    const policy = vi.fn(async () => ({ content: [], mcpjamPolicyBlock: true }));
    ctx.setWidgetToolCallPolicy(policy);
    const options = vi.mocked(McpAppBrowserHarness).mock.calls[0][0];
    await options.callTool("server", "delete", {});
    await options.callTool("server", "delete", { fromTimer: true });
    expect(policy).toHaveBeenCalledTimes(2);
    expect(execute).not.toHaveBeenCalled();
    await ctx.dispose();
  });
});


it("carries host recordings through rendered, computer and scripted artifact paths", async () => {
  const recorder = new PluginWorkspaceRecorder();
  recorder.open("private-test-key");
  const recording = recorder.snapshot("chatgpt");
  isRenderableMcpAppTool.mockReturnValue(true);
  renderMcpAppToolResult.mockResolvedValue({
    toolCallId: "recorded", toolName: "show_widget", serverId: "server",
    status: "rendered", elapsedMs: 1, ts: 1, pluginWorkspace: recording,
  });
  const ctx = await createBrowserSessionContext({
    model: CLAUDE_MODEL, enableComputerUse: true,
    mcpClientManager: stubManager(),
  });
  await ctx.handleEngineToolResult({
    toolCallId: "recorded", toolName: "show_widget", serverId: "server",
    rawResult: { content: [] }, output: { content: [] }, isError: false,
    stepIndex: 0, promptIndex: 0,
  });
  const harness = harnessInstances[0]!;
  harness.getMountedWidgetId.mockReturnValue("recorded");
  harness.executeAction.mockResolvedValue({
    action: { action: "screenshot" }, widgetToolCalls: [], elapsedMs: 1,
    pluginWorkspace: recording,
  });
  const computer = ctx.computerWidgetTools.computer as {
    execute: (input: unknown, options: unknown) => Promise<unknown>;
  };
  await computer.execute({ action: "screenshot" }, {});
  runScriptedStepImpl.mockResolvedValue({
    ok: true, widgetToolCalls: [], followUps: [], elapsedMs: 1,
    pluginWorkspace: recording,
  });
  await ctx.replayInteractStep("show_widget", { kind: "click", target: { role: { role: "button", name: "Apply" } } });
  expect(ctx.widgetRenderObservations[0]?.pluginWorkspace).toEqual(recording);
  expect(ctx.browserInteractionSteps).toHaveLength(2);
  expect(ctx.browserInteractionSteps.every((step) => step.pluginWorkspace === recording)).toBe(true);
  await ctx.dispose();
});
