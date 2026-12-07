/**
 * The shared tool-call projection, and the dedupe change that came with it.
 *
 * Two callers used to carry their own copy of this walker (the eval runner and
 * the persisted-transcript predicate path), and both deduped by
 * `toolName + JSON.stringify(arguments)`. That single rule was doing two jobs
 * at once and getting one of them wrong: it correctly collapsed ONE call seen
 * through two sources, and it also silently collapsed TWO real calls that
 * happened to look alike. The tests below pin both halves, because the fix is
 * only correct if it keeps the first behaviour while dropping the second.
 */
import { describe, expect, test } from "vitest";
import {
  extractToolErrors,
  finalizePassedForEval,
} from "@mcpjam/evaluators/internal/eval-tool-execution";
import { evaluateToolCalls } from "../eval-matching";
import {
  extractRefusedToolCalls,
  extractToolCallsExcludingPolicyBlocks,
  extractToolCallsFromConversation,
  mergeToolCalls,
  toolCallIdentity,
} from "../eval-tool-call-projection";

const assistantWithParts = (
  calls: Array<Record<string, unknown>>,
): Record<string, unknown> => ({
  role: "assistant",
  content: calls.map((call) => ({ type: "tool-call", ...call })),
});

describe("one call seen twice stays one call", () => {
  test("a step record and its message part collapse on the shared id", () => {
    const calls = extractToolCallsFromConversation({
      steps: [
        {
          toolCalls: [
            { toolName: "search", args: { q: "x" }, toolCallId: "call_1" },
          ],
        },
      ],
      messages: [
        assistantWithParts([
          { toolName: "search", input: { q: "x" }, toolCallId: "call_1" },
        ]),
      ],
    });

    expect(calls).toEqual([
      { toolName: "search", arguments: { q: "x" }, toolCallId: "call_1" },
    ]);
  });

  test("an id-less duplicate still collapses on value, as it always did", () => {
    // Legacy transcripts carry no ids. Their projection must not suddenly
    // count one call's two appearances as two executions.
    const calls = extractToolCallsFromConversation({
      steps: [{ toolCalls: [{ toolName: "search", args: { q: "x" } }] }],
      messages: [
        assistantWithParts([{ toolName: "search", input: { q: "x" } }]),
      ],
    });

    expect(calls).toHaveLength(1);
  });
});

describe("two calls that look alike are two calls", () => {
  test("repeated identical calls with distinct ids all survive", () => {
    // THE BEHAVIOUR CHANGE. A model that called `search{q:"x"}` three times
    // really did call it three times, and an eval measuring how many times a
    // tool was called cannot be handed one.
    const calls = extractToolCallsFromConversation({
      messages: [
        assistantWithParts([
          { toolName: "search", input: { q: "x" }, toolCallId: "call_1" },
        ]),
        assistantWithParts([
          { toolName: "search", input: { q: "x" }, toolCallId: "call_2" },
        ]),
        assistantWithParts([
          { toolName: "search", input: { q: "x" }, toolCallId: "call_3" },
        ]),
      ],
    });

    expect(calls.map((c) => c.toolCallId)).toEqual([
      "call_1",
      "call_2",
      "call_3",
    ]);
  });

  test("execution order is preserved, not sorted or grouped", () => {
    const calls = extractToolCallsFromConversation({
      messages: [
        assistantWithParts([
          { toolName: "b", input: {}, toolCallId: "1" },
          { toolName: "a", input: {}, toolCallId: "2" },
          { toolName: "b", input: {}, toolCallId: "3" },
        ]),
      ],
    });

    expect(calls.map((c) => c.toolName)).toEqual(["b", "a", "b"]);
  });
});

