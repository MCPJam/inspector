import { afterEach, describe, expect, it, vi } from "vitest";
import type { Browser, BrowserContext, Frame, Page } from "playwright";
import {
  DEFAULT_HARNESS_BUDGETS,
  McpAppBrowserHarness,
  type McpAppBrowserHarnessOptions,
  type WidgetToolCall,
} from "../mcp-app-browser-harness";
import { VIEW_ACTION_TIMEOUT_MS } from "../webmcp-view/action-queue";
import type { AppCallCollector } from "../browser-harness/app-call-collector";

const harnesses: McpAppBrowserHarness[] = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose();
});

async function fixture(options: Partial<McpAppBrowserHarnessOptions> = {}) {
  const bindings = new Map<string, Parameters<Page["exposeBinding"]>[1]>();
  let hostUrl = "about:blank";
  const frame = { url: () => hostUrl } as Frame;
  const page = {
    on: vi.fn(),
    exposeBinding: vi.fn(async (name, callback) => bindings.set(name, callback)),
    goto: vi.fn(async (url: string) => { hostUrl = url; return null; }),
    setContent: vi.fn(async () => {}),
    addScriptTag: vi.fn(),
    mainFrame: () => frame,
    // What a scripted `wait` step and its tool-call wait use of the page.
    waitForTimeout: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    waitForLoadState: vi.fn(async () => {}),
    screenshot: vi.fn(async () => { throw new Error("no screenshots here"); }),
  } as Pick<Page, "on" | "exposeBinding" | "goto" | "setContent" | "addScriptTag" | "mainFrame" | "waitForTimeout" | "waitForLoadState" | "screenshot">;
  const context = {
    route: vi.fn(),
    newPage: vi.fn(async () => page as Page),
    on: vi.fn(),
    close: vi.fn(async () => {}),
  } as Pick<BrowserContext, "route" | "newPage" | "on" | "close">;
  const browser = {
    newContext: vi.fn(async () => context as BrowserContext),
    close: vi.fn(async () => {}),
  } as Pick<Browser, "newContext" | "close">;
  class TestHarness extends McpAppBrowserHarness {
    protected async loadChromium() {
      return {
        executablePath: () => process.execPath,
        launch: vi.fn(async () => browser as Browser),
      };
    }
  }
  const callTool = vi.fn(async () => ({ content: [] }));
  const harness = new TestHarness({ callTool, readResource: vi.fn(), ...options });
  harnesses.push(harness);
  // Empty HTML installs the real Node bindings without a browser document.
  await harness.renderWidget({
    toolCallId: "view",
    serverId: "saved",
    toolName: "show",
    html: "",
  });
  harness["mounted"].set("view", { serverId: "saved", title: "Show", actionCount: 0 });
  harness["activeWidgetId"] = "view";
  const call = bindings.get("__mcpjamHostRpc")!;
  const source = { page: page as Page, frame, context: context as BrowserContext };
  return {
    harness,
    callTool,
    bindings,
    source,
    navigate: (url: string) => { hostUrl = url; },
    invoke: (name = "refresh") => call(source, {
      widgetId: "view", name, args: { value: 1 },
    }),
  };
}

/** The app calls a harness recorded, as the next action would collect them. */
function recordedCalls(calls: AppCallCollector<WidgetToolCall>) {
  calls.begin("view");
  return calls.collect().records;
}

