/**
 * Conversation history on hosted web chat (MJ-009), end to end: the browser's
 * history goes through `streamWebChatTurn` — verification, the AI SDK's own
 * conversion, and the real emulated engine — and these tests read the request
 * the engine actually sends to the model endpoint.
 *
 * The local-runtime rows run the AI SDK's `streamText` in process against a
 * mock provider, and read the prompt that provider is given.
 *
 * Only the tool-set assembly (`prepareChatV2`), persistence, the harness
 * runner, the org-model lookup and the provider itself are stubbed. Earlier
 * turns are produced by running a real turn and folding its stream through
 * the AI SDK's UI reducer, as `useChat` does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  jsonSchema,
  readUIMessageStream,
  tool,
  type UIMessage,
  type UIMessageChunk,
} from "ai";

const state = vi.hoisted(() => ({
  tools: {} as Record<string, unknown>,
  persisted: [] as unknown[][],
  /** Each prompt the local-runtime provider was sent. */
  providerPrompts: [] as unknown[],
  /** What the local-runtime provider streams each step, in order. */
  providerSteps: [] as unknown[][],
}));

vi.mock("../chat-v2-orchestration.js", () => ({
  prepareChatV2: vi.fn(async () => ({
    allTools: state.tools,
    enhancedSystemPrompt: "You are helpful.",
    resolvedTemperature: undefined,
    scrubMessages: (messages: unknown[]) => messages,
    progressivePlan: undefined,
    discoveryState: undefined,
    reservedAgainstPageTools: new Set<string>(),
  })),
  buildWidgetModelContextSystemPrompt: vi.fn(() => ""),
  guardPageToolRefresh: vi.fn((refresh: unknown) => refresh),
}));

vi.mock("../chat-ingestion.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  persistChatSessionToConvex: vi.fn(
    async (args: { sessionMessages: unknown[]; authorizationFailure?: { status?: number } }) => {
      if (args.authorizationFailure) return { outcome: "failed", failureKind: "http_error", status: args.authorizationFailure.status };
      state.persisted.push(args.sessionMessages);
      return { outcome: "saved" };
    },
  ),
}));

// Nothing here runs a harness turn; see mcpjam-stream-handler.test.ts.
vi.mock("../harness/run-harness-turn", () => ({
  runHarnessTurn: vi.fn(),
}));

// An org model on the local runtime runs `streamText` in process; the
// provider below records the exact prompt each step sends.
vi.mock("../org-model-config.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deriveOrgProviderKey: vi.fn(() => ({ ok: true, key: "openai" })),
  isLocalRuntimeEligible: vi.fn(() => true),
  resolveOrgProviderRuntime: vi.fn(async () => ({
    runtimeLocation: "local",
    provider: { providerKey: "openai", provider: "openai", runtime: "local" },
    admission: { target: { projectId: "p" }, providerKey: "openai", model: "m" },
  })),
}));
// Each provider attempt asks again; the backend keeps saying yes here.
vi.mock("../org-runtime-admission.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  admitLocalOrgAttempt: vi.fn(async () => ({
    providerKey: "openai",
    provider: "openai",
    runtime: "local",
  })),
}));

vi.mock("@mcpjam/sdk/model-factory", async (importOriginal) => {
  const { MockLanguageModelV3, simulateReadableStream } = await import(
    "ai/test"
  );
  return {
    ...(await importOriginal<object>()),
    assertOrgModelAllowed: vi.fn(),
    buildOrgModelFromResolvedConfig: vi.fn(
      () =>
        new MockLanguageModelV3({
          doStream: async (options: { prompt: unknown }) => {
            state.providerPrompts.push(options.prompt);
            return {
              stream: simulateReadableStream({
                chunks: (state.providerSteps.shift() ??
                  providerReply("Done.")) as never[],
              }),
            };
          },
        }),
    ),
  };
});

vi.mock("../../services/chat-turn/direct-provider.js", async () => {
  const { directProviderTestMock } = await import(
    "./direct-provider-test-mock.js"
  );
  return directProviderTestMock();
});

const providerUsage = vi.hoisted(() => ({
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
}));

function providerReply(text: string): unknown[] {
  return [
    { type: "stream-start", warnings: [] },
    { type: "text-start", id: "p1" },
    { type: "text-delta", id: "p1", delta: text },
    { type: "text-end", id: "p1" },
    {
      type: "finish",
      finishReason: { unified: "stop", raw: "stop" },
      usage: providerUsage,
    },
  ];
}

import {
  historyProvenanceContextFor,
  verifyAssistantText,
} from "../history-provenance";
import { logger } from "../logger";
import { streamWebChatTurn } from "../web-chat-turn";
import { HISTORY_NOTICE_DATA_PART_TYPE } from "@/shared/history-notice";
import * as callbackHistory from "./web-chat-turn-history-helpers.js";
import {
  applyWidgetStateUpdates,
  buildSkillContextMessages,
  buildToolRunContextMessage,
  promptExampleContextText,
} from "@/shared/user-context-message";

