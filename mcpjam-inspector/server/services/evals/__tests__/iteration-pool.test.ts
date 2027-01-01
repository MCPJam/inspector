import { describe, expect, it } from "vitest";

import {
  configuredIterationConcurrency,
  iterationConcurrencyFor,
} from "../iteration-pool";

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
