/**
 * A Claude web or ChatGPT web eval turn: graded from the turn's transcript,
 * whose calls carry the arguments MCPJam forwarded (D13, ED12), with the
 * client's own tools left out and a call read back from the log sink graded
 * by name only; and no MCPJam render of an App the vendor draws itself (D12).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const runAssistantTurnMock = vi.fn();
vi.mock("../../../utils/assistant-turn.js", () => ({
  runAssistantTurn: (...args: unknown[]) => runAssistantTurnMock(...args),
}));

import { driveHostedEvalTurn } from "../drive-hosted-eval-turn";
import type { DriveHostedEvalTurnParams } from "../drive-hosted-eval-turn";
import type { BrowserSessionContext } from "../../browser-session-context.js";
import { createSessionSecrets } from "../../browser-session-secrets.js";
import type { PrepareChatV2Result } from "../../../utils/chat-v2-orchestration.js";
import { createDiscoveryState, DEFAULT_TOOL_DISCOVERY_POLICY } from "@mcpjam/sdk";
import { extractToolCallsFromConversation } from "@/shared/eval-tool-call-projection";
import {
  buildTurnTranscript,
  evaluatePredicate,
  matchToolCalls,
  type TranscriptToolCall,
} from "@/shared/eval-matching";
import { webTurnMessages, type WebToolCall } from "../../web-clients/web-client-trace";

const manager = { id: "manager" };
const selection = {
  source: "org",
  modelId: "anthropic/claude-sonnet-4.5",
  connectionRef: { kind: "orgProvider", id: "orgprov_1" },
};

/** A browser with no page: nothing in these turns renders a widget. */
function browserWithoutWidgets(): BrowserSessionContext {
  const noWidget = async () => ({ ok: false, reason: "no widget mounted" });
  return {
    computerUseSupported: false,
    computerUseVersion: null,
    computerWidgetTools: {},
    widgetRenderObservations: [],
    browserInteractionSteps: [],
    prepareAdvertisedTools: undefined,
    scriptedCheckFailures: [],
    mountedWidgetToolName: null,
    drainFollowUps: () => [],
    getModelContext: () => undefined,
    setActivePromptIndex: vi.fn(),
    setActiveAuthoredStepId: vi.fn(),
    setActiveWidgetChecks: vi.fn(),
    flushActiveWidgetChecks: vi.fn(),
    noteToolCallInput: vi.fn(),
    handleEngineToolResult: vi.fn(async () => {}),
    handleDirectToolResultChunk: vi.fn(async () => {}),
    renderPinnedToolResult: vi.fn(async () => {}),
    replayInteractStep: noWidget,
    evaluateWidgetAssertion: noWidget,
    setKeepWidgetsMountedForSteps: vi.fn(),
    drainNewArtifacts: () => ({ observations: [], steps: [] }),
    dismissCarriedWidget: vi.fn(async () => {}),
    collectVideo: async () => null,
    dispose: async () => {},
    secrets: createSessionSecrets(),
  };
}

/** A prepared turn with no tools and progressive discovery off. */
const PREPARED: PrepareChatV2Result = {
  allTools: {},
  enhancedSystemPrompt: "sys",
  resolvedTemperature: undefined,
  scrubMessages: (messages) => messages,
  progressivePlan: {
    enabled: false,
    reasons: [],
    policy: DEFAULT_TOOL_DISCOVERY_POLICY,
    catalog: [],
    totalTokenEstimate: 0,
  },
  discoveryState: createDiscoveryState(),
  effectiveUiTools: [],
  reservedAgainstPageTools: new Set(),
};

function params(
  overrides: Partial<DriveHostedEvalTurnParams>,
): DriveHostedEvalTurnParams {
  return {
    promptIndex: 0,
    prompt: "hello",
    turnTimeoutMs: 5 * 60_000,
    browser: browserWithoutWidgets(),
    prepared: PREPARED,
    modelDefinition: { id: "m", provider: "anthropic" } as never,
    modelId: "anthropic/m",
    selectedServers: ["srv"],
    mcpClientManager: manager as never,
    evalAuthContext: { kind: "user_bearer", token: "t" },
    endpointPath: "/stream",
    extraBodyFields: undefined,
    toolChoice: undefined,
    abortSignal: undefined,
    maxSteps: 5,
    runStartedAt: Date.now(),
    isAborted: () => false,
    extractToolCalls: () => [],
    acc: {
      messageHistory: [],
      traceMessageHistory: [],
      capturedSpans: [],
      accumulatedUsage: {},
      toolsCalledByPrompt: [],
    },
    ...overrides,
  };
}


const saved = { conversationId: "c-1", url: "https://claude.ai/chat/c-1", replyText: "Drawn.", toolCalls: [] };
const result = { content: [{ type: "text", text: "drawn" }] };

