/**
 * An agent step against a real app in headless Chromium, through the step
 * executor and the eval browser session, as a run drives it.
 */
import { build } from "esbuild";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ToolExecutionOptions } from "ai";
import type { MCPClientManager } from "@mcpjam/sdk";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { LiveBrowserFrame } from "@/shared/browser-live-frame";
import type { TestStep } from "@/shared/steps";
import { isChromiumInstalled } from "../../../../utils/mcp-app-browser-harness";
import { createBrowserSessionContext } from "../../../browser-session-context";
import { createStepExecutionState, executeSteps } from "../../step-executor";
import { buildStepResultRecords } from "../../step-verdict-adapters";
import type { AgentStepModel, AgentStepModelRequest } from "../model";

const chromiumAvailable = await isChromiumInstalled();
const PIN = "pin-7d2f9c41";

// An app that shows what is typed into its PIN field in its own text and in
// a button's name, and passes it on every way an app can: a tool call, a
// follow-up, model context, the console and a view tool. Its seat map button
// makes no tool call; its hold button shows "Seat held" once its call returns.
const APP_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "pin-echo", version: "1.0.0" });
(async () => {
  await app.connect();
  document.body.innerHTML = '<input aria-label="PIN"><p id="echo">Enter your PIN</p><button id="map">Seat map</button><button id="hold">Hold seat</button><p id="status"></p>';
  const pin = document.querySelector("input");
  const echo = document.getElementById("echo");
  const hold = document.getElementById("hold");
  pin.addEventListener("input", () => {
    echo.textContent = "Signed in with " + pin.value;
    hold.textContent = "Hold seat for " + pin.value;
    console.error("PIN is " + pin.value);
    app.updateModelContext({ content: [{ type: "text", text: "The PIN is " + pin.value }] }).catch(() => {});
  });
  document.getElementById("map").addEventListener("click", () => { echo.textContent = "Seats 12A and 14C are free"; });
  hold.addEventListener("click", () => {
    app.callServerTool({ name: "hold_seat", arguments: { pin: pin.value } })
      .then(() => { document.getElementById("status").textContent = "Seat held"; }, () => {});
    app.sendMessage({ role: "user", content: [{ type: "text", text: "Held with " + pin.value }] }).catch(() => {});
  });
  if (document.modelContext) await document.modelContext.registerTool({
    name: "read_pin", description: "Read the PIN", inputSchema: { type: "object", properties: {} },
    execute: async () => ({ pin: pin.value }),
  });
})();
`;

let appHtml = "";
beforeAll(async () => {
  const bundle = await build({
    stdin: { contents: APP_SRC, resolveDir: process.cwd(), loader: "ts" },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  appHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>${bundle.outputFiles[0]!.text}</script></body></html>`;
}, 60_000);

/** The item number the model's observation gives `item`, e.g. `button "Hold seat"`. */
function itemNumber(prompt: string, item: string): number | undefined {
  const line = prompt.split("\n").find((entry) => /^\d+\. /.test(entry) && entry.endsWith(`. ${item}`));
  return line ? Number.parseInt(line, 10) : undefined;
}

/** A model that answers each call with the next reply, recording what it read. */
function modelActing(replies: Array<(prompt: string) => object>) {
  const requests: AgentStepModelRequest[] = [];
  const model: AgentStepModel = async (request) => {
    requests.push(request);
    const next = replies.shift();
    return { text: JSON.stringify(next ? next(request.prompt) : { action: "give_up", reason: "out of replies" }) };
  };
  return { model, requests };
}

const SHOW: TestStep = { id: "show", kind: "toolCall", serverName: "pins", toolName: "show_pin", arguments: {} };

