import { afterEach, describe, expect, test, vi } from "vitest";
import type { ConvexHttpClient } from "convex/browser";
import type { HarnessMcpAtTurn } from "@mcpjam/sdk/host-config/internal";
import type { ModelMessage } from "ai";
import type {
  EvalTraceSpan,
  EvalTraceWidgetSnapshot,
  PromptTraceSummary,
  SerializedBrowserInteractionStep,
  SerializedWidgetRenderObservation,
} from "@/shared/eval-trace";
import {
  lockEvalSessionAfterUpdate,
  persistEvalTraceFanout,
} from "../persist-eval-trace.js";

type ActionCall = {
  ref: string;
  args: Record<string, unknown>;
};

function makeMockClient(opts: {
  appendResult?: { skipped: boolean };
  appendThrows?: Error;
} = {}): { client: ConvexHttpClient; calls: ActionCall[] } {
  const calls: ActionCall[] = [];
  const action = vi.fn(async (ref: string, args: Record<string, unknown>) => {
    calls.push({ ref, args });
    if (ref === "testSuites:appendEvalTurnTrace") {
      if (opts.appendThrows) throw opts.appendThrows;
      return opts.appendResult ?? { skipped: false };
    }
    if (ref === "testSuites:lockEvalSession") {
      // Default success response so tests that exercise the lock
      // helper's happy path don't accidentally take the swallowed-error
      // branch. Tests that need the failure path stub a thrower client
      // directly instead of going through this factory.
      return { skipped: false, locked: true, alreadyLocked: false };
    }
    throw new Error(`unexpected action ${ref}`);
  });
  return {
    client: { action } as unknown as ConvexHttpClient,
    calls,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("persistEvalTraceFanout", () => {
  test("keeps consecutive model-free pinned turns in their authored buckets", async () => {
    const { client, calls } = makeMockClient();
    const messages: ModelMessage[] = [
      { role: "user", content: "pinned-call-0" },
      { role: "assistant", content: "pinned-result-0" },
      { role: "user", content: "pinned-call-1" },
      { role: "assistant", content: "pinned-result-1" },
    ];
    const traceMessagePromptIndices = new Map<ModelMessage, number>([
      [messages[0]!, 0],
      [messages[1]!, 0],
      [messages[2]!, 1],
      [messages[3]!, 1],
    ]);

    const result = await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages,
      spans: [],
      prompts: [],
      traceMessagePromptIndices,
    });

    const turns = calls
      .filter((call) => call.ref === "testSuites:appendEvalTurnTrace")
      .map((call) => call.args.turn);
    expect(result).toEqual({ persisted: true, turnsWritten: 2 });
    expect(turns).toEqual([
      expect.objectContaining({
        promptIndex: 0,
        sessionMessages: [
          expect.objectContaining({ content: "pinned-call-0" }),
          expect.objectContaining({ content: "pinned-result-0" }),
        ],
      }),
      expect.objectContaining({
        promptIndex: 1,
        sessionMessages: [
          expect.objectContaining({ content: "pinned-call-0" }),
          expect.objectContaining({ content: "pinned-result-0" }),
          expect.objectContaining({ content: "pinned-call-1" }),
          expect.objectContaining({ content: "pinned-result-1" }),
        ],
      }),
    ]);
  });

  test("uses associated non-user messages without user-message anchors", async () => {
    const { client, calls } = makeMockClient();
    const messages: ModelMessage[] = [
      { role: "assistant", content: "pinned-assistant-0" },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "pinned-tool-call",
            toolName: "pinned_tool",
            output: { type: "text", value: "pinned-tool-result-1" },
          },
        ],
      },
      { role: "assistant", content: "pinned-assistant-1" },
    ];
    const traceMessagePromptIndices = new Map<ModelMessage, number>([
      [messages[0]!, 0],
      [messages[1]!, 1],
      [messages[2]!, 1],
    ]);

    const result = await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages,
      spans: [],
      prompts: [],
      traceMessagePromptIndices,
    });

    const turns = calls
      .filter((call) => call.ref === "testSuites:appendEvalTurnTrace")
      .map((call) => call.args.turn);
    expect(result).toEqual({ persisted: true, turnsWritten: 2 });
    expect(turns).toEqual([
      expect.objectContaining({
        promptIndex: 0,
        sessionMessages: [
          expect.objectContaining({ content: "pinned-assistant-0" }),
        ],
      }),
      expect.objectContaining({
        promptIndex: 1,
        sessionMessages: [
          expect.objectContaining({ content: "pinned-assistant-0" }),
          expect.objectContaining({
            role: "tool",
            content: [
              expect.objectContaining({
                toolCallId: "pinned-tool-call",
              }),
            ],
          }),
          expect.objectContaining({ content: "pinned-assistant-1" }),
        ],
      }),
    ]);
  });

  test("fans out N per-turn calls without setting terminal (deferred to lockEvalSessionAfterUpdate)", async () => {
    const { client, calls } = makeMockClient();

    const spans: EvalTraceSpan[] = [
      {
        id: "s0",
        name: "step",
        category: "step",
        startMs: 1,
        endMs: 2,
        promptIndex: 0,
      },
      {
        id: "s1",
        name: "step",
        category: "step",
        startMs: 3,
        endMs: 4,
        promptIndex: 1,
      },
      {
        id: "s2",
        name: "step",
        category: "step",
        startMs: 5,
        endMs: 6,
        promptIndex: 2,
      },
    ];
    const prompts: PromptTraceSummary[] = [
      {
        promptIndex: 0,
        prompt: "p0",
        expectedToolCalls: [],
        actualToolCalls: [],
        passed: true,
        missing: [],
        unexpected: [],
        argumentMismatches: [],
      },
      {
        promptIndex: 1,
        prompt: "p1",
        expectedToolCalls: [],
        actualToolCalls: [],
        passed: true,
        missing: [],
        unexpected: [],
        argumentMismatches: [],
      },
      {
        promptIndex: 2,
        prompt: "p2",
        expectedToolCalls: [],
        actualToolCalls: [],
        passed: true,
        missing: [],
        unexpected: [],
        argumentMismatches: [],
      },
    ];
    const messages: ModelMessage[] = [
      { role: "user", content: "q0" } as ModelMessage,
      { role: "assistant", content: "a0" } as ModelMessage,
      { role: "user", content: "q1" } as ModelMessage,
      { role: "assistant", content: "a1" } as ModelMessage,
      { role: "user", content: "q2" } as ModelMessage,
      { role: "assistant", content: "a2" } as ModelMessage,
    ];

    const result = await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages,
      spans,
      prompts,
    });

    expect(result).toEqual({ persisted: true, turnsWritten: 3 });

    const appendCalls = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    expect(appendCalls).toHaveLength(3);

    // promptIndex sequence is 0, 1, 2.
    expect(
      appendCalls.map((c) => (c.args.turn as { promptIndex: number }).promptIndex),
    ).toEqual([0, 1, 2]);

    // Each turn carries its own spans (one each by promptIndex).
    for (let i = 0; i < appendCalls.length; i++) {
      const turn = appendCalls[i]!.args.turn as {
        spans: EvalTraceSpan[];
        sessionMessages: ModelMessage[];
      };
      expect(turn.spans).toHaveLength(1);
      expect(turn.spans[0]!.promptIndex).toBe(i);
      // Cumulative messages through end of turn i = (i+1) * 2 messages
      // (user + assistant pairs).
      expect(turn.sessionMessages).toHaveLength((i + 1) * 2);
    }

    // PR-2 review fix #2: the fanout no longer fires the terminal
    // lock. None of the per-turn calls carry a `terminal` arg;
    // callers fire `lockEvalSessionAfterUpdate` AFTER
    // updateTestIteration succeeds. Test name was "sets terminal
    // only on the last" pre-review; renamed to reflect actual
    // behavior.
    for (const call of appendCalls) {
      expect(call.args.terminal).toBeUndefined();
    }
  });

  test("buckets unindexed spans onto the last turn (lossless)", async () => {
    const { client, calls } = makeMockClient();

    // Two prompts (indices 0, 1) + one span without promptIndex.
    const spans: EvalTraceSpan[] = [
      {
        id: "s0",
        name: "step",
        category: "step",
        startMs: 1,
        endMs: 2,
        promptIndex: 0,
      },
      {
        id: "free",
        name: "step",
        category: "step",
        startMs: 3,
        endMs: 4,
      },
      {
        id: "s1",
        name: "step",
        category: "step",
        startMs: 5,
        endMs: 6,
        promptIndex: 1,
      },
    ];
    const prompts: PromptTraceSummary[] = [
      {
        promptIndex: 0,
        prompt: "p0",
        expectedToolCalls: [],
        actualToolCalls: [],
        passed: true,
        missing: [],
        unexpected: [],
        argumentMismatches: [],
      },
      {
        promptIndex: 1,
        prompt: "p1",
        expectedToolCalls: [],
        actualToolCalls: [],
        passed: true,
        missing: [],
        unexpected: [],
        argumentMismatches: [],
      },
    ];

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [
        { role: "user", content: "q0" } as ModelMessage,
        { role: "assistant", content: "a0" } as ModelMessage,
        { role: "user", content: "q1" } as ModelMessage,
        { role: "assistant", content: "a1" } as ModelMessage,
      ],
      spans,
      prompts,
    });

    const appendCalls = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    const lastTurn = appendCalls[appendCalls.length - 1]!.args.turn as {
      spans: EvalTraceSpan[];
    };
    // Last turn carries its own indexed span PLUS the unindexed one.
    expect(lastTurn.spans.map((s) => s.id).sort()).toEqual(["free", "s1"]);
  });

  test("falls back when the action throws mid-fanout", async () => {
    const error = new Error("mid-fanout failure");
    const { client } = makeMockClient({ appendThrows: error });

    const result = await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [{ role: "user", content: "hi" } as ModelMessage],
      spans: undefined,
      prompts: undefined,
    });

    expect(result).toEqual({ persisted: false, turnsWritten: 0, error });
  });

  test("reports turnsWritten when fanout fails after N successful writes", async () => {
    // Mid-stream failure: turn 0 succeeds, turn 1 throws. Caller uses
    // turnsWritten > 0 to skip the W1 fallback (would orphan turn 0).
    const error = new Error("network blip on turn 1");
    let appendCount = 0;
    const action = vi.fn(async (ref: string) => {
      if (ref !== "testSuites:appendEvalTurnTrace") {
        throw new Error(`unexpected action ${ref}`);
      }
      appendCount += 1;
      if (appendCount === 2) throw error;
      return { skipped: false };
    });
    const client = { action } as unknown as ConvexHttpClient;

    const spans: EvalTraceSpan[] = [
      {
        id: "s0",
        name: "step",
        category: "step",
        startMs: 1,
        endMs: 2,
        promptIndex: 0,
      },
      {
        id: "s1",
        name: "step",
        category: "step",
        startMs: 3,
        endMs: 4,
        promptIndex: 1,
      },
    ];
    const result = await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [
        { role: "user", content: "q0" } as ModelMessage,
        { role: "assistant", content: "a0" } as ModelMessage,
        { role: "user", content: "q1" } as ModelMessage,
        { role: "assistant", content: "a1" } as ModelMessage,
      ],
      spans,
      prompts: undefined,
    });

    expect(result).toEqual({ persisted: false, turnsWritten: 1, error });
  });

  test("falls back when the backend reports skipped:true", async () => {
    const { client } = makeMockClient({
      appendResult: { skipped: true },
    });

    const result = await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [{ role: "user", content: "hi" } as ModelMessage],
      spans: undefined,
      prompts: undefined,
    });

    expect(result).toEqual(
      expect.objectContaining({
        persisted: false,
      }),
    );
    expect((result as { error: Error }).error.message).toMatch(/skipped/);
  });

  test("traces with no spans/prompts persist as a single promptIndex:0 turn", async () => {
    const { client, calls } = makeMockClient();

    const result = await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [
        { role: "user", content: "hi" } as ModelMessage,
        { role: "assistant", content: "hello" } as ModelMessage,
      ],
      spans: undefined,
      prompts: undefined,
    });

    expect(result).toEqual({ persisted: true, turnsWritten: 1 });
    const appendCalls = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    expect(appendCalls).toHaveLength(1);
    expect(
      (appendCalls[0]!.args.turn as { promptIndex: number }).promptIndex,
    ).toBe(0);
    // No terminal in fanout — caller fires lockEvalSessionAfterUpdate.
    expect(appendCalls[0]!.args.terminal).toBeUndefined();
  });

  test("threads iterationStartedAt through to the per-turn call (PR-2 review fix #1)", async () => {
    const { client, calls } = makeMockClient();

    const realIterationStart = 1_700_000_000_000;
    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      iterationStartedAt: realIterationStart,
      messages: [{ role: "user", content: "hi" } as ModelMessage],
      spans: undefined,
      prompts: undefined,
    });

    const appendCall = calls.find(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    expect(appendCall).toBeDefined();
    // The chatSessions row's startedAt is sourced from this arg, not
    // from Date.now() at finalize time.
    expect(appendCall!.args.startedAt).toBe(realIterationStart);
  });

  test("PR-2 fallback escape hatch: helper does not invoke the lock action itself", async () => {
    // Caller is responsible for firing lockEvalSessionAfterUpdate AFTER
    // updateTestIteration succeeds. The fanout helper must NEVER make
    // the lock call (the whole point of the split is to defer the lock
    // past the iteration-row write).
    const { client, calls } = makeMockClient();

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [
        { role: "user", content: "q" } as ModelMessage,
        { role: "assistant", content: "a" } as ModelMessage,
      ],
      spans: undefined,
      prompts: undefined,
    });

    const lockCalls = calls.filter(
      (c) => c.ref === "testSuites:lockEvalSession",
    );
    expect(lockCalls).toHaveLength(0);
  });

  test("falls back to Date.now() for startedAt when iterationStartedAt is absent", async () => {
    const { client, calls } = makeMockClient();
    const before = Date.now();

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [{ role: "user", content: "hi" } as ModelMessage],
      spans: undefined,
      prompts: undefined,
    });

    const after = Date.now();
    const appendCall = calls.find(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    expect(appendCall!.args.startedAt).toBeGreaterThanOrEqual(before);
    expect(appendCall!.args.startedAt).toBeLessThanOrEqual(after);
  });
});

