/**
 * The App view checks end to end in Chromium: a run renders an App, a click
 * makes it send model context, `viewToolReturned` reads its view tool, a
 * prompt turn records the context its model request got, and
 * `viewContextSent` passes on that record at the step and at the case level.
 * The same record reaches the turn's recorded evidence.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { MCPClientManager } from "@mcpjam/sdk";
import type { TestStep } from "@/shared/steps";
import { createBrowserSessionContext, type BrowserSessionContext } from "../../browser-session-context";
import { isChromiumInstalled } from "../../../utils/mcp-app-browser-harness";
import { buildViewCheckAppHtml } from "../../../utils/__tests__/view-check-app";
import { createStepExecutionState, executeSteps, stepsVerdict, type StepExecutorHandlers } from "../step-executor";
import { buildEvalIterationVerdict } from "../iteration-verdict";
import { appEvidenceForTurn, appEvidenceOf } from "../app-evidence";

const chromiumAvailable = await isChromiumInstalled();
let html: string;
let browser: BrowserSessionContext | undefined;

beforeAll(async () => {
  html = await buildViewCheckAppHtml();
}, 60_000);
afterEach(async () => {
  await browser?.dispose();
  browser = undefined;
});

/** A server whose `show_parts` tool shows the parts App. */
function partsServer() {
  const meta = { ui: { resourceUri: "ui://parts/board" } };
  return {
    getAllToolsMetadata: () => ({ show_parts: meta }),
    readResource: async () => ({ contents: [{ uri: "ui://parts/board", mimeType: "text/html;profile=mcp-app", text: html }] }),
    executeTool: vi.fn(),
  } as unknown as MCPClientManager;
}

const steps: TestStep[] = [
  { id: "open", kind: "toolCall", toolName: "show_parts", arguments: {} },
  { id: "pick", kind: "interact", toolName: "show_parts", action: { kind: "click", target: { role: { role: "button", name: "Pick bolt" } } } },
  { id: "read", kind: "assert", assertion: { kind: "viewToolReturned", toolName: "show_parts", viewToolName: "read_view", fields: { picked: "bolt", count: 1 } } },
  { id: "ask", kind: "prompt", prompt: "Which part did I pick?" },
  { id: "sent", kind: "assert", assertion: { type: "viewContextSent", toolName: "show_parts", needle: "selected part: bolt" } },
];

describe.runIf(chromiumAvailable)("App view checks in a run", () => {
  it("reads the view tool, records the context a model turn got, and passes viewContextSent on it", async () => {
    const session = await createBrowserSessionContext({ enableViewTools: true, mcpClientManager: partsServer() });
    browser = session;
    const handlers: StepExecutorHandlers = {
      onToolCall: async () => {
        await session.renderPinnedToolResult({ toolCallId: "parts-1", toolName: "show_parts", serverId: "parts", toolInput: {}, output: { content: [] } });
        return { messages: [{ role: "assistant", content: "Opened the parts board" }], toolCalls: [{ toolName: "show_parts", arguments: {} }] };
      },
      // What a turn driver does as it makes the model request.
      onPrompt: async ({ step }) => {
        const context = session.getModelContext();
        expect(context).toBeDefined();
        return { messages: [{ role: "user", content: step.prompt }, { role: "assistant", content: "A bolt." }], toolCalls: [] };
      },
    };
    const state = createStepExecutionState();
    const result = await executeSteps({ steps, state, browser: session, handlers });

    expect(result.iterationError).toBeUndefined();
    expect(state.assertionResults.map(({ stepId, passed, reason }) => [stepId, passed, reason])).toEqual([
      ["read", true, 'widget assertion "viewToolReturned" passed'],
      ["sent", true, 'view context from "show_parts" contains "selected part: bolt"'],
    ]);
    expect(stepsVerdict(state).passed).toBe(true);
    // The check's call is not one of the run's tool calls.
    expect(state.toolCalls).toEqual([{ toolName: "show_parts", arguments: {} }]);
    expect(session.viewToolCalls).toEqual([]);

    const viewContext = [{ promptIndex: 1, toolName: "show_parts", text: 'Selected part: bolt\n{"picked":"bolt","count":1}' }];
    expect(session.viewContext).toEqual(viewContext);

    const verdict = buildEvalIterationVerdict({
      promptTurns: [{ id: "p1", prompt: "Which part did I pick?", expectedToolCalls: [] }],
      toolsCalledByPrompt: [[]],
      isNegativeTest: false,
      matchOptions: {},
      turnCheckResults: [],
      effectivePredicates: [{ type: "viewContextSent", needle: "Selected part: bolt", caseSensitive: true }],
      trace: { messages: [{ role: "assistant", content: "A bolt." }] },
      usage: undefined,
      renderObservations: undefined,
      iterationError: undefined,
      failOnToolError: false,
      pinnedToolErrors: [],
      scriptedCheckFailures: [],
      viewContext: session.viewContext,
    });
    expect(verdict.predicateResults.map((r) => [r.passed, r.reason])).toEqual([
      [true, 'view context contains "Selected part: bolt" (case-sensitive)'],
    ]);

    // The judge reads the same record from the turn's recorded evidence.
    expect(appEvidenceForTurn(appEvidenceOf(session.viewContext), 1, true)).toEqual({
      packages: { "@openai/mcp-extensions": "0.2.2" },
      viewContext,
    });
  }, 90_000);

  it("records nothing for a view closed before a turn read its context, and the check says so", async () => {
    const session = await createBrowserSessionContext({ enableViewTools: true, mcpClientManager: partsServer() });
    browser = session;
    session.setKeepWidgetsMountedForSteps(true);
    const render = (toolCallId: string) =>
      session.renderPinnedToolResult({ toolCallId, toolName: "show_parts", serverId: "parts", toolInput: {}, output: { content: [] } });
    await render("parts-1");
    const pick = await session.replayInteractStep("show_parts", { kind: "click", target: { role: { role: "button", name: "Pick bolt" } } });
    expect(pick.ok).toBe(true);
    expect(await session.readAppText("show_parts")).toContain("Picked bolt");
    // A second render replaces the view before any turn read its context.
    await render("parts-2");
    expect(session.getModelContext()).toBeUndefined();
    expect(session.viewContext).toEqual([]);

    const verdict = buildEvalIterationVerdict({
      promptTurns: [{ id: "p1", prompt: "Hi", expectedToolCalls: [] }],
      toolsCalledByPrompt: [[]],
      isNegativeTest: false,
      matchOptions: {},
      turnCheckResults: [],
      effectivePredicates: [{ type: "viewContextSent", needle: "bolt" }],
      trace: { messages: [{ role: "assistant", content: "Hi." }] },
      usage: undefined,
      renderObservations: undefined,
      iterationError: undefined,
      failOnToolError: false,
      pinnedToolErrors: [],
      scriptedCheckFailures: [],
      viewContext: session.viewContext,
    });
    expect(verdict.predicateResults.map((r) => [r.passed, r.reason])).toEqual([[false, "this run recorded no view context"]]);
  }, 90_000);
});