/** The web turn's own calls, as P2's transcript stores them. */
const CALLS: WebToolCall[] = [
  { toolName: "ToolSearch", match: "client-tool", toolUseId: "toolu_search" },
  {
    toolName: "create_view",
    match: "tool-use-id",
    toolUseId: "toolu_draw",
    state: "result",
    ledgerEntryId: "entry-1",
    serverId: "srv",
    input: { elements: "[box MCPJam]" },
    outcome: { isError: false, result, at: 2 },
  },
  {
    toolName: "read_me",
    match: "wire-only",
    state: "result",
    ledgerEntryId: "entry-2",
    serverId: "srv",
    input: { _truncated: true },
    inexactArguments: true,
  },
];

async function runTurn(harness: DriveHostedEvalTurnParams["harness"]) {
  const browser = browserWithoutWidgets();
  runAssistantTurnMock.mockImplementationOnce(
    async (options: {
      messages: unknown[];
      onToolCall: (event: unknown) => void;
      onToolResult: (event: unknown) => Promise<void>;
    }) => {
      const call = { toolCallId: "toolu_draw", toolName: "create_view", input: CALLS[1]!.input, stepIndex: 0, promptIndex: 0, serverId: "srv" };
      options.onToolCall(call);
      await options.onToolResult({ ...call, output: result, rawResult: result, isError: false });
      return {
        messages: [...options.messages, ...webTurnMessages(saved, CALLS, "turn-1")],
        usage: {},
        turnTrace: { spans: [] },
      };
    },
  );
  const acc = {
    messageHistory: [],
    traceMessageHistory: [],
    capturedSpans: [],
    accumulatedUsage: {},
    toolsCalledByPrompt: [] as never[],
  };
  await driveHostedEvalTurn(
    params({
      harness,
      browser,
      acc,
      extractToolCalls: (messages) => extractToolCallsFromConversation({ messages }) as never,
    }),
  );
  return { browser, graded: (acc.toolsCalledByPrompt[0] ?? []) as TranscriptToolCall[] };
}