describe("lockEvalSessionAfterUpdate", () => {
  test("calls testSuites:lockEvalSession with the right iterationId + reason", async () => {
    const { client, calls } = makeMockClient();

    await lockEvalSessionAfterUpdate({
      convexClient: client,
      iterationId: "iter-7",
      reason: "eval_failed",
    });

    const lockCalls = calls.filter(
      (c) => c.ref === "testSuites:lockEvalSession",
    );
    expect(lockCalls).toHaveLength(1);
    expect(lockCalls[0]!.args).toEqual({
      iterationId: "iter-7",
      reason: "eval_failed",
    });
  });

  test("swallows action errors so a missed lock doesn't fail a completed iteration", async () => {
    const action = vi.fn(async (ref: string) => {
      if (ref === "testSuites:lockEvalSession") {
        throw new Error("convex unreachable");
      }
      return undefined;
    });
    const client = { action } as unknown as ConvexHttpClient;

    // Must not throw — the iteration is already finalized at the call
    // site and the auto-lock inside internalUpdateTestIteration is the
    // backstop (PR-2 review #4 defense-in-depth).
    await expect(
      lockEvalSessionAfterUpdate({
        convexClient: client,
        iterationId: "iter-7",
        reason: "eval_completed",
      }),
    ).resolves.toBeUndefined();
  });
});

