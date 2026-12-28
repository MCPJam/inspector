import { describe, expect, it } from "vitest";
import { createRunLiveness } from "../run-liveness";

describe("createRunLiveness", () => {
  it("moves to the send time of each read that found the run live", async () => {
    let clock = 10;
    const answers = [true, false];
    const liveness = createRunLiveness(async () => {
      clock += 5;
      return answers.shift() ?? true;
    }, () => clock);
    expect(liveness.confirmedAt()).toBe(Number.NEGATIVE_INFINITY);

    await liveness.check();
    expect(liveness.confirmedAt()).toBe(10);
    // A failed read proves nothing about the run.
    await liveness.check();
    expect(liveness.confirmedAt()).toBe(10);
    await liveness.check();
    expect(liveness.confirmedAt()).toBe(20);
  });

  it("rejects with the stop when the run stopped", async () => {
    const stop = new Error("cancelled");
    const liveness = createRunLiveness(async () => {
      throw stop;
    });
    await expect(liveness.check()).rejects.toBe(stop);
    expect(liveness.confirmedAt()).toBe(Number.NEGATIVE_INFINITY);
  });
});
