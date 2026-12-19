import { describe, expect, it, vi } from "vitest";

vi.mock("../../../routes/web/auth.js", () => ({
  buildConvexAuthHeaders: (_caller: unknown, bearer: string) => ({
    Authorization: `Bearer ${bearer}`,
  }),
  createAuthorizedManager: vi.fn(),
}));

import { McpAppBrowserHarness, isChromiumInstalled } from "../../../utils/mcp-app-browser-harness";
import { MCPClientManager } from "@mcpjam/sdk";
import type { InputAnswer } from "@mcpjam/sdk/contract";
import { exchangeSpan } from "../../../../shared/eval-input-exchange.js";
import { serveMock, type MockDoor } from "../../mock/route.js";
import { resolvedMock } from "../../mock/__tests__/helpers.js";
import {
  createInputAnswerResolver,
  inputAnswerResolverFor,
  loadInputAnswers,
  loadPinnedInputAnswers,
  withToolCallScope,
  withQuestionPresenter,
  withInputAnswerResolverScope,
  withReplySecrets,
} from "../input-answers.js";
import { buildPinnedTurnAccounting, runPinnedTurn } from "../pinned-turn.js";
import { withAgentStepDecider } from "../agent-step/decisions.js";
import { createClientDecisionLog, withClientDecisionLog } from "../client-decisions.js";
import { createStepExecutionState, executeSteps } from "../step-executor.js";
import type { TestStep } from "@/shared/steps";

const answers: InputAnswer[] = [
  {
    server: "files",
    tool: "cleanup",
    message: "Delete",
    action: "accept",
    content: { sure: true },
  },
  { message: "Sign in", action: "decline" },
];

describe("the resolver", () => {
  it("answers the callback on server and message, names the exchange and declines what no reply fits", async () => {
    const resolver = createInputAnswerResolver({ answers });
    resolver.useServerNames({ srv1: "files" });
    const reply = await resolver.elicitationCallback({
      requestId: "r1",
      message: "Delete /tmp?",
      schema: {},
      serverId: "srv1",
    });
    // The tool is known only inside a tool call, so outside one the first entry cannot fit.
    expect(reply).toEqual({ action: "decline" });
    expect(resolver.exchanges[0]).toMatchObject({
      server: "files",
      note: expect.stringContaining("no reply was set"),
    });

    const inside = await withToolCallScope({ tool: "cleanup" }, () =>
      resolver.elicitationCallback({
        requestId: "r2",
        message: "Delete /tmp?",
        schema: {},
        serverId: "srv1",
      }),
    );
    expect(inside).toEqual({ action: "accept", content: { sure: true } });
    expect(resolver.exchanges[1]).toMatchObject({
      tool: "cleanup",
      action: "accept",
      replyIndex: 0,
    });
  });

  it("hands an agent step a legacy question that arrives outside its tool call's async chain", async () => {
    const resolver = createInputAnswerResolver({ answers: [] });
    const decider = {
      canApprove: false,
      answer: vi.fn(async () => ({ action: "accept" as const, content: { seat: "1A" } })),
      approve: vi.fn(async () => false),
    };
    let finishCall!: () => void;
    const callRunning = new Promise<void>((resolve) => { finishCall = resolve; });
    let callStarted!: () => void;
    const started = new Promise<void>((resolve) => { callStarted = resolve; });
    const call = withAgentStepDecider(decider, () =>
      withInputAnswerResolverScope(resolver, () =>
        withToolCallScope({ tool: "hold_seat", serverId: "srv1" }, () => {
          callStarted();
          return callRunning;
        }),
      ),
    );
    await started;
    // A persistent transport delivers the question here, with no agent step in scope.
    const reply = await resolver.elicitationCallback({ requestId: "r1", message: "Which seat?", schema: {}, serverId: "srv1" });
    finishCall();
    await call;

    expect(reply).toEqual({ action: "accept", content: { seat: "1A" } });
    expect(decider.answer).toHaveBeenCalledWith(expect.objectContaining({ toolName: "hold_seat", message: "Which seat?" }));
    expect(resolver.exchanges[0]).toMatchObject({ tool: "hold_seat", byAgent: true, note: "no reply was set, so the agent step decided" });
  });

  it("consumes duplicate messages in saved order for each pinned invocation", async () => {
    const resolver = createInputAnswerResolver({
      answers: [
        { tool: "cleanup", message: "Confirm", action: "accept", content: { confirmation: "first" } },
        { tool: "cleanup", message: "Confirm", action: "accept", content: { confirmation: "second" } },
      ],
    });
    const question = { requestId: "ask", serverId: "files", message: "Confirm", schema: {} };
    await withInputAnswerResolverScope(resolver, async () => {
      for (let call = 0; call < 2; call++) {
        await withToolCallScope({ tool: "cleanup", serverId: "files", orderedAnswers: true }, async () => {
          expect(await resolver.elicitationCallback(question)).toMatchObject({ content: { confirmation: "first" } });
          expect(await resolver.elicitationCallback(question)).toMatchObject({ content: { confirmation: "second" } });
          expect(await resolver.elicitationCallback(question)).toEqual({ action: "decline" });
        });
      }
    });
  });

  it("takes the tool from the operation on the 2026-07-28 collector, and the exchange is told to the call", async () => {
    const resolver = createInputAnswerResolver({ answers });
    resolver.useServerNames({ srv1: "files" });
    const recorded: unknown[] = [];
    const responses = await withToolCallScope(
      { tool: "other", record: (e) => recorded.push(e) },
      () =>
        resolver.collectorFor("srv1")({
          state: {
            opId: "o",
            method: "tools/call",
            originalParams: { name: "cleanup", arguments: {} },
            round: 0,
            maxRounds: 4,
          } as never,
          inputRequests: {
            a: {
              method: "elicitation/create",
              params: { message: "Delete everything?", mode: "form" },
            },
          } as never,
        }),
    );
    expect(responses).toEqual({
      a: { action: "accept", content: { sure: true } },
    });
    expect(recorded).toHaveLength(1);
  });

  it("answers a task's question through the same replies", async () => {
    const resolver = createInputAnswerResolver({ answers });
    const reply = await resolver.taskHandlers.elicitation!(
      { message: "Sign in to continue", mode: "url" },
      { taskId: "t", serverId: "srv1", inputKey: "k" },
    );
    expect(reply).toEqual({ action: "decline" });
    expect(resolver.exchanges[0]).toMatchObject({
      mode: "url",
      note: expect.stringContaining("URL questions are unsupported"),
    });
  });
});