describe("persistEvalTraceFanout — widget serialization", () => {
  const makeSnapshot = (
    overrides: Partial<EvalTraceWidgetSnapshot> = {},
  ): EvalTraceWidgetSnapshot => ({
    toolCallId: "call-1",
    toolName: "create_view",
    protocol: "mcp-apps",
    serverId: "excalidraw",
    toolMetadata: {},
    widgetHtmlBlobId: "storage-id-1",
    ...overrides,
  });

  test("widgets are attached to the LAST turn call only", async () => {
    const { client, calls } = makeMockClient();

    const prompts: PromptTraceSummary[] = [
      {
        promptIndex: 0,
        prompt: "p0",
        expectedToolCalls: [],
        actualToolCalls: [],
        passed: true,
        missing: [],
        unexpected: [],
        argumentMismatches: [],
      },
      {
        promptIndex: 1,
        prompt: "p1",
        expectedToolCalls: [],
        actualToolCalls: [],
        passed: true,
        missing: [],
        unexpected: [],
        argumentMismatches: [],
      },
    ];

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [
        { role: "user", content: "q0" } as ModelMessage,
        { role: "assistant", content: "a0" } as ModelMessage,
        { role: "user", content: "q1" } as ModelMessage,
        { role: "assistant", content: "a1" } as ModelMessage,
      ],
      spans: undefined,
      prompts,
      widgetSnapshots: [makeSnapshot()],
    });

    const appendCalls = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    expect(appendCalls).toHaveLength(2);
    const firstTurn = appendCalls[0]!.args.turn as { widgets: unknown[] };
    const lastTurn = appendCalls[1]!.args.turn as { widgets: unknown[] };
    expect(firstTurn.widgets).toEqual([]);
    expect(lastTurn.widgets).toHaveLength(1);
  });

  test("renames protocol → uiType and forwards friendly serverId verbatim", async () => {
    const { client, calls } = makeMockClient();

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [{ role: "user", content: "q" } as ModelMessage],
      spans: undefined,
      prompts: undefined,
      widgetSnapshots: [
        makeSnapshot({ protocol: "openai-apps", serverId: "my-server" }),
      ],
    });

    const appendCalls = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    const widget = (appendCalls[0]!.args.turn as { widgets: any[] }).widgets[0];
    expect(widget.uiType).toBe("openai-apps");
    expect(widget.serverId).toBe("my-server");
    // protocol is the inspector field name; backend never sees it.
    expect(widget.protocol).toBeUndefined();
  });

  test("drops widgets without widgetHtmlBlobId; other widgets pass through", async () => {
    const { client, calls } = makeMockClient();

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [{ role: "user", content: "q" } as ModelMessage],
      spans: undefined,
      prompts: undefined,
      widgetSnapshots: [
        makeSnapshot({ toolCallId: "good", widgetHtmlBlobId: "blob-good" }),
        makeSnapshot({ toolCallId: "missing-blob", widgetHtmlBlobId: undefined }),
      ],
    });

    const appendCalls = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    const widgets = (appendCalls[0]!.args.turn as { widgets: any[] }).widgets;
    expect(widgets).toHaveLength(1);
    expect(widgets[0].toolCallId).toBe("good");
  });

  test("sanitizes $-prefixed keys in widgetPermissions (Convex reserved-key protection)", async () => {
    const { client, calls } = makeMockClient();

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [{ role: "user", content: "q" } as ModelMessage],
      spans: undefined,
      prompts: undefined,
      widgetSnapshots: [
        makeSnapshot({
          // JSON Schema-shaped permissions — `$ref` / `$schema` would
          // otherwise be rejected by Convex's argument validator and
          // collapse the entire `appendEvalTurnTrace` call.
          widgetPermissions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            properties: {
              clipboard: {
                $ref: "#/definitions/Capability",
              },
            },
          },
        }),
      ],
    });

    const appendCalls = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    const perms = ((appendCalls[0]!.args.turn as { widgets: any[] }).widgets[0])
      .widgetPermissions;
    expect(perms.$schema).toBeUndefined();
    expect(perms.__convexReserved__schema).toBe(
      "https://json-schema.org/draft/2020-12/schema",
    );
    expect(perms.properties.clipboard.$ref).toBeUndefined();
    expect(perms.properties.clipboard.__convexReserved__ref).toBe(
      "#/definitions/Capability",
    );
  });

  test("normalizes widgetCsp to backend shape, drops unknown keys", async () => {
    const { client, calls } = makeMockClient();

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [{ role: "user", content: "q" } as ModelMessage],
      spans: undefined,
      prompts: undefined,
      widgetSnapshots: [
        makeSnapshot({
          widgetCsp: {
            connectDomains: ["a.com", "b.com"],
            // Non-string entries filtered out.
            resourceDomains: ["good.com", 123 as unknown as string, null],
            unrelatedField: "ignored",
          },
        }),
      ],
    });

    const appendCalls = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    const csp = ((appendCalls[0]!.args.turn as { widgets: any[] }).widgets[0])
      .widgetCsp;
    expect(csp).toEqual({
      connectDomains: ["a.com", "b.com"],
      resourceDomains: ["good.com"],
    });
    expect(csp.unrelatedField).toBeUndefined();
  });
});

