import { describe, expect, it } from "vitest";
import {
  buildComparePreviewTrace,
  buildHistoricalCompareRunRecords,
  buildCompareRunRecord,
  caseModelEntriesForCompareValues,
  caseModelEntriesUnchanged,
  mergeAdvancedConfigWithOverride,
  parseModelValue,
  quickRunKey,
  quickRunModelValue,
  resolveIterationModelValue,
  resolveInitialCompareModelValues,
  resolveLatestCompareRunId,
  resolveTraceModel,
} from "../compare-playground-helpers";
import {
  applyQuickRunExecutionSummary,
  buildQuickRunNavigationState,
  readQuickRunCompareState,
  summarizeQuickRunExecution,
} from "../quick-run-summary";
import {
  quickRunSummaryHistoryKey,
  resolveQuickRunNavigationCue,
  resolveQuickRunNavigationCueForRoute,
  resolveQuickRunNavigationRecords,
} from "../quick-run-summary-reconciliation";
import { reconcileQuickRunExecutionSummary } from "../quick-run-execution-reconciliation";
import type { CompareRunRecord } from "../types";
import type { QuickRunExecutionSummary } from "@/shared/eval-stream-events";

describe("compare-playground-helpers", () => {
  it("uses a shared Quick aggregate cue and stays neutral for mixed models", () => {
    const summary = (
      result: "passed" | "failed",
    ): QuickRunExecutionSummary => ({
      total: 1,
      completed: 1,
      failed: 0,
      inProgress: 0,
      iterations: [{ status: "completed", result }],
    });

    const makeRecord = (result: "passed" | "failed") =>
      applyQuickRunExecutionSummary(
        buildCompareRunRecord({
          modelValue: "openai/gpt-4",
          modelLabel: "GPT-4",
          iteration: null,
        }),
        summary(result),
      );

    expect(resolveQuickRunNavigationCue([makeRecord("failed")])).toBe(
      "failed",
    );
    expect(
      resolveQuickRunNavigationCueForRoute({
        isRoute: true,
        hasRouteState: true,
        activeRecords: [makeRecord("failed")],
        routeRecords: [makeRecord("passed")],
      }),
    ).toBe("failed");
    expect(
      resolveQuickRunNavigationCueForRoute({
        isRoute: false,
        hasRouteState: false,
        activeRecords: [makeRecord("failed")],
        routeRecords: [makeRecord("passed")],
      }),
    ).toBe("failed");
    expect(
      resolveQuickRunNavigationCueForRoute({
        isRoute: false,
        hasRouteState: true,
        activeRecords: [],
        routeRecords: [makeRecord("passed")],
      }),
    ).toBeNull();
    expect(
      resolveQuickRunNavigationCue([
        {
          ...makeRecord("passed"),
          status: "running",
        },
      ]),
    ).toBe("in_progress");
    expect(
      resolveQuickRunNavigationCue([
        makeRecord("failed"),
        makeRecord("passed"),
      ]),
    ).toBe("neutral");
    expect(resolveQuickRunNavigationCue([])).toBe("neutral");
  });

  it("keeps unresolved route executions neutral beside a known passing model", () => {
    const routeAnchorId = "iter-route-anchor";
    const modelValue = "openai/gpt-4";
    const record = {
      ...applyQuickRunExecutionSummary(
        buildCompareRunRecord({
          modelValue,
          modelLabel: "GPT-4",
          iteration: null,
        }),
        {
          total: 1,
          completed: 1,
          failed: 0,
          inProgress: 0,
          iterations: [{ status: "completed", result: "passed" }],
        },
      ),
      quickRunCompareAnchorIterationId: routeAnchorId,
    };
    const resolveRecords = (
      executions: { iterationId?: string; modelValue?: string }[],
    ) =>
      resolveQuickRunNavigationRecords({
        executions,
        compareRunRecords: { [modelValue]: record },
        routeCompareAnchorIterationId: routeAnchorId,
        routeCompareAnchorModelValue: modelValue,
        resolveIterationModelValue: () => undefined,
      });

    const records = resolveRecords([
      { modelValue },
      { iterationId: "iter-unloaded-sibling" },
    ]);
    expect(records).toHaveLength(2);
    expect(records[1]).toBeUndefined();
    expect(resolveQuickRunNavigationCue(records)).toBe("neutral");
    expect(resolveRecords([{}])).toEqual([record]);
  });

  it("resolves summary-only route records and changes history keys when outcomes settle", () => {
    const failedSummary: QuickRunExecutionSummary = {
      total: 1,
      completed: 0,
      failed: 1,
      inProgress: 0,
      iterations: [{ status: "failed", result: "failed" }],
    };
    const passedSummary: QuickRunExecutionSummary = {
      total: 1,
      completed: 1,
      failed: 0,
      inProgress: 0,
      iterations: [{ status: "completed", result: "passed" }],
    };
    const modelA = "openai/gpt-4";
    const modelB = "anthropic/claude-4.5-sonnet";
    const routeAnchorId = "iter-summary-only-route";
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: [modelA, modelB],
      modelLabelByValue: { [modelA]: "GPT-4", [modelB]: "Claude" },
      iterations: [],
      quickRunCompareAnchorIterationId: routeAnchorId,
      quickRunExecutionSummaries: [
        { modelValue: modelA, summary: failedSummary },
        { modelValue: modelB, summary: passedSummary },
      ],
    });

    expect(records[modelA]).toMatchObject({
      iteration: null,
      quickRunCompareAnchorIterationId: routeAnchorId,
    });
    expect(resolveQuickRunNavigationCue([records[modelA]])).toBe("failed");
    expect(
      resolveQuickRunNavigationCue([records[modelA], records[modelB]]),
    ).toBe("neutral");

    const inProgress = applyQuickRunExecutionSummary(
      buildCompareRunRecord({
        modelValue: modelA,
        modelLabel: "GPT-4",
        iteration: null,
      }),
      {
        total: 1,
        completed: 0,
        failed: 0,
        inProgress: 1,
        iterations: [
          { iterationId: "iter-saved-representative", status: "in_progress" },
        ],
      },
    );
    const settledFailure = applyQuickRunExecutionSummary(
      inProgress,
      {
        total: 1,
        completed: 0,
        failed: 1,
        inProgress: 0,
        iterations: [
          {
            iterationId: "iter-saved-representative",
            status: "failed",
            result: "failed",
          },
        ],
      },
    );
    expect(
      quickRunSummaryHistoryKey({ [modelA]: inProgress }),
    ).not.toBe(quickRunSummaryHistoryKey({ [modelA]: settledFailure }));
  });

  it("does not settle unavailable replay outcomes but keeps cancellation and skips terminal", () => {
    const summary = (status: "unavailable" | "cancelled" | "skipped") => ({
      total: 1,
      completed: 0,
      failed: 0,
      inProgress: 0,
      skipped: status === "skipped" ? 1 : 0,
      unavailable: status === "unavailable" || status === "cancelled" ? 1 : 0,
      iterations: [{ status, result: status === "unavailable" ? "unavailable" : "failed" }],
    });

    expect(summarizeQuickRunExecution(summary("unavailable")).settled).toBe(false);
    expect(summarizeQuickRunExecution(summary("cancelled")).settled).toBe(true);
    expect(summarizeQuickRunExecution(summary("skipped")).settled).toBe(true);

    const unknownSummary = {
      total: 0,
      completed: 0,
      failed: 0,
      inProgress: 0,
      iterations: [],
    };
    const unavailable = applyQuickRunExecutionSummary(
      buildCompareRunRecord({
        modelValue: "openai/gpt-4",
        modelLabel: "GPT-4",
        iteration: null,
      }),
      unknownSummary,
      "Couldn't run the test case. Try again.",
    );
    expect(unavailable.status).toBe("unavailable");
    expect(unavailable.result).toBeNull();
    expect(unavailable.error).toBe(
      "Couldn't run the test case. Try again.",
    );
    expect(summarizeQuickRunExecution(unknownSummary)).toMatchObject({
      status: "unavailable",
      settled: false,
      analyticsResult: "unknown",
    });
  });

  it("reconciles exact persisted siblings independently and preserves unknown rows", () => {
    const summary = {
      total: 3,
      completed: 0,
      failed: 0,
      inProgress: 3,
      iterations: [
        { iterationId: "iter-replay", status: "in_progress" as const },
        { iterationId: "iter-sibling", status: "in_progress" as const },
        { status: "in_progress" as const },
      ],
    };

    const afterFirstSavedRow = reconcileQuickRunExecutionSummary(
      summary,
      [
        makeIteration({
          id: "iter-replay",
          modelValue: "openai/gpt-4",
          createdAt: 100,
          result: "passed",
        }),
      ],
    );

    expect(afterFirstSavedRow).toEqual({
      total: 3,
      completed: 1,
      failed: 0,
      inProgress: 2,
      skipped: 0,
      unavailable: 0,
      iterations: [
        { iterationId: "iter-replay", status: "completed", result: "passed" },
        { iterationId: "iter-sibling", status: "in_progress" },
        { status: "in_progress" },
      ],
    });

    const afterSecondSavedRow = reconcileQuickRunExecutionSummary(
      afterFirstSavedRow,
      [
        {
          ...makeIteration({
            id: "iter-sibling",
            modelValue: "openai/gpt-4",
            createdAt: 200,
            result: "failed",
          }),
          status: "failed",
        },
      ],
    );

    expect(afterSecondSavedRow).toEqual({
      total: 3,
      completed: 1,
      failed: 1,
      inProgress: 1,
      skipped: 0,
      unavailable: 0,
      iterations: [
        { iterationId: "iter-replay", status: "completed", result: "passed" },
        { iterationId: "iter-sibling", status: "failed", result: "failed" },
        { status: "in_progress" },
      ],
    });
  });

  it("rejects malformed iteration entries in Quick navigation state", () => {
    const routeState = readQuickRunCompareState(
      {
        quickRunIterationId: "iter-primary",
        quickRunExecutionSummaries: [
          {
            iterationId: "iter-primary",
            summary: {
              total: 1,
              completed: 0,
              failed: 0,
              inProgress: 0,
              iterations: [null],
            },
          },
        ],
      },
      "iter-primary",
    );

    expect(routeState?.executions[0]?.summary).toBeUndefined();
    expect(routeState?.executions[0]?.message).toBeTruthy();
  });

  const makeIteration = (params: {
    id: string;
    modelValue: string;
    createdAt: number;
    updatedAt?: number;
    suiteRunId?: string;
    compareRunId?: string;
    result?: "passed" | "failed";
  }) => {
    const [provider, ...modelParts] = params.modelValue.split("/");
    return {
      _id: params.id,
      createdBy: "user",
      createdAt: params.createdAt,
      updatedAt: params.updatedAt ?? params.createdAt + 100,
      startedAt: params.createdAt,
      iterationNumber: 1,
      status: "completed",
      result: params.result ?? "passed",
      resultSource: "reported",
      actualToolCalls: [],
      tokensUsed: 10,
      suiteRunId: params.suiteRunId,
      metadata: params.compareRunId
        ? { compareRunId: params.compareRunId }
        : undefined,
      testCaseSnapshot: {
        title: "Flowchart",
        query: "Draw a flowchart",
        provider,
        model: modelParts.join("/"),
        expectedToolCalls: [],
      },
    } as any;
  };

  it("reconciles a live Compare summary against persisted siblings without the route snapshot replacing it", () => {
    const routeAnchor = makeIteration({
      id: "iter-route-anchor",
      modelValue: "openai/gpt-4",
      createdAt: 100,
    });
    const primary = makeIteration({
      id: "iter-primary",
      modelValue: "openai/gpt-4",
      createdAt: 200,
      compareRunId: "history-refresh",
    });
    const sibling = {
      ...makeIteration({
        id: "iter-sibling",
        modelValue: "openai/gpt-4",
        createdAt: 300,
        compareRunId: "history-refresh",
        result: "failed",
      }),
      status: "failed",
    };
    const liveSummary = {
      total: 2,
      completed: 0,
      failed: 0,
      inProgress: 2,
      iterations: [
        { iterationId: primary._id, status: "in_progress" as const },
        { iterationId: sibling._id, status: "in_progress" as const },
      ],
    };
    const liveRecord = {
      ...applyQuickRunExecutionSummary(
        buildCompareRunRecord({
          modelValue: "openai/gpt-4",
          modelLabel: "GPT-4",
          iteration: primary,
        }),
        liveSummary,
      ),
      quickRunCompareRunId: "compare-live",
      quickRunCompareAnchorIterationId: routeAnchor._id,
    };

    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-4"],
      modelLabelByValue: { "openai/gpt-4": "GPT-4" },
      iterations: [routeAnchor, primary, sibling],
      existingRecords: { "openai/gpt-4": liveRecord },
      preferredIteration: routeAnchor,
      quickRunExecutionSummaries: [
        {
          iterationId: routeAnchor._id,
          modelValue: "openai/gpt-4",
          summary: {
            total: 1,
            completed: 1,
            failed: 0,
            inProgress: 0,
            iterations: [
              {
                iterationId: routeAnchor._id,
                status: "completed",
                result: "passed",
              },
            ],
          },
        },
      ],
    });

    expect(records["openai/gpt-4"]?.status).toBe("failed");
    expect(records["openai/gpt-4"]?.quickRunExecutionSummary?.iterations).toEqual([
      { iterationId: "iter-primary", status: "completed", result: "passed" },
      { iterationId: "iter-sibling", status: "failed", result: "failed" },
    ]);
  });

  it("uses a saved retry sibling instead of the suite anchor when the primary is unavailable", () => {
    const suiteAnchor = makeIteration({
      id: "iter-suite-anchor",
      modelValue: "openai/gpt-4",
      createdAt: 100,
      suiteRunId: "suite-run",
    });
    const retrySibling = makeIteration({
      id: "iter-retry-sibling",
      modelValue: "openai/gpt-4",
      createdAt: 300,
      compareRunId: "compare-retry",
      result: "failed",
    });
    const retrySummary = {
      total: 2,
      completed: 0,
      failed: 1,
      inProgress: 0,
      unavailable: 1,
      iterations: [
        { status: "unavailable" as const },
        {
          iterationId: retrySibling._id,
          status: "failed" as const,
          result: "failed",
        },
      ],
    };
    const liveRecord = {
      ...buildCompareRunRecord({
        modelValue: "openai/gpt-4",
        modelLabel: "GPT-4",
        iteration: suiteAnchor,
      }),
      quickRunExecutionSummary: retrySummary,
      quickRunCompareRunId: "compare-retry",
      quickRunCompareAnchorIterationId: suiteAnchor._id,
      attemptId: "attempt-retry",
    };

    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-4"],
      modelLabelByValue: { "openai/gpt-4": "GPT-4" },
      iterations: [suiteAnchor, retrySibling],
      existingRecords: { "openai/gpt-4": liveRecord },
      preferredIteration: suiteAnchor,
      quickRunExecutionSummaries: [
        {
          iterationId: suiteAnchor._id,
          modelValue: "openai/gpt-4",
          summary: retrySummary,
        },
      ],
    });

    expect(records["openai/gpt-4"]).toMatchObject({
      status: "failed",
      result: "failed",
      quickRunCompareRunId: "compare-retry",
      attemptId: "attempt-retry",
    });
    expect(records["openai/gpt-4"]?.iteration?._id).toBe(retrySibling._id);
  });

  it("keeps live Retry evidence until its exact saved representative loads", () => {
    const modelValue = "openai/gpt-4";
    const routeAnchor = makeIteration({
      id: "iter-suite-anchor",
      modelValue,
      createdAt: 100,
      suiteRunId: "suite-run",
    });
    const olderSibling = makeIteration({
      id: "iter-old-suite-sibling",
      modelValue,
      createdAt: 200,
      suiteRunId: "suite-run",
    });
    const savedRepresentative = makeIteration({
      id: "iter-retry-representative",
      modelValue,
      createdAt: 300,
      compareRunId: "compare-retry",
    });
    const summary = {
      total: 2,
      completed: 1,
      failed: 1,
      inProgress: 0,
      iterations: [
        { status: "failed" as const, result: "failed" as const },
        {
          iterationId: savedRepresentative._id,
          status: "completed" as const,
          result: "passed" as const,
        },
      ],
    };
    const liveTrace: NonNullable<CompareRunRecord["streamingTrace"]> = {
      traceVersion: 1,
      messages: [{ role: "assistant", content: "live answer" }],
      widgetSnapshots: [
        {
          toolCallId: "widget-call",
          toolName: "show_widget",
          protocol: "mcp-apps",
          serverId: "srv-1",
          resourceUri: "ui://live-widget",
          toolMetadata: { ui: { resourceUri: "ui://live-widget" } },
        },
      ],
    };
    const liveBrowserStep: NonNullable<
      CompareRunRecord["streamingLiveBrowserSteps"]
    >[number] = {
      toolCallId: "browser-call",
      stepIndex: 0,
      promptIndex: 0,
      action: "click",
      screenshotUrl: "https://example.test/live-frame.png",
      elapsedMs: 20,
      ts: 1,
    };
    const liveRecord: CompareRunRecord = {
      ...applyQuickRunExecutionSummary(
        buildCompareRunRecord({
          modelValue,
          modelLabel: "GPT-4",
          iteration: routeAnchor,
        }),
        summary,
      ),
      quickRunCompareRunId: "compare-retry",
      quickRunCompareAnchorIterationId: routeAnchor._id,
      attemptId: "attempt-retry",
      streamingTrace: liveTrace,
      streamingDraftMessages: [
        { role: "assistant", content: "live draft message" },
      ],
      streamingLiveBrowserSteps: [liveBrowserStep],
      streamingLiveBrowserFrameSequence: 4,
      streamingMetrics: { tokensUsed: 42, toolCallCount: 3 },
    };
    const reconcile = (
      iterations: ReturnType<typeof makeIteration>[],
      existingRecord: CompareRunRecord,
    ) =>
      buildHistoricalCompareRunRecords({
        selectedModelValues: [modelValue],
        modelLabelByValue: { [modelValue]: "GPT-4" },
        iterations,
        existingRecords: { [modelValue]: existingRecord },
        preferredIteration: routeAnchor,
      })[modelValue];

    const whileTraceLoads = reconcile(
      [routeAnchor, olderSibling],
      liveRecord,
    );
    expect(whileTraceLoads).toMatchObject({
      status: "failed",
      result: "failed",
      iteration: null,
      attemptId: "attempt-retry",
      metrics: { durationMs: null, tokensUsed: 0, toolCallCount: 0 },
      streamingTrace: liveTrace,
      streamingLiveBrowserSteps: [liveBrowserStep],
      streamingLiveBrowserFrameSequence: 4,
      streamingMetrics: { tokensUsed: 42, toolCallCount: 3 },
    });
    expect(whileTraceLoads?.streamingDraftMessages).toEqual([
      { role: "assistant", content: "live draft message" },
    ]);

    const afterTraceLoads = reconcile(
      [routeAnchor, olderSibling, savedRepresentative],
      whileTraceLoads!,
    );
    expect(afterTraceLoads).toMatchObject({
      status: "failed",
      result: "failed",
      iteration: { _id: savedRepresentative._id },
      metrics: { durationMs: 100, tokensUsed: 10, toolCallCount: 0 },
      streamingTrace: liveTrace,
      streamingLiveBrowserSteps: [liveBrowserStep],
      streamingLiveBrowserFrameSequence: 4,
      streamingMetrics: { tokensUsed: 42, toolCallCount: 3 },
    });
  });

  it("does not keep a non-anchor model's old suite row when its live summary names different IDs", () => {
    const modelA = "openai/gpt-4";
    const modelB = "anthropic/claude-3-5-sonnet";
    const suiteAnchor = makeIteration({
      id: "iter-suite-anchor-a",
      modelValue: modelA,
      createdAt: 100,
      suiteRunId: "suite-run",
    });
    const oldB = makeIteration({
      id: "iter-suite-sibling-b",
      modelValue: modelB,
      createdAt: 200,
      suiteRunId: "suite-run",
    });
    const liveSummary = {
      total: 1,
      completed: 0,
      failed: 0,
      inProgress: 1,
      iterations: [{ iterationId: "iter-live-b", status: "in_progress" as const }],
    };
    const liveRecord = {
      ...buildCompareRunRecord({ modelValue: modelB, modelLabel: "Claude", iteration: oldB }),
      quickRunExecutionSummary: liveSummary,
      quickRunCompareRunId: "compare-live",
      quickRunCompareAnchorIterationId: suiteAnchor._id,
      attemptId: "attempt-b",
    };
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: [modelA, modelB],
      modelLabelByValue: { [modelA]: "GPT-4", [modelB]: "Claude" },
      iterations: [suiteAnchor, oldB],
      existingRecords: { [modelB]: liveRecord },
      preferredIteration: suiteAnchor,
      quickRunExecutionSummaries: [],
    });
    expect(records[modelB]).toMatchObject({
      status: "running",
      quickRunCompareRunId: "compare-live",
      attemptId: "attempt-b",
    });
    expect(records[modelB]?.iteration).toBeNull();
    expect(records[modelB]?.metrics).toMatchObject({
      durationMs: null,
      toolCallCount: 0,
      tokensUsed: 0,
    });
  });

  it("settles exact saved repetitions independently outside the newest compare group", () => {
    const firstRunning = {
      ...makeIteration({
        id: "iter-first-running",
        modelValue: "openai/gpt-4",
        createdAt: 100,
        compareRunId: "compare-older",
      }),
      status: "running",
      result: "pending",
    };
    const secondRunning = {
      ...makeIteration({
        id: "iter-second-running",
        modelValue: "openai/gpt-4",
        createdAt: 200,
        compareRunId: "compare-older",
      }),
      status: "running",
      result: "pending",
    };
    const newerCompare = makeIteration({
      id: "iter-newer-compare",
      modelValue: "anthropic/claude-3-5-sonnet",
      createdAt: 300,
      compareRunId: "compare-newer",
    });
    const summary = {
      total: 2,
      completed: 0,
      failed: 0,
      inProgress: 2,
      iterations: [
        { iterationId: firstRunning._id, status: "in_progress" as const },
        { iterationId: secondRunning._id, status: "in_progress" as const },
      ],
    };
    const existingRecord: CompareRunRecord = {
      ...buildCompareRunRecord({
        modelValue: "openai/gpt-4",
        modelLabel: "GPT-4",
        iteration: null,
      }),
      status: "running",
      quickRunExecutionSummary: summary,
      quickRunCompareRunId: "compare-older",
      quickRunCompareAnchorIterationId: null,
      attemptId: "attempt-older",
    };
    const reconcile = (
      persistedIterations: Array<typeof firstRunning>,
      existingRecords: Record<string, CompareRunRecord>,
    ) =>
      buildHistoricalCompareRunRecords({
        selectedModelValues: ["openai/gpt-4"],
        modelLabelByValue: { "openai/gpt-4": "GPT-4" },
        iterations: [...persistedIterations, newerCompare],
        existingRecords,
      });

    const initial = reconcile([firstRunning, secondRunning], {
      "openai/gpt-4": existingRecord,
    });
    expect(initial["openai/gpt-4"]?.quickRunExecutionSummary).toMatchObject({
      total: 2,
      completed: 0,
      failed: 0,
      inProgress: 2,
    });

    const firstCompleted = { ...firstRunning, status: "completed", result: "passed" };
    const afterFirst = reconcile([firstCompleted, secondRunning], initial);
    expect(afterFirst["openai/gpt-4"]?.quickRunExecutionSummary).toMatchObject({
      total: 2,
      completed: 1,
      failed: 0,
      inProgress: 1,
      iterations: [
        { iterationId: "iter-first-running", status: "completed", result: "passed" },
        { iterationId: "iter-second-running", status: "in_progress" },
      ],
    });
    expect(afterFirst["openai/gpt-4"]?.status).toBe("running");
    expect(afterFirst["openai/gpt-4"]?.attemptId).toBe("attempt-older");

    const secondFailed = { ...secondRunning, status: "failed", result: "failed" };
    const afterSecond = reconcile([firstCompleted, secondFailed], afterFirst);
    expect(afterSecond["openai/gpt-4"]?.quickRunExecutionSummary).toMatchObject({
      total: 2,
      completed: 1,
      failed: 1,
      inProgress: 0,
      iterations: [
        { iterationId: "iter-first-running", status: "completed", result: "passed" },
        { iterationId: "iter-second-running", status: "failed", result: "failed" },
      ],
    });
    expect(afterSecond["openai/gpt-4"]?.status).toBe("failed");
    expect(afterSecond["openai/gpt-4"]?.attemptId).toBe("attempt-older");
  });

  it("keeps a live rejected Compare retry ahead of an older saved pass", () => {
    const olderPass = makeIteration({
      id: "iter-older-pass",
      modelValue: "openai/gpt-4",
      createdAt: 100,
      compareRunId: "compare-retry",
    });
    const rejectedRetry: CompareRunRecord = {
      ...buildCompareRunRecord({
        modelValue: "openai/gpt-4",
        modelLabel: "GPT-4",
        iteration: null,
        error: "HTTP 502",
      }),
      quickRunCompareRunId: "compare-retry",
      quickRunCompareAnchorIterationId: null,
      attemptId: "attempt-retry",
    };

    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-4"],
      modelLabelByValue: { "openai/gpt-4": "GPT-4" },
      iterations: [olderPass],
      existingRecords: { "openai/gpt-4": rejectedRetry },
    });

    expect(records["openai/gpt-4"]).toMatchObject({
      status: "failed",
      iteration: null,
      error: "HTTP 502",
      quickRunCompareRunId: "compare-retry",
      attemptId: "attempt-retry",
    });
  });

  it("prefers case models and dedupes the initial compare selection", () => {
    const selection = resolveInitialCompareModelValues({
      testCase: {
        models: [
          { provider: "openai", model: "gpt-5" },
          { provider: "anthropic", model: "claude-4.5-sonnet" },
          { provider: "openai", model: "gpt-5" },
        ],
      } as any,
      modelOptions: [
        { value: "openai/gpt-5" },
        { value: "anthropic/claude-4.5-sonnet" },
        { value: "google/gemini-2.5-pro" },
      ],
      preferredModelValue: "google/gemini-2.5-pro",
    });

    expect(selection).toEqual([
      "openai/gpt-5",
      "anthropic/claude-4.5-sonnet",
      "google/gemini-2.5-pro",
    ]);
  });

  it("does not pad the compare selection from the catalog when the case already lists models", () => {
    const selection = resolveInitialCompareModelValues({
      testCase: {
        models: [
          { provider: "anthropic", model: "anthropic/claude-haiku-4.5" },
        ],
      } as any,
      modelOptions: [
        { value: "anthropic/anthropic/claude-haiku-4.5" },
        { value: "openai/gpt-oss-120b" },
        { value: "openai/gpt-5-nano" },
      ],
      preferredModelValue: null,
    });

    expect(selection).toEqual(["anthropic/anthropic/claude-haiku-4.5"]);
  });

  it("merges shared config with per-model overrides", () => {
    const merged = mergeAdvancedConfigWithOverride({
      baseAdvancedConfig: {
        system: "Base system",
        temperature: 0.3,
      },
      override: {
        systemPrompt: "Focused override",
        temperature: "0.7",
      },
    });

    expect(merged).toEqual({
      system: "Focused override",
      temperature: 0.7,
    });
  });

  it("builds a cancelled compare run record with elapsed duration", () => {
    const record = buildCompareRunRecord({
      modelValue: "openai/gpt-5",
      modelLabel: "GPT-5",
      iteration: null,
      cancelled: true,
      startedAt: 1000,
      completedAt: 5000,
    });

    expect(record.status).toBe("cancelled");
    expect(record.result).toBe("cancelled");
    expect(record.metrics.durationMs).toBe(4000);
  });

  it("builds a one-message preview trace from the first non-empty prompt step", () => {
    expect(
      buildComparePreviewTrace([
        { id: "turn-1", kind: "prompt", prompt: "   " },
        { id: "turn-2", kind: "prompt", prompt: "Tell me a joke" },
      ]),
    ).toEqual({
      messages: [{ role: "user", content: "Tell me a joke" }],
    });
  });

  it("returns no preview trace when every prompt step is empty", () => {
    expect(
      buildComparePreviewTrace([{ id: "turn-1", kind: "prompt", prompt: " " }]),
    ).toBeNull();
  });

  it("computes mismatch counts for a compare run record", () => {
    const record = buildCompareRunRecord({
      modelValue: "openai/gpt-5",
      modelLabel: "GPT-5",
      iteration: {
        status: "completed",
        result: "failed",
        resultSource: "derived",
        actualToolCalls: [
          {
            toolName: "get_incident",
            arguments: { incident_id: "123" },
          },
        ],
        tokensUsed: 1200,
        createdBy: "user",
        createdAt: 100,
        updatedAt: 900,
        startedAt: 200,
        iterationNumber: 1,
        _id: "iter-1",
        testCaseSnapshot: {
          title: "Incident test",
          query: "Find my incident",
          provider: "openai",
          model: "gpt-5",
          expectedToolCalls: [
            {
              toolName: "list_incidents",
              arguments: { assignee: "me" },
            },
          ],
        },
      } as any,
    });

    expect(record.result).toBe("failed");
    expect(record.metrics.toolCallCount).toBe(1);
    expect(record.metrics.missingCount).toBe(1);
    expect(record.metrics.unexpectedCount).toBe(1);
    expect(record.metrics.argumentMismatchCount).toBe(0);
    expect(record.metrics.mismatchCount).toBe(2);
  });

  it("keeps compare status running when the returned iteration is still server-marked running", () => {
    const record = buildCompareRunRecord({
      modelValue: "openai/gpt-oss-120b",
      modelLabel: "GPT-OSS 120B",
      iteration: {
        _id: "iter-running",
        testCaseId: "case-1",
        createdBy: "u1",
        createdAt: 100,
        updatedAt: 200,
        iterationNumber: 1,
        status: "running",
        result: "pending",
        resultSource: "derived",
        actualToolCalls: [],
        tokensUsed: 0,
        startedAt: 100,
        testCaseSnapshot: {
          title: "T",
          query: "Q",
          provider: "openai",
          model: "gpt-oss-120b",
          expectedToolCalls: [{ toolName: "example", arguments: {} }],
        },
        suiteRunId: "run-1",
      } as any,
    });

    expect(record.status).toBe("running");
    expect(record.iteration).not.toBeNull();
  });

  it("uses persisted prompt-aware mismatch totals for multi-turn iterations", () => {
    const record = buildCompareRunRecord({
      modelValue: "openai/gpt-5",
      modelLabel: "GPT-5",
      iteration: {
        status: "completed",
        result: "failed",
        resultSource: "derived",
        actualToolCalls: [],
        metadata: {
          missingCount: 2,
          unexpectedCount: 1,
          argumentMismatchCount: 3,
          mismatchCount: 6,
        },
        tokensUsed: 100,
        createdBy: "user",
        createdAt: 1,
        updatedAt: 2,
        startedAt: 1,
        iterationNumber: 1,
        _id: "iter-mt",
        testCaseSnapshot: {
          title: "Multi",
          query: "Q1",
          provider: "openai",
          model: "gpt-5",
          expectedToolCalls: [{ toolName: "only_first_turn", arguments: {} }],
          promptTurns: [
            { id: "a", prompt: "A", expectedToolCalls: [] },
            {
              id: "b",
              prompt: "B",
              expectedToolCalls: [{ toolName: "b", arguments: {} }],
            },
          ],
        },
      } as any,
    });

    expect(record.metrics.missingCount).toBe(2);
    expect(record.metrics.unexpectedCount).toBe(1);
    expect(record.metrics.argumentMismatchCount).toBe(3);
    expect(record.metrics.mismatchCount).toBe(6);
  });

  it("sets mismatch counters to null for legacy multi-turn iterations without metadata", () => {
    const record = buildCompareRunRecord({
      modelValue: "openai/gpt-5",
      modelLabel: "GPT-5",
      iteration: {
        status: "completed",
        result: "passed",
        resultSource: "reported",
        actualToolCalls: [{ toolName: "x", arguments: {} }],
        tokensUsed: 50,
        createdBy: "user",
        createdAt: 1,
        updatedAt: 2,
        startedAt: 1,
        iterationNumber: 1,
        _id: "iter-legacy-mt",
        testCaseSnapshot: {
          title: "Legacy MT",
          query: "Q",
          provider: "openai",
          model: "gpt-5",
          expectedToolCalls: [],
          promptTurns: [
            { id: "a", prompt: "A", expectedToolCalls: [] },
            {
              id: "b",
              prompt: "B",
              expectedToolCalls: [{ toolName: "b", arguments: {} }],
            },
          ],
        },
      } as any,
    });

    expect(record.metrics.toolCallCount).toBe(1);
    expect(record.metrics.missingCount).toBeNull();
    expect(record.metrics.unexpectedCount).toBeNull();
    expect(record.metrics.argumentMismatchCount).toBeNull();
    expect(record.metrics.mismatchCount).toBeNull();
  });

  it.each([
    ["pending", "running"], ["running", "running"], ["setup_failed", "setup_failed"],
    ["timed_out", "timed_out"], ["completed", "completed"],
  ] as const)("keeps a streamed %s iteration in the %s state", (status, expected) => {
    const iteration = {
      ...makeIteration({ id: "quick", modelValue: "openai/test", createdAt: 100, result: "failed" }),
      status,
    };
    const record = buildCompareRunRecord({ modelValue: "openai/test", modelLabel: "Test", iteration });
    expect(record.status).toBe(expected);
    expect(record.iteration).toBe(iteration);
  });

  it("resolves an iteration model value from the snapshot", () => {
    expect(
      resolveIterationModelValue({
        testCaseSnapshot: {
          provider: "anthropic",
          model: "anthropic/claude-haiku-4.5",
        },
      } as any),
    ).toBe("anthropic/anthropic/claude-haiku-4.5");
  });

  it("hydrates historical compare records from the latest iteration per model", () => {
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: [
        "openai/gpt-5-nano",
        "anthropic/anthropic/claude-haiku-4.5",
      ],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
      },
      iterations: [
        {
          _id: "iter-old",
          createdBy: "user",
          createdAt: 100,
          updatedAt: 200,
          startedAt: 100,
          iterationNumber: 1,
          status: "completed",
          result: "passed",
          resultSource: "reported",
          actualToolCalls: [],
          tokensUsed: 10,
          testCaseSnapshot: {
            title: "Flowchart",
            query: "Draw a flowchart",
            provider: "openai",
            model: "gpt-5-nano",
            expectedToolCalls: [],
          },
        },
        {
          _id: "iter-new",
          createdBy: "user",
          createdAt: 300,
          updatedAt: 400,
          startedAt: 300,
          iterationNumber: 2,
          status: "completed",
          result: "failed",
          resultSource: "reported",
          actualToolCalls: [],
          tokensUsed: 20,
          testCaseSnapshot: {
            title: "Flowchart",
            query: "Draw a flowchart",
            provider: "openai",
            model: "gpt-5-nano",
            expectedToolCalls: [],
          },
        },
        {
          _id: "iter-claude",
          createdBy: "user",
          createdAt: 250,
          updatedAt: 350,
          startedAt: 250,
          iterationNumber: 1,
          status: "completed",
          result: "passed",
          resultSource: "reported",
          actualToolCalls: [],
          tokensUsed: 15,
          testCaseSnapshot: {
            title: "Flowchart",
            query: "Draw a flowchart",
            provider: "anthropic",
            model: "anthropic/claude-haiku-4.5",
            expectedToolCalls: [],
          },
        },
      ] as any,
    });

    expect(records["openai/gpt-5-nano"]?.iteration?._id).toBe("iter-new");
    expect(
      records["anthropic/anthropic/claude-haiku-4.5"]?.iteration?._id,
    ).toBe("iter-claude");
  });

  it("does not replace an in-flight compare run with historical iterations", () => {
    const running = buildCompareRunRecord({
      modelValue: "openai/gpt-5-nano",
      modelLabel: "GPT-5 Nano",
      iteration: null,
      startedAt: Date.now(),
    });
    const inFlight: CompareRunRecord = {
      ...running,
      status: "running",
    };

    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-5-nano"],
      modelLabelByValue: { "openai/gpt-5-nano": "GPT-5 Nano" },
      iterations: [
        {
          _id: "iter-stale",
          createdBy: "user",
          createdAt: 100,
          updatedAt: 30_000,
          startedAt: 100,
          iterationNumber: 1,
          status: "completed",
          result: "passed",
          resultSource: "reported",
          actualToolCalls: [],
          tokensUsed: 999,
          testCaseSnapshot: {
            title: "T",
            query: "Q",
            provider: "openai",
            model: "gpt-5-nano",
            expectedToolCalls: [],
          },
        },
      ] as any,
      existingRecords: { "openai/gpt-5-nano": inFlight },
    });

    expect(records["openai/gpt-5-nano"]?.status).toBe("running");
    expect(records["openai/gpt-5-nano"]?.iteration).toBeNull();
    expect(records["openai/gpt-5-nano"]?.metrics.durationMs).toBeNull();
  });

  it("does not replace a user-stopped compare run with historical iterations", () => {
    const stopped = buildCompareRunRecord({
      modelValue: "openai/gpt-5-nano",
      modelLabel: "GPT-5 Nano",
      iteration: null,
      cancelled: true,
      startedAt: 1000,
      completedAt: 5000,
    });

    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-5-nano"],
      modelLabelByValue: { "openai/gpt-5-nano": "GPT-5 Nano" },
      iterations: [
        {
          _id: "iter-stale",
          createdBy: "user",
          createdAt: 100,
          updatedAt: 30_000,
          startedAt: 100,
          iterationNumber: 1,
          status: "completed",
          result: "passed",
          resultSource: "reported",
          actualToolCalls: [],
          tokensUsed: 999,
          testCaseSnapshot: {
            title: "T",
            query: "Q",
            provider: "openai",
            model: "gpt-5-nano",
            expectedToolCalls: [],
          },
        },
      ] as any,
      existingRecords: { "openai/gpt-5-nano": stopped },
    });

    expect(records["openai/gpt-5-nano"]?.status).toBe("cancelled");
    expect(records["openai/gpt-5-nano"]?.iteration).toBeNull();
  });

  it("drops compare rows that are no longer selected", () => {
    const prior = buildCompareRunRecord({
      modelValue: "openai/gpt-5-nano",
      modelLabel: "GPT-5 Nano",
      iteration: {
        _id: "iter-nano",
        createdBy: "user",
        createdAt: 100,
        updatedAt: 200,
        startedAt: 100,
        iterationNumber: 1,
        status: "completed",
        result: "passed",
        resultSource: "reported",
        actualToolCalls: [],
        tokensUsed: 10,
        testCaseSnapshot: {
          title: "T",
          query: "Q",
          provider: "openai",
          model: "gpt-5-nano",
          expectedToolCalls: [],
        },
      } as any,
    });

    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["anthropic/anthropic/claude-haiku-4.5"],
      modelLabelByValue: {
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
      },
      iterations: [],
      testCase: { models: [] } as any,
      existingRecords: {
        "openai/gpt-5-nano": prior,
      },
    });

    expect(records["openai/gpt-5-nano"]).toBeUndefined();
  });

  it("resolves the latest tagged compare session id from quick runs only", () => {
    expect(
      resolveLatestCompareRunId([
        makeIteration({
          id: "suite-newer",
          modelValue: "openai/gpt-5-nano",
          createdAt: 500,
          suiteRunId: "suite-1",
          compareRunId: "cmp_suite_should_ignore",
        }),
        makeIteration({
          id: "quick-untagged-newest",
          modelValue: "openai/gpt-5-nano",
          createdAt: 450,
        }),
        makeIteration({
          id: "quick-tagged",
          modelValue: "openai/gpt-5-nano",
          createdAt: 400,
          compareRunId: "cmp_latest",
        }),
      ] as any),
    ).toBe("cmp_latest");
  });

  it("hydrates from the latest tagged compare session and keeps the newest retry per model within that session", () => {
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: [
        "openai/gpt-5-nano",
        "anthropic/anthropic/claude-haiku-4.5",
        "google/gemini-2.5-pro",
      ],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
        "google/gemini-2.5-pro": "Gemini 2.5 Pro",
      },
      iterations: [
        makeIteration({
          id: "cmp-old-openai",
          modelValue: "openai/gpt-5-nano",
          createdAt: 100,
          compareRunId: "cmp_old",
        }),
        makeIteration({
          id: "cmp-current-openai-old",
          modelValue: "openai/gpt-5-nano",
          createdAt: 300,
          compareRunId: "cmp_current",
          result: "failed",
        }),
        makeIteration({
          id: "cmp-current-openai-retry",
          modelValue: "openai/gpt-5-nano",
          createdAt: 360,
          compareRunId: "cmp_current",
        }),
        makeIteration({
          id: "cmp-current-claude",
          modelValue: "anthropic/anthropic/claude-haiku-4.5",
          createdAt: 340,
          compareRunId: "cmp_current",
        }),
        makeIteration({
          id: "quick-untagged-newer",
          modelValue: "anthropic/anthropic/claude-haiku-4.5",
          createdAt: 420,
        }),
        makeIteration({
          id: "suite-newer",
          modelValue: "openai/gpt-5-nano",
          createdAt: 500,
          suiteRunId: "suite-1",
        }),
      ] as any,
    });

    expect(records["openai/gpt-5-nano"]?.iteration?._id).toBe(
      "cmp-current-openai-retry",
    );
    expect(
      records["anthropic/anthropic/claude-haiku-4.5"]?.iteration?._id,
    ).toBe("cmp-current-claude");
    expect(records["google/gemini-2.5-pro"]).toBeUndefined();
  });

  it("prefers the explicitly selected compare session over newer history", () => {
    const preferredIteration = makeIteration({
      id: "cmp-selected-openai",
      modelValue: "openai/gpt-5-nano",
      createdAt: 300,
      compareRunId: "cmp_selected",
    });

    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: [
        "openai/gpt-5-nano",
        "anthropic/anthropic/claude-haiku-4.5",
      ],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
      },
      iterations: [
        makeIteration({
          id: "cmp-newer-openai",
          modelValue: "openai/gpt-5-nano",
          createdAt: 500,
          compareRunId: "cmp_newer",
          result: "failed",
        }),
        makeIteration({
          id: "cmp-newer-claude",
          modelValue: "anthropic/anthropic/claude-haiku-4.5",
          createdAt: 490,
          compareRunId: "cmp_newer",
        }),
        preferredIteration,
        makeIteration({
          id: "cmp-selected-claude",
          modelValue: "anthropic/anthropic/claude-haiku-4.5",
          createdAt: 280,
          compareRunId: "cmp_selected",
        }),
      ] as any,
      preferredIteration: preferredIteration as any,
    });

    expect(records["openai/gpt-5-nano"]?.iteration?._id).toBe(
      "cmp-selected-openai",
    );
    expect(
      records["anthropic/anthropic/claude-haiku-4.5"]?.iteration?._id,
    ).toBe("cmp-selected-claude");
  });

  it("restores the saved one-row retry instead of the original batch verdict", () => {
    const modelValue = "openai/gpt-5-nano";
    const siblingModel = "google/gemini-2.5-pro";
    const compareRunId = "cmp_selected";
    const originals = Array.from({ length: 5 }, (_, index) =>
      makeIteration({
        id: `original-${index}`,
        modelValue,
        compareRunId,
        createdAt: 100 + index,
        result: "failed",
      }),
    );
    const sibling = makeIteration({
      id: "sibling",
      modelValue: siblingModel,
      compareRunId,
      createdAt: 500,
    });
    const retry = makeIteration({
      id: "retry",
      modelValue,
      compareRunId,
      createdAt: 400,
      result: "passed",
    });
    const anchor = originals[0]!;
    const summaryFor = (rows: typeof originals, result: "passed" | "failed"): QuickRunExecutionSummary => ({
      total: rows.length,
      completed: rows.length,
      failed: 0,
      inProgress: 0,
      iterations: rows.map(({ _id }) => ({
        iterationId: _id,
        status: "completed",
        result,
      })),
    });
    const params: Parameters<typeof buildHistoricalCompareRunRecords>[0] = {
      selectedModelValues: [modelValue, siblingModel],
      modelLabelByValue: {},
      preferredIteration: anchor,
      iterations: [...originals, sibling],
      quickRunExecutionSummaries: [
        { iterationId: anchor._id, modelValue, summary: summaryFor(originals, "failed") },
        { iterationId: sibling._id, modelValue: siblingModel, summary: summaryFor([sibling], "passed") },
      ],
    };
    const originalRecords = buildHistoricalCompareRunRecords(params);
    expect(originalRecords[modelValue]).toMatchObject({
      iteration: { _id: anchor._id },
      result: "failed",
      quickRunExecutionSummary: { total: 5 },
    });
    const reloadParams = { ...params, iterations: [...params.iterations, retry] };
    for (const existingRecords of [undefined, originalRecords]) {
      const records = buildHistoricalCompareRunRecords({ ...reloadParams, existingRecords });
      expect(records[modelValue]).toMatchObject({
        iteration: { _id: retry._id },
        result: "passed",
        quickRunCompareAnchorIterationId: anchor._id,
      });
      expect(records[modelValue]?.quickRunExecutionSummary).toBeUndefined();
      expect(records[siblingModel]).toMatchObject({
        iteration: { _id: sibling._id },
        quickRunExecutionSummary: { total: 1 },
      });
      expect(resolveQuickRunNavigationCue([records[modelValue]])).toBe("passed");
    }
  });

  it("reuses existing compare records when the preferred historical selection is unchanged", () => {
    const preferredIteration = makeIteration({
      id: "cmp-selected-openai",
      modelValue: "openai/gpt-5-nano",
      createdAt: 300,
      compareRunId: "cmp_selected",
    });
    const iterations = [
      makeIteration({
        id: "cmp-newer-openai",
        modelValue: "openai/gpt-5-nano",
        createdAt: 500,
        compareRunId: "cmp_newer",
        result: "failed",
      }),
      makeIteration({
        id: "cmp-newer-claude",
        modelValue: "anthropic/anthropic/claude-haiku-4.5",
        createdAt: 490,
        compareRunId: "cmp_newer",
      }),
      preferredIteration,
      makeIteration({
        id: "cmp-selected-claude",
        modelValue: "anthropic/anthropic/claude-haiku-4.5",
        createdAt: 280,
        compareRunId: "cmp_selected",
      }),
    ] as any;

    const firstRecords = buildHistoricalCompareRunRecords({
      selectedModelValues: [
        "openai/gpt-5-nano",
        "anthropic/anthropic/claude-haiku-4.5",
      ],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
      },
      iterations,
      preferredIteration: preferredIteration as any,
    });

    const nextRecords = buildHistoricalCompareRunRecords({
      selectedModelValues: [
        "openai/gpt-5-nano",
        "anthropic/anthropic/claude-haiku-4.5",
      ],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
      },
      iterations: [...iterations],
      existingRecords: firstRecords,
      preferredIteration: preferredIteration as any,
    });

    expect(nextRecords).toBe(firstRecords);
  });

  it("prefers iterations from the explicitly selected suite run", () => {
    const preferredIteration = makeIteration({
      id: "suite-selected-openai",
      modelValue: "openai/gpt-5-nano",
      createdAt: 200,
      suiteRunId: "suite-selected",
    });

    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: [
        "openai/gpt-5-nano",
        "anthropic/anthropic/claude-haiku-4.5",
      ],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
      },
      iterations: [
        makeIteration({
          id: "quick-newer-openai",
          modelValue: "openai/gpt-5-nano",
          createdAt: 500,
          compareRunId: "cmp_newer",
        }),
        preferredIteration,
        makeIteration({
          id: "suite-selected-claude",
          modelValue: "anthropic/anthropic/claude-haiku-4.5",
          createdAt: 190,
          suiteRunId: "suite-selected",
        }),
      ] as any,
      preferredIteration: preferredIteration as any,
    });

    expect(records["openai/gpt-5-nano"]?.iteration?._id).toBe(
      "suite-selected-openai",
    );
    expect(
      records["anthropic/anthropic/claude-haiku-4.5"]?.iteration?._id,
    ).toBe("suite-selected-claude");
  });

  it("pins the explicitly selected iteration even when it is outside the recent history window", () => {
    const preferredIteration = makeIteration({
      id: "iter-clicked",
      modelValue: "openai/gpt-5-nano",
      createdAt: 50,
      suiteRunId: "suite-clicked",
      result: "failed",
    });

    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-5-nano"],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
      },
      iterations: [
        makeIteration({
          id: "iter-newer",
          modelValue: "openai/gpt-5-nano",
          createdAt: 500,
          compareRunId: "cmp_newer",
        }),
      ] as any,
      preferredIteration: preferredIteration as any,
    });

    expect(records["openai/gpt-5-nano"]?.iteration?._id).toBe("iter-clicked");
  });

  it("falls back to the latest quick-run iteration per model when historical compare runs are untagged", () => {
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: [
        "openai/gpt-5-nano",
        "anthropic/anthropic/claude-haiku-4.5",
      ],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
      },
      iterations: [
        makeIteration({
          id: "quick-openai-old",
          modelValue: "openai/gpt-5-nano",
          createdAt: 100,
        }),
        makeIteration({
          id: "quick-openai-new",
          modelValue: "openai/gpt-5-nano",
          createdAt: 250,
        }),
        makeIteration({
          id: "quick-claude",
          modelValue: "anthropic/anthropic/claude-haiku-4.5",
          createdAt: 200,
        }),
        makeIteration({
          id: "suite-openai-newer",
          modelValue: "openai/gpt-5-nano",
          createdAt: 400,
          suiteRunId: "suite-1",
        }),
      ] as any,
    });

    expect(records["openai/gpt-5-nano"]?.iteration?._id).toBe(
      "quick-openai-new",
    );
    expect(
      records["anthropic/anthropic/claude-haiku-4.5"]?.iteration?._id,
    ).toBe("quick-claude");
  });

  it("falls back to generic historical iterations only when there are no quick runs", () => {
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-5-nano"],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
      },
      iterations: [
        makeIteration({
          id: "suite-only",
          modelValue: "openai/gpt-5-nano",
          createdAt: 300,
          suiteRunId: "suite-1",
        }),
      ] as any,
    });

    expect(records["openai/gpt-5-nano"]?.iteration?._id).toBe("suite-only");
  });

  it("applies the buffered aggregate failure to the preferred Quick iteration", () => {
    const preferredIteration = makeIteration({
      id: "quick-primary",
      modelValue: "openai/gpt-5-nano",
      createdAt: 300,
      result: "passed",
    });
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-5-nano"],
      modelLabelByValue: { "openai/gpt-5-nano": "GPT-5 Nano" },
      iterations: [],
      preferredIteration,
      quickRunExecutionSummary: {
        total: 2,
        completed: 1,
        failed: 1,
        inProgress: 0,
        iterations: [
          { status: "completed", result: "passed" },
          { status: "failed", result: "failed" },
        ],
      },
      quickRunExecutionMessage:
        "Couldn't complete 1 iteration. Check the case history.",
    });

    expect(records["openai/gpt-5-nano"]).toMatchObject({
      iteration: { _id: "quick-primary" },
      status: "failed",
      result: "failed",
      error: "Couldn't complete 1 iteration. Check the case history.",
    });
  });

  it("marks a primary passing row unavailable when aggregate verdict details are missing", () => {
    const preferredIteration = makeIteration({
      id: "quick-primary",
      modelValue: "openai/gpt-5-nano",
      createdAt: 300,
      result: "passed",
    });
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-5-nano"],
      modelLabelByValue: { "openai/gpt-5-nano": "GPT-5 Nano" },
      iterations: [],
      preferredIteration,
      quickRunExecutionSummary: {
        total: 1,
        completed: 1,
        failed: 0,
        inProgress: 0,
      },
    });

    expect(records["openai/gpt-5-nano"]).toMatchObject({
      status: "unavailable",
      result: null,
      error: "Couldn't complete the quick run. Check the case history.",
    });
  });

  it("keeps timeout and credit-skipped outcomes distinct from assertion results", () => {
    const preferredIteration = makeIteration({
      id: "quick-primary",
      modelValue: "openai/gpt-5-nano",
      createdAt: 300,
      result: "passed",
    });
    const timeoutRecords = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-5-nano"],
      modelLabelByValue: { "openai/gpt-5-nano": "GPT-5 Nano" },
      iterations: [],
      preferredIteration,
      quickRunExecutionSummary: {
        total: 2,
        completed: 1,
        failed: 1,
        inProgress: 0,
        iterations: [
          { status: "completed", result: "passed" },
          { status: "timed_out", result: "failed" },
        ],
      },
    });
    const skippedRecords = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/gpt-5-nano"],
      modelLabelByValue: { "openai/gpt-5-nano": "GPT-5 Nano" },
      iterations: [],
      preferredIteration,
      quickRunExecutionSummary: {
        total: 2,
        completed: 1,
        failed: 0,
        inProgress: 0,
        skipped: 1,
        iterations: [
          { status: "completed", result: "passed" },
          { status: "skipped", result: "failed" },
        ],
      },
    });

    expect(timeoutRecords["openai/gpt-5-nano"]).toMatchObject({
      status: "timed_out",
      result: "timed_out",
    });
    expect(skippedRecords["openai/gpt-5-nano"]).toMatchObject({
      status: "skipped",
      result: "skipped",
    });
  });

  it("applies environment replay outcomes by saved row identity while retaining request keys", () => {
    const anchorRow = makeIteration({
      id: "iter-environment-primary",
      modelValue: "anthropic/claude",
      createdAt: 200,
      compareRunId: "quick-environment",
    });
    const savedRow = makeIteration({
      id: "iter-environment-second",
      modelValue: "openai/openai/gpt-5",
      createdAt: 300,
      compareRunId: "quick-environment",
      result: "passed",
    });
    const firstEnvironmentSummary = {
      total: 1,
      completed: 1,
      failed: 0,
      inProgress: 0,
      iterations: [
        {
          iterationId: anchorRow._id,
          status: "completed" as const,
          result: "passed" as const,
        },
      ],
    };
    const secondEnvironmentSummary = {
      total: 1,
      completed: 0,
      failed: 1,
      inProgress: 0,
      iterations: [
        { iterationId: savedRow._id, status: "failed" as const, result: "failed" },
      ],
    };
    const navigationState = buildQuickRunNavigationState(
      {
        iteration: null,
        runs: [
          {
            modelValue: "anthropic/claude",
            iteration: anchorRow,
            executionSummary: firstEnvironmentSummary,
          },
          {
            modelValue: "openai/gpt-5 (2)",
            iteration: null,
            executionSummary: secondEnvironmentSummary,
          },
        ],
      },
      anchorRow._id,
    );
    const routeState = readQuickRunCompareState(
      navigationState,
      anchorRow._id,
    );
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: ["openai/openai/gpt-5"],
      modelLabelByValue: { "openai/openai/gpt-5": "GPT-5" },
      iterations: [anchorRow, savedRow],
      preferredIteration: anchorRow,
      testCase: {
        models: [{ provider: "openai", model: "openai/gpt-5" }],
      },
      quickRunExecutionSummaries: routeState?.executions,
    });

    expect(navigationState.quickRunExecutionSummaries).toMatchObject([
      { iterationId: anchorRow._id, modelValue: "anthropic/claude" },
      { iterationId: savedRow._id, modelValue: "openai/gpt-5 (2)" },
    ]);
    expect(records["openai/openai/gpt-5"]).toMatchObject({
      iteration: { _id: savedRow._id },
      status: "failed",
      result: "failed",
    });
  });

  it("uses a legacy row's explicit Quick model before the case default", () => {
    const legacyRow = {
      ...makeIteration({
        id: "legacy-b-row",
        modelValue: "openai/gpt-5-nano",
        createdAt: 300,
        compareRunId: "quick-legacy",
      }),
      testCaseSnapshot: {
        title: "Flowchart",
        query: "Draw a flowchart",
        expectedToolCalls: [],
      },
    };
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: [
        "openai/gpt-5-nano",
        "anthropic/anthropic/claude-haiku-4.5",
      ],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
      },
      iterations: [legacyRow],
      preferredIteration: legacyRow,
      testCase: {
        models: [
          { provider: "openai", model: "gpt-5-nano" },
          { provider: "anthropic", model: "anthropic/claude-haiku-4.5" },
        ],
      },
      quickRunExecutionSummaries: [
        {
          iterationId: legacyRow._id,
          modelValue: "anthropic/anthropic/claude-haiku-4.5",
          summary: {
            total: 1,
            completed: 0,
            failed: 1,
            inProgress: 0,
            iterations: [
              { iterationId: legacyRow._id, status: "failed", result: "failed" },
            ],
          },
        },
      ],
    });

    expect(records["anthropic/anthropic/claude-haiku-4.5"]).toMatchObject({
      iteration: { _id: "legacy-b-row" },
      status: "failed",
    });
    expect(records["openai/gpt-5-nano"]).toBeUndefined();
  });

  it("carries each buffered model summary to its matching Compare row", () => {
    const primaryIteration = makeIteration({
      id: "quick-openai",
      modelValue: "openai/gpt-5-nano",
      createdAt: 300,
      compareRunId: "quick-compare",
    });
    const secondaryIteration = makeIteration({
      id: "quick-claude",
      modelValue: "anthropic/anthropic/claude-haiku-4.5",
      createdAt: 300,
      compareRunId: "quick-compare",
    });
    const navigationState = buildQuickRunNavigationState(
      {
        iteration: primaryIteration,
        runs: [
          {
            modelValue: "openai/gpt-5-nano",
            iteration: primaryIteration,
            executionSummary: {
              total: 2,
              completed: 1,
              failed: 1,
              inProgress: 0,
              iterations: [
                { status: "completed", result: "passed" },
                { status: "failed", result: "failed" },
              ],
            },
          },
          {
            modelValue: "anthropic/anthropic/claude-haiku-4.5",
            iteration: secondaryIteration,
            executionSummary: {
              total: 1,
              completed: 1,
              failed: 0,
              inProgress: 0,
              iterations: [{ status: "completed", result: "passed" }],
            },
          },
        ],
      },
      primaryIteration._id,
    );
    const routeState = readQuickRunCompareState(
      navigationState,
      primaryIteration._id,
    );
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: [
        "openai/gpt-5-nano",
        "anthropic/anthropic/claude-haiku-4.5",
      ],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
      },
      iterations: [primaryIteration, secondaryIteration],
      preferredIteration: primaryIteration,
      quickRunExecutionSummaries: routeState?.executions,
    });

    expect(routeState?.executions).toHaveLength(2);
    expect(records["openai/gpt-5-nano"]).toMatchObject({
      iteration: { _id: "quick-openai" },
      status: "failed",
      result: "failed",
    });
    expect(
      records["anthropic/anthropic/claude-haiku-4.5"],
    ).toMatchObject({
      iteration: { _id: "quick-claude" },
      status: "completed",
      result: "passed",
    });
  });

  it("fails closed for malformed summaries without borrowing another model row", () => {
    const primaryIteration = makeIteration({
      id: "quick-openai",
      modelValue: "openai/gpt-5-nano",
      createdAt: 300,
    });
    const routeState = readQuickRunCompareState(
      {
        quickRunIterationId: primaryIteration._id,
        quickRunExecutionSummaries: [
          {
            iterationId: primaryIteration._id,
            modelValue: "openai/gpt-5-nano",
            summary: {
              total: 1,
              completed: 1,
              failed: 0,
              inProgress: 0,
              iterations: [{ status: "completed", result: "passed" }],
            },
          },
          {
            modelValue: "anthropic/anthropic/claude-haiku-4.5",
            summary: {
              total: 1,
              completed: 1,
              failed: 0,
              inProgress: 0,
              iterations: [null],
            },
          },
        ],
      },
      primaryIteration._id,
    );
    const records = buildHistoricalCompareRunRecords({
      selectedModelValues: [
        "openai/gpt-5-nano",
        "anthropic/anthropic/claude-haiku-4.5",
      ],
      modelLabelByValue: {
        "openai/gpt-5-nano": "GPT-5 Nano",
        "anthropic/anthropic/claude-haiku-4.5": "Claude Haiku 4.5",
      },
      iterations: [primaryIteration],
      preferredIteration: primaryIteration,
      quickRunExecutionSummaries: routeState?.executions,
    });

    expect(records["openai/gpt-5-nano"]).toMatchObject({
      iteration: { _id: "quick-openai" },
      result: "passed",
    });
    expect(
      records["anthropic/anthropic/claude-haiku-4.5"],
    ).toMatchObject({
      iteration: null,
      status: "unavailable",
      result: null,
    });
  });
});