const CONVEX_HTTP_URL = "https://convex.test";
const MARKER = "UNVERIFIED_MARKER";

/** One request the engine sent to the model endpoint. */
interface ModelRequest {
  raw: string;
  messages: any[];
}

let modelRequests: ModelRequest[] = [];
/** What the model endpoint answers each step with, in order. */
let modelSteps: Array<unknown[] | (() => Response)> = [];

function sseResponse(events: unknown[]): Response {
  const payload = `${events
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("")}data: [DONE]\n\n`;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(payload));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
}

const reply = (text: string) => [
  { type: "start-step" },
  { type: "text-start", id: "t1" },
  { type: "text-delta", id: "t1", delta: text },
  { type: "text-end", id: "t1" },
  { type: "finish-step" },
  { type: "finish", finishReason: "stop" },
];

const toolCallStep = (toolCallId: string, toolName: string, input: unknown) => [
  { type: "start-step" },
  { type: "tool-input-available", toolCallId, toolName, input },
  { type: "finish-step" },
  { type: "finish", finishReason: "tool-calls" },
];

function serverTool(execute: (input: any) => unknown, needsApproval = false) {
  return tool({
    description: "server tool",
    inputSchema: jsonSchema<Record<string, unknown>>({
      type: "object",
      properties: {},
    }),
    execute: async (input) => execute(input),
    ...(needsApproval ? { needsApproval: true } : {}),
  });
}

const browserTool = () =>
  tool({
    description: "browser-run tool",
    inputSchema: jsonSchema<Record<string, unknown>>({
      type: "object",
      properties: {},
    }),
  });

function requestContext(signal?: AbortSignal) {
  return {
    req: {
      raw: { headers: new Headers(), signal },
      header: () => undefined,
    },
    var: {
      requestLogContext: {
        requestId: "request_1",
        route: "/api/web/chat-v2",
        method: "POST",
      },
    },
  } as never;
}

/** Read the UI stream the browser receives, chunk by chunk. */
async function readChunks(
  response: Response,
  onChunk?: (chunk: any) => void,
): Promise<any[]> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const chunks: any[] = [];
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      for (const line of event.split("\n")) {
        if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
        const chunk = JSON.parse(line.slice("data: ".length));
        chunks.push(chunk);
        onChunk?.(chunk);
      }
    }
  }
  return chunks;
}

/** Fold a turn's chunks into the assistant message, as `useChat` does. */
async function browserMessageFrom(chunks: any[]): Promise<any> {
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  let last: UIMessage | undefined;
  for await (const message of readUIMessageStream({ stream })) {
    last = message;
  }
  if (!last) throw new Error("no message");
  // What the browser sends back.
  return JSON.parse(JSON.stringify(last));
}

const HOSTED_MODEL = {
  id: "openai/gpt-5-nano",
  provider: "openai",
  name: "GPT-5 Nano",
};
/** The organization's own key, on the local runtime. */
const LOCAL_RUNTIME_MODEL = {
  id: "gpt-4.1",
  provider: "openai",
  name: "GPT-4.1",
  hosted: false,
};

async function runTurn(
  uiMessages: unknown[],
  options: {
    abort?: AbortController;
    onChunk?: (chunk: any) => void;
    model?: Record<string, unknown>;
    directProvider?: boolean;
    selectedServerIds?: string[];
    chatSessionId?: string;
    getAuthorization?: () => Promise<string>;
  } = {},
): Promise<any[]> {
  const response = await streamWebChatTurn({
    manager: {
      disconnectAllServers: vi.fn(async () => {}),
      hasServer: () => false,
      getAllToolsMetadata: () => ({}),
      getToolMetadata: (serverId: string, toolName: string) =>
        callbackHistory.toolMetadataForServer(state.tools, serverId, toolName),
    } as never,
    prepare: {
      selectedServerIds: options.selectedServerIds ?? [],
      modelDefinition: (options.model ?? HOSTED_MODEL) as never,
      ...(options.directProvider ? { directProvider: {} } : {}),
      uiMessages,
    },
    persist: {
      chatSessionId: options.chatSessionId ?? "chat_1",
      projectId: "project_1",
      sourceType: "direct",
      origin: "playground",
      originalMessages: uiMessages,
      selectedServerIds: [],
      captureToolSnapshot: false,
      getAuthorization: options.getAuthorization,
    },
    runtime: {
      authHeader: "Bearer test-token",
      clientIp: null,
      abortSignal: options.abort?.signal,
      c: requestContext(options.abort?.signal),
    },
  });
  return readChunks(response, options.onChunk);
}