describe("persistEvalTraceFanout — browser artifact fanout (PR 6b)", () => {
  const twoPrompts: PromptTraceSummary[] = [0, 1].map((promptIndex) => ({
    promptIndex,
    prompt: `p${promptIndex}`,
    expectedToolCalls: [],
    actualToolCalls: [],
    passed: true,
    missing: [],
    unexpected: [],
    argumentMismatches: [],
  }));
  const twoTurnMessages: ModelMessage[] = [
    { role: "user", content: "q0" } as ModelMessage,
    { role: "assistant", content: "a0" } as ModelMessage,
    { role: "user", content: "q1" } as ModelMessage,
    { role: "assistant", content: "a1" } as ModelMessage,
  ];

  const obs = (
    promptIndex: number,
    toolCallId: string,
  ): SerializedWidgetRenderObservation => ({
    toolCallId,
    toolName: "create_view",
    serverId: "excalidraw",
    status: "rendered",
    screenshotBlobId: `blob-${toolCallId}`,
    elapsedMs: 5,
    ts: 1,
    promptIndex,
  });
  const step = (
    promptIndex: number,
    stepIndex: number,
  ): SerializedBrowserInteractionStep => ({
    toolCallId: `tc-${promptIndex}`,
    stepIndex,
    promptIndex,
    action: "left_click",
    coordinateX: stepIndex,
    coordinateY: stepIndex,
    elapsedMs: 3,
    ts: 1,
  });

  test("observations + steps bucket PER turn (not last-turn-batched like widgets)", async () => {
    const { client, calls } = makeMockClient();

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: twoTurnMessages,
      spans: undefined,
      prompts: twoPrompts,
      widgetRenderObservations: [obs(0, "tc-0"), obs(1, "tc-1")],
      browserInteractionSteps: [step(0, 0), step(0, 1), step(1, 0)],
    });

    const appendCalls = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    expect(appendCalls).toHaveLength(2);

    const turn0 = appendCalls[0]!.args.turn as {
      widgetRenderObservations?: Array<{ toolCallId: string }>;
      browserInteractionSteps?: Array<{ stepIndex: number }>;
    };
    const turn1 = appendCalls[1]!.args.turn as {
      widgetRenderObservations?: Array<{ toolCallId: string }>;
      browserInteractionSteps?: Array<{ stepIndex: number }>;
    };

    // Turn 0 sees ONLY its own observation + steps.
    expect(turn0.widgetRenderObservations?.map((o) => o.toolCallId)).toEqual([
      "tc-0",
    ]);
    expect(turn0.browserInteractionSteps?.map((s) => s.stepIndex)).toEqual([
      0, 1,
    ]);
    // Turn 1 sees ONLY its own.
    expect(turn1.widgetRenderObservations?.map((o) => o.toolCallId)).toEqual([
      "tc-1",
    ]);
    expect(turn1.browserInteractionSteps?.map((s) => s.stepIndex)).toEqual([0]);
  });

  test("strips per-entry promptIndex (backend stamps it from turn.promptIndex)", async () => {
    const { client, calls } = makeMockClient();

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: twoTurnMessages,
      spans: undefined,
      prompts: twoPrompts,
      widgetRenderObservations: [obs(0, "tc-0")],
      browserInteractionSteps: [step(0, 0)],
    });

    const turn0 = calls.find(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    )!.args.turn as {
      widgetRenderObservations: Array<Record<string, unknown>>;
      browserInteractionSteps: Array<Record<string, unknown>>;
    };
    expect(turn0.widgetRenderObservations[0]).not.toHaveProperty("promptIndex");
    expect(turn0.browserInteractionSteps[0]).not.toHaveProperty("promptIndex");
    // The blob id (already uploaded by finalize) rides through verbatim.
    expect(turn0.widgetRenderObservations[0]!.screenshotBlobId).toBe("blob-tc-0");
  });

  test("omits the arrays entirely on turns with no artifacts (non-CU evals untouched)", async () => {
    const { client, calls } = makeMockClient();

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: twoTurnMessages,
      spans: undefined,
      prompts: twoPrompts,
      // Only turn 1 has a step; turn 0 has nothing.
      browserInteractionSteps: [step(1, 0)],
    });

    const appendCalls = calls.filter(
      (c) => c.ref === "testSuites:appendEvalTurnTrace",
    );
    const turn0 = appendCalls[0]!.args.turn as Record<string, unknown>;
    const turn1 = appendCalls[1]!.args.turn as Record<string, unknown>;
    // Absent (not []), so the wire shape of artifact-free turns is unchanged.
    expect(turn0).not.toHaveProperty("widgetRenderObservations");
    expect(turn0).not.toHaveProperty("browserInteractionSteps");
    expect(turn1).not.toHaveProperty("widgetRenderObservations");
    expect(turn1).toHaveProperty("browserInteractionSteps");
  });
});