describe("headless App server-tool admission", () => {
  it("refuses bindings if the main frame has left the trusted workspace", async () => {
    const f = await fixture();
    f.navigate("https://example.invalid");
    expect(await f.invoke()).toEqual({ error: "Host binding unavailable" });
    expect(f.callTool).not.toHaveBeenCalled();
  });

  it.each([{}, { serverTools: false }])(
    "does not dispatch without the host serverTools capability: %j",
    async (hostCapabilities) => {
      const f = await fixture({ hostCapabilities, blockModelOnlyCalls: false });
      expect(await f.invoke()).toHaveProperty("error");
      expect(f.callTool).not.toHaveBeenCalled();
    },
  );

  it("allows a model-only call with the explicit opt-out", async () => {
    const f = await fixture({
      blockModelOnlyCalls: false,
      resolveToolVisibility: () => ["model"],
    });
    expect(await f.invoke()).toEqual({ result: { content: [] } });
    expect(f.callTool).toHaveBeenCalledTimes(1);
  });

  it.each([{ visibility: ["model"] }, { visibility: ["model", "model"] }] as const)(
    "refuses explicit model-only visibility $visibility",
    async ({ visibility }) => {
      const f = await fixture({ resolveToolVisibility: () => [...visibility] });
      expect(await f.invoke()).toHaveProperty("error");
      expect(f.callTool).not.toHaveBeenCalled();
    },
  );

  it.each([
    { visibility: undefined },
    { visibility: ["app"] },
    { visibility: ["model", "app"] },
  ] as const)(
    "allows default or app-visible tools: $visibility",
    async ({ visibility }) => {
      const f = await fixture({
        resolveToolVisibility: () => visibility ? [...visibility] : undefined,
      });
      expect(await f.invoke()).toEqual({ result: { content: [] } });
      expect(f.callTool).toHaveBeenCalledWith("saved", "refresh", { value: 1 }, expect.any(Function), "view");
    },
  );

  it("passes a live current-view predicate to app actions", async () => {
    let isCurrentView!: () => boolean;
    const callTool = vi.fn(async (
      _serverId: string,
      _name: string,
      _args: Record<string, unknown>,
      currentView?: () => boolean,
    ) => {
      if (!currentView) throw new Error("Expected current-view predicate");
      isCurrentView = currentView;
      return { content: [] };
    });
    const f = await fixture({ callTool });

    await f.invoke();
    expect(isCurrentView()).toBe(true);

    f.harness["mounted"].set("other", { serverId: "other", title: "Other", actionCount: 0 });
    f.harness["activeWidgetId"] = "other";
    expect(isCurrentView()).toBe(false);
  });

  it("checks current metadata on every call", async () => {
    let visibility: Array<"model" | "app"> = ["app"];
    const f = await fixture({ resolveToolVisibility: () => visibility });
    await f.invoke();
    visibility = ["model"];
    expect(await f.invoke()).toHaveProperty("error");
    expect(f.callTool).toHaveBeenCalledTimes(1);
  });

  it("refuses calls after the mounted owner closes", async () => {
    const f = await fixture();
    f.harness["mounted"].delete("view");
    expect(await f.invoke()).toHaveProperty("error");
    expect(f.callTool).not.toHaveBeenCalled();
  });

  it("refuses a replaced owner while metadata is being read", async () => {
    let release!: (visibility: Array<"model" | "app">) => void;
    const pending = new Promise<Array<"model" | "app">>((resolve) => { release = resolve; });
    const f = await fixture({ resolveToolVisibility: () => pending });
    const request = f.invoke();
    expect(f.harness["pendingRpcCount"]).toBe(1);
    f.harness["mounted"].set("view", { serverId: "other", title: "Show", actionCount: 0 });
    release(["app"]);
    expect(await request).toHaveProperty("error");
    expect(f.harness["pendingRpcCount"]).toBe(0);
    expect(f.callTool).not.toHaveBeenCalled();
  });

  it("counts a slow visibility lookup as running for the action that admitted the call, and keeps its record", async () => {
    let release!: (visibility: Array<"model" | "app">) => void;
    const pending = new Promise<Array<"model" | "app">>((resolve) => { release = resolve; });
    const f = await fixture({ enableViewTools: true, resolveToolVisibility: () => pending });
    const calls = f.harness["appCalls"];
    calls.begin("view");
    const request = f.invoke();
    expect(calls.runningNow()).toEqual([{ name: "refresh", elapsedMs: expect.any(Number) }]);
    calls.begin("view");
    expect(calls.runningNow()).toEqual([]);
    release(["app"]);
    await request;
    expect(calls.collect()).toEqual({ records: [expect.objectContaining({ name: "refresh", ok: true })], earlier: 1 });
  });

  it("refuses dispatch when current metadata cannot be read", async () => {
    const f = await fixture({ resolveToolVisibility: async () => { throw new Error("unavailable"); } });
    expect(await f.invoke()).toHaveProperty("error");
    expect(f.callTool).not.toHaveBeenCalled();
  });

  it("rechecks host permissions after metadata lookup", async () => {
    const hostCapabilities = { serverTools: {} as object };
    let release!: (visibility: Array<"model" | "app">) => void;
    const pending = new Promise<Array<"model" | "app">>((resolve) => { release = resolve; });
    const f = await fixture({ hostCapabilities, resolveToolVisibility: () => pending });
    const request = f.invoke();
    f.harness["opts"].hostCapabilities = {};
    release(["app"]);
    expect(await request).toHaveProperty("error");
    expect(f.callTool).not.toHaveBeenCalled();
    expect(f.harness["pendingRpcCount"]).toBe(0);
  });

  it("does not retain messages when the host disables them", async () => {
    const f = await fixture({ hostCapabilities: { serverTools: {} } });
    await f.bindings.get("__mcpjamHostFollowUp")!(f.source, { widgetId: "view", text: "hello" });
    expect(f.harness["followUpBuffer"]).toEqual([]);
  });

  it("records an isError result as failed and still returns it to the App", async () => {
    const result = {
      isError: true,
      content: [{ type: "text", text: "Item is out of stock" }],
    };
    const f = await fixture({ callTool: vi.fn(async () => result) });

    expect(await f.invoke()).toEqual({ result });
    const recorded = recordedCalls(f.harness["appCalls"]);
    expect(recorded).toEqual([
      expect.objectContaining({ name: "refresh", ok: false, result }),
    ]);
    expect(recorded[0]).not.toHaveProperty("error");
  });

  it("records a normal result as ok", async () => {
    const f = await fixture();
    await f.invoke();
    expect(recordedCalls(f.harness["appCalls"])).toEqual([
      expect.objectContaining({ ok: true, result: { content: [] } }),
    ]);
  });

  it("records a call that threw as failed, with its error and no result", async () => {
    const callTool = vi.fn(async () => {
      throw new Error("connection closed");
    });
    const f = await fixture({ callTool });

    expect(await f.invoke()).toEqual({ error: "connection closed" });
    const recorded = recordedCalls(f.harness["appCalls"]);
    expect(recorded).toEqual([
      expect.objectContaining({ ok: false, error: "connection closed" }),
    ]);
    expect(recorded[0]).not.toHaveProperty("result");
  });

  it.each(["frame", "page"] as const)("refuses calls from a different %s", async (field) => {
    const f = await fixture();
    const source = { ...f.source, [field]: {} };
    expect(await f.bindings.get("__mcpjamHostRpc")!(source, {
      widgetId: "view", name: "refresh", args: {},
    })).toHaveProperty("error");
    expect(f.callTool).not.toHaveBeenCalled();
    expect(await f.bindings.get("__mcpjamHostReadResource")!(source, {
      widgetId: "view", params: { uri: "resource://file" },
    })).toHaveProperty("error");
    await expect(f.bindings.get("__mcpjamHostContext")!(source, {
      widgetId: "view", params: {},
    })).rejects.toThrow("Host binding unavailable");
    await f.bindings.get("__mcpjamHostFollowUp")!(source, {
      widgetId: "view", text: "hello",
    });
    expect(f.harness["followUpBuffer"]).toEqual([]);
  });
});