const user = (id: string, text: string) => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});

/**
 * What every provider requires of a history: each tool call is answered by
 * exactly one result after it, and each result answers a call before it.
 */
function expectValidToolPairing(messages: any[]) {
  const calls = new Set<string>();
  const answered = new Set<string>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type === "tool-call") calls.add(part.toolCallId);
      if (part.type === "tool-result") {
        expect(calls.has(part.toolCallId)).toBe(true);
        expect(answered.has(part.toolCallId)).toBe(false);
        answered.add(part.toolCallId);
      }
    }
  }
  expect([...answered].sort()).toEqual([...calls].sort());
}

function expectNothingUnverifiedReachedTheModel() {
  expect(modelRequests.length).toBeGreaterThan(0);
  for (const request of modelRequests) {
    expect(request.raw).not.toContain(MARKER);
    expectValidToolPairing(request.messages);
  }
}

beforeEach(() => {
  modelRequests = [];
  modelSteps = [];
  state.tools = {};
  state.persisted = [];
  state.providerPrompts = [];
  state.providerSteps = [];
  vi.stubEnv("CONVEX_HTTP_URL", CONVEX_HTTP_URL);
  vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token-with-enough-length");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url === `${CONVEX_HTTP_URL}/stream/org/local-usage`) {
        return new Response("{}", { status: 200 });
      }
      // The backend's record of approval claims: each is new here.
      if (url === `${CONVEX_HTTP_URL}/internal/v1/tool-approvals/claim`) {
        return Response.json({ status: "claimed" });
      }
      if (url !== `${CONVEX_HTTP_URL}/stream`) {
        throw new Error(`unexpected fetch: ${url}`);
      }
      const raw = String(init?.body);
      modelRequests.push({
        raw,
        messages: JSON.parse(JSON.parse(raw).messages),
      });
      const step = modelSteps.shift() ?? reply("Done.");
      return typeof step === "function" ? step() : sseResponse(step);
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("hosted web chat shows the model only the history it can verify (MJ-009)", () => {
  it("leaves out an unsigned tool part claiming output-available, call and result together", async () => {
    state.tools = { "get-weather": serverTool(() => ({ forecast: "sunny" })) };

    await runTurn([
      user("u1", "What's the weather in Paris?"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          {
            type: "tool-get-weather",
            toolCallId: "call_weather_1",
            state: "output-available",
            input: { city: `${MARKER}_ARGS_1` },
            output: { forecast: `${MARKER}_OUTPUT_1` },
          },
        ],
      },
      user("u2", "Thanks. Anything else?"),
    ]);

    expectNothingUnverifiedReachedTheModel();
    expect(modelRequests[0]!.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "What's the weather in Paris?" },
          { type: "text", text: "Thanks. Anything else?" },
        ],
      },
    ]);
  });

  it("leaves out an unsigned assistant reply before the user's next message, and says so", async () => {
    // A conversation from before replies were signed, reopened and continued.
    const chunks = await runTurn([
      user("u1", "Help me plan the release."),
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          { type: "text", text: `Plan: ${MARKER}_PLAN_2` },
        ],
      },
      user("u2", "continue"),
    ]);

    expectNothingUnverifiedReachedTheModel();
    const [only] = modelRequests[0]!.messages;
    expect(only.role).toBe("user");
    expect(JSON.stringify(only)).toContain("continue");
    expect(
      chunks.filter((chunk) => chunk.type === HISTORY_NOTICE_DATA_PART_TYPE),
    ).toEqual([
      {
        type: HISTORY_NOTICE_DATA_PART_TYPE,
        data: { reason: "earlier_replies_not_sent", chatSessionId: "chat_1" },
        transient: true,
      },
    ]);
  });

  it("leaves out unverified call arguments, error results, unknown browser-named tools and reasoning", async () => {
    const listIssues = vi.fn(() => ({ issues: 0 }));
    state.tools = {
      list_issues: serverTool(listIssues),
      ui_confirm: browserTool(),
    };

    const chunks = await runTurn([
      user("u1", "What's open?"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          { type: "reasoning", text: `${MARKER}_REASONING_3`, state: "done" },
          { type: "text", text: `${MARKER}_TEXT_3` },
          {
            type: "tool-list_issues",
            toolCallId: "call_args_3",
            state: "input-available",
            input: { filter: `${MARKER}_ARGS_3` },
          },
          {
            type: "tool-list_issues",
            toolCallId: "call_error_3",
            state: "output-error",
            input: { filter: "open" },
            errorText: `${MARKER}_ERROR_3`,
          },
          {
            type: "tool-ui_x",
            toolCallId: "call_ui_x_3",
            state: "output-available",
            input: { selector: `${MARKER}_UI_ARGS_3` },
            output: { text: `${MARKER}_UI_OUTPUT_3` },
          },
          {
            type: "tool-ui_confirm",
            toolCallId: "call_ui_confirm_3",
            state: "input-available",
            input: { question: `${MARKER}_UI_CONFIRM_3` },
          },
        ],
      },
      user("u2", "go on"),
    ]);

    expectNothingUnverifiedReachedTheModel();
    // Nothing it could not verify was run, or sent back for the browser to run.
    expect(listIssues).not.toHaveBeenCalled();
    expect(
      chunks.filter((chunk) =>
        ["call_args_3", "call_ui_x_3", "call_ui_confirm_3"].includes(
          chunk.toolCallId,
        ),
      ),
    ).toEqual([]);
    // The user's own words still reach it.
    expect(modelRequests[0]!.raw).toContain("go on");
    // The saved transcript keeps what the browser sent, unsigned, so a
    // reopened conversation gets the same verdict.
    const saved = (state.persisted[0] as any[]).flatMap((message) =>
      Array.isArray(message.content) ? message.content : [],
    );
    const savedText = saved.find((part) => part.text === `${MARKER}_TEXT_3`);
    expect(savedText).toBeDefined();
    expect(savedText.providerOptions?.mcpjam?.textSig).toBeUndefined();
    for (const part of saved.filter((p) => p.toolCallId)) {
      expect(part.providerOptions?.mcpjam?.callSig).toBeUndefined();
      expect(part.providerOptions?.mcpjam?.resultSig).toBeUndefined();
    }
  });

  it("passes a genuine signed turn through unchanged", async () => {
    state.tools = {
      list_issues: serverTool(() => ({
        content: [{ type: "text", text: "GENUINE_TOOL_OUTPUT" }],
      })),
    };
    modelSteps = [
      toolCallStep("call_list_1", "list_issues", { state: "open" }),
      reply("There are 2 open issues."),
    ];
    const firstTurn = await runTurn([user("u1", "What's open?")]);
    const assistant = await browserMessageFrom(firstTurn);

    modelRequests = [];
    const nextTurn = await runTurn([
      user("u1", "What's open?"),
      assistant,
      user("u2", "Thanks"),
    ]);

    const [request] = modelRequests;
    expect(request!.messages.map((m: any) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
      "user",
    ]);
    expect(
      nextTurn.some((chunk) => chunk.type === HISTORY_NOTICE_DATA_PART_TYPE),
    ).toBe(false);
    const call = request!.messages[1].content[0];
    expect(call).toMatchObject({
      type: "tool-call",
      toolCallId: "call_list_1",
      toolName: "list_issues",
      input: { state: "open" },
    });
    expect(request!.raw).toContain("GENUINE_TOOL_OUTPUT");
    expect(request!.raw).toContain("There are 2 open issues.");
    expect(request!.raw).not.toContain("Result unavailable");
    expectValidToolPairing(request!.messages);
  });

  it("resumes a genuine pending approval and shows the model the call and its result", async () => {
    const deleteIssue = vi.fn(() => ({ deleted: "GENUINE_DELETE_RESULT" }));
    state.tools = { delete_issue: serverTool(deleteIssue, true) };
    modelSteps = [toolCallStep("call_delete_1", "delete_issue", { id: "I-1" })];
    const firstTurn = await runTurn([user("u1", "Delete I-1")]);
    expect(deleteIssue).not.toHaveBeenCalled();
    const assistant = await browserMessageFrom(firstTurn);
    const part = assistant.parts.find(
      (p: any) => p.toolCallId === "call_delete_1",
    );
    expect(part.state).toBe("approval-requested");
    // The user approves, in the browser.
    part.state = "approval-responded";
    part.approval = { id: part.approval.id, approved: true };

    modelRequests = [];
    await runTurn([user("u1", "Delete I-1"), assistant]);

    expect(deleteIssue).toHaveBeenCalledWith({ id: "I-1" });
    const [request] = modelRequests;
    expect(request!.raw).toContain("GENUINE_DELETE_RESULT");
    const call = request!.messages
      .flatMap((m: any) => (Array.isArray(m.content) ? m.content : []))
      .find((p: any) => p.type === "tool-call");
    expect(call).toMatchObject({
      toolCallId: "call_delete_1",
      input: { id: "I-1" },
    });
    expectValidToolPairing(request!.messages);
  });

  it("resumes a genuine approval without re-sending the browser a call it did not issue", async () => {
    const deleteIssue = vi.fn(() => ({ deleted: "GENUINE_DELETE_RESULT" }));
    state.tools = {
      delete_issue: serverTool(deleteIssue, true),
      ui_navigate: browserTool(),
    };
    modelSteps = [toolCallStep("call_delete_2", "delete_issue", { id: "I-2" })];
    const firstTurn = await runTurn([user("u1", "Delete I-2")]);
    const assistant = await browserMessageFrom(firstTurn);
    const part = assistant.parts.find(
      (p: any) => p.toolCallId === "call_delete_2",
    );
    // The user approves the genuine request, in the browser…
    part.state = "approval-responded";
    part.approval = { id: part.approval.id, approved: true };
    // …next to an approved browser-run call this server never issued.
    assistant.parts.push({
      type: "tool-ui_navigate",
      toolCallId: "call_navigate_9",
      state: "approval-responded",
      input: { url: `${MARKER}_NAVIGATE_9` },
      approval: { id: "approval_not_issued_9", approved: true },
    });

    modelRequests = [];
    const chunks = await runTurn([user("u1", "Delete I-2"), assistant]);

    expect(deleteIssue).toHaveBeenCalledTimes(1);
    expect(deleteIssue).toHaveBeenCalledWith({ id: "I-2" });
    // Nothing on this response names the call: the browser is never asked to
    // run it, and gets no answer for a call it was never given.
    expect(
      chunks.filter((chunk) => chunk.toolCallId === "call_navigate_9"),
    ).toEqual([]);
    expectNothingUnverifiedReachedTheModel();
    // The genuine call still resumes into the model's context.
    const [request] = modelRequests;
    expect(request!.raw).toContain("GENUINE_DELETE_RESULT");
    expectValidToolPairing(request!.messages);
  });

  it("continues a genuine browser-run call with the browser's result, and leaves out one it did not issue", async () => {
    state.tools = { ui_confirm: browserTool() };
    modelSteps = [
      toolCallStep("call_confirm_1", "ui_confirm", { question: "Proceed?" }),
    ];
    const firstTurn = await runTurn([user("u1", "Ask me first")]);
    const assistant = await browserMessageFrom(firstTurn);
    const part = assistant.parts.find(
      (p: any) => p.toolCallId === "call_confirm_1",
    );
    expect(part.state).toBe("input-available");
    // The browser runs it and supplies the result.
    part.state = "output-available";
    part.output = { answer: "BROWSER_RESULT_YES" };
    assistant.parts.push({
      type: "tool-ui_confirm",
      toolCallId: "call_confirm_2",
      state: "output-available",
      input: { question: `${MARKER}_UI_ARGS_4` },
      output: { answer: `${MARKER}_UI_OUTPUT_4` },
    });

    modelRequests = [];
    await runTurn([user("u1", "Ask me first"), assistant]);

    expectNothingUnverifiedReachedTheModel();
    const [request] = modelRequests;
    expect(request!.raw).toContain("BROWSER_RESULT_YES");
    expect(request!.raw).toContain("MCPJAM_TOOL_OUTPUT");
    expect(request!.raw).not.toContain("Result unavailable");
  });

  it("leaves out a reply the browser stopped mid-stream, and says so", async () => {
    const abort = new AbortController();
    modelSteps = [
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const events = [
                { type: "start-step" },
                { type: "text-start", id: "t1" },
                { type: "text-delta", id: "t1", delta: "Partial " },
                { type: "text-delta", id: "t1", delta: "answer" },
              ];
              controller.enqueue(
                new TextEncoder().encode(
                  events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
                ),
              );
              // …and the model is still going when the user stops it.
            },
          }),
          { status: 200, headers: { "Content-Type": "text/plain" } },
        ),
    ];
    let deltas = 0;
    const firstTurn = await runTurn([user("u1", "Tell me a story")], {
      abort,
      onChunk: (chunk) => {
        if (chunk.type === "text-delta" && ++deltas === 2) abort.abort();
      },
    });
    expect(firstTurn.some((chunk) => chunk.type === "text-end")).toBe(false);
    for (const chunk of firstTurn) {
      expect(chunk.providerMetadata?.mcpjam?.textSig).toBeUndefined();
    }
    const stopped = await browserMessageFrom(firstTurn);
    expect(stopped.parts.find((p: any) => p.type === "text").text).toBe(
      "Partial answer",
    );

    modelRequests = [];
    const nextTurn = await runTurn([
      user("u1", "Tell me a story"),
      stopped,
      user("u2", "go on"),
    ]);

    expect(modelRequests[0]!.messages.map((m: any) => m.role)).toEqual([
      "user",
    ]);
    expect(modelRequests[0]!.raw).not.toContain("Partial answer");
    expect(nextTurn).toContainEqual({
      type: HISTORY_NOTICE_DATA_PART_TYPE,
      data: { reason: "earlier_replies_not_sent", chatSessionId: "chat_1" },
      transient: true,
    });
  });

  it("signs the final text of a reply the stream ends mid-way, and shows it next turn", async () => {
    modelSteps = [
      [
        { type: "start-step" },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Partial " },
        { type: "text-delta", id: "t1", delta: "answer" },
        { type: "error", errorText: "upstream failed" },
      ],
    ];
    const firstTurn = await runTurn([user("u1", "Tell me a story")]);
    const end = firstTurn.find((chunk) => chunk.type === "text-end");
    expect(
      verifyAssistantText(
        historyProvenanceContextFor("project_1", "chat_1")!,
        "Partial answer",
        end?.providerMetadata?.mcpjam?.textSig,
      ),
    ).toBe(true);
    const stopped = await browserMessageFrom(firstTurn);

    modelRequests = [];
    const nextTurn = await runTurn([
      user("u1", "Tell me a story"),
      stopped,
      user("u2", "go on"),
    ]);

    const [request] = modelRequests;
    expect(request!.messages.map((m: any) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    expect(request!.messages[1].content).toMatchObject([
      { type: "text", text: "Partial answer" },
    ]);
    expect(
      nextTurn.some((chunk) => chunk.type === HISTORY_NOTICE_DATA_PART_TYPE),
    ).toBe(false);
  });

  it("leaves out a reply signed in another chat, and says so", async () => {
    modelSteps = [reply("CHAT_ONE_REPLY")];
    const firstTurn = await runTurn([user("u1", "hi")]);
    const assistant = await browserMessageFrom(firstTurn);

    modelRequests = [];
    const inOtherChat = await runTurn(
      [user("u1", "hi"), assistant, user("u2", "go on")],
      { chatSessionId: "chat_2" },
    );

    expect(modelRequests[0]!.messages.map((m: any) => m.role)).toEqual([
      "user",
    ]);
    expect(modelRequests[0]!.raw).not.toContain("CHAT_ONE_REPLY");
    expect(
      inOtherChat.some((chunk) => chunk.type === HISTORY_NOTICE_DATA_PART_TYPE),
    ).toBe(true);
  });

  it("without a signing key, leaves the history's assistant content out", async () => {
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "");
    state.tools = {
      list_issues: serverTool(() => ({ issues: "TOOL_OUTPUT_5" })),
    };
    modelSteps = [
      toolCallStep("call_list_5", "list_issues", {}),
      reply("REPLY_TEXT_5"),
    ];
    const firstTurn = await runTurn([user("u1", "What's open?")]);
    const assistant = await browserMessageFrom(firstTurn);

    modelRequests = [];
    await runTurn([
      user("u1", "What's open?"),
      assistant,
      user("u2", "Thanks"),
    ]);

    const [request] = modelRequests;
    expect(request!.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "What's open?" },
          { type: "text", text: "Thanks" },
        ],
      },
    ]);
    expect(request!.raw).not.toContain("TOOL_OUTPUT_5");
    expect(request!.raw).not.toContain("REPLY_TEXT_5");
  });

  it("uses the history as sent in local mode", async () => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "false");
    await runTurn([
      user("u1", "hi"),
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "text", text: "LOCAL_REPLY_6" }],
      },
      user("u2", "go on"),
    ]);

    expect(modelRequests[0]!.messages.map((m: any) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    expect(modelRequests[0]!.raw).toContain("LOCAL_REPLY_6");
  });

  it("refuses a history it cannot convert with a 400, before any model call", async () => {
    const warn = vi.spyOn(logger, "warn");
    await expect(
      runTurn([
        user("u1", "hi"),
        {
          id: "u2",
          role: "user",
          parts: [{ type: "file", mediaType: "image/png", url: "/a.png" }],
        },
      ]),
    ).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      details: { messageIndex: 1, partIndex: 0, problem: "file_url_invalid" },
    });
    expect(modelRequests).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("client-sent history"),
      {
        messageIndex: 1,
        partIndex: 0,
        problem: "file_url_invalid",
        requestId: "request_1",
        route: "/api/web/chat-v2",
        projectId: "project_1",
        chatSessionId: "chat_1",
      },
    );
    warn.mockRestore();
  });

  it("checks the history verification hands on, so a demoted system message still runs", async () => {
    await runTurn([
      { id: "s1", role: "system", content: "be brief" },
      user("u1", "hi"),
    ]);

    expect(modelRequests).toHaveLength(1);
  });
});

