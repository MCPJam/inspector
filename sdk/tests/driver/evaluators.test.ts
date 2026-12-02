import { describe, expect, it } from "vitest";

import type { DriverContext } from "../../src/driver/context.js";
import {
  evaluatorFromWire,
  rawOutcome,
  runOutcome,
} from "../../src/driver/handlers/evaluators.js";
import { HandleTable } from "../../src/driver/handles.js";

function fakeContext(answer: (...args: unknown[]) => unknown): DriverContext {
  const unused = () => {
    throw new Error("These tests use no handles.");
  };
  return {
    handles: new HandleTable(),
    get: unused,
    withHandles: unused,
    callback:
      () =>
      async (...args) =>
        answer(...args),
  };
}

const definition = {
  scorerId: "python-check",
  idSource: "explicit" as const,
  scorerVersion: "1",
  implementationHash: "python-check@1",
  deterministic: true,
  passThreshold: 1,
  role: "required" as const,
};

describe("evaluatorFromWire", () => {
  it("builds assertions with the engine's factory", () => {
    const built = evaluatorFromWire(
      fakeContext(() => null),
      {
        kind: "assertion",
        input: { type: "noToolErrors" },
      }
    );
    expect(built.definition.scorerId).toContain("noToolErrors");
  });

  it("refuses an assertion the engine can't run", () => {
    expect(() =>
      evaluatorFromWire(
        fakeContext(() => null),
        {
          kind: "assertion",
          input: { type: "notARealAssertion" },
        }
      )
    ).toThrow();
  });

  it("builds a custom evaluator from its definition", () => {
    const built = evaluatorFromWire(
      fakeContext(() => null),
      {
        kind: "custom",
        definition,
        evaluate: { $callback: "c1" },
        timeoutMs: 500,
      }
    );
    expect(built.definition).toBe(definition);
    expect(built.timeoutMs).toBe(500);
  });
});

describe("evaluator answers", () => {
  it("accept the engine's outcome kinds and refuse anything else", () => {
    expect(rawOutcome.parse({ kind: "scored", score: 1 })).toMatchObject({
      score: 1,
    });
    expect(rawOutcome.parse({ kind: "not_applicable" }).kind).toBe(
      "not_applicable"
    );
    expect(() => rawOutcome.parse({ score: 1 })).toThrow();
    expect(() => rawOutcome.parse({ kind: "scored" })).toThrow();
  });

  it("require a run evaluator's coverage", () => {
    const outcome = { kind: "skipped" };
    expect(
      runOutcome.parse({
        outcome,
        observation: { eligibleIterations: 0, exclusions: [] },
      }).observation.eligibleIterations
    ).toBe(0);
    expect(() => runOutcome.parse({ outcome })).toThrow();
  });
});
