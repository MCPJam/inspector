import { describe, expect, it } from "vitest";
import {
  iterationDurationMs,
  iterationFinishedAt,
} from "../eval-iteration-times";

describe("iteration times", () => {
  it("ends at finishedAt when a later judge write moved updatedAt", () => {
    const iteration = {
      startedAt: 1_000,
      finishedAt: 4_000,
      updatedAt: 90_000,
    };
    expect(iterationFinishedAt(iteration)).toBe(4_000);
    expect(iterationDurationMs(iteration)).toBe(3_000);
  });

  it("falls back to updatedAt on rows saved before finishedAt existed", () => {
    expect(iterationDurationMs({ startedAt: 1_000, updatedAt: 2_500 })).toBe(
      1_500,
    );
  });

  it("has no duration without a start or with an end before it", () => {
    expect(iterationDurationMs({ updatedAt: 2_500 })).toBeNull();
    expect(
      iterationDurationMs({ startedAt: 3_000, updatedAt: 2_500 }),
    ).toBeNull();
  });
});
