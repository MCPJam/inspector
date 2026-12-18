/**
 * An eval's steps on the vendor's App: matched inside the App's frame only,
 * acted on by ref, recorded with a picture only when the page may be
 * captured, and failed with a reason when the locator or the App can't be
 * used. The last block drives a real Chromium
 * page shaped like claude.ai's (a card, a proxy frame on another origin, the
 * App's own frame), with a vendor "Edit" button outside the App.
 *
 * Evidence: fixture (a recorded claude.ai tree and a canned page), not a live
 * vendor.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser } from "playwright";
import type { EvalTraceWidgetToolCall, RunnerBrowserInteractionStep } from "@/shared/eval-trace";
import { isChromiumInstalled } from "../../../utils/browser-rendering-setup";
import { claudeWebPageModule } from "../../../utils/harness/real-ui/claude-web";
import { pollUntil, type PageDriver } from "../../../utils/harness/real-ui/page-driver";
import { createPlaywrightDriver } from "../../../utils/harness/real-ui/playwright-driver";
import { CLAUDE_APP_TREE } from "../../../utils/harness/real-ui/__tests__/claude-app-tree.fixture";
import { createVendorPageSteps } from "../vendor-page-steps";

function fakeDriver(tree = CLAUDE_APP_TREE) {
  const driver = {
    kind: "playwright",
    canEvaluate: false,
    playwrightSelectors: true,
    navigate: vi.fn(),
    url: async () => "https://claude.ai/chat/1",
    evaluate: vi.fn(),
    waitFor: pollUntil,
    click: vi.fn(),
    type: vi.fn(),
    press: vi.fn(async () => undefined),
    readText: async () => undefined,
    screenshot: vi.fn(async () => ({ mediaType: "image/jpeg" as const, data: new Uint8Array([0xff, 0xd8]) })),
    pointer: vi.fn(async () => undefined),
    fillRef: vi.fn(async () => undefined),
    pressRef: vi.fn(async () => undefined),
    accessibilityTree: vi.fn(async () => tree),
  } satisfies PageDriver;
  return driver;
}

/** claude.ai's App frames, on a page the test says may or may not be captured. */
const claudeApps = (capturable = true) => ({
  appFrames: claudeWebPageModule.appFrames,
  captureSafe: vi.fn(async () => capturable),
});

function steps(driver: PageDriver, calls: EvalTraceWidgetToolCall[] = [], capturable = true) {
  const recorded: RunnerBrowserInteractionStep[] = [];
  const runner = createVendorPageSteps({
    driver,
    module: claudeApps(capturable),
    turnId: "turn-1",
    promptIndex: 0,
    settleMs: 0,
    appWaitMs: 0,
    callsBetween: () => calls,
    record: (step) => recorded.push(step),
  });
  return { runner, recorded };
}

const EDIT = { role: { role: "button", name: "Edit" } };