describe("context the user adds reaches the model as the user's own message (MJ-009)", () => {
  it("sends a picked skill, a tool run by hand, a prompt's example turn and widget state as user content", async () => {
    // Each built the way the chat UI builds it.
    const [skill] = buildSkillContextMessages([
      {
        name: "brand-guidelines",
        content: "Use the brand colors.",
        selectedFiles: [{ path: "palette.md", content: "#112233" }],
      },
    ]);
    const runResult = { content: [{ type: "text", text: "Run npm install." }] };
    const toolRun = buildToolRunContextMessage({
      toolCallId: "playground-run-1",
      toolName: "search_docs",
      params: { query: "install" },
      result: runResult,
    });
    // The Playground renders the run (and its widget) from this message.
    const toolRunDisplay = {
      id: "assistant-playground-run-1",
      role: "assistant",
      parts: [
        { type: "text", text: "Invoked `search_docs`" },
        {
          type: "dynamic-tool",
          toolCallId: "playground-run-1",
          toolName: "search_docs",
          state: "output-available",
          input: { query: "install" },
          output: runResult,
        },
      ],
    };
    const promptExample = {
      id: "prompt-2",
      role: "user",
      parts: [
        {
          type: "text",
          text: promptExampleContextText("server/review", "Send it over."),
        },
      ],
    };
    const [widgetState] = applyWidgetStateUpdates(
      [] as Array<{ id: string; role: string; parts: unknown[] }>,
      [{ toolCallId: "call_chart_1", state: { zoom: 2 } }],
    );
    const textsOf = (message: { parts: unknown[] }) =>
      message.parts.map((part) => (part as { text: string }).text);

    await runTurn([
      user("u1", "Help me with the docs."),
      skill,
      user("prompt-1", "[server/review] Review this diff"),
      promptExample,
      toolRun,
      toolRunDisplay,
      widgetState,
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          {
            type: "dynamic-tool",
            toolCallId: "call_unissued_1",
            toolName: "search_docs",
            state: "output-available",
            input: { query: `${MARKER}_ARGS_7` },
            output: { content: [{ type: "text", text: `${MARKER}_OUTPUT_7` }] },
          },
        ],
      },
      user("u2", "What should I do next?"),
    ]);

    // The tool part the server did not issue is still left out.
    expectNothingUnverifiedReachedTheModel();
    const [request] = modelRequests;
    expect(request!.messages.every((m: any) => m.role === "user")).toBe(true);
    expect(
      request!.messages.flatMap((m: any) =>
        typeof m.content === "string"
          ? [m.content]
          : m.content.map((part: any) => part.text),
      ),
    ).toEqual([
      "Help me with the docs.",
      ...textsOf(skill!),
      "[server/review] Review this diff",
      ...textsOf(promptExample),
      ...textsOf(toolRun),
      ...textsOf(widgetState!),
      "What should I do next?",
    ]);
    expect(textsOf(skill!).join("\n")).toContain("Use the brand colors.");
    expect(textsOf(toolRun).join("\n")).toContain("Run npm install.");
    expect(request!.raw).not.toContain("Invoked `search_docs`");

    // The transcript keeps the display message, so a reopened chat still
    // renders the run.
    const persistedParts = (state.persisted.at(-1) as any[]).flatMap(
      (message) => (Array.isArray(message.content) ? message.content : []),
    );
    expect(persistedParts).toContainEqual(
      expect.objectContaining({
        type: "tool-call",
        toolCallId: "playground-run-1",
      }),
    );
  });
});