/**
 * `resolveTraceModel` decides what a run's trace header SAYS was used. It is
 * the single copy for both the compare playground and the iteration detail
 * pane (which imports it from here), so these cases cover both surfaces.
 *
 * The failure mode worth guarding is quiet: an unrecognized provider name is
 * cast down to `custom` rather than rejected, so a half-registered provider
 * mislabels every run it serves and nothing errors.
 */
describe("resolveTraceModel", () => {
  const iterationWith = (snapshot?: { provider?: string; model?: string }) =>
    ({
      testCaseSnapshot: snapshot
        ? {
            title: "t",
            query: "q",
            provider: snapshot.provider,
            model: snapshot.model,
            expectedToolCalls: [],
          }
        : undefined,
    } as any);

  const caseWith = (models: Array<{ provider: string; model: string }>) =>
    ({ models } as any);

  it("keeps cursor/auto on the cursor provider", () => {
    // The Cursor CLI sentinel. Before `cursor` joined the list this normalized
    // to `custom`, and an eval of a Cursor host reported a provider that never
    // served the turn.
    const model = resolveTraceModel(
      iterationWith({ provider: "cursor", model: "auto" }),
      null,
    );
    expect(model.provider).toBe("cursor");
    expect(model.id).toBe("cursor/auto");
    expect(model.name).toBe("auto");
  });

  it("keeps cursor when the snapshot model is already prefixed", () => {
    // `model.startsWith(`${provider}/`)` — the id must not become
    // `cursor/cursor/auto`.
    const model = resolveTraceModel(
      iterationWith({ provider: "cursor", model: "cursor/auto" }),
      null,
    );
    expect(model.id).toBe("cursor/auto");
    expect(model.provider).toBe("cursor");
    expect(model.name).toBe("auto");
  });

  it("falls back to the case's first model when the snapshot has none", () => {
    const model = resolveTraceModel(
      iterationWith(),
      caseWith([{ provider: "cursor", model: "auto" }]),
    );
    expect(model.provider).toBe("cursor");
    expect(model.id).toBe("cursor/auto");
  });

  it("prefers the snapshot over the case, so an edited case cannot rewrite a past run", () => {
    const model = resolveTraceModel(
      iterationWith({ provider: "cursor", model: "auto" }),
      caseWith([{ provider: "openai", model: "gpt-5" }]),
    );
    expect(model.provider).toBe("cursor");
  });

  it("normalizes a provider name that is not a provider at all", () => {
    // The cast is guarded for a reason: whatever this string is, it must not
    // end up typed as a `ModelProvider`.
    const model = resolveTraceModel(
      iterationWith({ provider: "not-a-provider", model: "mystery" }),
      null,
    );
    expect(model.provider).toBe("custom");
    expect(model.id).toBe("not-a-provider/mystery");
  });

  it('treats an EMPTY snapshot field as absent, not as a provider named ""', () => {
    // `||`, not `??`, so `""` falls through. Worth pinning because the two
    // fields fall back independently: an empty provider with a real model must
    // not produce the id `/gpt-5`, and an empty model must not produce
    // `openai/` — either would be a model id nothing can resolve.
    expect(
      resolveTraceModel(
        iterationWith({ provider: "", model: "auto" }),
        caseWith([{ provider: "cursor", model: "ignored" }]),
      ).id,
    ).toBe("cursor/auto");

    expect(
      resolveTraceModel(iterationWith({ provider: "", model: "auto" }), null),
    ).toEqual({
      id: "openai/auto",
      name: "auto",
      provider: "openai",
    });

    expect(
      resolveTraceModel(iterationWith({ provider: "cursor", model: "" }), null),
    ).toEqual({
      id: "cursor/unknown-model",
      name: "unknown-model",
      provider: "cursor",
    });
  });

  it("falls back past an EMPTY case model too", () => {
    // Both layers empty: neither may contribute a half-formed id.
    expect(
      resolveTraceModel(
        iterationWith(),
        caseWith([{ provider: "", model: "" }]),
      ),
    ).toEqual({
      id: "openai/unknown-model",
      name: "unknown-model",
      provider: "openai",
    });
  });

  it("falls all the way back when neither snapshot nor case names anything", () => {
    const model = resolveTraceModel(iterationWith(), null);
    expect(model).toEqual({
      id: "openai/unknown-model",
      name: "unknown-model",
      provider: "openai",
    });
  });

  it("resolves a catalog model to its curated entry rather than the fallback", () => {
    // The fallback shape is only for ids the catalog does not know; a catalog
    // hit carries a display name and context length no string parsing recovers.
    const model = resolveTraceModel(
      iterationWith({ provider: "anthropic", model: "claude-sonnet-4-5" }),
      null,
    );
    expect(model.provider).toBe("anthropic");
    expect(model.name).not.toBe("claude-sonnet-4-5");
  });
});