test("persists requests in their own turn with reserved schema keys intact", async () => {
  const { client, calls } = makeMockClient();
  const requestPayloads = [0, 1].map((promptIndex) => ({
    turnId: `turn-${promptIndex}`,
    promptIndex,
    stepIndex: 0,
    payload: {
      system: "original",
      tools: {
        search: { name: "search", inputSchema: { $ref: "#/$defs/query" } },
      },
      messages: [],
    },
  }));
  await persistEvalTraceFanout({
    convexClient: client,
    iterationId: "iter",
    messages: [
      { role: "user", content: "one" },
      { role: "user", content: "two" },
    ],
    spans: [0, 1].map((promptIndex) => ({
      id: `s${promptIndex}`,
      name: "step",
      category: "step",
      startMs: 0,
      endMs: 1,
      promptIndex,
    })),
    prompts: [],
    requestPayloads,
  });
  expect(calls).toHaveLength(2);
  calls.forEach((call, index) =>
    expect(JSON.parse((call.args.turn as any).requestPayloadsJson)).toEqual([
      requestPayloads[index],
    ]),
  );
});

describe("persistEvalTraceFanout — routing records", () => {
  const route = (reason: string): HarnessMcpAtTurn => ({
    version: 1,
    upstream: "mcpjam",
    delivery: "mcp-endpoint",
    profile: "client",
    gaps: [],
    reasons: [reason],
    pinnedRuntimeVersion: "1.0.35",
    plannerVersion: "harness-mcp-plan-v1",
  });

  /** The `turn` of each `appendEvalTurnTrace` call for a three-turn eval. */
  async function turnsSent(
    harnessMcpByPromptIndex?: ReadonlyMap<number, HarnessMcpAtTurn>,
  ): Promise<Record<string, unknown>[]> {
    const { client, calls } = makeMockClient();
    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [0, 1, 2].flatMap((i) => [
        { role: "user", content: `q${i}` } as ModelMessage,
        { role: "assistant", content: `a${i}` } as ModelMessage,
      ]),
      spans: [0, 1, 2].map((promptIndex) => ({
        id: `s${promptIndex}`,
        name: "step",
        category: "step" as const,
        startMs: 0,
        endMs: 1,
        promptIndex,
      })),
      prompts: undefined,
      ...(harnessMcpByPromptIndex ? { harnessMcpByPromptIndex } : {}),
    });
    return calls
      .filter((c) => c.ref === "testSuites:appendEvalTurnTrace")
      .map((c) => c.args.turn as Record<string, unknown>);
  }

  test("sends each turn's record with that turn only", async () => {
    const turns = await turnsSent(
      new Map([
        [0, route("eval iteration")],
        [2, route("third turn")],
      ]),
    );

    expect(turns.map((turn) => turn.promptIndex)).toEqual([0, 1, 2]);
    expect(turns[0]!.harnessMcpAtTurn).toEqual(route("eval iteration"));
    expect(turns[1]).not.toHaveProperty("harnessMcpAtTurn");
    expect(turns[2]!.harnessMcpAtTurn).toEqual(route("third turn"));
  });

  test("leaves the field off every turn, never null, when there are none", async () => {
    for (const turns of [await turnsSent(), await turnsSent(new Map())]) {
      expect(turns).toHaveLength(3);
      expect(turns.filter((turn) => "harnessMcpAtTurn" in turn)).toEqual([]);
    }
  });

  test("a record for a prompt index with no turn rides on no other turn", async () => {
    const turns = await turnsSent(new Map([[5, route("orphan")]]));

    expect(turns).toHaveLength(3);
    expect(turns.filter((turn) => "harnessMcpAtTurn" in turn)).toEqual([]);
  });
});