describe("shape handling", () => {
  test("reads every argument spelling the two engines produce", () => {
    const calls = extractToolCallsFromConversation({
      messages: [
        assistantWithParts([
          { toolName: "a", input: { via: "input" }, toolCallId: "1" },
          { toolName: "b", parameters: { via: "parameters" }, toolCallId: "2" },
          { toolName: "c", args: { via: "args" }, toolCallId: "3" },
          { name: "d", toolCallId: "4" },
        ]),
      ],
    });

    expect(calls).toEqual([
      { toolName: "a", arguments: { via: "input" }, toolCallId: "1" },
      { toolName: "b", arguments: { via: "parameters" }, toolCallId: "2" },
      { toolName: "c", arguments: { via: "args" }, toolCallId: "3" },
      { toolName: "d", arguments: {}, toolCallId: "4" },
    ]);
  });

  test("reads the inline `toolCalls` array on an assistant message", () => {
    const calls = extractToolCallsFromConversation({
      messages: [
        {
          role: "assistant",
          toolCalls: [
            { toolName: "search", args: { q: "x" }, toolCallId: "1" },
          ],
        },
      ],
    });

    expect(calls).toEqual([
      { toolName: "search", arguments: { q: "x" }, toolCallId: "1" },
    ]);
  });

  test("ignores non-assistant messages, malformed items and nameless calls", () => {
    expect(
      extractToolCallsFromConversation({
        messages: [
          { role: "user", content: "hi" },
          { role: "tool", content: [{ type: "tool-result", toolCallId: "1" }] },
          assistantWithParts([{ input: {}, toolCallId: "2" }]),
          { role: "assistant", content: [null, "text", 42] },
          null,
        ],
      }),
    ).toEqual([]);
  });
});

describe("policy blocks", () => {
  test("a blocked call is excluded; an id-less one is kept", () => {
    // A blocked call never reached its server, so counting it would grade the
    // run on something that did not happen. A call with no id cannot be
    // matched against the blocked set, and dropping those to be safe would
    // silently empty a legacy transcript's projection.
    const calls = extractToolCallsExcludingPolicyBlocks(
      {
        messages: [
          assistantWithParts([
            { toolName: "blocked", input: {}, toolCallId: "call_blocked" },
            { toolName: "allowed", input: {}, toolCallId: "call_ok" },
            { toolName: "legacy", input: { q: 1 } },
          ]),
        ],
      },
      new Set(["call_blocked"]),
    );

    expect(calls.map((c) => c.toolName)).toEqual(["allowed", "legacy"]);
  });
});

describe("merging accumulated projections", () => {
  test("keeps order, drops a re-seen execution, keeps a genuine repeat", () => {
    const merged = mergeToolCalls(
      [{ toolName: "search", arguments: { q: "x" }, toolCallId: "1" }],
      [
        { toolName: "search", arguments: { q: "x" }, toolCallId: "1" },
        { toolName: "search", arguments: { q: "x" }, toolCallId: "2" },
      ],
    );

    expect(merged.map((c) => c.toolCallId)).toEqual(["1", "2"]);
  });
});

describe("identity", () => {
  test("an id and a value identity can never collide", () => {
    // The two namespaces are prefixed, so a tool literally named
    // `id:call_1`-ish cannot forge a collision with a real id.
    expect(
      toolCallIdentity({ toolName: "a", arguments: {}, toolCallId: "x" }),
    ).not.toBe(toolCallIdentity({ toolName: "a", arguments: {} }));
  });
});

describe("pre-dispatch refusals in persisted eval traces", () => {
  const call = (toolCallId: string, rejected = false) => ({
    role: "assistant", content: [{type: "tool-call", toolName: "echo", toolCallId, input: {},
      ...(rejected ? {providerOptions: {mcpjam: {rejectedToolCall: true}}} : {})}]
  });
  const result = (toolCallId: string, failed: boolean) => ({
    role: "tool", content: [{type: "tool-result", toolName: "echo", toolCallId,
      output: failed ? {type: "error-text", value: "failed"} : {type: "text", value: "ok"}}]
  });
  test.each([
    {label: "refusal only", retry: false, fails: false, executed: [], errors: []},
    {label: "successful retry", retry: true, fails: false, executed: ["retry"], errors: []},
    {label: "server error on retry", retry: true, fails: true, executed: ["retry"], errors: ["retry"]},
  ])("$label", async ({retry, fails, executed, errors}) => {
    const {extractToolErrors} = await import("@mcpjam/evaluators/internal/eval-tool-execution");
    const messages = [call("refusal", true), result("refusal", true),
      ...(retry ? [call("retry"), result("retry", fails)] : [])];
    expect(extractToolCallsFromConversation({messages}).map(call => call.toolCallId)).toEqual(executed);
    expect(extractToolErrors({messages}).map(error => error.toolCallId)).toEqual(errors);
  });
});

