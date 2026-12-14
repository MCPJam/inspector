/**
 * A call whose arguments were not read whole (a web client call read back
 * from a redacted, capped log copy) counts as a call of its tool, and no
 * argument check passes or fails on its arguments.
 */
import {
  evaluateToolCalls,
  findToolCallRetries,
  pairToolCalls,
  type EvalToolCall,
} from "../src/matchers";
import { evaluatePredicate } from "../src/index";
import type {
  IterationTranscript,
  TranscriptToolCall,
} from "../src/predicates/types";

const exact = (args: Record<string, unknown>): EvalToolCall => ({
  toolName: "draw",
  arguments: args,
});
const inexact = (args: Record<string, unknown> = { _truncated: true }) => ({
  ...exact(args),
  inexactArguments: true,
});
const transcript = (...toolCalls: TranscriptToolCall[]): IterationTranscript => ({
  toolCalls,
  toolInventory: [
    {
      name: "draw",
      inputSchema: {
        type: "object",
        properties: { scene: { type: "string" } },
        required: ["scene"],
      },
    },
  ],
  capture: {
    toolResults: "absent",
    toolCallTimings: "absent",
    toolInventory: "complete",
  },
});

describe("the tool-call matcher", () => {
  it("counts the call for an expectation that compares no arguments", () => {
    expect(
      evaluateToolCalls([{ toolName: "draw", arguments: {} }], [inexact()]).passed
    ).toBe(true);
    expect(
      evaluateToolCalls([], [inexact()], { isNegativeTest: true }).passed
    ).toBe(false);
  });

  it("never pairs it with an argument expectation, nor calls its arguments wrong", () => {
    const result = evaluateToolCalls(
      [{ toolName: "draw", arguments: { scene: "cat" } }],
      [inexact({ scene: "cat" })]
    );
    expect(result.passed).toBe(false);
    expect(result.argumentMismatches).toEqual([]);
    expect(result.missing).toHaveLength(1);
    expect(
      evaluateToolCalls(
        [{ toolName: "draw", arguments: { scene: "cat" } }],
        [inexact(), exact({ scene: "cat" })]
      ).passed
    ).toBe(true);
  });

  it("never reads two of them as a retry", () => {
    expect(
      findToolCallRetries([{ ...inexact(), failed: true }, inexact()])
    ).toEqual([]);
  });

  it("reserves incomplete calls for evidence after pairing complete calls", () => {
    const expected = [exact({ scene: "cat" }), exact({ scene: "dog" })];
    const actual = [inexact(), exact({ scene: "bird" })];
    const pairing = pairToolCalls(expected, actual, "ignore", "exact");

    expect(pairing.expectedToActual).toEqual(new Map([[0, 1]]));
    expect(pairing.argumentMismatchExpected).toEqual([0]);
    expect(pairing.unverifiedArgumentPairs).toEqual(new Map([[1, 0]]));
    expect(
      evaluateToolCalls(expected, actual, { argumentMatching: "exact" }).missing,
    ).toEqual([expected[1]]);
  });
});

describe("argument checks", () => {
  it("leave toolCalledWith unscored when the call could make up the count", () => {
    const rule = {
      type: "toolCalledWith" as const,
      toolName: "draw",
      args: { args: { scene: "cat" } },
    };
    expect(evaluatePredicate(transcript(inexact()), rule)).toMatchObject({
      passed: false,
      status: "error",
    });
    expect(
      evaluatePredicate(transcript(inexact(), exact({ scene: "cat" })), rule)
        .passed
    ).toBe(true);
    expect(
      evaluatePredicate(transcript(exact({ scene: "dog" })), rule).status
    ).toBeUndefined();
  });

  it("read its input as unreadable", () => {
    const result = evaluatePredicate(transcript(inexact()), {
      type: "toolInputMatches",
      toolName: "draw",
      patterns: ["cat"],
    });
    expect(result).toMatchObject({ passed: false, status: "error" });
  });

  it("never validate its arguments against the schema", () => {
    const rule = { type: "argumentsMatchToolSchema" as const };
    expect(evaluatePredicate(transcript(inexact()), rule)).toMatchObject({
      passed: false,
      status: "error",
    });
    expect(
      evaluatePredicate(transcript(inexact(), exact({ scene: "cat" })), rule)
        .passed
    ).toBe(true);
  });

  it("never see a back-to-back repeat in two of them", () => {
    expect(
      evaluatePredicate(transcript(inexact(), inexact()), {
        type: "noRepeatedIdenticalCall",
      }).passed
    ).toBe(true);
  });
});