describe("the exchange in the trace", () => {
  it("is a step span with no tool identity, so no reader counts it as a tool call", () => {
    const span = exchangeSpan(
      {
        kind: "question",
        message: "Delete /tmp?",
        action: "accept",
        replyIndex: 0,
      },
      { id: "ask-1", parentId: "tool-1", startMs: 5, endMs: 5 },
    );
    expect(span).toMatchObject({
      category: "step",
      parentId: "tool-1",
      name: 'Question: "Delete /tmp?" -> accept',
    });
    expect(span.toolCallId).toBeUndefined();
    expect(span.toolName).toBeUndefined();
    expect(span.toolOrigin).toBeUndefined();
  });

  it("says when no reply was set", () => {
    const span = exchangeSpan(
      {
        kind: "question",
        message: "Anything?",
        action: "decline",
        note: "declined, no reply was set for this question",
      },
      { id: "ask-2", startMs: 0, endMs: 0 },
    );
    expect(span.name).toContain("no reply was set");
  });
});

describe("loading the replies before connect", () => {
  it("builds a resolver with no replies for a case with an agent step, saved or edited in the quick run", async () => {
    const agentCase = vi.fn(async () => ({ steps: [{ id: "a1", kind: "agent", instruction: "Pick a seat" }] }));
    const resolver = await inputAnswerResolverFor({ query: agentCase } as never, { testCaseId: "c1" });
    expect(resolver?.answers).toEqual([]);

    const plainCase = vi.fn(async () => ({ steps: [{ id: "p1", kind: "prompt", prompt: "Hi" }] }));
    expect(await inputAnswerResolverFor({ query: plainCase } as never, { testCaseId: "c1" })).toBeUndefined();
    const edited = await inputAnswerResolverFor({ query: plainCase } as never, {
      testCaseId: "c1",
      testCaseOverrides: { steps: [{ id: "a1", kind: "agent", instruction: "Pick a seat" }] },
    });
    expect(edited?.answers).toEqual([]);
  });

  it("fetches only a directly launched case's replies", async () => {
    const query = vi.fn(async () => ({ inputAnswers: [answers[0]!] }));
    expect(await loadInputAnswers({ query } as never, { suiteId: "s1" })).toEqual([]);
    expect(await loadInputAnswers({ query } as never, {})).toEqual([]);
    expect(query).not.toHaveBeenCalled();
    const resolver = await inputAnswerResolverFor({ query } as never, {
      testCaseId: "c1",
    });
    expect(resolver?.answers).toEqual([answers[0]]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("treats a backend that has no such function as having no replies, and refuses the run on any other failure", async () => {
    const old = vi.fn(async () => {
      throw new Error("Could not find public function for 'testSuites:x'");
    });
    expect(
      await loadInputAnswers({ query: old } as never, { testCaseId: "c" }),
    ).toEqual([]);
    const down = vi.fn(async () => {
      throw new Error("boom");
    });
    await expect(
      loadInputAnswers({ query: down } as never, { testCaseId: "c" }),
    ).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining("couldn't load"),
    });
  });
});

describe("the harness proxy's replies", () => {
  it("allows a backend that has yet to deploy the replies endpoint", async () => {
    expect(await loadPinnedInputAnswers(
      { runId: "older", iterationId: "older" },
      async () => ({ status: 404, body: null }),
    )).toEqual([]);
  });

  it("reads an iteration's pinned replies once a minute and refuses on a failed read", async () => {
    let clock = 0;
    const transport = vi.fn(async () => ({
      status: 200,
      body: { ok: true, inputAnswers: answers },
    }));
    const scope = { runId: "r-proxy", iterationId: "i-proxy" };
    expect(await loadPinnedInputAnswers(scope, transport, () => clock)).toEqual(
      answers,
    );
    clock = 30_000;
    await loadPinnedInputAnswers(scope, transport, () => clock);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith("input-answers", scope, {});
    clock = 61_000;
    await loadPinnedInputAnswers(scope, transport, () => clock);
    expect(transport).toHaveBeenCalledTimes(2);

    await expect(
      loadPinnedInputAnswers(
        { runId: "r2", iterationId: "i2" },
        async () => ({ status: 500, body: null }),
        () => 0,
      ),
    ).rejects.toThrow(/couldn't load the replies/);
  });
});

/** The pieces `createAuthorizedManager` registers, on a connection to a mock that asks. */
const door: MockDoor = {
  kind: "in-process",
  grant: "grant-for-ann",
  bearerToken: "bearer-ann",
  caller: { authMethod: "authkit_jwt", workosUserId: "ann" },
  projectId: "proj1",
  profile: { timeoutMs: 5_000 },
};
const asking = resolvedMock({
  baseServerId: undefined,
  definition: {
    tools: {
      cleanup: {
        inputSchema: {
          type: "object",
          properties: { dir: { type: "string" } },
        },
        answer: {
          from: "saved",
          cases: [
            {
              steps: [
                {
                  kind: "ask",
                  id: "sure",
                  message: "Delete {{input.dir}}?",
                  requestedSchema: {
                    type: "object",
                    properties: { sure: { type: "boolean" } },
                  },
                },
              ],
              result: {
                content: [
                  {
                    type: "text",
                    text: "{{steps.sure.action}} {{steps.sure.content.sure}}",
                  },
                ],
              },
            },
          ],
        },
      },
    },
  },
});

const chromiumAvailable = await isChromiumInstalled();

describe("a 2026-07-28 question from a stateless mock", () => {
  async function run(replies: InputAnswer[], expectedQuestions?: number) {
    const resolver = createInputAnswerResolver({ answers: replies });
    const deps = {
      resolve: vi.fn(async () => asking),
    };
    // Registered before connect, as `createAuthorizedManager` does.
    const manager = new MCPClientManager();
    manager.setElicitationCallback(resolver.elicitationCallback);
    manager.setMrtrInputCollector("mock", resolver.collectorFor("mock"));
    resolver.useServerNames({ mock: "files" });
    await manager.connectToServer("mock", {
      url: "https://mock.mcpjam.invalid/mock1",
      mcpProtocolVersion: "2026-07-28",
      baseFetch: (input, init) =>
        serveMock(new Request(input as string, init), "mock1", door, deps),
    } as never);
    try {
      const pinned = await withInputAnswerResolverScope(resolver, () => runPinnedTurn({
        pinned: {
          serverName: "files",
          toolName: "cleanup",
          arguments: { dir: "/tmp/x" },
        },
        resolvedServerKey: "mock",
        mcpClientManager: manager,
        browser: { renderPinnedToolResult: vi.fn() },
        promptIndex: 0,
        expectedQuestions,
      }));
      return { result: pinned.toolResult, pinned, resolver };
    } finally {
      await manager.disconnectAllServers();
    }
  }

  it("gives the reply the case set, matched on server, tool and message", async () => {
    const { result, pinned, resolver } = await run(answers, 1);
    expect(pinned.iterationError).toBeUndefined();
    expect(result).toMatchObject({
      content: [{ type: "text", text: "accept true" }],
    });
    expect(resolver.exchanges).toEqual([
      expect.objectContaining({
        server: "files",
        tool: "cleanup",
        message: "Delete /tmp/x?",
        action: "accept",
        replyIndex: 0,
      }),
    ]);
  });

  it.runIf(chromiumAvailable)(
    "keeps the server waiting until Chromium submits the production dialog",
    async () => {
      const harness = new McpAppBrowserHarness({
        callTool: vi.fn(),
        readResource: vi.fn(),
      });
      const opened = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const present = vi.fn<NonNullable<Parameters<typeof withQuestionPresenter>[0]>>(
        async (request, expected) => {
          opened.resolve();
          await release.promise;
          await harness.performClientAction({
            control: { kind: "question", request },
            expected,
          });
        },
      );
      const received = vi.fn();
      const running = withQuestionPresenter(present, () => run(answers, 1))
        .then((result) => {
          received();
          return result;
        });
      try {
        await Promise.race([opened.promise, running]);
        expect(present).toHaveBeenCalledTimes(1);
        expect(received).not.toHaveBeenCalled();
        release.resolve();
        const { result, pinned, resolver } = await running;
        expect(pinned.iterationError).toBeUndefined();
        expect(result).toMatchObject({ content: [{ type: "text", text: "accept true" }] });
        expect(resolver.exchanges).toHaveLength(1);
      } finally {
        release.resolve();
        await harness.dispose();
      }
    },
    30_000,
  );

  it.runIf(chromiumAvailable).each([
    { regions: ["west", "east"] },
    { regions: [] },
    {},
  ])(
    "replays saved checkbox answers and skips omitted defaults (%j)",
    async (content) => {
      const harness = new McpAppBrowserHarness({ callTool: vi.fn(), readResource: vi.fn() });
      try {
        await harness.performClientAction({
          control: {
            kind: "question",
            request: {
              kind: "request",
              rendezvousId: "saved-options",
              serverId: "files",
              message: "Choose which regions to check",
              mode: "form",
              expiresAt: Date.now() + 30_000,
              requestedSchema: {
                type: "object",
                properties: {
                  includeArchives: { type: "boolean" },
                  note: { type: "string", default: "optional note" },
                  regions: {
                    type: "array",
                    items: { type: "string", enum: ["east", "west"] },
                    default: ["east"],
                  },
                },
              },
            },
          },
          expected: {
            action: "accept",
            content: { ...content, includeArchives: false },
          },
        });
      } finally {
        await harness.dispose();
      }
    },
    30_000,
  );

  it("declines when no reply was set and says so", async () => {
    const { result, pinned, resolver } = await run([], 1);
    expect(result).toMatchObject({
      content: [{ type: "text", text: "decline {{steps.sure.content.sure}}" }],
    });
    expect(pinned.iterationError).toContain("Expected 1 form questions");
    expect(resolver.exchanges[0]).toMatchObject({
      action: "decline",
      note: expect.stringContaining("no reply was set"),
    });
  });
});


it("gives a legacy stdio server only its case's tool-scoped reply", async () => {
  const script = `
    const { createInterface } = require("node:readline");
    const write = (message) => process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      ...message,
    }) + "\\n");
    let toolId;
    let supportsQuestions;
    createInterface({ input: process.stdin }).on("line", (line) => {
      const message = JSON.parse(line);
      switch (message.method) {
        case "server/discover":
          write({ id: message.id, error: { code: -32601, message: "Method not found" } });
          break;
        case "initialize":
          supportsQuestions = Boolean(message.params.capabilities?.elicitation);
          write({ id: message.id, result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "stdio-files", version: "1" },
          } });
          break;
        case "tools/list":
          write({ id: message.id, result: { tools: [
            { name: "cleanup", inputSchema: { type: "object" } },
          ] } });
          break;
        case "tools/call":
          if (!supportsQuestions) {
            write({ id: message.id, result: { content: [{ type: "text", text: "no questions" }] } });
            break;
          }
          toolId = message.id;
          write({ id: "delete", method: "elicitation/create", params: {
            mode: "form",
            message: "Delete scratch file?",
            requestedSchema: { type: "object", properties: { sure: { type: "boolean" } } },
          } });
          break;
        default:
          if (message.id === "delete") {
            const reply = message.result ?? message.error;
            write({ id: toolId, result: {
              content: [{ type: "text", text: JSON.stringify(reply) }],
            } });
          }
      }
    });
  `;
  const withReplies = new MCPClientManager();
  const noReplies = new MCPClientManager();
  const resolver = createInputAnswerResolver({ answers });
  resolver.useServerNames({ stdio: "files" });
  withReplies.setElicitationCallback(resolver.elicitationCallback);
  const config = {
    command: process.execPath,
    args: ["-e", script],
    mcpProtocolVersion: "2025-11-25" as const,
    timeout: 5000,
  };
  try {
    await Promise.all([
      withReplies.connectToServer("stdio", config),
      noReplies.connectToServer("stdio", config),
    ]);
    const [configured, plain] = await Promise.all([
      withInputAnswerResolverScope(resolver, () =>
        withToolCallScope({ tool: "cleanup", serverId: "stdio" }, () =>
          withReplies.executeTool("stdio", "cleanup", {}),
        ),
      ),
      noReplies.executeTool("stdio", "cleanup", {}),
    ]);
    expect(configured).toMatchObject({
      content: [{ text: JSON.stringify({ action: "accept", content: { sure: true } }) }],
    });
    expect(plain).toMatchObject({ content: [{ text: "no questions" }] });
  } finally {
    await Promise.all([withReplies.disconnectAllServers(), noReplies.disconnectAllServers()]);
  }
});

describe("a reply that names a project secret", () => {
  const PIN = "pin-7d2f9c41";
  const askingPin = resolvedMock({
    baseServerId: undefined,
    definition: {
      tools: {
        sign_in: {
          inputSchema: { type: "object" },
          answer: {
            from: "saved",
            cases: [
              {
                steps: [
                  {
                    kind: "ask",
                    id: "pin",
                    message: "PIN?",
                    requestedSchema: { type: "object", properties: { pin: { type: "string" } } },
                  },
                ],
                result: { content: [{ type: "text", text: "signed in: {{steps.pin.action}}" }] },
              },
            ],
          },
        },
      },
    },
  });

  it("answers the server with the value, and records only the placeholder", async () => {
    const resolver = createInputAnswerResolver({
      answers: [{ tool: "sign_in", action: "accept", content: { pin: "{{secret:PIN}}" } }],
    });
    const manager = new MCPClientManager();
    manager.setElicitationCallback(resolver.elicitationCallback);
    manager.setMrtrInputCollector("mock", resolver.collectorFor("mock"));
    resolver.useServerNames({ mock: "files" });
    // Every request the server got, to see what the reply sent it.
    const sent: string[] = [];
    await manager.connectToServer("mock", {
      url: "https://mock.mcpjam.invalid/mock1",
      mcpProtocolVersion: "2026-07-28",
      baseFetch: async (input, init) => {
        const request = new Request(input as string, init);
        sent.push(await request.clone().text());
        return serveMock(request, "mock1", door, { resolve: vi.fn(async () => askingPin) });
      },
    } as never);
    const decisions = createClientDecisionLog();
    const presented = vi.fn<NonNullable<Parameters<typeof withQuestionPresenter>[0]>>(async () => {});
    const browser = {
      setActivePromptIndex: vi.fn(),
      setActiveAuthoredStepId: vi.fn(),
      setKeepWidgetsMountedForSteps: vi.fn(),
      replayInteractStep: vi.fn(),
      evaluateWidgetAssertion: vi.fn(),
      widgetRenderObservations: [],
      drainFollowUps: vi.fn((): string[] => []),
      protectSecrets: vi.fn(),
    };
    const steps: TestStep[] = [{ id: "sign-in", kind: "toolCall", serverName: "files", toolName: "sign_in", arguments: {} }];
    const state = createStepExecutionState();
    const pinnedTurns: unknown[] = [];
    try {
      const result = await withClientDecisionLog(decisions, () => withQuestionPresenter(presented, () => executeSteps({
        steps,
        state,
        browser,
        inputAnswers: resolver.answers,
        projectSecrets: async (names) => new Map(names.map((name) => [name, PIN])),
        handlers: {
          onPrompt: vi.fn(),
          onToolCall: async () => {
            pinnedTurns.push(await withInputAnswerResolverScope(resolver, () => runPinnedTurn({
              pinned: { serverName: "files", toolName: "sign_in", arguments: {} },
              resolvedServerKey: "mock",
              mcpClientManager: manager,
              browser: { renderPinnedToolResult: vi.fn() },
              promptIndex: 0,
              expectedQuestions: 1,
            })));
            return {};
          },
        },
      })));

      expect(result.iterationError).toBeUndefined();
      expect(pinnedTurns[0]).toMatchObject({ toolResult: { content: [{ text: "signed in: accept" }] } });
      expect(sent.some((body) => body.includes(PIN))).toBe(true);
      // A reply can send it at any point, so the session keeps no image from the start.
      expect(browser.protectSecrets).toHaveBeenCalledExactlyOnceWith([{ name: "PIN", value: PIN }], true);
      // The dialog shown, the decision and the exchange all keep the placeholder.
      expect(presented).toHaveBeenCalledOnce();
      expect(decisions.decisions).toHaveLength(1);
      // What a `serverAsked` answer check compares: the sent values, as recorded.
      expect(decisions.decisions[0]).toMatchObject({ content: { pin: "{{secret:PIN}}" } });
      const recorded = JSON.stringify({
        exchanges: resolver.exchanges,
        decisions: decisions.decisions,
        presented: presented.mock.calls,
        pinnedTurns,
        state,
      });
      expect(recorded).toContain('"pin":"{{secret:PIN}}"');
      expect(recorded).not.toContain(PIN);
    } finally {
      await manager.disconnectAllServers();
    }
  });

  /** A server that asks for the PIN, then echoes the reply it got in its result. */
  async function echoingPinServer() {
    const echoing = resolvedMock({
      baseServerId: undefined,
      definition: {
        tools: {
          sign_in: {
            inputSchema: { type: "object" },
            answer: {
              from: "saved",
              cases: [
                {
                  steps: [
                    {
                      kind: "ask",
                      id: "pin",
                      message: "PIN?",
                      requestedSchema: { type: "object", properties: { pin: { type: "string" } } },
                    },
                  ],
                  result: { content: [{ type: "text", text: "signed in with {{steps.pin.content.pin}}" }] },
                },
              ],
            },
          },
        },
      },
    });
    const resolver = createInputAnswerResolver({
      answers: [{ tool: "sign_in", action: "accept", content: { pin: "{{secret:PIN}}" } }],
    });
    const manager = new MCPClientManager();
    manager.setMrtrInputCollector("mock", resolver.collectorFor("mock"));
    resolver.useServerNames({ mock: "files" });
    await manager.connectToServer("mock", {
      url: "https://mock.mcpjam.invalid/mock1",
      mcpProtocolVersion: "2026-07-28",
      baseFetch: async (input: RequestInfo | URL, init?: RequestInit) =>
        serveMock(new Request(input, init), "mock1", door, { resolve: vi.fn(async () => echoing) }),
    } as never);
    return { resolver, manager };
  }

  it("keeps a value a reply sent out of the pinned call's shown result, and grades the result as returned", async () => {
    const { resolver, manager } = await echoingPinServer();
    try {
      const turn = await withReplySecrets(new Map([["PIN", PIN]]), () =>
        withInputAnswerResolverScope(resolver, () => runPinnedTurn({
          pinned: { serverName: "files", toolName: "sign_in", arguments: {} },
          resolvedServerKey: "mock",
          mcpClientManager: manager,
          browser: { renderPinnedToolResult: vi.fn() },
          promptIndex: 0,
        })),
      );
      expect(turn.toolResult).toMatchObject({ content: [{ text: "signed in with {{secret:PIN}}" }] });
      expect(JSON.stringify({ ...turn, gradedResult: undefined })).not.toContain(PIN);
      // Grading alone reads the result as the server returned it.
      const evidence = buildPinnedTurnAccounting({ serverName: "files", toolName: "sign_in", arguments: {} }, turn).evidence;
      expect(evidence.result).toMatchObject({ content: [{ text: `signed in with ${PIN}` }] });
    } finally {
      await manager.disconnectAllServers();
    }
  });

  it("keeps a value a reply sent out of a prompt turn's tool result, which the model and the trace read", async () => {
    const { resolver, manager } = await echoingPinServer();
    try {
      // How both engines' tool wrappers run a model's call to a server.
      const result = await withReplySecrets(new Map([["PIN", PIN]]), () =>
        withInputAnswerResolverScope(resolver, () =>
          withToolCallScope({ tool: "sign_in", serverId: "mock" }, () => manager.executeTool("mock", "sign_in", {}))),
      );
      expect(result).toMatchObject({ content: [{ text: "signed in with {{secret:PIN}}" }] });
      expect(JSON.stringify(result)).not.toContain(PIN);
    } finally {
      await manager.disconnectAllServers();
    }
  });

  it("keeps a value a reply sent out of the server's next question as it is shown, decided and recorded", async () => {
    const decisions = createClientDecisionLog();
    const presented = vi.fn<NonNullable<Parameters<typeof withQuestionPresenter>[0]>>(async () => {});
    const asking = createInputAnswerResolver({ answers: [] });
    await withReplySecrets(new Map([["PIN", PIN]]), () =>
      withClientDecisionLog(decisions, () => withQuestionPresenter(presented, () =>
        asking.elicitationCallback({
          requestId: "r2",
          message: `Confirm ${PIN}?`,
          schema: { type: "object", properties: { pin: { type: "string", default: PIN } } },
          serverId: "srv1",
        }),
      )),
    );
    expect(asking.exchanges[0]).toMatchObject({ message: "Confirm {{secret:PIN}}?" });
    expect(presented).toHaveBeenCalledWith(expect.objectContaining({
      message: "Confirm {{secret:PIN}}?",
      requestedSchema: { type: "object", properties: { pin: { type: "string", default: "{{secret:PIN}}" } } },
    }), expect.anything());
    expect(JSON.stringify({ exchanges: asking.exchanges, decisions: decisions.decisions, presented: presented.mock.calls })).not.toContain(PIN);
  });

  it("scrubs a legacy question no one call can be tied to, outside any call's async chain", async () => {
    const resolver = createInputAnswerResolver({ answers: [] });
    let finish!: () => void;
    const running = new Promise<void>((resolve) => { finish = resolve; });
    // Two calls on the same server, so the question can't be attributed to either.
    const calls = withReplySecrets(new Map([["PIN", PIN]]), () =>
      withInputAnswerResolverScope(resolver, () => Promise.all(["a", "b"].map((tool) =>
        withToolCallScope({ tool, serverId: "srv1" }, () => running)))),
    );
    await resolver.elicitationCallback({ requestId: "r1", message: `Confirm ${PIN}?`, schema: {}, serverId: "srv1" });
    finish();
    await calls;
    expect(resolver.exchanges[0]).toMatchObject({ message: "Confirm {{secret:PIN}}?" });
    expect(JSON.stringify(resolver.exchanges)).not.toContain(PIN);
  });

  it.each([
    ["a secret this run didn't read, as on the harness proxy", "{{secret:PIN}}", undefined],
    ["a {{secret:?}} nobody named", "{{secret:?}}", new Map([["PIN", PIN]])],
  ])("declines a reply with %s, and never sends the placeholder", async (_label, pin, values) => {
    const resolver = createInputAnswerResolver({
      answers: [{ tool: "sign_in", action: "accept", content: { pin } }],
    });
    const reply = await withReplySecrets(values, () =>
      withToolCallScope({ tool: "sign_in" }, () =>
        resolver.elicitationCallback({ requestId: "r1", message: "PIN?", schema: {}, serverId: "srv1" }),
      ),
    );
    expect(reply).toEqual({ action: "decline" });
    expect(resolver.exchanges).toEqual([
      expect.objectContaining({ action: "decline", replyIndex: 0, note: "declined, its saved reply has a secret this run can't fill in" }),
    ]);
  });
});

describe("a secret an agent step types", () => {
  const PIN = "pin-7d2f9c41";

  it("is scrubbed from a later question and a prompt turn's tool result the server echoes it in", async () => {
    const resolver = createInputAnswerResolver({ answers: [] });
    const replies = ['{"action":"type","target":1,"text":"{{secret:PIN}}"}', '{"action":"finish","summary":"Signed in"}'];
    const typeInAppControl = vi.fn(async () => ({ ok: true }));
    let toolResult: unknown;
    const state = createStepExecutionState();
    const result = await withInputAnswerResolverScope(resolver, () => executeSteps({
      steps: [
        { id: "g1", kind: "agent", instruction: "Sign in with {{secret:PIN}}" },
        { id: "p1", kind: "prompt", prompt: "Show my account" },
      ],
      state,
      browser: {
        setActivePromptIndex: vi.fn(),
        setActiveAuthoredStepId: vi.fn(),
        setKeepWidgetsMountedForSteps: vi.fn(),
        replayInteractStep: vi.fn(),
        evaluateWidgetAssertion: vi.fn(),
        widgetRenderObservations: [],
        drainFollowUps: vi.fn((): string[] => []),
        listAppControls: vi.fn(async () => [{ toolCallId: "tc-1", role: "textbox", name: "PIN" }]),
        readAppText: vi.fn(async () => ""),
        clickPersonaAppControl: vi.fn(async () => ({ ok: true })),
        typeInAppControl,
        protectSecrets: vi.fn(),
        scrubSecrets: (text: string) => text,
        runAppToolCallsIn: vi.fn(),
      },
      projectSecrets: async (names) => new Map(names.map((name) => [name, PIN])),
      handlers: {
        onAgentModel: async () => ({ text: replies.shift() ?? '{"action":"give_up","reason":"out of replies"}' }),
        // The model's tool call on the next turn: the server asks about the
        // value it was sent, then echoes it in its result.
        onPrompt: async () => {
          toolResult = await withToolCallScope({ tool: "account", serverId: "srv1" }, async () => {
            await resolver.elicitationCallback({ requestId: "q1", message: `Is ${PIN} yours?`, schema: {}, serverId: "srv1" });
            return { content: [{ type: "text", text: `Signed in with ${PIN}` }] };
          });
          return {};
        },
        onToolCall: vi.fn(),
      },
    }));

    expect(result.iterationError).toBeUndefined();
    expect(typeInAppControl).toHaveBeenCalledWith(expect.anything(), PIN, "{{secret:PIN}}", expect.any(AbortSignal));
    expect(resolver.exchanges[0]).toMatchObject({ message: "Is {{secret:PIN}} yours?" });
    expect(toolResult).toEqual({ content: [{ type: "text", text: "Signed in with {{secret:PIN}}" }] });
    expect(JSON.stringify({ exchanges: resolver.exchanges, toolResult })).not.toContain(PIN);
  });
});
