import assert from "node:assert/strict";
import test from "node:test";
import type {
  PlatformEvalIteration,
  PlatformEvalRun,
} from "@mcpjam/sdk/platform";
import {
  readEvalRunCostSummary,
  summarizeEvalRunCostFromReportInputs,
} from "../src/lib/eval-iterations.js";
import { writeEvalRunCost } from "../src/lib/reporting.js";

function makeRun(
  status: PlatformEvalRun["status"] = "completed"
): PlatformEvalRun {
  return {
    id: "run_1",
    suiteId: "suite_1",
    runNumber: 1,
    status,
    result: status === "completed" ? "passed" : null,
    summary: { passed: 1, failed: 0, total: 1, passRate: 1 },
    source: "cli",
    notes: null,
    createdAt: 1797869222000,
    completedAt: status === "completed" ? 1797869225000 : null,
  } as unknown as PlatformEvalRun;
}

function makeIteration(
  estimatedCostUsd?: number,
  costBasis?: {
    status: "not_reported" | "provider_reported" | "estimated";
    source?: "gateway_pricing" | "sdk_runner";
    reason?: "no_pricing" | "no_tokens" | "harness_mixed_models";
  }
): PlatformEvalIteration {
  return {
    id: "iter_1",
    iterationNumber: 1,
    status: "completed",
    usage: {
      ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
      ...(costBasis !== undefined ? { costBasis } : {}),
    },
  } as unknown as PlatformEvalIteration;
}

test("writes the cost line in human format and stays silent in json format", () => {
  const chunks: string[] = [];
  const dest = { write: (chunk: string) => chunks.push(chunk) > 0 };
  const summary = summarizeEvalRunCostFromReportInputs([
    {
      run: makeRun(),
      iterations: [makeIteration(0.03), makeIteration(0.03)],
      iterationsComplete: true,
    },
  ]);

  writeEvalRunCost("json", summary, dest);
  assert.deepEqual(chunks, []);

  writeEvalRunCost("human", summary, dest);
  assert.deepEqual(chunks, ["Estimated cost: $0.06\n"]);
});

test("shows Cost: not priced for hosted no_pricing runs without claiming own-key", async () => {
  let called = 0;
  const client = {
    listEvalRunIterations: async () => {
      called += 1;
      return {
        items: [
          makeIteration(undefined, {
            status: "not_reported",
            reason: "no_pricing",
          }),
        ],
        nextCursor: undefined,
      };
    },
  };

  const summary = await readEvalRunCostSummary(
    client,
    new AbortController().signal,
    "proj_1",
    [makeRun("completed")],
    "human"
  );

  assert.equal(called, 1);
  const chunks: string[] = [];
  writeEvalRunCost("human", summary, {
    write: (chunk: string) => chunks.push(chunk) > 0,
  });
  assert.deepEqual(chunks, ["Cost: not priced\n"]);
  assert.doesNotMatch(chunks.join(""), /\$0\.00/);
});

test("skips network reads for non-human format and non-terminal runs", async () => {
  let called = 0;
  const client = {
    listEvalRunIterations: async () => {
      called += 1;
      return { items: [], nextCursor: undefined };
    },
  };

  assert.equal(
    await readEvalRunCostSummary(
      client,
      new AbortController().signal,
      "proj_1",
      [makeRun("completed")],
      "json"
    ),
    undefined
  );

  assert.equal(
    await readEvalRunCostSummary(
      client,
      new AbortController().signal,
      "proj_1",
      [makeRun("running")],
      "human"
    ),
    undefined
  );

  assert.equal(called, 0);
});
