import { evaluateToolCalls, type EvalToolCall } from "../src/matchers";
import { evaluateTurnExpectations } from "../src/tool-expectations";
import type { TurnExpectations } from "../src/tool-expectations";

const call = (
  toolName: string,
  args: Record<string, unknown> = {},
  failed?: boolean,
): EvalToolCall => ({
  toolName,
  arguments: args,
  ...(failed ? { failed: true } : {}),
});

const exportScene = (failed?: boolean) =>
  call("export_scene", { sceneId: "s1", format: "png" }, failed);
const share = () => call("share_scene", { sceneId: "s1" });

describe("evaluateToolCalls — a failed call followed by the same call", () => {
  const expected = [exportScene(), share()];
  const retried = [exportScene(true), exportScene(), share()];

  it("passes under strict order with zero extra calls, and reports the retry", () => {
    const result = evaluateToolCalls(expected, retried, {
      toolCallOrder: "strict",
      maxExtraToolCalls: 0,
    });
    expect(result.passed).toBe(true);
    expect(result.extra).toEqual([]);
    expect(result.retries).toEqual([
      {
        toolName: "export_scene",
        arguments: { sceneId: "s1", format: "png" },
        actualIndex: 0,
        retriedByIndex: 1,
      },
    ]);
  });
});

describe("tool expectations read the same retry rule", () => {
  const turn = (
    order: TurnExpectations["order"],
    extrasCap: number | null,
  ): TurnExpectations => ({
    turnIndex: 0,
    order,
    extrasCap,
    negative: false,
    pinned: false,
    legacyExpected: [exportScene(), share()],
    legacyArgumentMatching: "partial",
    expectations: [
      {
        stepId: "export",
        position: 0,
        toolName: "export_scene",
        args: { sceneId: "s1", format: "png" },
        argumentMatching: "partial",
        minCount: 1,
      },
      {
        stepId: "share",
        position: 1,
        toolName: "share_scene",
        args: { sceneId: "s1" },
        argumentMatching: "partial",
        minCount: 1,
      },
    ],
  });

  it("passes a retried export under strict order with no extras", () => {
    const result = evaluateTurnExpectations(turn("strict", 0), [
      exportScene(true),
      exportScene(),
      share(),
    ]);
    expect(result.passed).toBe(true);
    expect(result.matcherEquivalent).toBe(true);
    expect(result.extras.count).toBe(0);
    expect(result.assertions[0]!.pairedCallIndexes).toEqual([1]);
  });

  it("still fails two successful exports", () => {
    const result = evaluateTurnExpectations(turn("strict", 0), [
      exportScene(),
      exportScene(),
      share(),
    ]);
    expect(result.passed).toBe(false);
    expect(result.matcherEquivalent).toBe(false);
  });
});