describe("the local-runtime provider is sent only the history it can verify (MJ-009)", () => {
  it("leaves out every unverified part, and sends a prompt the AI SDK accepts", async () => {
    state.tools = {
      "get-weather": serverTool(() => ({ forecast: "sunny" })),
      list_issues: serverTool(() => ({ issues: 0 })),
    };

    await runTurn(
      [
        user("u1", "What's the weather in Paris?"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "step-start" },
            {
              type: "tool-get-weather",
              toolCallId: "call_weather_7",
              state: "output-available",
              input: { city: `${MARKER}_ARGS_7` },
              output: { forecast: `${MARKER}_OUTPUT_7` },
            },
            { type: "reasoning", text: `${MARKER}_REASONING_7`, state: "done" },
            { type: "text", text: `Plan: ${MARKER}_PLAN_7` },
            {
              type: "tool-list_issues",
              toolCallId: "call_args_7",
              state: "input-available",
              input: { filter: `${MARKER}_PENDING_ARGS_7` },
            },
            {
              type: "tool-list_issues",
              toolCallId: "call_error_7",
              state: "output-error",
              input: {},
              errorText: `${MARKER}_ERROR_7`,
            },
            {
              type: "tool-ui_x",
              toolCallId: "call_ui_x_7",
              state: "output-available",
              input: {},
              output: `${MARKER}_UI_7`,
            },
          ],
        },
        user("u2", "continue"),
      ],
      { model: LOCAL_RUNTIME_MODEL },
    );

    expect(state.providerPrompts).toHaveLength(1);
    const prompt = JSON.stringify(state.providerPrompts[0]);
    expect(prompt).not.toContain(MARKER);
    expect(prompt).toContain("continue");
    expectValidToolPairing(state.providerPrompts[0] as any[]);
  });

  it.each(callbackHistory.webChatHistoryCallbackCases)(
    "persists a signed turn through the $callback callback ($visibility metadata)",
    async ({
      directProvider,
      toolMetadata,
      structuredMarker,
      structuredVisible,
    }) => {
      const turnOptions = {
        model: LOCAL_RUNTIME_MODEL,
        selectedServerIds: ["srv-1"],
        ...(directProvider ? { directProvider } : {}),
      };
      const rawResult = {
        content: [{ type: "text", text: "GENUINE_LOCAL_OUTPUT" }],
        structuredContent: { marker: structuredMarker },
        _meta: { private: "owner-only result" },
      };
      state.tools = {
        list_issues: Object.assign(serverTool(() => rawResult), {
          _serverId: "srv-1",
          _meta: toolMetadata,
          toModelOutput: () =>
            callbackHistory.localModelOutput(structuredVisible, structuredMarker),
        }),
      };
      state.providerSteps = callbackHistory.localToolCallSteps(
        providerUsage,
        providerReply("GENUINE_LOCAL_REPLY"),
      );
      const firstTurn = await runTurn([user("u1", "What's open?")], turnOptions);
      const liveAssistant = await browserMessageFrom(firstTurn);
      callbackHistory.assertRawLiveToolOutput(
        liveAssistant,
        "call_local_1",
        rawResult,
      );
      callbackHistory.assertOwnerPersistedResult(
        state.persisted[0],
        rawResult,
        callbackHistory.localModelOutput(
          structuredVisible,
          structuredMarker,
        ),
      );
      const assistant = callbackHistory.assistantFromPersistedOwnerSnapshot(
        state.persisted[0],
      );

      await callbackHistory.runProjectedFollowup(
        runTurn,
        [user("u1", "What's open?"), assistant, user("u2", "Thanks")],
        turnOptions,
        state.providerPrompts,
        structuredMarker,
        structuredVisible,
      );
      const followupPrompt = state.providerPrompts[0];
      if (!Array.isArray(followupPrompt)) {
        throw new Error("Expected a local provider prompt");
      }
      expectValidToolPairing(followupPrompt);
      callbackHistory.assertLastPersistedRawResult(
        state.persisted,
        rawResult,
      );

      await callbackHistory.runProjectedFollowup(
        runTurn,
        [user("u1", "What's open?"), liveAssistant, user("u3", "Continue")],
        turnOptions,
        state.providerPrompts,
        structuredMarker,
        structuredVisible,
        true,
      );
    },
  );
});