describe("refused calls are listed for the reader, not graded", () => {
  const REASON =
    "Invalid input for tool get_order: Type validation failed: expected number, received string at order_id";
  const mark = { providerOptions: { mcpjam: { rejectedToolCall: true } } };
  // A string id the schema refuses, then the integer retry that ran.
  const trace = (
    marks: { call: boolean; result: boolean },
    input: unknown = { order_id: "12345" },
  ) => [
    { role: "user", content: "Look up order 12345" },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolName: "get_order",
          toolCallId: "refused",
          input,
          ...(marks.call ? mark : {}),
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolName: "get_order",
          toolCallId: "refused",
          output: { type: "error-text", value: REASON },
          ...(marks.result ? mark : {}),
        },
      ],
    },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolName: "get_order",
          toolCallId: "retry",
          input: { order_id: 12345 },
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolName: "get_order",
          toolCallId: "retry",
          output: {
            type: "json",
            value: { content: [{ type: "text", text: "shipped" }] },
          },
        },
      ],
    },
  ];
  const marked = { call: true, result: true };

  test("a refusal then a successful retry: the refusal is listed with its reason, the verdict is unchanged", () => {
    const messages = trace(marked);
    expect(extractRefusedToolCalls(messages)).toEqual([
      {
        toolCallId: "refused",
        toolName: "get_order",
        arguments: { order_id: "12345" },
        reason: REASON,
      },
    ]);

    const executed = extractToolCallsFromConversation({ messages });
    expect(executed).toEqual([
      {
        toolName: "get_order",
        arguments: { order_id: 12345 },
        toolCallId: "retry",
      },
    ]);
    expect(extractToolErrors({ messages })).toEqual([]);
    const match = evaluateToolCalls(
      [{ toolName: "get_order", arguments: { order_id: 12345 } }],
      executed.map(({ toolName, arguments: args }) => ({
        toolName,
        arguments: args as Record<string, unknown>,
      })),
    );
    expect(match.passed).toBe(true);
    expect(
      finalizePassedForEval({
        matchPassed: match.passed,
        trace: { messages },
        failOnToolError: true,
      }),
    ).toBe(true);
  });

  test("the mark on the call alone is enough to find its reason", () => {
    const messages = trace({ call: true, result: false });
    expect(
      extractRefusedToolCalls(messages).map((call) => call.reason),
    ).toEqual([REASON]);
  });

  test("arguments the model sent as unparseable text stay as that text", () => {
    const [call] = extractRefusedToolCalls(trace(marked, '{"order_id": 12345'));
    expect(call?.arguments).toBe('{"order_id": 12345');
  });

  test("a legacy trace without the mark lists nothing and projects as before", () => {
    const messages = trace({ call: false, result: false });
    expect(extractRefusedToolCalls(messages)).toEqual([]);
    expect(
      extractToolCallsFromConversation({ messages }).map(
        (call) => call.toolCallId,
      ),
    ).toEqual(["refused", "retry"]);
  });
});

describe("a web client turn's own tools", () => {
  test("are left out of the graded calls, and MCPJam's calls stay in", () => {
    const messages = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "toolu_01",
            toolName: "ToolSearch",
            input: {},
            providerOptions: { mcpjam: { webClientMatch: "client-tool" } },
          },
          {
            type: "tool-call",
            toolCallId: "toolu_02",
            toolName: "read_me",
            input: {},
            providerOptions: { mcpjam: { webClientMatch: "tool-use-id" } },
          },
        ],
      },
    ];
    expect(extractToolCallsFromConversation({ messages }).map((call) => call.toolName)).toEqual([
      "read_me",
    ]);
  });

  test("keep a call read back from the log sink, marked so its arguments are never graded", () => {
    const messages = [
      {
        role: "assistant",
        content: [
          { type: "tool-call", toolCallId: "e1", toolName: "draw", input: { _truncated: true }, providerOptions: { mcpjam: { webClientMatch: "wire-only", inexactArguments: true } } },
          { type: "tool-call", toolCallId: "e2", toolName: "draw", input: { scene: "cat" }, providerOptions: { mcpjam: { webClientMatch: "wire-only" } } },
        ],
      },
    ];
    expect(extractToolCallsFromConversation({ messages })).toEqual([
      { toolName: "draw", toolCallId: "e1", arguments: { _truncated: true }, inexactArguments: true },
      { toolName: "draw", toolCallId: "e2", arguments: { scene: "cat" } },
    ]);
  });
});