describe("vendor page steps", () => {
  it("records a step without a picture when the page may not be captured", async () => {
    const driver = fakeDriver();
    const { runner, recorded } = steps(driver, [], false);
    expect(await runner.replayInteractStep("create_view", { kind: "click", target: EDIT })).toEqual({ ok: true });
    expect(recorded).toEqual([expect.objectContaining({ action: "left_click", ok: true })]);
    expect(recorded[0]!.screenshotBase64).toBeUndefined();
    expect(driver.screenshot).not.toHaveBeenCalled();
  });

  it("clicks the App's own button, never the vendor's of the same name, and records it", async () => {
    const driver = fakeDriver();
    const { runner, recorded } = steps(driver);
    expect(await runner.replayInteractStep("create_view", { kind: "click", target: EDIT })).toEqual({ ok: true });
    expect(driver.pointer).toHaveBeenCalledWith({ verb: "click", target: { ref: "f14e10" } });
    expect(recorded).toEqual([
      expect.objectContaining({
        toolCallId: "web-steps:turn-1",
        stepIndex: 0,
        action: "left_click",
        ok: true,
        source: "scripted",
        toolName: "create_view",
        locatorLabel: 'role=button[name="Edit"]',
        screenshotBase64: "/9g=",
      }),
    ]);
  });

  it("types by ref, and presses keys in the App rather than wherever the vendor's page has focus", async () => {
    const driver = fakeDriver(`${CLAUDE_APP_TREE}\n`.replace('- button "Edit" [ref=f14e10]', '- textbox "Label" [ref=f14e11]: Client'));
    const { runner } = steps(driver);
    await runner.replayInteractStep("create_view", { kind: "type", target: { role: { role: "textbox" } }, text: "API" });
    await runner.replayInteractStep("create_view", { kind: "key", key: "Enter" });
    expect(driver.fillRef).toHaveBeenCalledWith("f14e11", "API");
    expect(driver.pressRef).toHaveBeenCalledWith("f12e2", "Enter");
    expect(driver.press).not.toHaveBeenCalled();
  });

  it("refuses a key on a browser that can't press one in the App", async () => {
    const { pressRef: _cantPressInApp, ...driver } = fakeDriver();
    const outcome = await steps(driver).runner.replayInteractStep("create_view", { kind: "key", key: "Enter" });
    expect(outcome).toEqual({ ok: false, code: "unsupported_on_vendor_page", reason: expect.stringContaining("can't press keys") });
    expect(driver.press).not.toHaveBeenCalled();
  });

  it("refuses CSS and test-id locators without acting", async () => {
    const driver = fakeDriver();
    const { runner, recorded } = steps(driver);
    const outcome = await runner.replayInteractStep("create_view", { kind: "click", target: { css: "button.edit" } });
    expect(outcome).toEqual({ ok: false, code: "unsupported_on_vendor_page", reason: expect.stringContaining("Use a role or text locator") });
    expect(driver.pointer).not.toHaveBeenCalled();
    expect(recorded[0]).toMatchObject({ ok: false });
    const assertion = await runner.evaluateWidgetAssertion("create_view", { kind: "elementVisible", target: { testId: "edit" } });
    expect(assertion).toEqual({ ok: false, code: "unsupported_on_vendor_page", reason: expect.stringContaining("Use a role or text locator") });
  });

  it("can't run a view tool check on the vendor's page, without reading it", async () => {
    const driver = fakeDriver();
    const { runner, recorded } = steps(driver);
    const outcome = await runner.evaluateWidgetAssertion("create_view", {
      kind: "viewToolReturned",
      toolName: "create_view",
      viewToolName: "read_view",
      fields: { label: "Client" },
    });
    expect(outcome).toEqual({
      ok: false,
      code: "unsupported_on_vendor_page",
      reason: "View tool checks can't run on the vendor's page, where MCPJam can't call the App's tools. Choose a client without a harness for this case.",
    });
    expect(recorded).toEqual([]);
  });

  it("fails closed when the newest App is another tool's, names no tool, or there is none", async () => {
    expect(await steps(fakeDriver()).runner.replayInteractStep("show_map", { kind: "click", target: EDIT })).toEqual({
      ok: false,
      reason: 'no App for tool "show_map" on the vendor\'s page (the newest is "create_view")',
    });
    const unnamed = fakeDriver(CLAUDE_APP_TREE.replace("      - generic [ref=f6e190]: · create_view\n", ""));
    expect(await steps(unnamed).runner.replayInteractStep("create_view", { kind: "click", target: EDIT })).toEqual({
      ok: false,
      reason: 'no App for tool "create_view" on the vendor\'s page (the newest App\'s card names no tool)',
    });
    expect(unnamed.pointer).not.toHaveBeenCalled();
    const bare = fakeDriver('- main [ref=e1]:\n  - button "Edit" [ref=e2]');
    expect((await steps(bare).runner.replayInteractStep("create_view", { kind: "click", target: EDIT })).ok).toBe(false);
    expect(bare.pointer).not.toHaveBeenCalled();
  });

  it("acts only on an App the latest prompt drew, never an earlier prompt's", async () => {
    const driver = fakeDriver();
    const runner = createVendorPageSteps({
      driver,
      module: claudeApps(),
      turnId: "turn-2",
      promptIndex: 1,
      settleMs: 0,
      appWaitMs: 0,
      appsBefore: 1,
      record: () => undefined,
    });
    expect(await runner.replayInteractStep("create_view", { kind: "click", target: EDIT })).toEqual({
      ok: false,
      reason: 'no App for tool "create_view" on the vendor\'s page from the prompt before this step',
    });
    expect(driver.pointer).not.toHaveBeenCalled();
  });

  it("waits for an App claude.ai is still loading into its card", async () => {
    const driver = fakeDriver();
    const loading = CLAUDE_APP_TREE.replace(/\n {8}- main \[ref=f14e2\]:[\s\S]*?(?=\n  - paragraph)/, "");
    driver.accessibilityTree.mockResolvedValueOnce(loading).mockResolvedValueOnce(loading);
    const runner = createVendorPageSteps({
      driver,
      module: claudeApps(),
      turnId: "turn-1",
      promptIndex: 0,
      settleMs: 0,
      appWaitMs: 5_000,
      record: () => undefined,
    });
    expect(await runner.replayInteractStep("create_view", { kind: "click", target: EDIT })).toEqual({ ok: true });
    expect(driver.accessibilityTree).toHaveBeenCalledTimes(3);
  });

  it("says nothing matched rather than act elsewhere", async () => {
    const outcome = await steps(fakeDriver()).runner.replayInteractStep("create_view", {
      kind: "click",
      target: { role: { role: "button", name: "Delete" } },
    });
    expect(outcome).toEqual({ ok: false, reason: expect.stringContaining('Nothing in the "create_view" App matches') });
  });

  it("can't run on a vendor whose Apps it can't find", async () => {
    const recorded: RunnerBrowserInteractionStep[] = [];
    const runner = createVendorPageSteps({
      driver: fakeDriver(),
      module: { captureSafe: async () => true },
      turnId: "turn-1",
      promptIndex: 0,
      record: (step) => recorded.push(step),
    });
    expect(await runner.evaluateWidgetAssertion("create_view", { kind: "textVisible", text: "Client" })).toEqual({
      ok: false,
      code: "unsupported_on_vendor_page",
      reason: "Steps can't run on this vendor's page yet.",
    });
    expect(recorded[0]?.assertion).toMatchObject({ type: "textVisible", passed: false });
  });

  it("judges what the App shows, and the calls made while steps ran", async () => {
    const call: EvalTraceWidgetToolCall = { name: "save_checkpoint", args: { id: "c1" }, ok: true, elapsedMs: 4 };
    const { runner, recorded } = steps(fakeDriver(), [call]);
    const outcome = await runner.replayInteractStep("create_view", { kind: "click", target: EDIT });
    expect(outcome.widgetToolCalls).toEqual([call]);
    expect(recorded[0]?.widgetToolCalls).toEqual([call]);
    const verdicts = await Promise.all([
      runner.evaluateWidgetAssertion("create_view", { kind: "textVisible", text: "Server" }),
      runner.evaluateWidgetAssertion("create_view", { kind: "textVisible", text: "Claude responded" }),
      runner.evaluateWidgetAssertion("create_view", { kind: "elementVisible", target: { text: "Open in Excalidraw" } }),
      runner.evaluateWidgetAssertion("create_view", { kind: "elementHidden", target: { role: { role: "button", name: "Expand view" } } }),
      runner.evaluateWidgetAssertion("create_view", { kind: "widgetToolCalled", calledToolName: "save_checkpoint" }),
      runner.evaluateWidgetAssertion("create_view", { kind: "widgetToolCalled", calledToolName: "export" }),
    ]);
    expect(verdicts.map((verdict) => verdict.ok)).toEqual([true, false, true, true, true, false]);
  });
});