describe("app tool calls a scripted step started", () => {
  const wait = { kind: "wait", ms: 10 } as const;
  const slowCall = (ms: number) => vi.fn(() => new Promise((resolve) => setTimeout(() => resolve({ content: [] }), ms)));

  it("waits past the settle budget for a call the step started, and returns it with the step", async () => {
    const f = await fixture({ budgets: { settleTimeoutMs: 100 }, callTool: slowCall(400) });
    const step = f.harness.runScriptedStep({ toolCallId: "view", step: wait });
    const call = f.invoke("hold_seat");
    const result = await step;
    expect(result.widgetToolCalls).toEqual([expect.objectContaining({ name: "hold_seat", ok: true })]);
    expect(result.appCallsRunning).toBeUndefined();
    expect(result.appCallWaitMs).toBeGreaterThanOrEqual(300);
    await call;
  });

  it("reports a call still running at the cap, and the next step returns it once it ends", async () => {
    const f = await fixture({ budgets: { settleTimeoutMs: 50, appCallTimeoutMs: 200 }, callTool: slowCall(500) });
    const first = f.harness.runScriptedStep({ toolCallId: "view", step: wait });
    const call = f.invoke("hold_seat");
    const running = await first;
    expect(running.widgetToolCalls).toEqual([]);
    expect(running.appCallsRunning).toEqual([{ name: "hold_seat", elapsedMs: expect.any(Number) }]);
    expect(running.appCallsRunning![0]!.elapsedMs).toBeGreaterThanOrEqual(150);

    // The next step does not wait on the earlier step's call past its settle budget.
    const second = await f.harness.runScriptedStep({ toolCallId: "view", step: wait });
    expect(second.appCallWaitMs).toBeLessThan(200);
    expect(second.appCallsRunning).toBeUndefined();
    await call;
    const third = await f.harness.runScriptedStep({ toolCallId: "view", step: wait });
    expect(third.widgetToolCalls).toEqual([expect.objectContaining({ name: "hold_seat", ok: true })]);
    expect(third.earlierAppCalls).toBe(1);
  });

  it("stops waiting at the step's signal, reporting the call still running", async () => {
    const f = await fixture({ budgets: { settleTimeoutMs: 50 }, callTool: slowCall(1_000) });
    const step = f.harness.runScriptedStep({ toolCallId: "view", step: wait, signal: AbortSignal.timeout(150) });
    const call = f.invoke("hold_seat");
    const result = await step;
    expect(result.appCallsRunning).toEqual([{ name: "hold_seat", elapsedMs: expect.any(Number) }]);
    expect(result.appCallWaitMs).toBeLessThan(600);
    await call;
  });

  it("stops waiting for a call well before a view action is cut off and its App dismissed", () => {
    expect(DEFAULT_HARNESS_BUDGETS.appCallTimeoutMs).toBeGreaterThan(DEFAULT_HARNESS_BUDGETS.settleTimeoutMs);
    expect(VIEW_ACTION_TIMEOUT_MS - DEFAULT_HARNESS_BUDGETS.appCallTimeoutMs).toBeGreaterThanOrEqual(5_000);
  });

  it("waits no longer than the settle budget's quiet interval when the step starts no call", async () => {
    const f = await fixture({ budgets: { settleTimeoutMs: 2_000, appCallTimeoutMs: 30_000 } });
    const result = await f.harness.runScriptedStep({ toolCallId: "view", step: wait });
    expect(result).toMatchObject({ ok: true, widgetToolCalls: [] });
    expect(result.appCallWaitMs).toBeLessThan(500);
  });
});
