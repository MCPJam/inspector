import { act, waitFor } from "@testing-library/react";
import type { QuickRunExecutionSummary } from "@/shared/eval-stream-events";

export type OnRunQuickCase = (testCase: { _id: string }, options: object) => void;

export function makeQuickRunNavigationFixture(
  scenario: "root-summary-id" | "run-summary-id" | "later-model",
) {
  const unavailable: QuickRunExecutionSummary = {
    total: 1,
    completed: 0,
    failed: 0,
    inProgress: 0,
    unavailable: 1,
    iterations: [{ status: "unavailable", result: "unavailable" }],
  };
  const savedFailure: QuickRunExecutionSummary = {
    total: 1,
    completed: 0,
    failed: 1,
    inProgress: 0,
    iterations: [{ iterationId: "iter-later", status: "failed", result: "failed" }],
  };
  const summaryWithSavedId: QuickRunExecutionSummary = {
    total: 2,
    completed: 0,
    failed: 1,
    inProgress: 0,
    unavailable: 1,
    iterations: [
      { status: "unavailable", result: "unavailable" },
      { iterationId: "iter-nested", status: "failed", result: "failed" },
    ],
  };

  if (scenario === "root-summary-id") {
    return {
      data: { iteration: null, executionSummary: summaryWithSavedId },
      expected: {
        iteration: "iter-nested",
        state: {
          quickRunIterationId: "iter-nested",
          quickRunExecutionSummaries: [{ iterationId: "iter-nested", summary: summaryWithSavedId }],
        },
      },
    };
  }

  if (scenario === "run-summary-id") {
    return {
      data: {
        iteration: null,
        runs: [{ modelValue: "openai/gpt-5", iteration: null, executionSummary: summaryWithSavedId }],
      },
      expected: {
        iteration: "iter-nested",
        state: {
          quickRunIterationId: "iter-nested",
          quickRunExecutionSummaries: [
            { iterationId: "iter-nested", modelValue: "openai/gpt-5", summary: summaryWithSavedId },
          ],
        },
      },
    };
  }

  return {
    data: {
      iteration: null,
      runs: [
        { modelValue: "openai/gpt-5", iteration: null, executionSummary: unavailable },
        {
          modelValue: "anthropic/claude",
          iteration: { _id: "iter-later", status: "failed", result: "failed" },
          executionSummary: savedFailure,
        },
      ],
    },
    expected: {
      iteration: "iter-later",
      state: {
        quickRunIterationId: "iter-later",
        quickRunExecutionSummaries: [
          { modelValue: "openai/gpt-5", summary: unavailable },
          { iterationId: "iter-later", modelValue: "anthropic/claude", summary: savedFailure },
        ],
      },
    },
  };
}

export async function invokeQuickRun(
  onRunTestCase: OnRunQuickCase,
  hasNavigated: () => boolean,
) {
  await act(async () => {
    onRunTestCase({ _id: "case-1" }, {});
    await waitFor(() => {
      if (!hasNavigated()) throw new Error("Quick Compare navigation did not complete");
    });
  });
}