describe("persistEvalTraceFanout — skill records", () => {
  const SKILLS = [
    { name: "release-notes", description: "d", contentHash: "h", sharing: "project" },
  ];

  /** A client whose backend predates eval skill records, the way Convex
   *  rejects an argument its validator does not list. */
  function olderBackend() {
    const turns: Record<string, unknown>[] = [];
    const action = vi.fn(async (ref: string, args: Record<string, unknown>) => {
      if (ref !== "testSuites:appendEvalTurnTrace") return undefined;
      const turn = args.turn as Record<string, unknown>;
      if ("skillsAtTurn" in turn) {
        throw new Error(
          "ArgumentValidationError: Object contains extra field `skillsAtTurn` that is not in the validator.",
        );
      }
      turns.push(turn);
      return { skipped: false };
    });
    return { client: { action } as unknown as ConvexHttpClient, action, turns };
  }

  async function fanout(
    client: ConvexHttpClient,
    skillsAtTurn?: Array<Record<string, unknown>>,
  ) {
    return persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter1",
      messages: [0, 1].flatMap((i) => [
        { role: "user", content: `q${i}` } as ModelMessage,
        { role: "assistant", content: `a${i}` } as ModelMessage,
      ]),
      spans: [0, 1].map((promptIndex) => ({
        id: `s${promptIndex}`,
        name: "step",
        category: "step" as const,
        startMs: 0,
        endMs: 1,
        promptIndex,
      })),
      prompts: undefined,
      ...(skillsAtTurn ? { skillsAtTurn } : {}),
    });
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  test("sends the iteration's skills with every turn, an empty list included", async () => {
    for (const skills of [SKILLS, []]) {
      const { client, calls } = makeMockClient();
      await fanout(client, skills);
      const turns = calls.map((c) => c.args.turn as Record<string, unknown>);
      expect(turns.map((turn) => turn.skillsAtTurn)).toEqual([skills, skills]);
    }
  });

  test("sends none when the run froze no skills", async () => {
    const { client, calls } = makeMockClient();
    await fanout(client);
    expect(calls.filter((c) => "skillsAtTurn" in (c.args.turn as object))).toEqual(
      [],
    );
  });

  test("writes every turn without the field on a backend that refuses it, then stops asking", async () => {
    vi.useFakeTimers({ now: 0 });
    const backend = olderBackend();

    const result = await fanout(backend.client, SKILLS);

    expect(result).toEqual({ persisted: true, turnsWritten: 2 });
    expect(backend.turns.map((turn) => turn.promptIndex)).toEqual([0, 1]);
    // One refused write for the first turn; the second turn never sends it.
    expect(backend.action).toHaveBeenCalledTimes(3);

    const later = olderBackend();
    await fanout(later.client, SKILLS);
    expect(later.action).toHaveBeenCalledTimes(2);

    // After a while it asks again, in case the backend has caught up.
    vi.setSystemTime(10 * 60_000);
    const retried = olderBackend();
    await fanout(retried.client, SKILLS);
    expect(retried.action).toHaveBeenCalledTimes(3);
  });

  test("still fails on any other refusal", async () => {
    const { client } = makeMockClient({ appendThrows: new Error("boom") });
    const result = await fanout(client, SKILLS);
    expect(result).toMatchObject({ persisted: false, turnsWritten: 0 });
  });
});