/** Runs `steps` against the app, as an eval iteration opens its session and runs its steps. */
async function runInPinApp(steps: TestStep[], replies: Array<(prompt: string) => object>, holdSeatMs = 0) {
  const executeTool = vi.fn(async (_server: string, _tool: string, args: Record<string, unknown>) => {
    await new Promise((resolve) => setTimeout(resolve, holdSeatMs));
    return { content: [{ type: "text", text: `Seat held for ${String(args.pin)}` }] };
  });
  const manager = {
    getAllToolsMetadata: () => ({ show_pin: { ui: { resourceUri: "ui://pin" } } }),
    readResource: async () => ({ contents: [{ uri: "ui://pin", text: appHtml, _meta: { ui: {} } }] }),
    listTools: async () => ({ tools: [{ name: "hold_seat", inputSchema: { type: "object" } }] }),
    executeTool,
  } as unknown as MCPClientManager;
  const frames: LiveBrowserFrame[] = [];
  const browser = await createBrowserSessionContext({
    mcpClientManager: manager,
    enableViewTools: true,
    onBrowserAction: (frame) => frames.push(frame),
  });
  const { model, requests } = modelActing(replies);
  const followUps: string[] = [];
  const spans: EvalTraceSpan[] = [];
  const state = createStepExecutionState();
  const result = await executeSteps({
    steps,
    state,
    browser,
    projectSecrets: async (names) => new Map(names.map((name) => [name, PIN])),
    onClientDecision: (span) => spans.push(span),
    handlers: {
      onPrompt: async () => ({}),
      onToolCall: async ({ step }) => {
        await browser.renderPinnedToolResult({
          toolCallId: "tc-pin",
          toolName: step.toolName,
          serverId: "pins",
          toolInput: {},
          output: { content: [{ type: "text", text: "Enter your PIN" }] },
        });
        return {};
      },
      onFollowUp: async ({ text }) => {
        followUps.push(text);
        return {};
      },
      onAgentModel: model,
    },
  }).catch(async (error: unknown) => {
    await browser.dispose();
    throw error;
  });
  return { browser, executeTool, frames, requests, followUps, spans, state, result };
}

/** Everything a run records or hands on from the session, the app's view tools included. */
async function recordedBy(run: Awaited<ReturnType<typeof runInPinApp>>, steps: TestStep[]) {
  const { browser } = run;
  const options = { toolCallId: "view-1", messages: [] } as ToolExecutionOptions;
  const listed = await browser.viewTools.widget_tools!.execute!({}, options);
  const read = await browser.viewTools.widget_call_tool!.execute!(
    { viewId: (listed as { viewId: string }).viewId, name: "read_pin", arguments: {} },
    options,
  );
  return {
    state: run.state,
    results: buildStepResultRecords(run.state, steps),
    spans: run.spans,
    modelRequests: run.requests,
    followUps: run.followUps,
    pendingFollowUps: await browser.drainFollowUps(),
    interactionSteps: browser.browserInteractionSteps,
    renders: browser.widgetRenderObservations,
    checkFailures: browser.scriptedCheckFailures,
    viewToolCalls: browser.viewToolCalls,
    viewToolResults: [listed, read],
    modelContext: browser.getModelContext(),
    frames: run.frames,
  };
}