describe("case-editor compare: models[] by selection", () => {
  const sonnet = (reasoningEffort?: "low" | "high") => ({
    provider: "anthropic",
    model: "anthropic/claude-sonnet-5.5",
    selection: {
      modelId: "anthropic/claude-sonnet-5.5",
      source: "hosted" as const,
      ...(reasoningEffort ? { settings: { reasoningEffort } } : {}),
      fallback: { provider: "none" as const, model: "none" as const },
    },
  });
  const bare = { provider: "anthropic", model: "anthropic/claude-sonnet-5.5" };

  it("an effort-only edit counts as a change", () => {
    expect(caseModelEntriesUnchanged([sonnet("low")], [sonnet("high")])).toBe(
      false,
    );
    expect(caseModelEntriesUnchanged([bare], [sonnet("high")])).toBe(false);
  });

  it("the same selection, or a default one beside a bare entry, is unchanged", () => {
    expect(caseModelEntriesUnchanged([sonnet("low")], [sonnet("low")])).toBe(
      true,
    );
    expect(caseModelEntriesUnchanged([bare], [sonnet()])).toBe(true);
    expect(caseModelEntriesUnchanged([bare], [bare])).toBe(true);
    expect(caseModelEntriesUnchanged([bare], [bare, bare])).toBe(false);
  });

  it("re-saving keeps saved selections and both entries of one model", () => {
    const build = (value: string) => ({
      provider: value.split("/")[0]!,
      model: value.split("/").slice(1).join("/"),
    });
    const current = [sonnet("low"), sonnet("high")];
    const next = caseModelEntriesForCompareValues(
      ["anthropic/anthropic/claude-sonnet-5.5", "openai/gpt-5"],
      current as Array<{ provider: string; model: string }>,
      build,
    );
    expect(next).toEqual([
      sonnet("low"),
      sonnet("high"),
      { provider: "openai", model: "gpt-5" },
    ]);
    expect(caseModelEntriesUnchanged(current, next.slice(0, 2))).toBe(true);
  });
});

describe("quick-run pick keys", () => {
  const selection = (reasoningEffort?: string) =>
    ({
      modelId: "anthropic/claude-sonnet-4.5",
      source: "hosted",
      fallback: { provider: "none", model: "none" },
      ...(reasoningEffort ? { settings: { reasoningEffort } } : {}),
    }) as never;
  const value = "anthropic/anthropic/claude-sonnet-4.5";

  it("keeps a plain or default pick's model value as its key", () => {
    expect(quickRunKey(value)).toBe(value);
    expect(quickRunKey(value, selection())).toBe(value);
  });

  it("gives Low, Medium and High of one model three keys that parse back", () => {
    const keys = ["low", "medium", "high"].map((effort) =>
      quickRunKey(value, selection(effort)),
    );
    expect(new Set(keys).size).toBe(3);
    for (const key of keys) {
      expect(quickRunModelValue(key)).toBe(value);
      expect(parseModelValue(key)).toEqual({
        provider: "anthropic",
        model: "anthropic/claude-sonnet-4.5",
      });
    }
  });
});