const CHROMIUM_AVAILABLE = await isChromiumInstalled();
describe.skipIf(!CHROMIUM_AVAILABLE)("vendor page steps on a real page", { timeout: 60_000 }, () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser.close();
  });

  it("reaches the App two frames down and clicks its button by ref", async () => {
    const context = await browser.newContext();
    const tab = await context.newPage();
    const app = `<main><button onclick="document.title='app clicked'">Edit</button><p>Client</p></main>`;
    await tab.route("https://vendor.test/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<main><button onclick="document.title='vendor clicked'">Edit</button>
          <div><span>MCPJam demo</span> <span style="display:inline-block">· create_view</span></div>
          <iframe src="https://apps.test/proxy" width="400" height="200"></iframe></main>`,
      }),
    );
    await tab.route("https://apps.test/**", (route) =>
      route.fulfill({ contentType: "text/html", body: `<iframe srcdoc="${app.replace(/"/g, "&quot;")}" width="380" height="180"></iframe>` }),
    );
    await tab.goto("https://vendor.test/chat/1");
    const driver = await createPlaywrightDriver(tab, { sites: ["https://vendor.test"] });
    await tab.frameLocator("iframe").frameLocator("iframe").getByText("Client").waitFor();
    const recorded: RunnerBrowserInteractionStep[] = [];
    const runner = createVendorPageSteps({ driver, module: claudeApps(), turnId: "t", promptIndex: 0, settleMs: 0, record: (step) => recorded.push(step) });

    expect(await runner.replayInteractStep("create_view", { kind: "click", target: EDIT })).toEqual({ ok: true });
    const inner = tab.frames().find((frame) => frame.url() === "about:srcdoc")!;
    expect(await inner.title()).toBe("app clicked");
    expect(await tab.title()).toBe("");
    expect((await runner.evaluateWidgetAssertion("create_view", { kind: "textVisible", text: "Client" })).ok).toBe(true);
    expect(recorded.map((step) => Boolean(step.screenshotBase64))).toEqual([true, true]);
    await context.close();
  });

  it("presses a key in the App, not in the vendor's focused message box", async () => {
    const context = await browser.newContext();
    const tab = await context.newPage();
    const app = `<body onkeydown="document.title='app got '+event.key"><p>Client</p></body>`;
    await tab.route("https://vendor.test/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<main><div><span>MCPJam demo</span> <span style="display:inline-block">· create_view</span></div>
          <iframe src="https://apps.test/proxy" width="400" height="200"></iframe>
          <textarea autofocus onkeydown="document.title='vendor got '+event.key"></textarea></main>`,
      }),
    );
    await tab.route("https://apps.test/**", (route) =>
      route.fulfill({ contentType: "text/html", body: `<iframe srcdoc="${app.replace(/"/g, "&quot;")}" width="380" height="180"></iframe>` }),
    );
    await tab.goto("https://vendor.test/chat/1");
    const driver = await createPlaywrightDriver(tab, { sites: ["https://vendor.test"] });
    await tab.frameLocator("iframe").frameLocator("iframe").getByText("Client").waitFor();
    await tab.locator("textarea").focus();
    const runner = createVendorPageSteps({ driver, module: claudeApps(), turnId: "t", promptIndex: 0, settleMs: 0, record: () => undefined });

    expect(await runner.replayInteractStep("create_view", { kind: "key", key: "Enter" })).toEqual({ ok: true });
    const inner = tab.frames().find((frame) => frame.url() === "about:srcdoc")!;
    expect(await inner.title()).toBe("app got Enter");
    expect(await tab.title()).toBe("");
    await context.close();
  });
});
