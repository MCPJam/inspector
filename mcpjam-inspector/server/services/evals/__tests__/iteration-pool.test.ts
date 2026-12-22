import { describe, expect, it } from "vitest";

import {
  configuredIterationConcurrency,
  iterationConcurrencyFor,
  runIterationPool,
} from "../iteration-pool";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("runIterationPool", () => {
  it("runs up to the limit at once and keeps iteration order", async () => {
    const gates = [deferred(), deferred(), deferred(), deferred()];
    let running = 0;
    let peak = 0;
    const started: number[] = [];
    const pool = runIterationPool(4, 2, async (runIndex) => {
      started.push(runIndex);
      running++;
      peak = Math.max(peak, running);
      await gates[runIndex].promise;
      running--;
      return `iteration ${runIndex}`;
    });
    await tick();
    expect(started).toEqual([0, 1]);
    gates[1].resolve();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    gates[2].resolve();
    gates[3].resolve();
    gates[0].resolve();
    await expect(pool).resolves.toEqual([
      "iteration 0",
      "iteration 1",
      "iteration 2",
      "iteration 3",
    ]);
    expect(peak).toBe(2);
  });

  it("with a limit of 1 runs one iteration after another", async () => {
    const order: string[] = [];
    await runIterationPool(3, 1, async (runIndex) => {
      order.push(`start ${runIndex}`);
      await tick();
      order.push(`end ${runIndex}`);
      return runIndex;
    });
    expect(order).toEqual([
      "start 0",
      "end 0",
      "start 1",
      "end 1",
      "start 2",
      "end 2",
    ]);
  });

  it("keeps running the others when an iteration fails as a result", async () => {
    const results = await runIterationPool(3, 3, async (runIndex) => ({
      runIndex,
      passed: runIndex !== 1,
    }));
    expect(results).toEqual([
      { runIndex: 0, passed: true },
      { runIndex: 1, passed: false },
      { runIndex: 2, passed: true },
    ]);
  });

  it("drops iterations that did not start", async () => {
    await expect(
      runIterationPool(3, 2, async (runIndex) =>
        runIndex === 0 ? "ran" : undefined,
      ),
    ).resolves.toEqual(["ran"]);
  });

  it("on a stop starts nothing new, lets running ones settle, then throws", async () => {
    const controller = new AbortController();
    const stop = new Error("Run cancelled");
    const settled: number[] = [];
    const started: number[] = [];
    const pool = runIterationPool(5, 2, async (runIndex) => {
      // The runner's iterations throw the run's stop when they start late.
      controller.signal.throwIfAborted();
      started.push(runIndex);
      await new Promise<void>((resolve) =>
        controller.signal.addEventListener("abort", () => resolve(), {
          once: true,
        }),
      );
      settled.push(runIndex);
      throw controller.signal.reason;
    });
    await tick();
    controller.abort(stop);
    await expect(pool).rejects.toBe(stop);
    expect(started).toEqual([0, 1]);
    expect(settled.sort()).toEqual([0, 1]);
  });

  it("resolves empty for a case with no iterations", async () => {
    await expect(runIterationPool(0, 4, async () => 1)).resolves.toEqual([]);
  });
});

describe("iterationConcurrencyFor", () => {
  const base = {
    hosted: false,
    streaming: false,
    harness: undefined,
    suiteHostConfig: {},
    environment: { servers: [] },
    runId: "run-1",
    env: { MCPJAM_EVAL_ITERATION_CONCURRENCY: "3" },
  };

  it("defaults to one at a time", () => {
    expect(configuredIterationConcurrency({})).toBe(1);
    expect(configuredIterationConcurrency({ MCPJAM_EVAL_ITERATION_CONCURRENCY: "0" })).toBe(1);
    expect(configuredIterationConcurrency({ MCPJAM_EVAL_ITERATION_CONCURRENCY: "2.5" })).toBe(1);
    expect(iterationConcurrencyFor({ ...base, env: {} })).toBe(1);
  });

  it("uses the configured limit for a local model run", () => {
    expect(iterationConcurrencyFor(base)).toBe(3);
    expect(
      iterationConcurrencyFor({
        ...base,
        codeGrading: {
          scripts: { iterationSetup: "true" },
          codeEvaluators: [],
          grading: {},
        },
      }),
    ).toBe(1);
  });

  it("runs no more than 8 at once, whatever is configured", () => {
    expect(configuredIterationConcurrency({ MCPJAM_EVAL_ITERATION_CONCURRENCY: "8" })).toBe(8);
    expect(configuredIterationConcurrency({ MCPJAM_EVAL_ITERATION_CONCURRENCY: "64" })).toBe(8);
    expect(iterationConcurrencyFor({ ...base, env: { MCPJAM_EVAL_ITERATION_CONCURRENCY: "1000" } })).toBe(8);
  });

  it("stays at one hosted, streamed, on a local harness, or with a box", () => {
    expect(iterationConcurrencyFor({ ...base, hosted: true })).toBe(1);
    expect(iterationConcurrencyFor({ ...base, streaming: true })).toBe(1);
    expect(
      iterationConcurrencyFor({ ...base, harness: "claude-code", harnessRuntimeVenue: "local" }),
    ).toBe(1);
    expect(iterationConcurrencyFor({ ...base, harness: "claude-code" })).toBe(1);
    expect(
      iterationConcurrencyFor({
        ...base,
        suiteHostConfig: { builtInToolIds: ["browser"], browserToolPolicy: { mode: "allow_all" } },
      }),
    ).toBe(1);
  });

  it("keeps a web client's iterations one at a time: its account has one signed-in browser", () => {
    expect(iterationConcurrencyFor({ ...base, harness: "claude-web" })).toBe(1);
    expect(iterationConcurrencyFor({ ...base, harness: "chatgpt-web" })).toBe(1);
  });
});
