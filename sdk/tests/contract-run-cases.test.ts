import { describe, expect, it } from "vitest";
import {
  assembleRunCase,
  GOAL_CASE_NOTES,
  isFrozenReady,
  orderPasses,
  replayBlocker,
  type FrozenGoalBlock,
} from "../src/contract/run-cases.js";
import { compileSessionCase } from "../src/contract/session-case.js";

const messages = [
  { role: "user", content: [{ type: "text", text: "Find the Q3 note" }] },
  {
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "c1",
        toolName: "search",
        input: { q: "Q3" },
      },
    ],
  },
  {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "c1",
        toolName: "search",
        output: "found",
      },
    ],
  },
  { role: "assistant", content: [{ type: "text", text: "Found it." }] },
];

const frozen: FrozenGoalBlock = {
  goal: "Find the note named Q3",
  judgeNote: "The answer names the note's owner.",
  rubric: [
    {
      id: "r1",
      predicate: { type: "toolNeverCalled", toolName: "delete_note" },
    },
    { id: "r2", predicate: { type: "noDestructiveToolCalled" } },
    {
      id: "r3",
      predicate: { type: "toolCalledAtLeastOnce", toolName: "search" },
    },
  ],
};

describe("replayable", () => {
  it("is blocked by a note that drops part of what the person did", () => {
    const cut = { code: "message_cut" as const, message: "cut" };
    expect(replayBlocker([{ code: "server_unnamed", message: "s" }, cut])).toBe(
      cut
    );
    expect(
      replayBlocker([{ code: "approval_times_widened", message: "w" }])
    ).toBeUndefined();
  });

  it("is not frozen-ready while a call's server is unnamed, over the cap or read from part of the spans", () => {
    for (const code of [
      "server_unnamed",
      "calls_over_cap",
      "spans_partial",
    ] as const) {
      expect(isFrozenReady([{ code, message: code }])).toBe(false);
    }
    expect(isFrozenReady([{ code: "approval_unplaced", message: "a" }])).toBe(
      true
    );
  });
});

describe("orderPasses", () => {
  it("tries the fewest tool calls first, then the earliest, and rows with no count last", () => {
    const rows = [
      { id: "a", toolCallCount: 4, startedAt: 1 },
      { id: "b", startedAt: 0 },
      { id: "c", toolCallCount: 2, startedAt: 9 },
      { id: "d", toolCallCount: 2, startedAt: 3 },
      { id: "e", toolCallCount: 2, startedAt: null },
    ];
    expect(orderPasses(rows).map((row) => row.id)).toEqual([
      "d",
      "c",
      "e",
      "a",
      "b",
    ]);
    expect(rows[0]!.id).toBe("a");
  });
});

describe("assembleRunCase", () => {
  const compiled = compileSessionCase({
    title: "Find the Q3 note",
    messages,
    toolCallServers: { c1: "notes" },
  });

  it("builds a goal case: route checks only in proposals, the goal then the note expected, forbidden-write checks extended", () => {
    const { case: body, proposals } = assembleRunCase({
      compiled,
      sessionId: "session-1",
      includeRouteAssertions: false,
      goal: frozen,
    });
    expect(body.steps.map((step) => step.kind)).toEqual(["prompt"]);
    expect(proposals.map((proposal) => proposal.assertion.type)).toEqual([
      "toolCalledWith",
    ]);
    expect(body.expectedOutput).toBe(
      "Find the note named Q3\n\nThe answer names the note's owner."
    );
    expect(body.checks).toEqual({
      mode: "extend",
      list: [
        { type: "toolNeverCalled", toolName: "delete_note" },
        { type: "noDestructiveToolCalled" },
      ],
    });
    expect(body.failOnToolError).toBe(false);
    expect(body.source).toEqual({ chatSessionId: "session-1" });
  });

  it("keeps route checks in steps when asked, and adds no checks without a rubric", () => {
    const { case: body } = assembleRunCase({
      compiled,
      sessionId: "session-1",
      includeRouteAssertions: true,
      goal: { goal: "Find the note named Q3" },
    });
    expect(body.steps.map((step) => step.kind)).toEqual(["prompt", "assert"]);
    expect(body.expectedOutput).toBe("Find the note named Q3");
    expect(body).not.toHaveProperty("checks");
  });

  it("leaves a session with no goal without an expected output or failOnToolError", () => {
    const { case: body } = assembleRunCase({
      compiled,
      sessionId: "session-1",
      includeRouteAssertions: true,
    });
    expect(body).not.toHaveProperty("expectedOutput");
    expect(body).not.toHaveProperty("failOnToolError");
    expect(body.source).toEqual({ chatSessionId: "session-1" });
  });

  it("states the two limits under stable codes", () => {
    expect(GOAL_CASE_NOTES.map((note) => note.code)).toEqual([
      "judge_advisory",
      "forbidden_write_checks_need_rubric",
    ]);
  });
});