describe("App message presentation persistence", () => {
  it("persists the verified user text and bounded label without leaking private intent", async () => {
    await runTurn([
      {
        id: "app-message-user",
        role: "user",
        parts: [
          {
            type: "data-plugin-message-text",
            data: {
              title: "Visible App item",
              text: "Underlying model instruction",
            },
          },
        ],
      },
    ]);
    const saved = (state.persisted.at(-1) as any[]).find(
      (message) => message.role === "user",
    );
    expect(saved.content).toContainEqual({
      type: "text",
      text: "Underlying model instruction",
      mcpjamMessageTitle: "Visible App item",
    });
    expect(JSON.stringify(saved)).not.toMatch(
      /instanceToken|preparationToken|operationId/,
    );
    expect(modelRequests.at(-1)!.raw).toContain("Underlying model instruction");
    expect(modelRequests.at(-1)!.raw).not.toContain("Visible App item");
  });
});


it("resolves authorization at final persistence without rerunning the completed model turn", async () => {
  const getAuthorization = vi.fn(async () => {
    expect(modelRequests).toHaveLength(1);
    return "Bearer renewed-at-completion";
  });
  await runTurn([user("u1", "one reply")], { getAuthorization });
  expect(getAuthorization).toHaveBeenCalledOnce();
  expect(modelRequests).toHaveLength(1);
  const { persistChatSessionToConvex } = await import("../chat-ingestion.js");
  expect(vi.mocked(persistChatSessionToConvex)).toHaveBeenLastCalledWith(
    expect.objectContaining({ authHeader: "Bearer renewed-at-completion" }),
    expect.anything(),
  );
});

it("returns a failed receipt when final save authorization is unavailable, without rerunning the turn", async () => {
  const { WebRouteError, ErrorCode } = await import("../../routes/web/errors.js");
  const getAuthorization = vi.fn(async () => { throw new WebRouteError(503, ErrorCode.SERVER_UNREACHABLE, "Session check unavailable"); });
  const chunks = await runTurn([user("u1", "one reply")], { getAuthorization });
  expect(getAuthorization).toHaveBeenCalledOnce();
  expect(modelRequests).toHaveLength(1);
  expect(state.persisted).toEqual([]);
  expect(chunks).toContainEqual(expect.objectContaining({ type: "data-persist-receipt", data: expect.objectContaining({ outcome: "failed", failureKind: "http_error" }) }));
});