describe("a web client eval turn", () => {
  beforeEach(() => runAssistantTurnMock.mockReset());

  it("grades the arguments MCPJam forwarded, both ways, and leaves out client tools", async () => {
    const { graded } = await runTurn("claude-web");
    expect(graded.map((call) => [call.toolName, call.arguments])).toEqual([
      ["create_view", { elements: "[box MCPJam]" }],
      ["read_me", { _truncated: true }],
    ]);
    const expected = (elements: string) => [{ toolName: "create_view", arguments: { elements } }];
    expect(matchToolCalls(expected("[box MCPJam]"), graded).passed).toBe(true);
    expect(matchToolCalls(expected("[a circle]"), graded).passed).toBe(false);
  });

  it("counts a call read back from the log sink as made, and never grades its arguments", async () => {
    const { graded } = await runTurn("claude-web");
    expect(graded[1]).toMatchObject({ toolName: "read_me", inexactArguments: true });
    const transcript = buildTurnTranscript({ toolCalls: graded });
    const check = (predicate: Parameters<typeof evaluatePredicate>[1]) =>
      evaluatePredicate(transcript, predicate);

    expect(matchToolCalls([{ toolName: "read_me", arguments: {} }], graded).passed).toBe(true);
    expect(check({ type: "toolCalledAtLeastOnce", toolName: "read_me" }).passed).toBe(true);
    expect(matchToolCalls([], graded, true).passed).toBe(false);
    expect(check({ type: "toolNeverCalled", toolName: "read_me" }).passed).toBe(false);

    // An argument check neither passes on it nor calls its arguments wrong.
    const byArgs = matchToolCalls([{ toolName: "read_me", arguments: { topic: "boxes" } }], graded);
    expect(byArgs.passed).toBe(false);
    expect(byArgs.argumentMismatches).toEqual([]);
    expect(
      check({ type: "toolCalledWith", toolName: "read_me", args: { args: { topic: "boxes" } } }),
    ).toMatchObject({ passed: false, status: "error" });
  });

  it("never renders the App MCPJam's eval browser would, since the vendor drew it", async () => {
    const { browser } = await runTurn("claude-web");
    expect(browser.noteToolCallInput).not.toHaveBeenCalled();
    expect(browser.handleEngineToolResult).not.toHaveBeenCalled();
  });

  it("records the vendor's page after the reply as scripted screenshot steps, and a missing one as failed with why", async () => {
    const browser = browserWithoutWidgets();
    runAssistantTurnMock.mockImplementationOnce(
      async (options: { messages: unknown[]; onWebTurnEvidence: (event: unknown) => void }) => {
        options.onWebTurnEvidence({
          turnId: "turn-1",
          promptIndex: 0,
          captures: [{ label: "The vendor's page after the reply", at: 7, screenshot: { mediaType: "image/jpeg", data: new Uint8Array([0xff, 0xd8]) } }],
          unavailable: ["The vendor's page couldn't be captured after the reply."],
        });
        return { messages: options.messages, usage: {}, turnTrace: { spans: [] } };
      },
    );
    await driveHostedEvalTurn(params({ harness: "claude-web", browser }));
    expect(browser.browserInteractionSteps).toEqual([
      expect.objectContaining({ source: "scripted", action: "screenshot", ok: true, toolCallId: "web-evidence:turn-1", stepIndex: 0, screenshotBase64: "/9g=" }),
      expect.objectContaining({ source: "scripted", action: "screenshot", ok: false, stepIndex: 1, locatorLabel: "The vendor's page couldn't be captured after the reply." }),
    ]);
  });

  it("keeps no picture of the vendor's page after a project secret was typed, and scrubs its value", async () => {
    // A step on the vendor's page typed the case's PIN.
    const secrets = createSessionSecrets();
    secrets.protect([{ name: "PIN", value: "pin-7d2f9c41" }]);
    secrets.noteTyped();
    const browser = { ...browserWithoutWidgets(), secrets };
    runAssistantTurnMock.mockImplementationOnce(
      async (options: { messages: unknown[]; onWebTurnEvidence: (event: unknown) => void }) => {
        options.onWebTurnEvidence({
          turnId: "turn-2",
          promptIndex: 1,
          captures: [{ label: "The page showing pin-7d2f9c41", at: 7, screenshot: { mediaType: "image/jpeg", data: new Uint8Array([0xff, 0xd8]) } }],
          unavailable: [],
        });
        return { messages: options.messages, usage: {}, turnTrace: { spans: [] } };
      },
    );
    await driveHostedEvalTurn(params({ harness: "claude-web", browser }));
    expect(browser.browserInteractionSteps).toEqual([expect.objectContaining({ action: "screenshot", locatorLabel: "The page showing {{secret:PIN}}" })]);
    expect(browser.browserInteractionSteps[0]).not.toHaveProperty("screenshotBase64");
  });

  it("closes the last prompt's page before the turn runs, and hands this turn's page to the case's steps", async () => {
    const order: string[] = [];
    const webTurnSteps = {
      release: vi.fn(async () => void order.push("release")),
      hold: vi.fn(() => void order.push("hold")),
    };
    runAssistantTurnMock.mockImplementationOnce(
      async (options: { messages: unknown[]; onWebTurnHeld: (held: unknown) => void }) => {
        order.push("turn");
        options.onWebTurnHeld({ turnId: "turn-1", promptIndex: 0 });
        return { messages: options.messages, usage: {}, turnTrace: { spans: [] } };
      },
    );
    const browser = browserWithoutWidgets();
    await driveHostedEvalTurn(params({ harness: "claude-web", browser, webTurnSteps: webTurnSteps as never }));
    expect(order).toEqual(["release", "turn", "hold"]);
    expect(webTurnSteps.hold).toHaveBeenCalledWith({ turnId: "turn-1", promptIndex: 0 }, browser);
  });

  it("gives each web turn's video to the iteration's collector, with a note for one that's missing, and asks no other harness for one", async () => {
    const missing = { toolCallId: "web-video:turn-1", locatorLabel: "Video of the vendor's page (not recorded): ffmpeg isn't installed" };
    const webTurnVideos = { add: vi.fn((video: { ok: boolean }) => (video.ok ? [] : [missing])), take: vi.fn() };
    const asked: boolean[] = [];
    const browser = browserWithoutWidgets();
    for (const harness of ["claude-web", "claude-code"] as const) {
      runAssistantTurnMock.mockImplementationOnce(
        async (options: { messages: unknown[]; onWebTurnVideo?: (video: { ok: boolean; reason?: string }) => void }) => {
          asked.push(Boolean(options.onWebTurnVideo));
          options.onWebTurnVideo?.({ ok: true });
          options.onWebTurnVideo?.({ ok: false, reason: "ffmpeg isn't installed" });
          return { messages: options.messages, usage: {}, turnTrace: { spans: [] } };
        },
      );
      await driveHostedEvalTurn(params({ harness, browser, webTurnVideos: webTurnVideos as never }));
    }
    expect(asked).toEqual([true, false]);
    expect(webTurnVideos.add).toHaveBeenCalledTimes(2);
    expect(browser.browserInteractionSteps).toEqual([missing]);
  });

  it("still renders for a harness that has no page of its own", async () => {
    const { browser } = await runTurn("claude-code");
    expect(browser.noteToolCallInput).toHaveBeenCalledTimes(1);
    expect(browser.handleEngineToolResult).toHaveBeenCalledTimes(1);
  });
});