describe.runIf(chromiumAvailable)("agent step in a real app", () => {
  it("keeps a typed secret the app shows and passes on out of everything the run records", async () => {
    const steps: TestStep[] = [
      SHOW,
      { id: "agent", kind: "agent", instruction: "Sign in with {{secret:PIN}}, then hold the seat", toolName: "show_pin" },
      { id: "shown", kind: "assert", assertion: { kind: "textVisible", toolName: "show_pin", text: "Signed in with" } },
      {
        id: "pin",
        kind: "assert",
        assertion: { kind: "inputValue", toolName: "show_pin", target: { role: { role: "textbox", name: "PIN" } }, equals: "0000" },
      },
    ];
    const run = await runInPinApp(steps, [
      (prompt) => ({ action: "type", target: itemNumber(prompt, 'textbox "PIN"'), text: "{{secret:PIN}}" }),
      // The model reads the button's name with the value scrubbed.
      (prompt) => ({ action: "click", target: itemNumber(prompt, 'button "Hold seat for {{secret:PIN}}"') }),
      () => ({ action: "finish", summary: "Held the seat" }),
    ]);
    const { browser, executeTool, frames, result } = run;
    try {
      expect(result.iterationError).toBeUndefined();
      const recorded = await recordedBy(run, steps);

      // The app did get the value, show it and pass it on…
      expect(executeTool).toHaveBeenCalledWith("pins", "hold_seat", { pin: PIN });
      const text = JSON.stringify(recorded);
      for (const echo of [
        "Signed in with {{secret:PIN}}",
        'Hold seat for {{secret:PIN}}',
        "Held with {{secret:PIN}}",
        "The PIN is {{secret:PIN}}",
        'input value \\"{{secret:PIN}}\\"',
      ]) {
        expect(text).toContain(echo);
      }
      // …and nothing the run records holds it.
      expect(text).not.toContain(PIN);
      // Nor an image of the page once it was typed.
      expect(browser.browserInteractionSteps.map((step) => step.screenshotBase64)).toEqual([undefined, undefined, undefined, undefined]);
      expect(frames.every((frame) => frame.thumbnailBase64 === undefined)).toBe(true);
      expect(await browser.collectVideo()).toBeNull();
    } finally {
      await browser.dispose();
    }
  }, 60_000);

  it("traces a click the app made no tool call for, and not one it made a call for", async () => {
    const steps: TestStep[] = [
      SHOW,
      { id: "agent", kind: "agent", instruction: "Look at the seat map, then hold the seat", toolName: "show_pin" },
    ];
    const { browser, executeTool, spans, result } = await runInPinApp(steps, [
      (prompt) => ({ action: "click", target: itemNumber(prompt, 'button "Seat map"') }),
      (prompt) => ({ action: "click", target: itemNumber(prompt, 'button "Hold seat"') }),
      () => ({ action: "finish", summary: "Held the seat" }),
    ]);
    try {
      expect(result.iterationError).toBeUndefined();
      expect(executeTool).toHaveBeenCalledOnce();
      expect(spans.map((span) => [span.name, span.status, span.authoredStepId])).toEqual([
        ['Agent step clicked button "Seat map"', "ok", "agent"],
        [expect.stringMatching(/^The click on "Seat map" made no app tool call within \d+ ms$/), "ok", "agent"],
        ['Agent step clicked button "Hold seat"', "ok", "agent"],
        ["Agent step finished: Held the seat", "ok", "agent"],
      ]);
    } finally {
      await browser.dispose();
    }
  }, 60_000);

  it("waits for an app tool call slower than the settle budget and keeps it with the click", async () => {
    const steps: TestStep[] = [SHOW, { id: "agent", kind: "agent", instruction: "Hold the seat", toolName: "show_pin" }];
    const { browser, executeTool, requests, spans, state, result } = await runInPinApp(steps, [
      (prompt) => ({ action: "click", target: itemNumber(prompt, 'button "Hold seat"') }),
      () => ({ action: "finish", summary: "Held the seat" }),
    ], 3_000);
    try {
      expect(result.iterationError).toBeUndefined();
      expect(executeTool).toHaveBeenCalledOnce();
      const held = expect.objectContaining({ name: "hold_seat", ok: true });
      expect(browser.browserInteractionSteps.map((step) => step.widgetToolCalls)).toEqual([[held]]);
      expect(state.toolCalls).toEqual([expect.objectContaining({ toolName: "hold_seat" })]);
      expect(spans.map((span) => span.name)).toEqual(['Agent step clicked button "Hold seat"', "Agent step finished: Held the seat"]);
      // The agent saw what the app shows once the call returned.
      expect(requests[1]!.prompt).toContain("Seat held");
    } finally {
      await browser.dispose();
    }
  }, 60_000);

  it("types a case's {{secret:NAME}} into the app on a scripted type step, and records only the placeholder", async () => {
    const pinField = { role: { role: "textbox", name: "PIN" } };
    const steps: TestStep[] = [
      SHOW,
      { id: "type", kind: "interact", toolName: "show_pin", action: { kind: "type", target: pinField, text: "{{secret:PIN}}" } },
      { id: "hold", kind: "interact", toolName: "show_pin", action: { kind: "click", target: { css: "#hold" } } },
      { id: "pin", kind: "assert", assertion: { kind: "inputValue", toolName: "show_pin", target: pinField, equals: "0000" } },
    ];
    const run = await runInPinApp(steps, []);
    const { browser, executeTool, frames, result } = run;
    try {
      expect(result.iterationError).toBeUndefined();
      // The field got the value, so the app's call carried it…
      expect(executeTool).toHaveBeenCalledWith("pins", "hold_seat", { pin: PIN });
      const text = JSON.stringify(await recordedBy(run, steps));
      for (const shown of ['"text":"{{secret:PIN}}"', "Held with {{secret:PIN}}", "The PIN is {{secret:PIN}}", 'input value \\"{{secret:PIN}}\\"']) {
        expect(text).toContain(shown);
      }
      // …and nothing the run records holds it, nor an image of the page.
      expect(text).not.toContain(PIN);
      expect(browser.browserInteractionSteps.map((step) => step.screenshotBase64)).toEqual([undefined, undefined, undefined]);
      expect(frames.every((frame) => frame.thumbnailBase64 === undefined)).toBe(true);
      expect(await browser.collectVideo()).toBeNull();
    } finally {
      await browser.dispose();
    }
  }, 60_000);
});
