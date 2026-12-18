/**
 * `viewToolReturned` against a real App in Chromium: the check calls the
 * view's read-only tool the way `widget_call_tool` does, and the call is the
 * check's own, so it is not one of the run's tool calls.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpAppBrowserHarness, isChromiumInstalled } from "../mcp-app-browser-harness.js";
import type { ViewToolCallRecord } from "../mcp-app-view-tools.js";
import { checkViewToolReturned } from "../view-tool-assertion.js";
import { buildViewCheckAppHtml } from "./view-check-app.js";

const chromiumAvailable = await isChromiumInstalled();
let html: string;
const harnesses: McpAppBrowserHarness[] = [];

beforeAll(async () => {
  html = await buildViewCheckAppHtml();
}, 60_000);
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose();
});

async function mountedApp() {
  const calls: ViewToolCallRecord[] = [];
  const harness = new McpAppBrowserHarness({
    enableViewTools: true,
    onViewToolCall: (call) => calls.push(call),
    getWorkspacePresentation: () => ({ hostStyle: "chatgpt" }),
    readResource: async () => ({ contents: [] }),
    callTool: async () => ({ content: [] }),
    budgets: { paintTimeoutMs: 1000, renderTimeoutMs: 5000, settleTimeoutMs: 500 },
  });
  harnesses.push(harness);
  const observation = await harness.renderWidget({
    toolCallId: "parts-1",
    toolName: "show_parts",
    serverId: "parts",
    html,
    keepMounted: true,
  });
  expect(observation.status).toBe("rendered");
  return { harness, calls };
}

const check = (fields: Record<string, unknown> | undefined, more: Record<string, unknown> = {}) => ({
  kind: "viewToolReturned" as const,
  toolName: "show_parts",
  viewToolName: "read_view",
  ...(fields ? { fields } : {}),
  ...more,
});

describe.runIf(chromiumAvailable)("viewToolReturned in a real App", () => {
  it("passes on fields and on contains, and leaves no tool call in the run", async () => {
    const { harness, calls } = await mountedApp();
    await expect(checkViewToolReturned(harness, "parts-1", check({ picked: "none", count: 0 }))).resolves.toEqual({ ok: true });
    await expect(
      checkViewToolReturned(harness, "parts-1", check(undefined, { arguments: { verbose: true }, contains: "parts board" })),
    ).resolves.toEqual({ ok: true });
    expect(calls).toEqual([]);
    expect(harness.viewTools.drainRecords()).toEqual([]);
  }, 60_000);

  it("fails with what the App answered", async () => {
    const { harness } = await mountedApp();
    await expect(checkViewToolReturned(harness, "parts-1", check({ picked: "bolt" }))).resolves.toEqual({
      ok: false,
      reason: 'read_view returned picked "none", not "bolt". The App answered {"picked":"none","count":0}.',
    });
    await expect(checkViewToolReturned(harness, "parts-1", check(undefined, { contains: "washer" }))).resolves.toEqual({
      ok: false,
      reason: 'read_view\'s answer doesn\'t contain "washer". The App answered {"picked":"none","count":0}.',
    });
  }, 60_000);

  it("refuses a tool that isn't read-only, and names the tools for one the App doesn't publish", async () => {
    const { harness } = await mountedApp();
    await expect(checkViewToolReturned(harness, "parts-1", check({ opened: true }, { viewToolName: "open_part" }))).resolves.toEqual({
      ok: false,
      reason: "open_part can change the App, so a check cannot call it. Choose a read-only view tool.",
    });
    await expect(checkViewToolReturned(harness, "parts-1", check({ a: 1 }, { viewToolName: "read_parts" }))).resolves.toEqual({
      ok: false,
      reason: "The App publishes no tool named read_parts. Its tools are read_view, open_part, slow_view.",
    });
    expect(harness.isWidgetMounted("parts-1")).toBe(true);
  }, 60_000);

  it("stops waiting for a tool that doesn't answer, and closes the App it left unsure", async () => {
    const { harness } = await mountedApp();
    await expect(
      checkViewToolReturned(harness, "parts-1", check({ a: 1 }, { viewToolName: "slow_view" }), 2000),
    ).resolves.toEqual({
      ok: false,
      reason: "slow_view didn't answer within 2 seconds, so MCPJam closed the App. Check that the tool returns a result.",
    });
    expect(harness.isWidgetMounted("parts-1")).toBe(false);
  }, 60_000);
});
