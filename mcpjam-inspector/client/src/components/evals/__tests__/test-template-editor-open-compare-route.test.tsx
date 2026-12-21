import { useState, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import type { EnsureServersReadyResult } from "@/hooks/use-server-state";
import { TestTemplateEditor } from "../test-template-editor";
import type { EvalIteration } from "../types";
import type { QuickRunExecutionSummary } from "@/shared/eval-stream-events";
import {
  buildQuickRunNavigationState,
  type QuickRunExecutionSummaryEntry,
} from "../quick-run-summary";
import { STAGE_ANALYZER_VERSION } from "@mcpjam/sdk/contract";
import { toast } from "sonner";

function renderWithProviders(
  ui: ReactElement,
  { hostStyle = "claude" as const } = {},
) {
  return render(
    <PreferencesStoreProvider
      themeMode="light"
      themePreset="default"
      hostStyle={hostStyle}
    >
      {ui}
    </PreferencesStoreProvider>,
  );
}

function rerenderWithProviders(
  view: ReturnType<typeof renderWithProviders>,
  ui: ReactElement,
) {
  view.rerender(
    <PreferencesStoreProvider
      themeMode="light"
      themePreset="default"
      hostStyle="claude"
    >
      {ui}
    </PreferencesStoreProvider>,
  );
}

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const useMutationMock = vi.hoisted(() => vi.fn(() => vi.fn()));
const useQueryMock = vi.hoisted(() => vi.fn());
const useQueriesMock = vi.hoisted(() => vi.fn((_requests: unknown) => ({})));

function lastSelectedRunQuery() {
  return useQueriesMock.mock.calls.findLast(
    ([requests]) =>
      typeof requests === "object" && requests !== null && "selectedRun" in requests,
  )?.[0];
}
const reviewBlobAction = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ messages: [] }),
);
const updateTestCaseMutationMock = vi.hoisted(() => vi.fn());
const streamEvalTestCaseMock = vi.hoisted(() => vi.fn());
const runEvalTestCaseMock = vi.hoisted(() => vi.fn());
const analyticsTrackMock = vi.hoisted(() => vi.fn());
const mockTraceViewer = vi.hoisted(() => vi.fn());
const flagMock = vi.hoisted(() => vi.fn<() => boolean | undefined>(() => false));
const dbUserReadyMock = vi.hoisted(() => vi.fn(() => false));
const mockLiveRecorder = vi.hoisted(() => vi.fn());
const getGuestBearerTokenMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue("guest-token"),
);
const useAuthMock = vi.hoisted(() => ({
  getAccessToken: vi.fn().mockResolvedValue("token"),
}));
const prepareSingleTestCaseRunMock = vi.hoisted(() => vi.fn());
const createAttemptIdMock = vi.hoisted(() => {
  let nextAttemptId = 0;
  return vi.fn(() => `test-attempt-${++nextAttemptId}`);
});
const convexClientMock = vi.hoisted(() => ({
  query: vi.fn<() => Promise<unknown>>(async () => null),
}));
const useConvexAuthMock = vi.hoisted(() => ({
  isAuthenticated: false,
  isLoading: false,
}));
const projectServersMock = vi.hoisted(() => ({
  serversByName: new Map<string, string>(),
  isLoading: false,
}));

vi.mock("../single-test-case-runner", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../single-test-case-runner")>();
  prepareSingleTestCaseRunMock.mockImplementation(
    actual.prepareSingleTestCaseRun,
  );
  return {
    ...actual,
    prepareSingleTestCaseRun: (
      ...args: Parameters<typeof actual.prepareSingleTestCaseRun>
    ) => prepareSingleTestCaseRunMock(...args),
  };
});

vi.mock("../../evaluate/case-workspace/selected-trial", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../evaluate/case-workspace/selected-trial")
    >();
  return { ...actual, createAttemptId: createAttemptIdMock };
});

// The harness × model picker locks read each host's config; these tests have
// no Convex client for that query, so the reads answer "not known yet".
vi.mock("@/components/evaluate/suite-run-review", () => ({
  SuiteRunReview: (props: any) => {
    const [error, setError] = useState<string>();
    return (
      <div role="dialog" aria-label="Set up run">
        <span>{props.caseTitle}</span>
        <output data-testid="suite-run-cases">{JSON.stringify(props.cases.map((item: any) => item._id))}</output>
        <output data-testid="case-run-client-names">{JSON.stringify(Array.from(props.hostNamesById.entries()))}</output>
        <output data-testid="case-run-block">{props.disabledReason}</output>
        <button onClick={async () => {
          try {
            // The real sheet saves the clicked draft before it prepares the run.
            if (props.saveBeforeRun && !(await props.saveBeforeRun()))
              throw new Error("Save refused");
            await props.onStart({ ...props.suite, environmentIds: ["one-run", "second-client"] }, {
              iterationOverride: 3, ephemeralEnvironment: true, throwOnFailure: true,
            });
            props.onClose();
          } catch (failure) { setError((failure as Error).message); }
        }}>Run test case</button>
        {error && <p role="alert">{error}</p>}
      </div>
    );
  },
}));

vi.mock("../run-cost-estimate-hint", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../run-cost-estimate-hint")>()),
  QuickCaseRunCostEstimateHint: ({ runs }: { runs: number }) => (
    <output data-testid="quick-case-cost-estimate">{runs}</output>
  ),
}));

vi.mock("@/hooks/use-host-harness-targets", () => ({
  useHostDetails: () => ({}),
  useHostHarnessTargets: () => ({}),
  useHostHarnessLoader: () => async () => null,
}));
vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => useAuthMock,
}));

vi.mock("@/state/app-state-context", () => ({
  useOptionalSharedAppState: () => null,
  useSharedAppState: () => ({
    activeProjectId: "project-1",
    projects: {
      "project-1": {
        id: "project-1",
        name: "Project",
        sharedProjectId: null,
        servers: {},
      },
    },
    servers: {},
  }),
}));

vi.mock("@/hooks/useViews", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useViews")>();
  return {
    ...actual,
    useProjectServers: () => projectServersMock,
  };
});

vi.mock("@/stores/client-config-store", () => ({
  useClientConfigStore: (selector: (state: any) => unknown) =>
    selector({
      isAwaitingRemoteEcho: false,
      pendingProjectId: null,
    }),
}));

vi.mock("../compare-run-chat-surface", () => ({
  CompareRunChatSurface: (props: {
    iteration?: { _id?: string } | null;
    isLoading?: boolean;
    fallbackTrace?: { messages?: Array<{ content?: unknown }> } | null;
    traceBlob?: { messages?: Array<{ content?: unknown }> } | null;
  }) => {
    // Mirror the active-trace selection the real surface does (blob ?? fallback)
    // so the streaming chat preview's message count/first message are assertable.
    const activeMessages =
      props.traceBlob?.messages ?? props.fallbackTrace?.messages ?? [];
    const firstMessage = activeMessages[0]?.content;
    return (
      <div
        data-testid="compare-run-chat-surface"
        data-iteration={props.iteration?._id ?? "none"}
        data-is-loading={String(Boolean(props.isLoading))}
        data-message-count={String(activeMessages.length)}
        data-first-message={
          typeof firstMessage === "string" ? firstMessage : ""
        }
      >
        {props.iteration?._id ?? "none"}
      </div>
    );
  },
}));

vi.mock("../eval-trace-surface", () => ({
  EvalTraceSurface: ({ iteration }: { iteration?: { _id?: string } }) => (
    <div data-testid="eval-trace-surface">{iteration?._id ?? "none"}</div>
  ),
}));

vi.mock("../eval-live-chat-panel", () => ({
  EvalLiveChatPanel: (props: {
    initialPrompt?: string;
    recorder?: { onRecorderStep?: (event: unknown) => void };
  }) => {
    mockLiveRecorder(props);
    return (
      <div data-testid="live-recording-panel">
        {props.initialPrompt}
        <button
          onClick={() =>
            props.recorder?.onRecorderStep?.({
              promptIndex: 0,
              toolName: "browse-store",
              toolCallId: "live-tool-call",
              step: {
                kind: "click",
                target: { role: { role: "button", name: "Electronics" } },
              },
            })
          }
        >
          Record a category click
        </button>
      </div>
    );
  },
}));

vi.mock("../trace-viewer", () => ({
  TraceViewer: (props: {
    trace?: { messages?: Array<{ content?: unknown }> } | null;
    forcedViewMode?: string;
    isLoading?: boolean;
    expectedToolCalls?: Array<{ toolName: string }>;
  }) => {
    mockTraceViewer(props);
    const firstMessage = props.trace?.messages?.[0]?.content;
    return (
      <div
        data-testid="mock-trace-viewer"
        data-view-mode={props.forcedViewMode ?? "timeline"}
        data-is-loading={String(Boolean(props.isLoading))}
        data-message-count={String(props.trace?.messages?.length ?? 0)}
        data-first-message={
          typeof firstMessage === "string" ? firstMessage : "non-string"
        }
        data-expected-tool-count={String(props.expectedToolCalls?.length ?? 0)}
      />
    );
  },
}));

vi.mock("@/hooks/use-ai-provider-keys", () => ({
  useAiProviderKeys: () => ({
    getToken: vi.fn().mockResolvedValue("key"),
    hasToken: vi.fn().mockReturnValue(true),
    getOpenRouterSelectedModels: vi.fn(() => []),
    getOllamaBaseUrl: vi.fn(() => "http://127.0.0.1:11434"),
    getAzureBaseUrl: vi.fn(() => ""),
  }),
}));

vi.mock("posthog-js", () => ({
  default: { capture: vi.fn() },
}));

vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: flagMock,
}));

vi.mock("@/lib/PosthogUtils", () => ({
  detectEnvironment: () => "test",
  detectPlatform: () => "web",
  standardEventProps: () => ({}),
}));

vi.mock("@/lib/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/analytics")>();
  return {
    ...actual,
    track: (...args: Parameters<typeof actual.track>) =>
      analyticsTrackMock(...args),
  };
});

vi.mock("@/lib/guest-session", () => ({
  getGuestBearerToken: () => getGuestBearerTokenMock(),
}));

vi.mock("@/lib/apis/evals-api", () => ({
  listEvalTools: vi.fn().mockResolvedValue([]),
  runEvalTestCase: (...args: unknown[]) => runEvalTestCaseMock(...args),
  streamEvalTestCase: (...args: unknown[]) => streamEvalTestCaseMock(...args),
}));

vi.mock("@/contexts/db-user-ready-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/contexts/db-user-ready-context")
  >()),
  useDbUserReady: () => dbUserReadyMock(),
}));

vi.mock("convex/react", () => ({
  useQueries: useQueriesMock,

  useMutation: (name: unknown) => useMutationMock(name),
  useQuery: (name: unknown, args: unknown) => useQueryMock(name, args),
  useAction: () => reviewBlobAction,
  useConvexAuth: () => useConvexAuthMock,
  // ONE client, not a fresh object per render. `useConvex()` returns a stable
  // client from context in the app, and any hook that lists it as an effect
  // dependency (capability probes do) re-fires forever against a mock that
  // does not — the failure lands as a heap OOM, not a React warning.
  useConvex: () => convexClientMock,
}));

describe("TestTemplateEditor run view from route", () => {
  const baseIteration: EvalIteration = {
    _id: "iter-1",
    testCaseId: "case-1",
    createdBy: "u1",
    createdAt: Date.now() - 10_000,
    updatedAt: Date.now() - 1_000,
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
      model: "gpt-4",
      expectedToolCalls: [],
    },
    suiteRunId: "run-1",
  };

  const caseDoc = {
    _id: "case-1",
    testSuiteId: "suite-1",
    title: "T",
    query: "Q",
    models: [{ provider: "openai", model: "gpt-4" }],
    runs: 1,
    expectedToolCalls: [],
    runsConfig: [],
    advancedConfig: {},
    isNegativeTest: true,
    lastMessageRun: baseIteration._id,
  };

  function makeCompletedIteration(params: {
    id: string;
    provider: string;
    model: string;
    durationMs: number;
    tokensUsed: number;
    toolCallCount: number;
    compareRunId?: string;
    status?: EvalIteration["status"];
    result?: EvalIteration["result"];
  }): EvalIteration {
    const startedAt = 10_000;

    return {
      ...baseIteration,
      _id: params.id,
      createdAt: startedAt,
      startedAt,
      updatedAt: startedAt + params.durationMs,
      status: params.status ?? "completed",
      result: params.result ?? "passed",
      suiteRunId: undefined,
      actualToolCalls: Array.from(
        { length: params.toolCallCount },
        (_value, index) => ({
          toolName: `tool-${index + 1}`,
          arguments: { index: index + 1 },
        }),
      ),
      tokensUsed: params.tokensUsed,
      executionVenue: "hosted",
      metadata: {
        compareRunId: params.compareRunId,
        quickRunNamedHostId: "host-original",
      },
      testCaseSnapshot: {
        ...baseIteration.testCaseSnapshot!,
        provider: params.provider,
        model: params.model,
      },
    };
  }

  function summarizeIterations(
    iterations: NonNullable<QuickRunExecutionSummary["iterations"]>,
  ): QuickRunExecutionSummary {
    return {
      total: iterations.length,
      completed: iterations.filter((row) => row.status === "completed")
        .length,
      failed: iterations.filter(
        (row) =>
          row.status === "failed" ||
          row.status === "timed_out" ||
          row.status === "setup_failed" ||
          row.status === "left_recording",
      ).length,
      inProgress: iterations.filter((row) => row.status === "in_progress")
        .length,
      skipped: iterations.filter((row) => row.status === "skipped").length,
      unavailable: iterations.filter(
        (row) => row.status === "unavailable" || row.status === "cancelled",
      ).length,
      iterations,
    };
  }

  function summarizeIteration(iteration: EvalIteration): QuickRunExecutionSummary {
    const status =
      iteration.status === "pending" || iteration.status === "running"
        ? "in_progress"
        : iteration.status === "completed" ||
            iteration.status === "failed" ||
            iteration.status === "timed_out" ||
            iteration.status === "setup_failed" ||
            iteration.status === "cancelled" ||
            iteration.status === "skipped" ||
            iteration.status === "left_recording"
          ? iteration.status
          : "unavailable";
    return summarizeIterations([
      {
        iterationId: iteration._id,
        status,
        result: iteration.result,
      },
    ]);
  }

  function getCompareCard(modelLabel: string): HTMLElement {
    const card = document.querySelector(
      `[data-compare-model-label="${modelLabel}"]`,
    );
    expect(card).not.toBeNull();
    return card as HTMLElement;
  }

  function getMetricRunningSpinnerCount(container: ParentNode): number {
    return container.querySelectorAll('[data-testid="metric-running-spinner"]')
      .length;
  }

  const threeModelCompareCase = {
    ...caseDoc,
    models: [
      { provider: "openai", model: "gpt-4" },
      { provider: "anthropic", model: "claude-4.5-sonnet" },
      { provider: "google", model: "gemini-2.5-pro" },
    ],
  };
  const compareAvailableModels = [
    {
      provider: "openai",
      id: "gpt-4",
      model: "gpt-4",
      name: "GPT-4",
      label: "GPT-4",
    } as any,
    {
      provider: "anthropic",
      id: "claude-4.5-sonnet",
      model: "claude-4.5-sonnet",
      name: "Claude 4.5 Sonnet",
      label: "Claude 4.5 Sonnet",
    } as any,
    {
      provider: "google",
      id: "gemini-2.5-pro",
      model: "gemini-2.5-pro",
      name: "Gemini 2.5 Pro",
      label: "Gemini 2.5 Pro",
    } as any,
  ];

  let activeCaseDoc = caseDoc;

  function withLegacyQuickCompareHost() {
    const original = useQueryMock.getMockImplementation()!;
    const legacySuite = {
      _id: "suite-1",
      environment: { servers: ["srv"] },
      hostAttachments: [
        {
          namedHostId: "host-original",
          hostName: "Original client",
          resolvedServerNames: ["srv"],
        },
      ],
    };
    useQueryMock.mockImplementation((name: string, args: unknown) =>
      name === "testSuites:getTestSuite" ? legacySuite : original(name, args),
    );
  }

  async function runCompareWithSummaries(
    summariesByModel: Record<string, QuickRunExecutionSummary>,
    routeAnchor?: EvalIteration,
    options: {
      initialIterations?: EvalIteration[];
      completionGate?: Promise<void>;
      caseDoc?: typeof caseDoc;
      routeExecutionSummaries?: QuickRunExecutionSummaryEntry[];
      openCompareFromRoute?: boolean;
      onSelectTab?: (tab: "edit" | "runs") => void;
      expectedStreamCount?: number;
      startWithoutRun?: boolean;
      projectId?: string;
      originalHostRemoved?: boolean;
      environmentSuite?: boolean;
      availableModels?: typeof compareAvailableModels;
      outOfCreditsReason?: string;
      connectedServerNames?: Set<string>;
      ensureServersReady?: (
        serverNames: string[],
      ) => Promise<EnsureServersReadyResult>;
      doubleClickDuringPreparation?: {
        firstClick?: (
          view: ReturnType<typeof renderWithProviders>,
          user: ReturnType<typeof userEvent.setup>,
        ) => Promise<void>;
        afterFirstClick: (
          view: ReturnType<typeof renderWithProviders>,
        ) => Promise<void>;
        secondClick?: (
          view: ReturnType<typeof renderWithProviders>,
          user: ReturnType<typeof userEvent.setup>,
        ) => Promise<void>;
        afterSecondClick: (
          view: ReturnType<typeof renderWithProviders>,
        ) => Promise<void>;
      };
    } = {},
  ) {
    if (!options.originalHostRemoved && !options.environmentSuite) {
      withLegacyQuickCompareHost();
    }
    if (routeAnchor) {
      const originalQuery = useQueryMock.getMockImplementation();
      useQueryMock.mockImplementation((name: string, args: unknown) => {
        if (
          name === "testSuites:getTestIteration" &&
          typeof args === "object" &&
          args !== null &&
          (args as { iterationId?: string }).iterationId === routeAnchor._id
        ) {
          return routeAnchor;
        }
        return originalQuery?.(name, args);
      });
      window.history.replaceState(
        {
          quickRunIterationId: routeAnchor._id,
          quickRunExecutionSummaries: options.routeExecutionSummaries ?? [
            {
              iterationId: routeAnchor._id,
              modelValue: "openai/gpt-4",
              summary: summarizeIteration(routeAnchor),
            },
          ],
        },
        "",
        `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${routeAnchor._id}`,
      );
    }
    const user = userEvent.setup();
    streamEvalTestCaseMock.mockImplementation(
      async (
        request: {
          model: string;
          provider: string;
          compareRunId?: string;
        },
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
      ) => {
        const iteration = makeCompletedIteration({
          id: `iter-${request.model}`,
          durationMs: 900,
          tokensUsed: 90,
          toolCallCount: 1,
          provider: request.provider,
          model: request.model,
          compareRunId: request.compareRunId,
        });
        const executionSummary = summariesByModel[request.model];
        if (!executionSummary) {
          throw new Error(`Missing execution summary for ${request.model}`);
        }
        await options.completionGate;
        onEvent({
          type: "complete",
          iterationId: iteration._id,
          iteration,
          executionSummary,
        });
      },
    );
    activeCaseDoc = options.caseDoc ?? threeModelCompareCase;
    const view = renderWithProviders(
      <TestTemplateEditor
        suiteIterations={options.initialIterations ?? [routeAnchor ?? baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={options.connectedServerNames ?? new Set(["srv"])}
        projectId={options.projectId ?? null}
        availableModels={options.availableModels ?? compareAvailableModels}
        outOfCreditsReason={options.outOfCreditsReason}
        ensureServersReady={options.ensureServersReady}
        openCompareFromRoute={options.openCompareFromRoute}
        openCompareIterationId={routeAnchor?._id}
        onSelectTab={options.onSelectTab}
      />,
    );
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", {
          name: /run compare|quick run|retry all/i,
        }),
      ).not.toHaveLength(0);
    });
    if (!options.startWithoutRun) {
      const compareButton = screen.queryByRole("button", {
        name: /run compare|quick run/i,
      });
      const retryAllButton = () =>
        screen.getAllByRole("button", { name: /retry all/i })[0]!;
      const launchesDuringPreparation = options.doubleClickDuringPreparation;
      if (launchesDuringPreparation?.firstClick) {
        await launchesDuringPreparation.firstClick(view, user);
      } else {
        await user.click(
          launchesDuringPreparation
            ? retryAllButton()
            : compareButton ?? retryAllButton(),
        );
      }
      if (launchesDuringPreparation) {
        await launchesDuringPreparation.afterFirstClick(view);
        if (launchesDuringPreparation.secondClick) {
          await launchesDuringPreparation.secondClick(view, user);
        } else {
          await user.click(retryAllButton());
        }
        await launchesDuringPreparation.afterSecondClick(view);
      }
      await waitFor(() => {
        expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(
          options.expectedStreamCount ?? activeCaseDoc.models?.length ?? 3,
        );
      });
      if (!options.completionGate) {
        await act(async () => {
          await Promise.all(
            streamEvalTestCaseMock.mock.results.map((result) =>
              result.type === "return" ? result.value : undefined,
            ),
          );
        });
      }
    }
    return view;
  }

  function getLatestTraceViewerProps() {
    const lastCall = mockTraceViewer.mock.calls.at(-1)?.[0];
    expect(lastCall).toBeDefined();
    return lastCall as {
      trace?: { messages?: Array<{ content?: unknown }> } | null;
      forcedViewMode?: string;
      isLoading?: boolean;
      expectedToolCalls?: Array<{
        toolName: string;
        arguments: Record<string, unknown>;
      }>;
    };
  }

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    activeCaseDoc = caseDoc;
    vi.clearAllMocks();
    convexClientMock.query.mockResolvedValue(null);
    flagMock.mockReturnValue(false);
    dbUserReadyMock.mockReturnValue(false);
    useConvexAuthMock.isAuthenticated = false;
    useQueriesMock.mockReset();
    mockTraceViewer.mockReset();
    useMutationMock.mockImplementation((name: string) => {
      if (name === "testSuites:updateTestCase") {
        return updateTestCaseMutationMock;
      }
      return vi.fn();
    });
    getGuestBearerTokenMock.mockResolvedValue("guest-token");
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") {
        return [activeCaseDoc];
      }
      if (name === "testSuites:getTestSuite") {
        return {
          _id: "suite-1",
          environment: { servers: ["srv"] },
        };
      }
      if (name === "hostConfigsV2:getSuiteConfig") {
        // Returning `null` (vs `undefined`) lets the editor build a
        // baseline from `emptyHostConfigInputV2(...)`; `undefined` means
        // "still loading" and would suppress the header row entirely.
        return null;
      }
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null &&
        (args as { iterationId?: string }).iterationId === baseIteration._id
      ) {
        return baseIteration;
      }
      return undefined;
    });
    updateTestCaseMutationMock.mockResolvedValue(undefined);
    streamEvalTestCaseMock.mockImplementation(
      async (
        request: {
          model: string;
          provider: string;
          compareRunId?: string;
          namedHostId?: string;
        },
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
      ) => {
        const iterationId = `iter-${request.provider}-${request.model}`;
        const iteration: EvalIteration = {
          ...baseIteration,
          _id: iterationId,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          startedAt: Date.now(),
          suiteRunId: undefined,
          executionVenue: "hosted",
          metadata: request.compareRunId
            ? {
                compareRunId: request.compareRunId,
                quickRunNamedHostId: request.namedHostId,
              }
            : undefined,
          testCaseSnapshot: {
            ...baseIteration.testCaseSnapshot!,
            provider: request.provider,
            model: request.model,
          },
        };
        onEvent({
          type: "complete",
          iterationId,
          iteration,
          executionSummary: summarizeIteration(iteration),
        });
      },
    );
  });

  it.each([false, undefined])(
    "hides recording while the flag is %s, including record drafts",
    async (flag) => {
      flagMock.mockReturnValue(flag);
      renderWithProviders(
        <TestTemplateEditor
          simpleCaseEditor
          suiteIterations={[]}
          suiteId="suite-1"
          selectedTestCaseId="draft:record"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={[]}
        />,
      );
      expect(
        await screen.findByRole("textbox", { name: "What does the user ask?" }),
      ).toBeVisible();
      expect(
        screen.queryByRole("button", { name: "Start recording" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Record", exact: true }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("live-recording-panel"),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", {
          name: "Add assertion or action",
          exact: true,
        }),
      ).toBeEnabled();
      expect(
        screen.getByRole("textbox", { name: "Expected outcome" }),
      ).toBeVisible();
    },
  );

  it.each([false, undefined, true])(
    "gates the legacy Record button when the flag is %s",
    async (flag) => {
      flagMock.mockReturnValue(flag);
      renderWithProviders(
        <TestTemplateEditor
          suiteIterations={[]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={[]}
        />,
      );
      expect(
        await screen.findByRole("heading", { name: "T", exact: true }),
      ).toBeVisible();
      const recordButton = screen.queryByRole("button", {
        name: "Record",
        exact: true,
      });
      if (flag === true) {
        expect(recordButton).toBeVisible();
      } else {
        expect(recordButton).not.toBeInTheDocument();
      }
    },
  );

  it("stops active recording when the flag turns off and ignores late captures", async () => {
    flagMock.mockReturnValue(true);
    const editor = () => (
      <TestTemplateEditor
        simpleCaseEditor
        suiteIterations={[]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[]}
      />
    );
    const { rerender } = renderWithProviders(editor());
    await userEvent.click(
      await screen.findByRole("button", { name: "Start recording" }),
    );
    expect(await screen.findByTestId("live-recording-panel")).toBeVisible();
    const oldRecorder = mockLiveRecorder.mock.calls.at(-1)?.[0].recorder;
    flagMock.mockReturnValue(false);
    rerender(
      <PreferencesStoreProvider
        themeMode="light"
        themePreset="default"
        hostStyle="claude"
      >
        {editor()}
      </PreferencesStoreProvider>,
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId("live-recording-panel"),
      ).not.toBeInTheDocument(),
    );
    act(() =>
      oldRecorder.onRecorderStep({
        promptIndex: 0,
        toolName: "browse-store",
        toolCallId: "late-call",
        step: { kind: "click", target: { testId: "late-button" } },
      }),
    );
    expect(screen.queryByText("Interact")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Start recording" }),
    ).not.toBeInTheDocument();
  });

  it("starts recording after viewing history, saves captured actions, and stops on close", async () => {
    flagMock.mockReturnValue(true);
    renderWithProviders(
      <TestTemplateEditor
        simpleCaseEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[{ provider: "openai", model: "gpt-4", label: "GPT-4" } as any]}
      />,
    );
    await userEvent.click((await screen.findAllByTestId("case-run-row"))[0]);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByRole("button", { name: "Start recording" }));
    expect(await screen.findByRole("dialog", { name: "Record interactions" })).toBeVisible();
    expect(screen.getByTestId("live-recording-panel")).toHaveTextContent("Q");
    await userEvent.click(screen.getByRole("button", { name: "Record a category click" }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: "Start recording" })).toBeEnabled();
    expect(screen.getByText("Interact")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
    await waitFor(() => expect(updateTestCaseMutationMock).toHaveBeenCalled());
    expect(updateTestCaseMutationMock.mock.calls.at(-1)?.[0].steps).toEqual(
      expect.arrayContaining([expect.objectContaining({
        kind: "interact",
        toolName: "browse-store",
        action: { kind: "click", target: { role: { role: "button", name: "Electronics" } } },
      })]),
    );
  });

  it("opens compare run mode when the route requests run view", async () => {
    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
        openCompareFromRoute
      />,
    );

    await waitFor(() => {
      expect(screen.queryByText("No compare run yet")).not.toBeInTheDocument();
    });

    expect(
      screen.getByRole("button", { name: /retry all/i }),
    ).toBeInTheDocument();
  });

  it("runs compare cases with servers from host attachments", async () => {
    const user = userEvent.setup();

    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") {
        return [activeCaseDoc];
      }
      if (name === "testSuites:getTestSuite") {
        return {
          _id: "suite-1",
          hostAttachments: [
            {
              namedHostId: "host-1",
              hostName: "Host",
              resolvedServerNames: ["srv"],
            },
          ],
        };
      }
      if (name === "hostConfigsV2:getSuiteConfig") {
        return null;
      }
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null &&
        (args as { iterationId?: string }).iterationId === baseIteration._id
      ) {
        return baseIteration;
      }
      return undefined;
    });

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /run$/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run$/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    });

    expect(streamEvalTestCaseMock.mock.calls[0]?.[0]).toMatchObject({
      serverIds: ["srv"],
      namedHostId: "host-1",
    });
  });

  it("runs compare cases with the selected attached host", async () => {
    const user = userEvent.setup();

    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") {
        return [activeCaseDoc];
      }
      if (name === "testSuites:getTestSuite") {
        return {
          _id: "suite-1",
          hostAttachments: [
            {
              namedHostId: "host-1",
              hostName: "MCPJam",
              resolvedServerNames: ["srv-a"],
            },
            {
              namedHostId: "host-2",
              hostName: "Claude",
              resolvedServerNames: ["srv-b"],
            },
          ],
        };
      }
      if (name === "hostConfigsV2:getSuiteConfig") {
        return null;
      }
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null &&
        (args as { iterationId?: string }).iterationId === baseIteration._id
      ) {
        return baseIteration;
      }
      return undefined;
    });

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv-a", "srv-b"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
    );

    const hostSelect = await screen.findByLabelText("Client for the next run");
    expect(hostSelect).toHaveValue("host-1");

    await user.selectOptions(hostSelect, "host-2");
    await user.click(screen.getByRole("button", { name: /run$/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    });

    expect(streamEvalTestCaseMock.mock.calls[0]?.[0]).toMatchObject({
      serverIds: ["srv-b"],
      namedHostId: "host-2",
    });
  });

  it("shows the suite's default host read-only (no picker) when there are no attachments, and runs hostless-free", async () => {
    const user = userEvent.setup();

    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") {
        return [activeCaseDoc];
      }
      if (name === "testSuites:getTestSuite") {
        // Attachment-less suite: servers come from the legacy environment list.
        return {
          _id: "suite-1",
          environment: { servers: ["srv"] },
        };
      }
      if (name === "hostConfigsV2:getSuiteConfig") {
        // No v2 config written → the chip falls back to the MCPJam default.
        return null;
      }
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null &&
        (args as { iterationId?: string }).iterationId === baseIteration._id
      ) {
        return baseIteration;
      }
      return undefined;
    });

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
    );

    // The host is shown read-only as "MCPJam" — never an empty/hostless state,
    // and there is no "Suite default" pseudo-option.
    const hostLabel = await screen.findByLabelText("Client for the next run");
    expect(hostLabel).toHaveTextContent(/MCPJam/i);
    expect(hostLabel.querySelector("select")).toBeNull();
    expect(screen.queryByText(/Suite default/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /run$/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    });

    // No namedHostId is sent; the server resolves the suite's own host config
    // (defaulting to MCPJam) rather than running hostless.
    const request = streamEvalTestCaseMock.mock.calls[0]?.[0];
    expect(request).toMatchObject({ serverIds: ["srv"] });
    expect(request?.namedHostId).toBeUndefined();
  });

  it("shows live compare results after Run switches the route into compare mode", async () => {
    const user = userEvent.setup();

    function RoutedEditor() {
      const [openCompare, setOpenCompare] = useState(false);
      return (
        <TestTemplateEditor
          suiteIterations={[baseIteration]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={[
            {
              provider: "openai",
              model: "gpt-4",
              label: "GPT-4",
            } as any,
          ]}
          openCompareFromRoute={openCompare}
          onSelectTab={(tab) => setOpenCompare(tab === "runs")}
        />
      );
    }

    renderWithProviders(<RoutedEditor />);

    await user.click(screen.getByRole("button", { name: /run$/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(screen.queryByText("Loading results...")).not.toBeInTheDocument();
      expect(screen.getByTestId("compare-run-chat-surface")).toHaveTextContent(
        "iter-openai-gpt-4",
      );
    });
  });

  it("stops a streaming run without crashing the finished-model count", async () => {
    const user = userEvent.setup();
    const messageToast = vi.spyOn(toast, "message");
    let streamSignal: AbortSignal | undefined;
    streamEvalTestCaseMock.mockImplementation(
      (
        _request: unknown,
        onEvent: (event: { type: "text_delta"; content: string }) => void,
        signal: AbortSignal,
      ) => {
        streamSignal = signal;
        return new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            // A chunk lands right as the stream aborts (outside the click's
            // act), so React still has a queued update when the cancelled
            // record is built and defers that updater.
            queueMicrotask(() => {
              onEvent({ type: "text_delta", content: "late chunk" });
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        });
      },
    );

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
    );

    await user.click(screen.getByRole("button", { name: /run$/i }));
    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    });
    await user.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(streamSignal?.aborted).toBe(true);

    await waitFor(() => {
      expect(messageToast).toHaveBeenCalledWith("Compare run stopped.");
    });
  });

  it("shows a loading spinner instead of config UI while route-open compare data is unresolved", async () => {
    // Iterations are now a prop, not a query — the remaining loading gates
    // are `testCases === undefined`, the init ref mismatch, and the route
    // anchor iteration. Withholding `testSuites:listTestCases` drives the
    // spinner here; once that query resolves the route can settle.
    let queriesReady = false;
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (!queriesReady) {
        if (name === "testSuites:listTestCases") {
          return undefined;
        }
        if (name === "testSuites:getTestSuite") {
          return {
            _id: "suite-1",
            environment: { servers: ["srv"] },
          };
        }
        return undefined;
      }

      if (name === "testSuites:listTestCases") {
        return [activeCaseDoc];
      }
      if (name === "testSuites:getTestSuite") {
        return {
          _id: "suite-1",
          environment: { servers: ["srv"] },
        };
      }
      if (name === "hostConfigsV2:getSuiteConfig") {
        return null;
      }
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null &&
        (args as { iterationId?: string }).iterationId === baseIteration._id
      ) {
        return baseIteration;
      }
      return undefined;
    });

    const view = renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
        openCompareFromRoute
      />,
    );

    expect(screen.getByText("Loading results...")).toBeInTheDocument();
    expect(screen.queryByLabelText("Expected outcome")).not.toBeInTheDocument();

    queriesReady = true;
    view.rerender(
      <PreferencesStoreProvider themeMode="light" themePreset="default">
        <TestTemplateEditor
          suiteIterations={[baseIteration]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={[
            {
              provider: "openai",
              model: "gpt-4",
              label: "GPT-4",
            } as any,
          ]}
          openCompareFromRoute
        />
      </PreferencesStoreProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /retry all/i }),
      ).toBeInTheDocument();
    });
  });

  it("prefers the explicitly selected iteration over newer historical compare data", async () => {
    const clickedIteration: EvalIteration = {
      ...baseIteration,
      _id: "iter-clicked",
      suiteRunId: "run-clicked",
      result: "failed",
      updatedAt: Date.now() - 2_000,
    };
    const newerQuickIteration: EvalIteration = {
      ...baseIteration,
      _id: "iter-newer-quick",
      suiteRunId: undefined,
      updatedAt: Date.now() - 500,
      metadata: { compareRunId: "cmp-newer" },
    };

    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") {
        return [{ ...caseDoc, lastMessageRun: clickedIteration._id }];
      }
      if (name === "testSuites:getTestSuite") {
        return {
          _id: "suite-1",
          environment: { servers: ["srv"] },
        };
      }
      if (name === "hostConfigsV2:getSuiteConfig") {
        return null;
      }
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null
      ) {
        const iterationId = (args as { iterationId?: string }).iterationId;
        if (iterationId === clickedIteration._id) {
          return clickedIteration;
        }
      }
      return undefined;
    });

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[newerQuickIteration, clickedIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
        openCompareFromRoute
        openCompareIterationId={clickedIteration._id}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("compare-run-chat-surface")).toHaveAttribute(
        "data-iteration",
        clickedIteration._id,
      );
    });
  });

  it("applies buffered Quick aggregate state to the primary Compare row", async () => {
    const quickIteration: EvalIteration = {
      ...baseIteration,
      _id: "iter-buffered-quick",
      suiteRunId: undefined,
      result: "passed",
    };
    const errorMessage =
      "Couldn't complete 1 iteration. Check the case history.";
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") {
        return [{ ...caseDoc, lastMessageRun: quickIteration._id }];
      }
      if (name === "testSuites:getTestSuite") {
        return { _id: "suite-1", environment: { servers: ["srv"] } };
      }
      if (name === "hostConfigsV2:getSuiteConfig") return null;
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null &&
        (args as { iterationId?: string }).iterationId === quickIteration._id
      ) {
        return quickIteration;
      }
      return undefined;
    });
    window.history.replaceState(
      {
        quickRunIterationId: quickIteration._id,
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
        quickRunExecutionMessage: errorMessage,
      },
      "",
      "/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=iter-buffered-quick",
    );

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[quickIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
        openCompareFromRoute
        openCompareIterationId={quickIteration._id}
      />,
    );

    const card = getCompareCard("GPT-4");
    await waitFor(() => {
      expect(within(card).getByLabelText("Failed")).toBeInTheDocument();
      expect(within(card).getByRole("alert")).toHaveTextContent(errorMessage);
    });
    expect(within(card).queryByLabelText("Passed")).not.toBeInTheDocument();
  });

  it("renders the flat step-list editor for a single-turn case", async () => {
    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
        onExportDraft={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("User prompt")).toBeInTheDocument();
    });

    expect(screen.getByText("Steps")).toBeInTheDocument();
    expect(screen.queryByText("Prompt steps")).not.toBeInTheDocument();
  });

  it("renders the simple form for a single-turn case on the Evaluate surface", async () => {
    renderWithProviders(
      <TestTemplateEditor
        simpleCaseEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
        onExportDraft={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    expect(screen.getByText("User prompt")).toBeInTheDocument();
    expect(
      screen.getByLabelText("What does the user ask?"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Expected outcome")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set up SDK" })).toBeNull();
  });

  it("keeps a multi-turn case in the workspace and lists what the form cannot author", async () => {
    activeCaseDoc = {
      ...caseDoc,
      isNegativeTest: false,
      steps: [
        { id: "p1", kind: "prompt", prompt: "first" },
        { id: "p2", kind: "prompt", prompt: "second" },
      ],
    };
    renderWithProviders(
      <TestTemplateEditor
        simpleCaseEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
        onExportDraft={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    expect(screen.getByTestId("case-workspace")).toBeInTheDocument();
    expect(screen.getAllByTestId("spine-action-row")).toHaveLength(2);
    expect(screen.getByLabelText("Prompt for step 2")).toHaveValue("second");
  });

  /**
   * The shape every CLI- and SDK-authored case has: checks stored as assert
   * steps, no `toolCalledWith`. The editor used to READ that as "expects no
   * tools" and save it as a negative test, which then failed on the route.
   */
  const goldenCaseDoc = {
    ...caseDoc,
    isNegativeTest: false,
    steps: [
      { id: "s1", kind: "prompt", prompt: "Who am I signed in as?" },
      {
        id: "a1",
        kind: "assert",
        assertion: { type: "firstToolWas", toolName: "get_me" },
      },
      {
        id: "a2",
        kind: "assert",
        assertion: {
          type: "responseContains",
          needle: "marcelo@mcpjam.com",
        },
      },
      { id: "a3", kind: "assert", assertion: { type: "noToolErrors" } },
    ],
  };

  const goldenCaseEditor = (props: Record<string, unknown> = {}) => (
    <TestTemplateEditor
      simpleCaseEditor
      suiteIterations={[]}
      suiteId="suite-1"
      selectedTestCaseId="case-1"
      connectedServerNames={new Set(["srv"])}
      projectId={null}
      availableModels={[{ provider: "openai", model: "gpt-4", label: "GPT-4" } as any]}
      {...props}
    />
  );
  const renderGoldenCase = (props: Record<string, unknown> = {}) =>
    renderWithProviders(goldenCaseEditor(props));

  it.each([false, true])(
    "keeps the quick-run header estimate outside the workspace: workspace=%s",
    async (simpleCaseEditor) => {
      activeCaseDoc = { ...goldenCaseDoc, runs: 7 };
      renderGoldenCase({ simpleCaseEditor });
      await screen.findByRole("button", {
        name: simpleCaseEditor ? "Run" : "Quick Run",
      });
      if (simpleCaseEditor) {
        expect(screen.queryByTestId("quick-case-cost-estimate")).toBeNull();
      } else {
        expect(screen.getByTestId("quick-case-cost-estimate")).toHaveTextContent(
          "7",
        );
        fireEvent.change(screen.getByLabelText("Iterations for the next run"), {
          target: { value: "3" },
        });
        expect(screen.getByTestId("quick-case-cost-estimate")).toHaveTextContent(
          "3",
        );
      }
    },
  );

  it("uses the parent launch data while its suite query is loading, including client names", async () => {
    const user = userEvent.setup();
    activeCaseDoc = goldenCaseDoc;
    const original = useQueryMock.getMockImplementation()!;
    useQueryMock.mockImplementation((name: string, args: unknown) =>
      name === "testSuites:getTestSuite" ? undefined : original(name, args));
    const onRunCase = vi.fn();
    renderGoldenCase({ onRunCase, launchReview: {
      suite: { _id: "suite-1", environment: { servers: ["srv"] }, environmentIds: ["env-1"] },
      environments: [{ environmentId: "env-1", hostId: "client-a1b2c3", modelId: "sonnet" }],
      hostNamesById: new Map([["client-a1b2c3", "Claude"]]),
    } });
    await user.click(await screen.findByRole("button", { name: "Run" }));
    expect(screen.getByTestId("case-run-client-names")).toHaveTextContent("Claude");
    expect(screen.getByTestId("suite-run-cases")).toHaveTextContent('["case-1"]');
    await user.click(screen.getByRole("button", { name: "Run test case" }));
    expect(onRunCase).toHaveBeenCalledWith("case-1", expect.objectContaining({
      suiteOverride: expect.objectContaining({ _id: "suite-1" }), throwOnFailure: true,
    }));
    expect(streamEvalTestCaseMock).not.toHaveBeenCalled();
  });

  it("waits for suite launch data instead of opening quick run", async () => {
    activeCaseDoc = goldenCaseDoc;
    const original = useQueryMock.getMockImplementation()!;
    useQueryMock.mockImplementation((name: string, args: unknown) =>
      name === "testSuites:getTestSuite" ? undefined : original(name, args));
    renderGoldenCase({ onRunCase: vi.fn() });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Run" }));
    expect(screen.queryByRole("dialog", { name: "Set up run" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run test case" })).toBeNull();
    expect(streamEvalTestCaseMock).not.toHaveBeenCalled();
  });

  it.each(["Eval iteration limit reached.", "Cloud sandboxes are unavailable."])(
    "passes the shared block to case setup and refuses its launch: %s", async (evalRunsDisabledReason) => {
      const user = userEvent.setup();
      activeCaseDoc = goldenCaseDoc;
      const onRunCase = vi.fn();
      renderGoldenCase({ onRunCase, evalRunsDisabledReason });
      await user.click(await screen.findByRole("button", { name: "Run" }));
      expect(screen.getByTestId("case-run-block")).toHaveTextContent(evalRunsDisabledReason);
      // The mock intentionally calls onStart even while blocked to exercise the callback guard.
      await user.click(screen.getByRole("button", { name: "Run test case" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(evalRunsDisabledReason);
      expect(onRunCase).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog", { name: "Set up run" })).toBeVisible();
    },
  );

  it.each([false, true])("launches case setup through the suite's ephemeral launcher with observeFirst=%s", async (observeFirst) => {
    const user = userEvent.setup();
    activeCaseDoc = goldenCaseDoc;
    const onRunCase = vi.fn();
    renderGoldenCase({ onRunCase, observeFirst });
    await user.click(await screen.findByRole("button", { name: "Run" }));
    expect(screen.getByTestId("suite-run-cases")).toHaveTextContent('["case-1"]');
    await user.click(screen.getByRole("button", { name: "Run test case" }));
    expect(onRunCase).toHaveBeenCalledWith("case-1", {
      iterationOverride: 3, ephemeralEnvironment: true, throwOnFailure: true,
      skipJudge: false,
      suiteOverride: expect.objectContaining({ _id: "suite-1", environmentIds: ["one-run", "second-client"] }),
    });
    expect(streamEvalTestCaseMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Set up run" })).toBeNull();
  });

  it("keeps setup open and refuses a launch when a check field becomes invalid", async () => {
    const user = userEvent.setup();
    activeCaseDoc = {
      ...goldenCaseDoc,
      steps: [
        ...goldenCaseDoc.steps,
        {
          id: "tool-arguments",
          kind: "assert",
          assertion: {
            type: "toolCalledWith",
            toolName: "get_me",
            args: { args: {}, argumentMatching: "partial" },
          },
        },
      ],
    };
    const onRunCase = vi.fn();
    renderGoldenCase({ onRunCase });
    await user.click(await screen.findByRole("button", { name: "Run" }));
    await user.click(screen.getByRole("switch", { name: "Use raw JSON editor" }));
    fireEvent.change(screen.getByLabelText("Arguments"), {
      target: { value: '{"unfinished":' },
    });
    await user.click(screen.getByRole("button", { name: "Run test case" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Complete the highlighted fields before running.",
    );
    expect(onRunCase).not.toHaveBeenCalled();
    expect(updateTestCaseMutationMock).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Set up run" })).toBeVisible();
  });

  it("saves case edits before an ephemeral suite launch and keeps launch errors visible", async () => {
    const user = userEvent.setup();
    activeCaseDoc = goldenCaseDoc;
    const onRunCase = vi.fn().mockRejectedValue(new Error("Client is disconnected"));
    renderGoldenCase({ onRunCase, observeFirst: true });
    const prompt = await screen.findByLabelText("What does the user ask?");
    await user.clear(prompt);
    await user.type(prompt, "Find my current account");
    await user.click(screen.getByRole("button", { name: "Run" }));
    await user.click(screen.getByRole("button", { name: "Run test case" }));
    await screen.findByText("Client is disconnected");
    expect(updateTestCaseMutationMock).toHaveBeenCalled();
    expect(updateTestCaseMutationMock.mock.invocationCallOrder[0]).toBeLessThan(onRunCase.mock.invocationCallOrder[0]);
    expect(screen.getByRole("dialog", { name: "Set up run" })).toBeVisible();
  });

  it.each([
    { source: "recent blob", trace: { blob: "trace-blob" } },
    { source: "recent chat", trace: { chatSessionId: "trace-chat" } },
    { source: "route anchor", trace: { blob: "trace-blob" } },
    { source: "last saved", trace: { blob: "trace-blob" } },
    { source: "traceless anchor", trace: {} },
    { source: "no trace", trace: {} },
  ])("hydrates the displayed run for $source", async ({ source, trace }) => {
    const newest = { ...baseIteration, suiteRunId: "newest-run" };
    const traced = {
      ...baseIteration,
      _id: "traced-iteration",
      suiteRunId: "traced-run",
      ...trace,
    } as EvalIteration;
    activeCaseDoc = {
      ...goldenCaseDoc,
      lastMessageRun: source === "last saved" ? traced._id : undefined,
    } as any;
    const query = useQueryMock.getMockImplementation()!;
    useQueryMock.mockImplementation((name: string, args: any) =>
      name === "testSuites:getTestIteration" && args?.iterationId === traced._id
        ? traced
        : query(name, args),
    );
    const olderTraced = {
      ...baseIteration,
      _id: "older-traced",
      suiteRunId: "older-run",
      blob: "older-blob",
    };
    renderGoldenCase({
      suiteIterations: source.startsWith("recent")
        ? [newest, traced, olderTraced]
        : source.endsWith("anchor")
          ? [newest, olderTraced]
          : [newest],
      ...(source.endsWith("anchor")
        ? { openCompareIterationId: traced._id }
        : {}),
    });
    await screen.findByTestId("case-spine");
    expect(lastSelectedRunQuery()).toMatchObject({
      selectedRun: {
        args: {
          runId:
            source === "no trace"
              ? "newest-run"
              : source === "traceless anchor"
                ? "older-run"
                : "traced-run",
        },
      },
    });
  });

  it("hydrates a replayed run before a newer trace-bearing run", async () => {
    activeCaseDoc = { ...goldenCaseDoc, lastMessageRun: undefined } as any;
    const newest = {
      ...baseIteration,
      suiteRunId: "newest-run",
      blob: "newest-blob",
    };
    const replayed = {
      ...baseIteration,
      _id: "replayed",
      suiteRunId: "replayed-run",
      blob: "replayed-blob",
    };
    const query = useQueryMock.getMockImplementation()!;
    useQueryMock.mockImplementation((name: string, args: any) =>
      name === "testSuites:getTestIteration" &&
      args?.iterationId === replayed._id
        ? replayed
        : query(name, args),
    );
    renderGoldenCase({
      observeFirst: true,
      suiteIterations: [newest, replayed],
    });
    expect(lastSelectedRunQuery()).toMatchObject({
      selectedRun: { args: { runId: "newest-run" } },
    });
    fireEvent.click((await screen.findAllByTestId("case-run-row"))[1]);
    await waitFor(() =>
      expect(lastSelectedRunQuery()).toMatchObject({
        selectedRun: { args: { runId: "replayed-run" } },
      }),
    );
  });

  it("reads a replayed traceless trial's own run for its stage results", async () => {
    // A timed-out trial has no trace, so it is not the traced detail run, but
    // it IS the trial on screen: its stage chain is keyed on its own run.
    activeCaseDoc = { ...goldenCaseDoc, lastMessageRun: undefined } as any;
    const newest = {
      ...baseIteration,
      suiteRunId: "newest-run",
      blob: "newest-blob",
    };
    const timedOut = {
      ...baseIteration,
      _id: "timed-out",
      suiteRunId: "timed-out-run",
    };
    const query = useQueryMock.getMockImplementation()!;
    useQueryMock.mockImplementation((name: string, args: any) =>
      name === "testSuites:getTestIteration" &&
      args?.iterationId === timedOut._id
        ? timedOut
        : query(name, args),
    );
    renderGoldenCase({
      observeFirst: true,
      suiteIterations: [newest, timedOut],
    });
    fireEvent.click((await screen.findAllByTestId("case-run-row"))[1]);
    await waitFor(() => {
      const runIds = useQueriesMock.mock.calls.map(
        (call) => call[0]?.selectedRun?.args?.runId,
      );
      expect(runIds).toContain("timed-out-run");
    });
    // The detail run is still the newest traced one.
    expect(lastSelectedRunQuery()).toMatchObject({
      selectedRun: { args: { runId: "newest-run" } },
    });
  });

  it("keeps every summary run's client label in the case editor Runs tab", async () => {
    activeCaseDoc = { ...goldenCaseDoc, lastMessageRun: undefined } as any;
    const user = userEvent.setup();
    const summaryRuns = ["ChatGPT", "Claude"].map((name, index) => ({
      _id: `summary-run-${index}`,
      suiteId: "suite-1",
      createdBy: "u1",
      runNumber: index + 1,
      configRevision: "rev",
      configSnapshot: {},
      status: "completed",
      createdAt: Date.now(),
      client: { name, hostStyle: name.toLowerCase(), source: "attached" },
    }));
    renderGoldenCase({
      simpleCaseEditor: false,
      suiteRuns: summaryRuns,
      suiteIterations: summaryRuns.map((run, index) => ({
        ...baseIteration,
        _id: `summary-it-${index}`,
        suiteRunId: run._id,
        trigger: "suite",
      })),
    });
    await user.click(await screen.findByRole("tab", { name: /Runs/ }));
    expect(await screen.findByText("ChatGPT")).toBeVisible();
    expect(screen.getByText("Claude")).toBeVisible();
  });

  it("refreshes an open case-history replay when its iteration gains a transcript", async () => {
    const user = userEvent.setup();
    activeCaseDoc = goldenCaseDoc;
    const runningIteration: EvalIteration = {
      ...baseIteration,
      _id: "iter-case-history",
      iterationNumber: 2,
      status: "running", result: "pending",
    };
    const completedIteration: EvalIteration = {
      ...runningIteration,
      status: "completed", result: "passed",
      chatSessionId: "chat-session-1",
    };
    reviewBlobAction.mockResolvedValue({
      messages: [{ role: "assistant", content: "Echoed e8470c961dab" }],
    });
    const view = renderWithProviders(
      goldenCaseEditor({ simpleCaseEditor: false, suiteIterations: [runningIteration] }),
    );

    await user.click(await screen.findByRole("tab", { name: /Runs/ }));
    await user.click(screen.getByText("#2", { exact: true }));
    view.rerender(
      <PreferencesStoreProvider
        themeMode="light"
        themePreset="default"
        hostStyle="claude"
      >
        {goldenCaseEditor({ simpleCaseEditor: false, suiteIterations: [completedIteration] })}
      </PreferencesStoreProvider>,
    );
    await waitFor(() => {
      expect(reviewBlobAction).toHaveBeenCalledWith({
        iterationId: runningIteration._id,
      });
      expect(getLatestTraceViewerProps().trace?.messages?.[0]?.content).toBe(
        "Echoed e8470c961dab",
      );
    });
    await user.click(
      await screen.findByRole("button", { name: "Raw", exact: true }),
    );
    const traceViewer = screen.getByTestId("mock-trace-viewer");
    expect(traceViewer).toHaveAttribute("data-view-mode", "raw");
    expect(traceViewer).toHaveAttribute(
      "data-first-message",
      "Echoed e8470c961dab",
    );
  });

  it("shows code-owned cases in the workspace without authoring controls", async () => {
    activeCaseDoc = { ...goldenCaseDoc, lastMessageRun: undefined } as any;
    renderGoldenCase({ readOnly: true });
    expect(await screen.findByText("Who am I signed in as?")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Configure test case evaluators/i }),
    ).toBeNull();
    for (const input of screen.getAllByRole("textbox")) {
      expect(input).toHaveAttribute("readonly");
    }
    expect(updateTestCaseMutationMock).not.toHaveBeenCalled();
  });

  it("keeps unsaved case edits while iteration evidence opens in the drawer", async () => {
    activeCaseDoc = { ...goldenCaseDoc, lastMessageRun: undefined } as any;
    const trial = {
      ...baseIteration,
      testCaseSnapshot: {
        ...baseIteration.testCaseSnapshot,
        steps: [
          { id: "captured", kind: "prompt", prompt: "Historical prompt" },
        ],
        expectedOutput: "Historical outcome",
      },
    } as EvalIteration;
    const query = useQueryMock.getMockImplementation()!;
    useQueryMock.mockImplementation((name: string, args: unknown) =>
      name === "testSuites:getTestIteration" ? trial : query(name, args),
    );
    renderGoldenCase({ observeFirst: true, suiteIterations: [trial] });
    const prompt = await screen.findByLabelText("What does the user ask?");
    fireEvent.change(prompt, { target: { value: "Unsaved current prompt" } });
    fireEvent.click((await screen.findAllByTestId("case-run-row"))[0]);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByTestId("case-workspace-inspect-strip")).toBeNull();
    expect(screen.queryByDisplayValue("Historical prompt")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close", exact: true }));
    expect(
      await screen.findByDisplayValue("Unsaved current prompt"),
    ).not.toHaveAttribute("readonly");
  });

  it("automatically saves judge overrides from the dedicated UVC page", async () => {
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase({ observeFirst: true, checksPage: true });
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Goal completion judge" }),
    );
    await waitFor(() => expect(updateTestCaseMutationMock).toHaveBeenCalled());
    expect(updateTestCaseMutationMock.mock.calls.at(-1)?.[0]).toMatchObject({
      judgeConfigOverride: { goalCompletion: { enabled: false } },
    });
    expect(screen.queryByTestId("case-workspace")).not.toBeInTheDocument();
  });

  it("saves rapid evaluator changes in order, including clearing the judge override", async () => {
    activeCaseDoc = goldenCaseDoc;
    let finishFirstSave!: () => void;
    updateTestCaseMutationMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFirstSave = resolve;
        }),
    );
    renderGoldenCase({ observeFirst: true, checksPage: true });
    const judge = await screen.findByRole("checkbox", {
      name: "Goal completion judge",
    });
    fireEvent.click(judge);
    await waitFor(() =>
      expect(updateTestCaseMutationMock).toHaveBeenCalledTimes(1),
    );
    fireEvent.click(judge);
    expect(updateTestCaseMutationMock).toHaveBeenCalledTimes(1);
    finishFirstSave();
    await waitFor(() =>
      expect(updateTestCaseMutationMock).toHaveBeenCalledTimes(2),
    );
    expect(updateTestCaseMutationMock.mock.calls[1][0]).toMatchObject({
      judgeConfigOverride: null,
    });
  });

  it("keeps a failed autosave visible and includes it in the next edit", async () => {
    activeCaseDoc = goldenCaseDoc;
    updateTestCaseMutationMock.mockRejectedValueOnce(new Error("Offline"));
    renderGoldenCase({ observeFirst: true, checksPage: true });
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Goal completion judge" }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "could not be saved",
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Goal completion judge" }),
    );
    await waitFor(() =>
      expect(updateTestCaseMutationMock).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(screen.queryByRole("status")).not.toBeInTheDocument(),
    );
    expect(updateTestCaseMutationMock.mock.calls[1][0]).toMatchObject({
      judgeConfigOverride: null,
    });
  });

  it.each(["switch", "unmount"])(
    "invalidates a previous case's Retry action on %s",
    async (transition) => {
      activeCaseDoc = goldenCaseDoc;
      const errorToast = vi.spyOn(toast, "error");
      updateTestCaseMutationMock.mockRejectedValueOnce(new Error("Offline"));
      function CaseSwitcher() {
        const [caseId, setCaseId] = useState("case-1");
        return (
          <>
            <button
              onClick={() => {
                activeCaseDoc = { ...goldenCaseDoc, _id: "case-2" };
                setCaseId("case-2");
              }}
            >
              Switch case
            </button>
            <TestTemplateEditor
              simpleCaseEditor
              observeFirst
              checksPage
              suiteIterations={[]}
              suiteId="suite-1"
              selectedTestCaseId={caseId}
              connectedServerNames={new Set(["srv"])}
              projectId={null}
              availableModels={[]}
            />
          </>
        );
      }
      const view = renderWithProviders(<CaseSwitcher />);
      try {
        fireEvent.click(
          await screen.findByRole("checkbox", {
            name: "Goal completion judge",
          }),
        );
        await screen.findByText(
          "Changes could not be saved. Edit again or retry.",
        );
        const action = errorToast.mock.calls.at(-1)?.[1]?.action;
        expect(action).toMatchObject({ label: "Retry" });
        const retry = (action as { onClick: (event: unknown) => void }).onClick;
        if (transition === "switch") {
          fireEvent.click(screen.getByRole("button", { name: "Switch case" }));
          expect(screen.queryByRole("status")).not.toBeInTheDocument();
        } else {
          view.unmount();
        }
        await act(async () => {
          retry({});
        });
        expect(updateTestCaseMutationMock).toHaveBeenCalledTimes(1);
      } finally {
        errorToast.mockRestore();
      }
    },
  );

  it("does not autosave unfinished assertion fields", async () => {
    activeCaseDoc = {
      ...goldenCaseDoc,
      predicates: {
        mode: "extend",
        list: [{ type: "toolLatencyUnder", ms: -1 }],
      },
    };
    renderGoldenCase({ observeFirst: true, checksPage: true });
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Goal completion judge" }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Complete the assertion fields",
    );
    expect(updateTestCaseMutationMock).not.toHaveBeenCalled();
  });

  it("Run test case saves the latest keystrokes", async () => {
    const user = userEvent.setup();
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase({ observeFirst: true });
    const prompt = await screen.findByLabelText("What does the user ask?");
    fireEvent.change(prompt, { target: { value: "Intermediate prompt" } });
    fireEvent.change(prompt, {
      target: { value: "Final prompt to actually run" },
    });
    await user.click(screen.getByRole("button", { name: "Run" }));
    await user.click(screen.getByRole("button", { name: "Run test case" }));
    await waitFor(() => expect(streamEvalTestCaseMock).toHaveBeenCalled());
    expect(
      updateTestCaseMutationMock.mock.calls.at(-1)?.[0].steps[0].prompt,
    ).toBe("Final prompt to actually run");
  });

  it("Run test case stays disabled when the case would not save", async () => {
    const user = userEvent.setup();
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase({ observeFirst: true });
    const prompt = await screen.findByLabelText("What does the user ask?");
    fireEvent.change(prompt, { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(
      screen.getByRole("button", { name: "Run test case" }),
    ).toBeDisabled();
    expect(updateTestCaseMutationMock).not.toHaveBeenCalled();
    expect(streamEvalTestCaseMock).not.toHaveBeenCalled();
  });

  it("mounts the new layout by default without a feature flag", async () => {
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase();
    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("simple-case-form")).not.toBeInTheDocument();
  });

  it("mounts the SPINE when the surface passes observeFirst", async () => {
    // The prop is threaded from `EvaluateTab` through `SuiteIterationsView`;
    // this pins the last hop. Without it the spine is unreachable dead code —
    // which is exactly what shipped until a screenshot showed the old page.
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase({ observeFirst: true });
    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("simple-case-form")).not.toBeInTheDocument();
    // And the surfaces it replaces are gone with it.
    expect(
      screen.queryByTestId("case-pass-criteria-toggle"),
    ).not.toBeInTheDocument();
    expect(screen.getAllByTestId("spine-action-row").length).toBeGreaterThan(0);
    const defaultChecks = screen.getByRole("button", {
      name: "Configure test case evaluators",
    });
    expect(screen.getByTestId("case-spine")).not.toContainElement(
      defaultChecks,
    );
    expect(defaultChecks.parentElement).toContainElement(
      screen.getByRole("button", { name: "Run" }),
    );
  });

  it("deletes the open case from the header, after confirming", async () => {
    activeCaseDoc = goldenCaseDoc;
    const onDeleteCase = vi.fn().mockResolvedValue(undefined);
    renderGoldenCase({ observeFirst: true, onDeleteCase });

    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Delete test case" }),
    );
    await user.click(screen.getByTestId("case-header-delete-confirm"));

    await waitFor(() => {
      expect(onDeleteCase).toHaveBeenCalledWith("case-1");
    });
  });

  it("offers no header delete when the surface passes no handler", async () => {
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase({ observeFirst: true });
    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("case-header-delete")).not.toBeInTheDocument();
  });

  it("shows a step-authored case in the workspace and leaves its flag alone", async () => {
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase();

    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    expect(
      screen
        .getAllByTestId("case-scorecard-row")
        .filter((row) => row.getAttribute("data-provenance") === "step"),
    ).toHaveLength(3);
    expect(screen.queryByTestId("case-route-row")).toBeNull();
    // Opening a case must not make it dirty: Save appears only on a change.
    expect(screen.queryAllByRole("button", { name: /^save/i })).toHaveLength(0);
    expect(updateTestCaseMutationMock).not.toHaveBeenCalled();
  });

  it("saves a step-authored case as POSITIVE, not as a negative test", async () => {
    const user = userEvent.setup();
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase();

    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    await user.click(
      screen.getByRole("button", {
        name: "Edit Response contains…",
      }),
    );
    await user.type(screen.getByLabelText("Text"), "!");
    await user.click(screen.getAllByRole("button", { name: /save/i })[0]!);

    await waitFor(() => {
      expect(updateTestCaseMutationMock).toHaveBeenCalled();
    });
    const payload = updateTestCaseMutationMock.mock.calls.at(-1)?.[0];
    expect(payload).toMatchObject({ isNegativeTest: false });
    // The checks stay steps, in order, with their ids — never rewritten into
    // case predicates, which grade at a different point in the run.
    expect(payload.steps.map((step: any) => step.id)).toEqual([
      "s1",
      "a1",
      "a2",
      "a3",
    ]);
    expect(payload.steps[2].assertion).toMatchObject({
      type: "responseContains",
      needle: "marcelo@mcpjam.com!",
    });
  });

  it.each([true, false])(
    "saves a case that stops failing on tool errors: workspace=%s",
    async (simpleCaseEditor) => {
      const user = userEvent.setup();
      activeCaseDoc = goldenCaseDoc;
      renderGoldenCase({ simpleCaseEditor });

      const toggle = await screen.findByRole("switch", {
        name: "Fail this case when a tool call returns an error",
      });
      expect(toggle).toBeChecked();
      await user.click(toggle);
      await user.click(screen.getAllByRole("button", { name: /save/i })[0]!);

      await waitFor(() => {
        expect(updateTestCaseMutationMock).toHaveBeenCalled();
      });
      expect(
        updateTestCaseMutationMock.mock.calls.at(-1)?.[0].advancedConfig,
      ).toEqual({ failOnToolError: false });
    },
  );

  it("runs with the cleared tool error setting sent explicitly", async () => {
    // A run's case override falls back to the stored case when it carries no
    // `advancedConfig`, and a retry in the same session does not save first.
    const user = userEvent.setup();
    activeCaseDoc = {
      ...goldenCaseDoc,
      advancedConfig: { failOnToolError: false },
    };
    renderGoldenCase();

    await user.click(
      await screen.findByRole("switch", {
        name: "Fail this case when a tool call returns an error",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Run" }));
    await user.click(screen.getByRole("button", { name: "Run test case" }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalled();
    });
    expect(
      streamEvalTestCaseMock.mock.calls.at(-1)?.[0].testCaseOverrides
        .advancedConfig,
    ).toEqual({});
  });

  it("clears the tool error setting when it is turned back on", async () => {
    // The mutation keeps a field it is not sent, so the cleared setting has
    // to arrive as an empty object or the case would stay switched off.
    const user = userEvent.setup();
    activeCaseDoc = {
      ...goldenCaseDoc,
      advancedConfig: { failOnToolError: false },
    };
    renderGoldenCase();

    const toggle = await screen.findByRole("switch", {
      name: "Fail this case when a tool call returns an error",
    });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.click(screen.getAllByRole("button", { name: /save/i })[0]!);

    await waitFor(() => {
      expect(updateTestCaseMutationMock).toHaveBeenCalled();
    });
    expect(
      updateTestCaseMutationMock.mock.calls.at(-1)?.[0].advancedConfig,
    ).toEqual({});
  });

  it("saves the per-case judge opt-out", async () => {
    // The only per-case judge control the backend admits.
    const user = userEvent.setup();
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase();

    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    await user.click(
      screen.getByRole("switch", { name: "Skip the judge for this case" }),
    );
    await user.click(screen.getAllByRole("button", { name: /save/i })[0]!);

    await waitFor(() => {
      expect(updateTestCaseMutationMock).toHaveBeenCalled();
    });
    expect(updateTestCaseMutationMock.mock.calls.at(-1)?.[0]).toMatchObject({
      judgeConfigOverride: { goalCompletion: { enabled: false } },
    });
  });

  it("clears a stored judge opt-out with null, not by omitting it", async () => {
    // Omitting the field preserves it on the backend, so turning the switch
    // back off would look like it worked and change nothing.
    const user = userEvent.setup();
    activeCaseDoc = {
      ...goldenCaseDoc,
      judgeConfigOverride: { goalCompletion: { enabled: false } },
    };
    renderGoldenCase();

    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    const skip = screen.getByRole("switch", {
      name: "Skip the judge for this case",
    });
    expect(skip).toHaveAttribute("aria-checked", "true");
    await user.click(skip);
    await user.click(screen.getAllByRole("button", { name: /save/i })[0]!);

    await waitFor(() => {
      expect(updateTestCaseMutationMock).toHaveBeenCalled();
    });
    expect(
      updateTestCaseMutationMock.mock.calls.at(-1)?.[0].judgeConfigOverride,
    ).toBeNull();
  });

  it("quick-runs a step-authored case with the negative flag off", async () => {
    const user = userEvent.setup();
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase();

    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Iterations" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(screen.getByRole("dialog", { name: "Set up run" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Run test case" }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalled();
    });
    const request = streamEvalTestCaseMock.mock.calls.at(-1)?.[0];
    expect(request.testCaseOverrides.isNegativeTest).toBe(false);
  });

  it("does not block a model-free render check behind the tool question", async () => {
    // A pinned `toolCall` case has no model turn, so the tool question does not
    // apply — and asking it anyway blocked Save on a shape the old page saved
    // fine. It also must not be relabelled negative: `isNegativeTest` stays
    // whatever the case already carried.
    activeCaseDoc = {
      ...caseDoc,
      isNegativeTest: false,
      steps: [
        {
          id: "call-1",
          kind: "toolCall",
          serverName: "srv",
          toolName: "render_widget",
          arguments: {},
        },
      ],
    } as typeof activeCaseDoc;
    const user = userEvent.setup();
    const onRunCase = vi.fn();
    renderGoldenCase({ onRunCase });

    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("simple-case-tools-unset"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("simple-case-route-locked")).toBeInTheDocument();

    expect(
      screen.getByText("Add an assertion to say what this case checks."),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(screen.getByTestId("case-run-block")).toHaveTextContent(
      "Add an assertion to say what this case checks.",
    );
    await user.click(screen.getByRole("button", { name: "Run test case" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Add an assertion to say what this case checks.",
    );
    expect(onRunCase).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("Expected outcome"), "renders");
    await user.click(screen.getAllByRole("button", { name: /^save/i })[0]!);
    await waitFor(() => {
      expect(updateTestCaseMutationMock).toHaveBeenCalled();
    });
    expect(updateTestCaseMutationMock.mock.calls.at(-1)?.[0]).toMatchObject({
      isNegativeTest: false,
    });
  });

  it("saves a no-tool simple case as a negative test", async () => {
    const user = userEvent.setup();
    activeCaseDoc = {
      ...caseDoc,
      isNegativeTest: false,
      steps: [
        { id: "turn-1", kind: "prompt", prompt: "Find the latest incidents" },
        {
          id: "a1",
          kind: "assert",
          assertion: {
            type: "toolCalledWith",
            toolName: "list_incidents",
            args: { args: {} },
          },
        },
      ],
    };
    renderWithProviders(
      <TestTemplateEditor
        simpleCaseEditor
        suiteIterations={[]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    await user.click(
      screen.getByRole("button", {
        name: "Add assertion or action",
        exact: true,
      }),
    );
    await user.click(screen.getByTestId("add-step-item-route:noTools"));
    await user.click(screen.getAllByRole("button", { name: /save/i })[0]!);
    await waitFor(() => {
      expect(updateTestCaseMutationMock).toHaveBeenCalled();
    });
    expect(updateTestCaseMutationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        isNegativeTest: true,
        expectedToolCalls: [],
      }),
    );
  });

  it("saves the exact-order assertion using the existing strict matcher", async () => {
    const user = userEvent.setup();
    activeCaseDoc = {
      ...caseDoc,
      isNegativeTest: false,
      steps: [
        { id: "p", kind: "prompt", prompt: "Find the incidents" },
        {
          id: "a",
          kind: "assert",
          assertion: {
            type: "toolCalledWith",
            toolName: "list_incidents",
            args: { args: { limit: 5 } },
          },
        },
      ],
    };
    renderGoldenCase();
    await user.click(
      screen.getByRole("button", {
        name: "Add assertion or action",
        exact: true,
      }),
    );
    await user.click(screen.getByTestId("add-step-item-route:exactOrder"));
    await user.click(screen.getAllByRole("button", { name: /^save/i })[0]!);
    await waitFor(() =>
      expect(updateTestCaseMutationMock).toHaveBeenCalledWith(
        expect.objectContaining({
          isNegativeTest: false,
          matchOptions: expect.objectContaining({
            toolCallOrder: "strict",
            maxExtraToolCalls: 0,
          }),
          expectedToolCalls: [
            { toolName: "list_incidents", arguments: { limit: 5 } },
          ],
        }),
      ),
    );
  });

  it("blocks Run while the simple-form tools choice is unset", async () => {
    activeCaseDoc = {
      ...caseDoc,
      isNegativeTest: false,
      query: "Find the latest incidents",
      steps: [
        { id: "turn-1", kind: "prompt", prompt: "Find the latest incidents" },
      ],
    };
    renderWithProviders(
      <TestTemplateEditor
        simpleCaseEditor
        suiteIterations={[]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("case-spine")).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("simple-case-tools-unset"),
    ).not.toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Run" }));
    expect(
      screen.getByRole("button", { name: "Run test case" }),
    ).toBeDisabled();
  });

  it("adds a second prompt directly in the default workspace", async () => {
    const user = userEvent.setup();
    activeCaseDoc = goldenCaseDoc;
    renderGoldenCase({ observeFirst: false });
    await screen.findByTestId("case-spine");
    await user.click(
      screen.getByRole("button", { name: "Add assertion or action" }),
    );
    await user.click(screen.getByTestId("add-step-item-prompt"));
    expect(screen.getByLabelText("Prompt for step 2")).toHaveValue("");
    expect(screen.getByTestId("case-workspace")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Steps" }),
    ).not.toBeInTheDocument();
  });

  it("shows the quick-run chain in the latest-traced pane", async () => {
    const user = userEvent.setup();
    const quickRun: EvalIteration = {
      ...baseIteration,
      _id: "quick-1",
      suiteRunId: undefined,
      blob: "trace",
      metadata: {
        stageResults: [
          { stage: "connection", state: "passed" },
          { stage: "discovery", state: "passed" },
          { stage: "selection", state: "passed" },
          { stage: "call", state: "failed", reason: "argumentMismatch" },
          {
            stage: "response",
            state: "notReached",
            reason: "earlierStageFailed",
          },
          {
            stage: "userValue",
            state: "notReached",
            reason: "earlierStageFailed",
          },
        ],
        firstFailedStage: "call",
        failureCategory: "arguments",
        stageAnalyzerVersion: STAGE_ANALYZER_VERSION,
      },
    };
    renderWithProviders(
      <TestTemplateEditor
        simpleCaseEditor
        suiteIterations={[quickRun]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        trialChainEnabled
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
    );

    fireEvent.click((await screen.findAllByTestId("case-run-row"))[0]);
    await user.click(
      await screen.findByRole("tab", { name: "User-value chain" }),
    );
    expect(await screen.findByTestId("user-value-stage-call")).toHaveTextContent(
      "failed",
    );
    expect(screen.queryByTestId("iteration-trial-chain")).toBeNull();
    expect(screen.getByTestId("trial-scorecard")).toBeInTheDocument();
  });

  it("shows the quick-run chain in RunColumn after a just-finished run", async () => {
    const user = userEvent.setup();
    streamEvalTestCaseMock.mockImplementation(
      async (
        _request: unknown,
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
      ) => {
        onEvent({
          type: "complete",
          iterationId: "quick-run-1",
          iteration: {
            ...baseIteration,
            _id: "quick-run-1",
            suiteRunId: undefined,
            blob: "trace",
            metadata: {
              stageResults: [
                { stage: "connection", state: "passed" },
                { stage: "discovery", state: "passed" },
                { stage: "selection", state: "passed" },
                { stage: "call", state: "failed", reason: "argumentMismatch" },
                {
                  stage: "response",
                  state: "notReached",
                  reason: "earlierStageFailed",
                },
                {
                  stage: "userValue",
                  state: "notReached",
                  reason: "earlierStageFailed",
                },
              ],
              firstFailedStage: "call",
              failureCategory: "arguments",
              stageAnalyzerVersion: STAGE_ANALYZER_VERSION,
            },
          },
          executionSummary: summarizeIterations([
            { status: "completed", result: "passed" },
          ]),
        });
      },
    );
    renderWithProviders(
      <TestTemplateEditor
        simpleCaseEditor
        suiteIterations={[]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        trialChainEnabled
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /run$/i })[0],
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Iterations" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(screen.getByRole("dialog", { name: "Set up run" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Run test case" }));
    await waitFor(() => expect(streamEvalTestCaseMock).toHaveBeenCalled());
    // The finished run lands in the timeline; its evidence opens in the drawer.
    fireEvent.click((await screen.findAllByTestId("case-run-row"))[0]);
    await user.click(
      await screen.findByRole("tab", { name: "User-value chain" }),
    );
    expect(await screen.findByTestId("user-value-stage-call")).toHaveTextContent(
      "failed",
    );
  });

  it("opens a just-finished quick run on Evaluator results with the chain available", async () => {
    // The run stays in RunColumn after it finishes (`showRunInPreview`), so
    // without a scorecard here the most common trial on the page would be the
    // one that has none.
    const user = userEvent.setup();
    streamEvalTestCaseMock.mockImplementation(
      async (
        _request: unknown,
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
      ) => {
        onEvent({
          type: "complete",
          iterationId: "quick-run-2",
          iteration: {
            ...baseIteration,
            _id: "quick-run-2",
            suiteRunId: undefined,
            blob: "trace",
            metadata: {
              predicates: [
                {
                  predicate: { type: "noToolErrors" },
                  passed: true,
                  reason: "no tool reported an error",
                },
              ],
              stageResults: [
                { stage: "connection", state: "passed" },
                { stage: "discovery", state: "passed" },
                { stage: "selection", state: "passed" },
                { stage: "call", state: "passed" },
                { stage: "response", state: "passed" },
                { stage: "userValue", state: "passed" },
              ],
              stageAnalyzerVersion: STAGE_ANALYZER_VERSION,
            },
          },
          executionSummary: summarizeIterations([
            { status: "completed", result: "passed" },
          ]),
        });
      },
    );
    activeCaseDoc = goldenCaseDoc;
    renderWithProviders(
      <TestTemplateEditor
        simpleCaseEditor
        suiteIterations={[]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        trialChainEnabled
        availableModels={[
          { provider: "openai", model: "gpt-4", label: "GPT-4" } as any,
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /run$/i })[0],
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Iterations" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(screen.getByRole("dialog", { name: "Set up run" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Run test case" }));
    await waitFor(() => expect(streamEvalTestCaseMock).toHaveBeenCalled());
    fireEvent.click((await screen.findAllByTestId("case-run-row"))[0]);

    expect(
      await screen.findByRole("tab", {
        name: "Evaluator results",
        selected: true,
      }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "User-value chain" }));
    expect(await screen.findByTestId("user-value-stage-call")).toHaveTextContent(
      "passed",
    );
  });

  it("retries one result from a saved five-repeat compare in the same session", async () => {
    const user = userEvent.setup();

    activeCaseDoc = { ...threeModelCompareCase, runs: 5 };
    withLegacyQuickCompareHost();

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
          {
            provider: "anthropic",
            id: "claude-4.5-sonnet",
            model: "claude-4.5-sonnet",
            name: "Claude 4.5 Sonnet",
            label: "Claude 4.5 Sonnet",
          } as any,
          {
            provider: "google",
            id: "gemini-2.5-pro",
            model: "gemini-2.5-pro",
            name: "Gemini 2.5 Pro",
            label: "Gemini 2.5 Pro",
          } as any,
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /run compare/i }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run compare/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(3);
    });

    expect(updateTestCaseMutationMock).not.toHaveBeenCalled();

    const initialCompareRunIds = streamEvalTestCaseMock.mock.calls.map(
      ([request]) => (request as { compareRunId?: string }).compareRunId,
    );
    expect(new Set(initialCompareRunIds).size).toBe(1);
    expect(initialCompareRunIds[0]).toMatch(/^cmp_/);
    for (const [request] of streamEvalTestCaseMock.mock.calls) {
      expect(request).toMatchObject({ testCaseOverrides: { runs: 5 } });
    }
    const openAiCompletions = () =>
      analyticsTrackMock.mock.calls.filter(
        ([name, properties]) =>
          name === "compare_model_completed" &&
          properties.model === "openai/gpt-4",
      );
    await waitFor(() => expect(openAiCompletions()).toHaveLength(1));

    await user.click(screen.getAllByRole("button", { name: /^retry$/i })[0]!);

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(4);
    });

    const retryRequest = streamEvalTestCaseMock.mock.calls[3]?.[0] as {
      compareRunId?: string;
      model: string;
      provider: string;
    };

    expect(retryRequest.compareRunId).toBe(initialCompareRunIds[0]);
    expect(retryRequest.provider).toBe("openai");
    expect(retryRequest.model).toBe("gpt-4");
    expect(retryRequest).toMatchObject({
      namedHostId: "host-original",
      retryTarget: { hostId: "host-original", modelId: "openai/gpt-4", venue: "hosted" },
      testCaseOverrides: { runs: 1 },
    });
    await waitFor(() => expect(openAiCompletions()).toHaveLength(2));
    expect(
      openAiCompletions().map(([, properties]) => properties.compare_run_id),
    ).toEqual([initialCompareRunIds[0], initialCompareRunIds[0]]);
  });

  it("stops the retried result while a sibling in the same compare keeps running", async () => {
    const user = userEvent.setup();
    activeCaseDoc = { ...threeModelCompareCase, runs: 5 };
    withLegacyQuickCompareHost();
    const originalStream = streamEvalTestCaseMock.getMockImplementation()!;
    const signals = new Map<string, AbortSignal>();
    let openAiLaunches = 0;
    streamEvalTestCaseMock.mockImplementation((request, onEvent, signal) => {
      if (request.model === "gpt-4") openAiLaunches++;
      if (
        request.model === "claude-4.5-sonnet" ||
        (request.model === "gpt-4" && openAiLaunches === 2)
      ) {
        signals.set(request.model, signal);
        return new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      }
      return originalStream(request, onEvent, signal);
    });

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={compareAvailableModels}
      />,
    );
    await user.click(await screen.findByRole("button", { name: /run compare/i }));
    await user.click(
      await within(getCompareCard("GPT-4")).findByRole("button", { name: "Retry" }),
    );
    const stop = await within(getCompareCard("GPT-4")).findByRole("button", { name: "Stop" });
    await waitFor(() => expect(signals.has("gpt-4")).toBe(true));
    await user.click(stop);
    expect(signals.get("gpt-4")?.aborted).toBe(true);
    expect(signals.get("claude-4.5-sonnet")?.aborted).toBe(false);
  });

  it.each(["fails", "is stopped"])(
    "explains why a fresh environment run that %s before saving cannot be retried",
    async (outcome) => {
      const originalQuery = useQueryMock.getMockImplementation()!;
      const environmentSuite = { _id: "suite-1", environmentIds: ["env-original"] };
      const environments = [
        {
          environmentId: "env-original",
          hostId: "host-original",
          modelId: "gpt-4",
          serverAttachmentId: "group-1",
        },
      ];
      useQueryMock.mockImplementation((name: string, args: unknown) => {
        if (name === "testSuites:getTestSuite") {
          return environmentSuite;
        }
        if (name === "projectEnvironments:listEnvironments") {
          return environments;
        }
        return originalQuery(name, args);
      });
      convexClientMock.query.mockResolvedValue({ environmentQuickRuns: true });
      if (outcome === "is stopped") {
        streamEvalTestCaseMock.mockImplementation((_request, _onEvent, signal) =>
          new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          }),
        );
      } else {
        streamEvalTestCaseMock.mockRejectedValue(
          new Error("Environment launch failed"),
        );
      }
      renderWithProviders(
        <TestTemplateEditor
          suiteIterations={[]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId="project-1"
          availableModels={compareAvailableModels}
        />,
      );
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Quick Run" }));
      if (outcome === "is stopped") {
        await user.click(await screen.findByRole("button", { name: "Stop" }));
      }
      const retry = await screen.findByRole("button", { name: "Retry", exact: true });
      expect(retry).toBeDisabled();
      act(() => retry.parentElement?.focus());
      expect(await screen.findByRole("tooltip")).toHaveTextContent("Start a new run.");
      await user.click(retry);
      expect(streamEvalTestCaseMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ environmentId: "env-original" }),
        expect.any(Function),
        expect.any(AbortSignal),
      );
    },
  );

  it("refuses to retry a reopened legacy result whose original client was removed", async () => {
    const iteration: EvalIteration = {
      ...baseIteration,
      suiteRunId: undefined,
      executionVenue: "hosted",
      metadata: { compareRunId: "compare-saved", quickRunNamedHostId: "host-removed" },
    };
    await runCompareWithSummaries({}, iteration, {
      openCompareFromRoute: true,
      startWithoutRun: true,
      originalHostRemoved: true,
    });
    const retry = within(getCompareCard("GPT-4")).getByRole("button", { name: "Retry" });
    expect(retry).toBeDisabled();
    act(() => retry.parentElement?.focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Reattach it or start a new run.");
    expect(streamEvalTestCaseMock).not.toHaveBeenCalled();
  });

  it("retries a reopened environment row using its persisted environment and revision", async () => {
    const onSelectTab = vi.fn();
    convexClientMock.query.mockResolvedValue({
      servers: [{ serverId: "server-1", name: "srv" }],
    });
    const ensureServersReady = vi.fn(async () => ({
      readyServerNames: [],
      missingServerNames: [],
      failedServerNames: ["srv"],
      reauthServerNames: [],
    }));
    const iteration: EvalIteration = {
      ...baseIteration,
      suiteRunId: undefined,
      executionVenue: "hosted",
      metadata: { compareRunId: "compare-saved" },
      environmentRef: { environmentId: "env-original", revision: 3 },
      quickRunEnvironment: { hostId: "host-original", effectiveModelId: "openai/gpt-4" },
    };
    await runCompareWithSummaries(
      { "gpt-4": summarizeIteration(iteration) },
      iteration,
      {
        openCompareFromRoute: true,
        startWithoutRun: true,
        projectId: "project-1",
        ensureServersReady,
        onSelectTab,
      },
    );
    const user = userEvent.setup();
    await user.click(within(getCompareCard("GPT-4")).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1));
    expect(ensureServersReady).not.toHaveBeenCalled();
    expect(onSelectTab).not.toHaveBeenCalled();
    expect(streamEvalTestCaseMock.mock.calls[0]?.[0]).toMatchObject({
      compareRunId: "compare-saved",
      environmentId: "env-original",
      retryTarget: { hostId: "host-original", modelId: "openai/gpt-4", venue: "hosted", revision: 3 },
      testCaseOverrides: { runs: 1 },
    });
  });

  it.each([
    ["a hosted selection", { modelSelection: { modelId: "gpt-4", source: "hosted" } }],
    // The backend resolves a bare id through its legacy model lookup.
    ["a bare model id", {}],
  ])("gates a reopened environment row's Retry on its original environment's %s", async (_label, hostedSelection) => {
    const originalQuery = useQueryMock.getMockImplementation()!;
    // The current picks run on an organization key; the result being retried
    // ran on the hosted environment.
    const orgSelection = {
      modelId: "gpt-4",
      source: "org",
      connectionRef: { kind: "orgProvider", id: "org-openai" },
      nativeModelId: "gpt-4",
    };
    const environments = [
      {
        environmentId: "env-org",
        hostId: "host-current",
        modelId: "gpt-4",
        modelSelection: orgSelection,
      },
      {
        environmentId: "env-hosted",
        hostId: "host-original",
        modelId: "gpt-4",
        ...hostedSelection,
      },
    ];
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:getTestSuite") {
        return { _id: "suite-1", environmentIds: ["env-org", "env-hosted"] };
      }
      if (name === "projectEnvironments:listEnvironments") return environments;
      return originalQuery(name, args);
    });
    const iteration: EvalIteration = {
      ...baseIteration,
      suiteRunId: undefined,
      executionVenue: "hosted",
      metadata: { compareRunId: "compare-saved" },
      environmentRef: { environmentId: "env-hosted", revision: 1 },
      quickRunEnvironment: { hostId: "host-original", effectiveModelId: "openai/gpt-4" },
    };
    await runCompareWithSummaries(
      { "gpt-4": summarizeIteration(iteration) },
      iteration,
      {
        openCompareFromRoute: true,
        startWithoutRun: true,
        projectId: "project-1",
        environmentSuite: true,
        caseDoc: {
          ...threeModelCompareCase,
          models: [
            { provider: "openai", model: "gpt-4", selection: orgSelection },
            ...threeModelCompareCase.models.slice(1),
          ],
        },
        availableModels: compareAvailableModels.map((model) =>
          model.id === "gpt-4"
            ? { ...model, hosted: true, disabled: true, disabledReasonCode: "out_of_credits" }
            : model,
        ),
        outOfCreditsReason: "Not enough MCPJam credits",
      },
    );
    const retry = within(getCompareCard("GPT-4")).getByRole("button", { name: "Retry" });
    expect(retry).toBeDisabled();
    act(() => retry.parentElement?.focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Not enough MCPJam credits");
  });

  it("gates a reopened row's Retry on the client selection its inheriting environment runs", async () => {
    const originalQuery = useQueryMock.getMockImplementation()!;
    // The retried result ran on an environment that inherits its client's
    // hosted GPT-4; the case's saved entry names an organization connection.
    const orgSelection = {
      modelId: "gpt-4",
      source: "org",
      connectionRef: { kind: "orgProvider", id: "org-openai" },
      nativeModelId: "gpt-4",
    };
    const environments = [
      {
        environmentId: "env-org",
        hostId: "host-current",
        modelId: "gpt-4",
        modelSelection: orgSelection,
      },
      { environmentId: "env-inherits", hostId: "host-original" },
    ];
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:getTestSuite") {
        return { _id: "suite-1", environmentIds: ["env-org", "env-inherits"] };
      }
      if (name === "projectEnvironments:listEnvironments") return environments;
      if (name === "hosts:listHosts") {
        return [
          {
            hostId: "host-original",
            name: "Original client",
            modelId: "gpt-4",
          },
        ];
      }
      return originalQuery(name, args);
    });
    useConvexAuthMock.isAuthenticated = true;
    dbUserReadyMock.mockReturnValue(true);
    useQueriesMock.mockImplementation((requests: unknown) =>
      requests && typeof requests === "object" && "env-inherits" in requests
        ? {
            "env-inherits": {
              servers: [],
              hostId: "host-original",
              modelSource: "host",
              effectiveModelId: "gpt-4",
              effectiveModelSelection: { modelId: "gpt-4", source: "hosted" },
            },
          }
        : {},
    );
    const iteration: EvalIteration = {
      ...baseIteration,
      suiteRunId: undefined,
      executionVenue: "hosted",
      metadata: { compareRunId: "compare-saved" },
      environmentRef: { environmentId: "env-inherits", revision: 1 },
      quickRunEnvironment: {
        hostId: "host-original",
        effectiveModelId: "openai/gpt-4",
      },
    };
    await runCompareWithSummaries(
      { "gpt-4": summarizeIteration(iteration) },
      iteration,
      {
        openCompareFromRoute: true,
        startWithoutRun: true,
        projectId: "project-1",
        environmentSuite: true,
        caseDoc: {
          ...threeModelCompareCase,
          models: [
            { provider: "openai", model: "gpt-4", selection: orgSelection },
            ...threeModelCompareCase.models.slice(1),
          ],
        },
        availableModels: compareAvailableModels.map((model) =>
          model.id === "gpt-4"
            ? {
                ...model,
                hosted: true,
                disabled: true,
                disabledReasonCode: "out_of_credits",
              }
            : model,
        ),
        outOfCreditsReason: "Not enough MCPJam credits",
      },
    );
    const retry = within(getCompareCard("GPT-4")).getByRole("button", {
      name: "Retry",
    });
    expect(retry).toBeDisabled();
    act(() => retry.parentElement?.focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Not enough MCPJam credits",
    );
  });

  it("gates Quick Run on the client selection an inheriting environment runs", async () => {
    const originalQuery = useQueryMock.getMockImplementation()!;
    // The environment inherits its client's hosted GPT-4; only the case's
    // saved entry names an organization connection.
    const orgSelection = {
      modelId: "gpt-4",
      source: "org",
      connectionRef: { kind: "orgProvider", id: "org-openai" },
      nativeModelId: "gpt-4",
    };
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:getTestSuite") {
        return { _id: "suite-1", environmentIds: ["env-inherits"] };
      }
      if (name === "projectEnvironments:listEnvironments") {
        return [
          {
            environmentId: "env-inherits",
            hostId: "host-current",
            serverAttachmentId: "group-1",
          },
        ];
      }
      if (name === "hosts:listHosts") {
        return [
          { hostId: "host-current", name: "Current client", modelId: "gpt-4" },
        ];
      }
      return originalQuery(name, args);
    });
    useConvexAuthMock.isAuthenticated = true;
    dbUserReadyMock.mockReturnValue(true);
    useQueriesMock.mockImplementation((requests: unknown) =>
      requests && typeof requests === "object" && "env-inherits" in requests
        ? {
            "env-inherits": {
              servers: [],
              hostId: "host-current",
              modelSource: "host",
              effectiveModelId: "gpt-4",
              effectiveModelSelection: { modelId: "gpt-4", source: "hosted" },
            },
          }
        : {},
    );
    activeCaseDoc = {
      ...threeModelCompareCase,
      models: [{ provider: "openai", model: "gpt-4", selection: orgSelection }],
    };
    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId="project-1"
        availableModels={compareAvailableModels.map((model) =>
          model.id === "gpt-4"
            ? {
                ...model,
                hosted: true,
                disabled: true,
                disabledReasonCode: "out_of_credits",
              }
            : model,
        )}
        outOfCreditsReason="Not enough MCPJam credits"
      />,
    );
    const quickRun = await screen.findByRole("button", { name: "Quick Run" });
    expect(quickRun).toBeDisabled();
    await userEvent.setup().hover(quickRun.parentElement!);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Not enough MCPJam credits",
    );
  });

  it("keeps Quick Run on while an inheriting environment's client selection is unresolved", async () => {
    const originalQuery = useQueryMock.getMockImplementation()!;
    // The case's saved entry names no connection, and the backend refuses to
    // resolve the environment for the browser.
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:getTestSuite") {
        return { _id: "suite-1", environmentIds: ["env-inherits"] };
      }
      if (name === "projectEnvironments:listEnvironments") {
        return [
          {
            environmentId: "env-inherits",
            hostId: "host-current",
            serverAttachmentId: "group-1",
          },
        ];
      }
      if (name === "hosts:listHosts") {
        return [
          { hostId: "host-current", name: "Current client", modelId: "gpt-4" },
        ];
      }
      return originalQuery(name, args);
    });
    useConvexAuthMock.isAuthenticated = true;
    dbUserReadyMock.mockReturnValue(true);
    useQueriesMock.mockImplementation((requests: unknown) =>
      requests && typeof requests === "object" && "env-inherits" in requests
        ? {
            "env-inherits": Object.assign(new Error("Local servers required"), {
              data: { code: "ENV_LOCAL_SERVERS_REQUIRED" },
            }),
          }
        : {},
    );
    activeCaseDoc = {
      ...threeModelCompareCase,
      models: [{ provider: "openai", model: "gpt-4" }],
    };
    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId="project-1"
        availableModels={compareAvailableModels.map((model) =>
          model.id === "gpt-4"
            ? {
                ...model,
                hosted: true,
                disabled: true,
                disabledReasonCode: "out_of_credits",
              }
            : model,
        )}
        outOfCreditsReason="Not enough MCPJam credits"
      />,
    );
    expect(
      await screen.findByRole("button", { name: "Quick Run" }),
    ).toBeEnabled();
  });

  it("shows a saved running row after reload without offering Stop", async () => {
    const iteration: EvalIteration = {
      ...baseIteration,
      suiteRunId: undefined,
      status: "running",
      result: "pending",
      metadata: { compareRunId: "compare-observed" },
    };
    await runCompareWithSummaries({}, iteration, {
      openCompareFromRoute: true,
      startWithoutRun: true,
    });
    const card = getCompareCard("GPT-4");
    expect(card).toHaveTextContent(iteration._id);
    expect(within(card).queryByRole("button", { name: "Retry", exact: true })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
    expect(streamEvalTestCaseMock).not.toHaveBeenCalled();
  });

  it("persists unsaved test case draft fields before starting a compare run", async () => {
    const user = userEvent.setup();
    const draftCase = {
      ...caseDoc,
      title: "Untitled test case",
      query: "",
      isNegativeTest: false,
      promptTurns: undefined,
      expectedToolCalls: [],
      lastMessageRun: undefined,
      expectedOutput: "Names the latest incident and its status",
      kind: "capability" as const,
    };

    useQueryMock.mockImplementation((name: string) => {
      if (name === "testSuites:listTestCases") return [draftCase];
      if (name === "testSuites:getTestSuite") {
        return { _id: "suite-1", environment: { servers: ["srv"] } };
      }
      return undefined;
    });

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
    );

    await user.type(
      await screen.findByPlaceholderText("Enter the user prompt…"),
      "Find the latest incidents",
    );
    await user.click(
      screen.getByRole("button", { name: "Untitled test case" }),
    );
    const titleInput = screen.getByDisplayValue("Untitled test case");
    await user.clear(titleInput);
    await user.type(titleInput, "Named draft case");
    await user.keyboard("{Enter}");

    await user.click(screen.getByRole("button", { name: /run$/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    });

    expect(updateTestCaseMutationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        testCaseId: "case-1",
        title: "Named draft case",
        query: "Find the latest incidents",
        runs: 1,
        expectedToolCalls: [],
        isNegativeTest: true,
        expectedOutput: "Names the latest incident and its status",
        kind: "capability",
        steps: [
          expect.objectContaining({
            id: "turn-1",
            kind: "prompt",
            prompt: "Find the latest incidents",
          }),
        ],
      }),
    );
    expect(updateTestCaseMutationMock.mock.invocationCallOrder[0]).toBeLessThan(
      streamEvalTestCaseMock.mock.invocationCallOrder[0],
    );
  });

  it("renders an immediate chat preview instead of the generic spinner before the first stream event", async () => {
    const user = userEvent.setup();

    streamEvalTestCaseMock.mockImplementation(
      async () => new Promise<void>(() => {}),
    );

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
      { hostStyle: "claude" },
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /run$/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run$/i }));

    // Chat streams through the unified CompareRunChatSurface (one instance
    // across streaming → completed so the live widget subtree is preserved).
    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId("compare-run-chat-surface"),
      ).toBeInTheDocument();
    });

    expect(screen.getByTestId("compare-run-chat-surface")).toHaveAttribute(
      "data-is-loading",
      "true",
    );
    expect(screen.getByTestId("compare-run-chat-surface")).toHaveAttribute(
      "data-message-count",
      "1",
    );
    expect(screen.getByTestId("compare-run-chat-surface")).toHaveAttribute(
      "data-first-message",
      "Q",
    );
    expect(screen.queryByText("Running GPT-4…")).not.toBeInTheDocument();
  });

  it("renders a chat preview (not generic spinner) before the first stream event when the case has expected tool calls", async () => {
    const user = userEvent.setup();
    const caseWithTools = {
      ...caseDoc,
      isNegativeTest: false,
      expectedToolCalls: [{ toolName: "create_view", arguments: {} }],
    };

    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") return [caseWithTools];
      if (name === "testSuites:getTestSuite") {
        return { _id: "suite-1", environment: { servers: ["srv"] } };
      }
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null &&
        (args as { iterationId?: string }).iterationId === baseIteration._id
      ) {
        return baseIteration;
      }
      return undefined;
    });

    // Stream never resolves — keeps the run in "running, no iteration" state.
    streamEvalTestCaseMock.mockImplementation(
      async () => new Promise<void>(() => {}),
    );

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
      { hostStyle: "claude" },
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /run$/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run$/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId("compare-run-chat-surface"),
      ).toBeInTheDocument();
    });

    // Chat preview streams through CompareRunChatSurface while the run is in flight.
    expect(screen.getByTestId("compare-run-chat-surface")).toHaveAttribute(
      "data-is-loading",
      "true",
    );
    expect(screen.getByTestId("compare-run-chat-surface")).toHaveAttribute(
      "data-first-message",
      "Q",
    );
    // Generic spinner must not appear.
    expect(screen.queryByText(/Running GPT-4/)).not.toBeInTheDocument();
  });

  it("replaces the initial preview with streamed chat messages as soon as live trace data exists", async () => {
    const user = userEvent.setup();
    let emitEvent:
      | ((
          event:
            | { type: "turn_start"; turnIndex: number; prompt: string }
            | { type: "text_delta"; content: string },
        ) => void)
      | null = null;

    streamEvalTestCaseMock.mockImplementation(
      async (
        _request: unknown,
        onEvent: (
          event:
            | { type: "turn_start"; turnIndex: number; prompt: string }
            | { type: "text_delta"; content: string },
        ) => void,
      ) => {
        emitEvent = onEvent;
        return new Promise<void>(() => {});
      },
    );

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
      { hostStyle: "claude" },
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /run$/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run$/i }));

    // Chat now streams through the unified CompareRunChatSurface (fallbackTrace
    // = live streaming trace), preserved across the streaming → completed swap.
    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("compare-run-chat-surface")).toHaveAttribute(
        "data-first-message",
        "Q",
      );
    });

    act(() => {
      emitEvent?.({
        type: "turn_start",
        turnIndex: 0,
        prompt: "Streamed prompt",
      });
    });

    await waitFor(() => {
      const surface = screen.getByTestId("compare-run-chat-surface");
      expect(surface).toHaveAttribute("data-is-loading", "true");
      expect(surface).toHaveAttribute("data-message-count", "1");
      expect(surface).toHaveAttribute("data-first-message", "Streamed prompt");
    });
  });

  it("defaults to Chat tab when expected tool calls are on a non-first prompt turn (multi-turn case)", async () => {
    const user = userEvent.setup();
    // Multi-turn case: turn 1 has no expected tool calls, turn 2 has one.
    const multiTurnCase = {
      ...caseDoc,
      isNegativeTest: false,
      expectedToolCalls: [],
      promptTurns: [
        {
          id: "turn-1",
          prompt: "First prompt",
          expectedToolCalls: [],
        },
        {
          id: "turn-2",
          prompt: "Second prompt",
          expectedToolCalls: [{ toolName: "some_tool", arguments: {} }],
        },
      ],
    };

    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") {
        return [multiTurnCase];
      }
      if (name === "testSuites:getTestSuite") {
        return {
          _id: "suite-1",
          environment: { servers: ["srv"] },
        };
      }
      if (name === "hostConfigsV2:getSuiteConfig") {
        return null;
      }
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null &&
        (args as { iterationId?: string }).iterationId === baseIteration._id
      ) {
        return baseIteration;
      }
      return undefined;
    });
    streamEvalTestCaseMock.mockImplementation(
      async () => new Promise<void>(() => {}),
    );

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
      { hostStyle: "claude" },
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /run$/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run$/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    });

    // The pre-stream preview uses the first prompt turn in Chat mode.
    await waitFor(() => {
      expect(screen.getByTestId("compare-run-chat-surface")).toHaveAttribute(
        "data-is-loading",
        "true",
      );
      expect(screen.getByTestId("compare-run-chat-surface")).toHaveAttribute(
        "data-first-message",
        "First prompt",
      );
    });
  });

  it("only applies the host shell on Chat in the result column", async () => {
    const user = userEvent.setup();
    const caseWithExpectedToolCalls = {
      ...caseDoc,
      isNegativeTest: false,
      expectedToolCalls: [
        {
          toolName: "create_view",
          arguments: { shape: "box" },
        },
      ],
    };

    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") {
        return [caseWithExpectedToolCalls];
      }
      if (name === "testSuites:getTestSuite") {
        return {
          _id: "suite-1",
          environment: { servers: ["srv"] },
        };
      }
      if (name === "hostConfigsV2:getSuiteConfig") {
        // Stamp the suite hostConfig with `hostStyle: "claude"` so the
        // result-column baseline matches what this test asserts about
        // the chat shell. Result column priority is
        // snapshot.hostConfigOverride → baseline → global preference;
        // before this hostConfig-aware path landed, the global
        // preference was the source.
        return {
          id: "hostconfig-1",
          schemaVersion: 1,
          hostStyle: "claude",
          modelId: "",
          systemPrompt: "",
          temperature: 0.7,
          requireToolApproval: false,
          serverIds: [],
          optionalServerIds: [],
          connectionDefaults: { headers: {}, requestTimeout: 10000 },
          clientCapabilities: {},
          hostContext: {},
        };
      }
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null &&
        (args as { iterationId?: string }).iterationId === baseIteration._id
      ) {
        return baseIteration;
      }
      return undefined;
    });
    streamEvalTestCaseMock.mockImplementation(
      async () => new Promise<void>(() => {}),
    );

    const view = renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
      { hostStyle: "claude" },
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /run$/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run$/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    });

    // No `[data-selected]` host-style markers should appear in the
    // result tree — host-style chrome only renders inside the Chat tab.
    expect(
      view.container.querySelector('[data-testid^="test-case-host-style-"]'),
    ).toBeNull();

    const card = getCompareCard("GPT-4");

    // Default tab is Chat, so the host shell is visible immediately.
    expect(card.querySelector('[data-host-style="claude"]')).not.toBeNull();

    // Single-model runs render through the Preview pane, which portals the
    // trace-view tab strip into the pane header (outside the compare card), so
    // the tab buttons are queried screen-wide. The "Results" tab was renamed to
    // "Tool Calls". The host-shell assertions still target the card body.
    await user.click(screen.getByRole("button", { name: /^Trace$/i }));
    expect(card.querySelector("[data-host-style]")).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Chat$/i }));
    expect(card.querySelector('[data-host-style="claude"]')).not.toBeNull();

    await user.click(screen.getByRole("button", { name: /^Raw$/i }));
    expect(card.querySelector("[data-host-style]")).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Tool Calls$/i }));
    expect(card.querySelector("[data-host-style]")).toBeNull();
  });

  it("surfaces stream errors without falling back to the suite executor", async () => {
    const user = userEvent.setup();

    streamEvalTestCaseMock.mockImplementation(
      async (
        _request: { model: string; provider: string; compareRunId?: string },
        onEvent: (event: { type: "error"; message: string }) => void,
      ) => {
        onEvent({
          type: "error",
          message: "Pinned stream failed",
        });
      },
    );

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
        ]}
      />,
      { hostStyle: "claude" },
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /run$/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run$/i }));

    await waitFor(() => {
      // The single-model run streams into the Preview pane, which portals the
      // result pill into the pane header (outside the compare-card wrapper).
      // Scope to the screen; "Failed" (exact) matches only the pill.
      expect(screen.getByText("Failed")).toBeInTheDocument();
    });
    expect(runEvalTestCaseMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't complete the quick run. Check the case history.",
    );
    expect(screen.queryByText("Pinned stream failed")).not.toBeInTheDocument();
  });

  it("renders running status in the preview card header while a compare run is in flight", async () => {
    const user = userEvent.setup();
    const finalModelDeferred = createDeferred();

    streamEvalTestCaseMock.mockImplementation(
      async (
        request: {
          model: string;
          provider: string;
          compareRunId?: string;
        },
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
      ) => {
        const complete = (params: {
          id: string;
          durationMs: number;
          tokensUsed: number;
          toolCallCount: number;
        }) => {
          const iteration = makeCompletedIteration({
            ...params,
            provider: request.provider,
            model: request.model,
            compareRunId: request.compareRunId,
          });
          onEvent({
            type: "complete",
            iterationId: iteration._id,
            iteration,
            executionSummary: summarizeIteration(iteration),
          });
        };

        if (request.provider === "openai") {
          complete({
            id: "iter-openai",
            durationMs: 1100,
            tokensUsed: 111,
            toolCallCount: 1,
          });
          return;
        }

        if (request.provider === "anthropic") {
          complete({
            id: "iter-anthropic",
            durationMs: 2200,
            tokensUsed: 222,
            toolCallCount: 2,
          });
          return;
        }

        await finalModelDeferred.promise;
        complete({
          id: "iter-google",
          durationMs: 1500,
          tokensUsed: 333,
          toolCallCount: 3,
        });
      },
    );

    activeCaseDoc = threeModelCompareCase;

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
          {
            provider: "anthropic",
            id: "claude-4.5-sonnet",
            model: "claude-4.5-sonnet",
            name: "Claude 4.5 Sonnet",
            label: "Claude 4.5 Sonnet",
          } as any,
          {
            provider: "google",
            id: "gemini-2.5-pro",
            model: "gemini-2.5-pro",
            name: "Gemini 2.5 Pro",
            label: "Gemini 2.5 Pro",
          } as any,
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /run compare/i }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run compare/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(3);
    });

    const runningCard = getCompareCard("Gemini 2.5 Pro");
    expect(
      within(runningCard).queryByLabelText("Running"),
    ).not.toBeInTheDocument();
    expect(getMetricRunningSpinnerCount(runningCard)).toBe(0);

    finalModelDeferred.resolve();

    await waitFor(() => {
      expect(
        within(runningCard).queryByLabelText("Running"),
      ).not.toBeInTheDocument();
      expect(within(runningCard).getByLabelText("Passed")).toBeInTheDocument();
    });
  });

  it("clears running status after a running record completes", async () => {
    const user = userEvent.setup();
    const finalModelDeferred = createDeferred();

    streamEvalTestCaseMock.mockImplementation(
      async (
        request: {
          model: string;
          provider: string;
          compareRunId?: string;
        },
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
      ) => {
        const complete = (params: {
          id: string;
          durationMs: number;
          tokensUsed: number;
          toolCallCount: number;
        }) => {
          const iteration = makeCompletedIteration({
            ...params,
            provider: request.provider,
            model: request.model,
            compareRunId: request.compareRunId,
          });
          onEvent({
            type: "complete",
            iterationId: iteration._id,
            iteration,
            executionSummary: summarizeIteration(iteration),
          });
        };

        if (request.provider === "openai") {
          complete({
            id: "iter-openai",
            durationMs: 1100,
            tokensUsed: 111,
            toolCallCount: 1,
          });
          return;
        }

        if (request.provider === "anthropic") {
          complete({
            id: "iter-anthropic",
            durationMs: 2200,
            tokensUsed: 222,
            toolCallCount: 2,
          });
          return;
        }

        await finalModelDeferred.promise;
        complete({
          id: "iter-google",
          durationMs: 1500,
          tokensUsed: 333,
          toolCallCount: 3,
        });
      },
    );

    activeCaseDoc = threeModelCompareCase;

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
          {
            provider: "anthropic",
            id: "claude-4.5-sonnet",
            model: "claude-4.5-sonnet",
            name: "Claude 4.5 Sonnet",
            label: "Claude 4.5 Sonnet",
          } as any,
          {
            provider: "google",
            id: "gemini-2.5-pro",
            model: "gemini-2.5-pro",
            name: "Gemini 2.5 Pro",
            label: "Gemini 2.5 Pro",
          } as any,
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /run compare/i }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run compare/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(3);
    });

    const compareCard = getCompareCard("Gemini 2.5 Pro");
    expect(
      within(compareCard).queryByLabelText("Running"),
    ).not.toBeInTheDocument();
    expect(getMetricRunningSpinnerCount(compareCard)).toBe(0);

    finalModelDeferred.resolve();

    await waitFor(() => {
      expect(
        within(compareCard).queryByLabelText("Running"),
      ).not.toBeInTheDocument();
      expect(within(compareCard).getByLabelText("Passed")).toBeInTheDocument();
    });
  });

  it("does not apply cross-model winner accents after all models finish running", async () => {
    const user = userEvent.setup();
    const finalModelDeferred = createDeferred();

    streamEvalTestCaseMock.mockImplementation(
      async (
        request: {
          model: string;
          provider: string;
          compareRunId?: string;
        },
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
      ) => {
        const complete = (params: {
          id: string;
          durationMs: number;
          tokensUsed: number;
          toolCallCount: number;
        }) => {
          const iteration = makeCompletedIteration({
            ...params,
            provider: request.provider,
            model: request.model,
            compareRunId: request.compareRunId,
          });
          onEvent({
            type: "complete",
            iterationId: iteration._id,
            iteration,
            executionSummary: summarizeIteration(iteration),
          });
        };

        if (request.provider === "openai") {
          complete({
            id: "iter-openai",
            durationMs: 1100,
            tokensUsed: 111,
            toolCallCount: 1,
          });
          return;
        }

        if (request.provider === "anthropic") {
          complete({
            id: "iter-anthropic",
            durationMs: 2200,
            tokensUsed: 222,
            toolCallCount: 2,
          });
          return;
        }

        await finalModelDeferred.promise;
        complete({
          id: "iter-google",
          durationMs: 1500,
          tokensUsed: 333,
          toolCallCount: 3,
        });
      },
    );

    activeCaseDoc = threeModelCompareCase;

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
          {
            provider: "anthropic",
            id: "claude-4.5-sonnet",
            model: "claude-4.5-sonnet",
            name: "Claude 4.5 Sonnet",
            label: "Claude 4.5 Sonnet",
          } as any,
          {
            provider: "google",
            id: "gemini-2.5-pro",
            model: "gemini-2.5-pro",
            name: "Gemini 2.5 Pro",
            label: "Gemini 2.5 Pro",
          } as any,
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /run compare/i }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run compare/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(3);
      expect(
        within(getCompareCard("GPT-4")).getByLabelText("Passed"),
      ).toBeInTheDocument();
    });

    finalModelDeferred.resolve();

    await waitFor(() => {
      expect(
        within(getCompareCard("Gemini 2.5 Pro")).getByLabelText("Passed"),
      ).toBeInTheDocument();
    });
  });

  it("shows pass/fail pills per compare column without metric rows", async () => {
    const user = userEvent.setup();

    streamEvalTestCaseMock.mockImplementation(
      async (
        request: {
          model: string;
          provider: string;
          compareRunId?: string;
        },
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
      ) => {
        const complete = (params: {
          id: string;
          durationMs: number;
          tokensUsed: number;
          toolCallCount: number;
          status?: EvalIteration["status"];
          result?: EvalIteration["result"];
        }) => {
          const iteration = makeCompletedIteration({
            ...params,
            provider: request.provider,
            model: request.model,
            compareRunId: request.compareRunId,
          });
          onEvent({
            type: "complete",
            iterationId: iteration._id,
            iteration,
            executionSummary: summarizeIteration(iteration),
          });
        };

        if (request.provider === "openai") {
          complete({
            id: "iter-openai",
            durationMs: 1100,
            tokensUsed: 100,
            toolCallCount: 2,
          });
          return;
        }

        if (request.provider === "anthropic") {
          complete({
            id: "iter-anthropic",
            durationMs: 2200,
            tokensUsed: 200,
            toolCallCount: 4,
          });
          return;
        }

        complete({
          id: "iter-google-failed",
          durationMs: 9000,
          tokensUsed: 900,
          toolCallCount: 1,
          result: "failed",
        });
      },
    );

    activeCaseDoc = threeModelCompareCase;

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            id: "gpt-4",
            model: "gpt-4",
            name: "GPT-4",
            label: "GPT-4",
          } as any,
          {
            provider: "anthropic",
            id: "claude-4.5-sonnet",
            model: "claude-4.5-sonnet",
            name: "Claude 4.5 Sonnet",
            label: "Claude 4.5 Sonnet",
          } as any,
          {
            provider: "google",
            id: "gemini-2.5-pro",
            model: "gemini-2.5-pro",
            name: "Gemini 2.5 Pro",
            label: "Gemini 2.5 Pro",
          } as any,
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /run compare/i }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /run compare/i }));

    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(3);
    });

    const openAiCard = getCompareCard("GPT-4");
    const openAiScope = within(openAiCard);
    const failedCard = getCompareCard("Gemini 2.5 Pro");

    await waitFor(() => {
      expect(openAiScope.getByLabelText("Passed")).toBeInTheDocument();
      expect(within(failedCard).getByText("Failed")).toBeInTheDocument();
    });

    expect(openAiScope.queryByText("Latency")).not.toBeInTheDocument();
    expect(within(failedCard).queryByText("Latency")).not.toBeInTheDocument();
  });

  it("uses streamed iteration verdicts for Compare status and analytics", async () => {
    const summariesByModel: Record<string, QuickRunExecutionSummary> = {
      "gpt-4": summarizeIterations([
        { status: "completed", result: "passed" },
        { status: "completed", result: "passed" },
      ]),
      "claude-4.5-sonnet": summarizeIterations([
        { status: "completed", result: "passed" },
        { status: "in_progress" },
      ]),
      "gemini-2.5-pro": summarizeIterations([
        { status: "completed", result: "passed" },
        { status: "completed", result: "failed" },
      ]),
    };
    await runCompareWithSummaries(summariesByModel);

    const passedCard = getCompareCard("GPT-4");
    const runningCard = getCompareCard("Claude 4.5 Sonnet");
    const assertionFailedCard = getCompareCard("Gemini 2.5 Pro");
    await waitFor(() => {
      expect(within(passedCard).getByLabelText("Passed")).toBeInTheDocument();
      expect(
        within(runningCard).queryByLabelText("Passed"),
      ).not.toBeInTheDocument();
      expect(
        within(assertionFailedCard).getByLabelText("Failed"),
      ).toBeInTheDocument();
    });

    expect(analyticsTrackMock).toHaveBeenCalledWith(
      "compare_model_completed",
      expect.objectContaining({
        model: expect.stringContaining("gpt-4"),
        result: "passed",
      }),
    );
    expect(analyticsTrackMock).toHaveBeenCalledWith(
      "compare_model_completed",
      expect.objectContaining({
        model: expect.stringContaining("gemini-2.5-pro"),
        result: "failed",
      }),
    );
    expect(analyticsTrackMock).not.toHaveBeenCalledWith(
      "compare_model_completed",
      expect.objectContaining({
        model: expect.stringContaining("claude-4.5-sonnet"),
      }),
    );
  });

  it("reports a later iteration execution failure as failed in streamed Compare", async () => {
    const summariesByModel: Record<string, QuickRunExecutionSummary> = {
      "gpt-4": summarizeIterations([
        { status: "completed", result: "passed" },
        { status: "completed", result: "passed" },
      ]),
      "claude-4.5-sonnet": summarizeIterations([
        { status: "completed", result: "passed" },
        { status: "completed", result: "passed" },
      ]),
      "gemini-2.5-pro": summarizeIterations([
        { status: "completed", result: "passed" },
        { status: "failed", result: "failed" },
      ]),
    };
    await runCompareWithSummaries(summariesByModel);

    const executionFailedCard = getCompareCard("Gemini 2.5 Pro");
    await waitFor(() => {
      expect(
        within(executionFailedCard).getByLabelText("Failed"),
      ).toBeInTheDocument();
      expect(
        within(getCompareCard("GPT-4")).getByLabelText("Passed"),
      ).toBeInTheDocument();
    });
    expect(analyticsTrackMock).toHaveBeenCalledWith(
      "compare_model_completed",
      expect.objectContaining({
        model: expect.stringContaining("gemini-2.5-pro"),
        result: "execution_failed",
      }),
    );
    expect(analyticsTrackMock).toHaveBeenCalledWith(
      "compare_model_completed",
      expect.objectContaining({
        model: expect.stringContaining("gpt-4"),
        result: "passed",
      }),
    );
  });

  it("applies an environment Quick failure to its saved Compare model key", async () => {
    const iteration: EvalIteration = {
      ...baseIteration,
      _id: "iter-environment-quick",
      result: "passed",
      testCaseSnapshot: { ...baseIteration.testCaseSnapshot!, provider: "openai", model: "openai/gpt-5" },
    };
    activeCaseDoc = { ...caseDoc, lastMessageRun: iteration._id, models: [{ provider: "openai", model: "openai/gpt-5" }] };
    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((name: string, args: unknown) =>
      name === "testSuites:getTestIteration" && (args as any)?.iterationId === iteration._id
        ? iteration
        : originalQuery?.(name, args),
    );
    const state = buildQuickRunNavigationState({
      iteration,
      runs: [{ modelValue: "openai/gpt-5", iteration, executionSummary: {
        total: 1, completed: 0, failed: 1, inProgress: 0,
        iterations: [{ iterationId: iteration._id, status: "failed", result: "failed" }],
      } satisfies QuickRunExecutionSummary }],
    }, iteration._id);
    window.history.replaceState(state, "", `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${iteration._id}`);
    renderWithProviders(<TestTemplateEditor suiteIterations={[iteration]} suiteId="suite-1" selectedTestCaseId="case-1" connectedServerNames={new Set(["srv"])} projectId={null} availableModels={[{ id: "openai/gpt-5", name: "GPT-5", provider: "openai" }]} openCompareFromRoute openCompareIterationId={iteration._id} />);

    const card = getCompareCard("GPT-5");
    await waitFor(() => expect(within(card).getByLabelText("Failed")).toBeInTheDocument());
    expect(within(card).getByRole("alert")).toHaveTextContent("Couldn't complete 1 iteration. Check the case history.");
    expect(within(card).queryByLabelText("Passed")).not.toBeInTheDocument();
    expect(state.quickRunExecutionSummaries).toContainEqual(expect.objectContaining({ modelValue: "openai/gpt-5" }));
  });

  it("keeps both models' later saved repetitions selectable from Quick Compare", async () => {
    const iterationA = makeCompletedIteration({
      id: "iter-a-later",
      provider: "openai",
      model: "gpt-5",
      durationMs: 100,
      tokensUsed: 10,
      toolCallCount: 0,
      compareRunId: "quick-ab",
    });
    const iterationB = makeCompletedIteration({
      id: "iter-b-later",
      provider: "anthropic",
      model: "claude",
      durationMs: 100,
      tokensUsed: 10,
      toolCallCount: 0,
      compareRunId: "quick-ab",
      result: "failed",
    });
    activeCaseDoc = {
      ...caseDoc,
      lastMessageRun: iterationA._id,
      models: [
        { provider: "openai", model: "gpt-5" },
        { provider: "anthropic", model: "claude" },
      ],
    };
    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:getTestIteration") {
        const iterationId = (args as { iterationId?: string }).iterationId;
        if (iterationId === iterationA._id) return iterationA;
        if (iterationId === iterationB._id) return iterationB;
      }
      return originalQuery?.(name, args);
    });
    const summaryA: QuickRunExecutionSummary = {
      total: 2, completed: 1, failed: 0, inProgress: 0, unavailable: 1,
      iterations: [
        { status: "unavailable", result: "unavailable" },
        { iterationId: iterationA._id, status: "completed", result: "passed" },
      ],
    };
    const summaryB: QuickRunExecutionSummary = {
      total: 2, completed: 0, failed: 1, inProgress: 0, unavailable: 1,
      iterations: [
        { status: "unavailable", result: "unavailable" },
        { iterationId: iterationB._id, status: "failed", result: "failed" },
      ],
    };
    const state = buildQuickRunNavigationState({
      iteration: null,
      runs: [
        { modelValue: "openai/gpt-5", iteration: null, executionSummary: summaryA },
        { modelValue: "anthropic/claude", iteration: null, executionSummary: summaryB },
      ],
    }, iterationA._id);
    window.history.replaceState(state, "", `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${iterationA._id}`);
    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[iterationA, iterationB]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          { id: "openai/gpt-5", name: "GPT-5", provider: "openai" },
          { id: "anthropic/claude", name: "Claude", provider: "anthropic" },
        ]}
        openCompareFromRoute
        openCompareIterationId={iterationA._id}
      />,
    );

    await waitFor(() => {
      expect(within(getCompareCard("GPT-5")).getByTestId("compare-run-chat-surface"))
        .toHaveAttribute("data-iteration", iterationA._id);
      expect(within(getCompareCard("Claude")).getByTestId("compare-run-chat-surface"))
        .toHaveAttribute("data-iteration", iterationB._id);
    });
    expect(state.quickRunExecutionSummaries).toContainEqual(
      expect.objectContaining({ iterationId: iterationB._id, modelValue: "anthropic/claude" }),
    );
  });

  it.each([
    { failure: "preparation failure", status: "setup_failed" },
    { failure: "request failure", status: "failed" },
  ] as const)("keeps a $failure off unrelated historical traces", async ({ status }) => {
    const historicalA = makeCompletedIteration({
      id: "iter-history-a",
      provider: "openai",
      model: "gpt-5",
      durationMs: 100,
      tokensUsed: 10,
      toolCallCount: 0,
    });
    const savedB = makeCompletedIteration({
      id: "iter-saved-b",
      provider: "anthropic",
      model: "claude",
      durationMs: 100,
      tokensUsed: 10,
      toolCallCount: 0,
    });
    activeCaseDoc = {
      ...caseDoc,
      lastMessageRun: savedB._id,
      models: [
        { provider: "openai", model: "gpt-5" },
        { provider: "anthropic", model: "claude" },
      ],
    };
    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:getTestIteration") {
        const iterationId = (args as { iterationId?: string }).iterationId;
        if (iterationId === historicalA._id) return historicalA;
        if (iterationId === savedB._id) return savedB;
      }
      return originalQuery?.(name, args);
    });
    const state = buildQuickRunNavigationState(
      {
        iteration: savedB,
        runs: [
          {
            modelValue: "openai/gpt-5",
            success: false,
            iteration: null,
            executionSummary: {
              total: 1,
              completed: 0,
              failed: 1,
              inProgress: 0,
              iterations: [{ status, result: "failed" }],
            },
          },
          {
            modelValue: "anthropic/claude",
            success: true,
            iteration: savedB,
            executionSummary: summarizeIteration(savedB),
          },
        ],
      },
      savedB._id,
    );
    window.history.replaceState(
      state,
      "",
      `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${savedB._id}`,
    );
    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[historicalA, savedB]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          { id: "openai/gpt-5", name: "GPT-5", provider: "openai" },
          { id: "anthropic/claude", name: "Claude", provider: "anthropic" },
        ]}
        openCompareFromRoute
        openCompareIterationId={savedB._id}
      />,
    );

    const runsTab = screen.getByRole("tab", {
      name: "View results, no single outcome",
    });
    expect(runsTab.querySelector("span")).toBeNull();
    expect(
      screen.queryByRole("tab", { name: "View results, last run passed" }),
    ).not.toBeInTheDocument();

    const failedCard = getCompareCard("GPT-5");
    const savedCard = getCompareCard("Claude");
    await waitFor(() => {
      expect(within(failedCard).getByRole("alert")).toHaveTextContent(
        "Couldn't complete 1 iteration. Check the case history.",
      );
      expect(within(savedCard).getByTestId("compare-run-chat-surface"))
        .toHaveAttribute("data-iteration", savedB._id);
    });
    expect(within(failedCard).queryByTestId("compare-run-chat-surface"))
      .not.toBeInTheDocument();
  });

  it("applies an environment failure to the saved Compare key, not its target key", async () => {
    const anchorRow = makeCompletedIteration({
      id: "iter-environment-primary",
      provider: "anthropic",
      model: "claude",
      durationMs: 100,
      tokensUsed: 10,
      toolCallCount: 0,
      compareRunId: "quick-environment",
    });
    const savedRow = makeCompletedIteration({
      id: "iter-environment-failure",
      provider: "openai",
      model: "openai/gpt-5",
      durationMs: 100,
      tokensUsed: 10,
      toolCallCount: 0,
      compareRunId: "quick-environment",
    });
    activeCaseDoc = {
      ...caseDoc,
      lastMessageRun: anchorRow._id,
      models: [{ provider: "openai", model: "openai/gpt-5" }],
    };
    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      const iterationId = (args as { iterationId?: string }).iterationId;
      if (name === "testSuites:getTestIteration") {
        if (iterationId === anchorRow._id) return anchorRow;
        if (iterationId === savedRow._id) return savedRow;
      }
      return originalQuery?.(name, args);
    });
    const state = buildQuickRunNavigationState(
      {
        iteration: null,
        runs: [
          {
            modelValue: "anthropic/claude",
            iteration: anchorRow,
            executionSummary: summarizeIteration(anchorRow),
          },
          {
            modelValue: "openai/gpt-5 (2)",
            iteration: null,
            executionSummary: {
              total: 1,
              completed: 0,
              failed: 1,
              inProgress: 0,
              iterations: [
                { iterationId: savedRow._id, status: "failed", result: "failed" },
              ],
            },
          },
        ],
      },
      anchorRow._id,
    );
    window.history.replaceState(
      state,
      "",
      `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${anchorRow._id}`,
    );
    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[anchorRow, savedRow]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          { id: "openai/gpt-5", name: "GPT-5", provider: "openai" },
        ]}
        openCompareFromRoute
        openCompareIterationId={anchorRow._id}
      />,
    );

    const card = getCompareCard("GPT-5");
    await waitFor(() => {
      expect(within(card).getByRole("alert")).toHaveTextContent(
        "Couldn't complete 1 iteration. Check the case history.",
      );
      expect(within(card).getByTestId("compare-run-chat-surface"))
        .toHaveAttribute("data-iteration", savedRow._id);
    });
    expect(state.quickRunExecutionSummaries?.[0]?.modelValue)
      .toBe("anthropic/claude");
    expect(state.quickRunExecutionSummaries?.[1]).toMatchObject({
      iterationId: savedRow._id,
      modelValue: "openai/gpt-5 (2)",
    });
  });

  it("reconciles the same saved repetition when it completes after replay", async () => {
    const runningIteration: EvalIteration = {
      ...baseIteration,
      _id: "iter-replayed-running",
      status: "running",
      result: "pending",
      testCaseSnapshot: { ...baseIteration.testCaseSnapshot!, provider: "openai", model: "gpt-4" },
    };
    const completedIteration: EvalIteration = {
      ...runningIteration,
      status: "completed",
      result: "passed",
    };
    const summary: QuickRunExecutionSummary = {
      total: 2,
      completed: 1,
      failed: 0,
      inProgress: 1,
      iterations: [
        { iterationId: runningIteration._id, status: "in_progress" },
        { iterationId: "iter-sibling", status: "completed", result: "passed" },
      ],
    };
    activeCaseDoc = { ...caseDoc, lastMessageRun: runningIteration._id };
    let persisted = runningIteration;
    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((name: string, args: unknown) =>
      name === "testSuites:getTestIteration" &&
      (args as { iterationId?: string }).iterationId === runningIteration._id
        ? persisted
        : originalQuery?.(name, args),
    );
    const state = buildQuickRunNavigationState(
      { iteration: runningIteration, executionSummary: summary },
      runningIteration._id,
    );
    window.history.replaceState(state, "", `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${runningIteration._id}`);
    const view = renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[runningIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[{ id: "gpt-4", name: "GPT-4", provider: "openai" }]}
        openCompareFromRoute
        openCompareIterationId={runningIteration._id}
      />,
    );
    await waitFor(() =>
      expect(
        within(getCompareCard("GPT-4")).getByTestId("compare-run-chat-surface"),
      ).toHaveAttribute("data-is-loading", "true"),
    );
    expect(
      within(getCompareCard("GPT-4")).getByTestId("compare-run-chat-surface"),
    ).toHaveAttribute("data-iteration", runningIteration._id);

    persisted = completedIteration;
    view.rerender(
      <PreferencesStoreProvider themeMode="light" themePreset="default" hostStyle="claude">
        <TestTemplateEditor
          suiteIterations={[completedIteration]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={[{ id: "gpt-4", name: "GPT-4", provider: "openai" }]}
          openCompareFromRoute
          openCompareIterationId={runningIteration._id}
        />
      </PreferencesStoreProvider>,
    );
    await waitFor(() => {
      const card = within(getCompareCard("GPT-4"));
      expect(card.getByLabelText("Passed")).toBeInTheDocument();
      expect(card.getByTestId("compare-run-chat-surface")).toHaveAttribute(
        "data-is-loading",
        "false",
      );
    });
    expect(state.quickRunExecutionSummaries?.[0]?.summary?.iterations).toContainEqual(
      { iterationId: "iter-sibling", status: "completed", result: "passed" },
    );
  });

  it("retains the live Compare aggregate through history updates until siblings settle", async () => {
    const routeAnchor = makeCompletedIteration({
      id: "iter-quick-anchor",
      provider: "openai",
      model: "gpt-4",
      durationMs: 900,
      tokensUsed: 90,
      toolCallCount: 1,
    });
    const view = await runCompareWithSummaries({
      "gpt-4": summarizeIterations([
        { iterationId: "iter-gpt-4", status: "in_progress" },
        { iterationId: "iter-gpt-4-sibling", status: "in_progress" },
      ]),
      "claude-4.5-sonnet": summarizeIterations([
        { iterationId: "iter-claude-4.5-sonnet", status: "completed", result: "passed" },
      ]),
      "gemini-2.5-pro": summarizeIterations([
        { iterationId: "iter-gemini-2.5-pro", status: "completed", result: "passed" },
      ]),
    }, routeAnchor);
    const primary = {
      ...makeCompletedIteration({ id: "iter-gpt-4", provider: "openai", model: "gpt-4", durationMs: 900, tokensUsed: 90, toolCallCount: 1, compareRunId: "history-refresh" }),
      createdAt: 20_000,
      startedAt: 20_000,
    };
    const sibling = {
      ...makeCompletedIteration({ id: "iter-gpt-4-sibling", provider: "openai", model: "gpt-4", durationMs: 900, tokensUsed: 90, toolCallCount: 1, compareRunId: "history-refresh", status: "running", result: "pending" }),
      createdAt: 21_000,
      startedAt: 21_000,
    };
    const rerenderHistory = (suiteIterations: EvalIteration[]) =>
      view.rerender(
        <PreferencesStoreProvider themeMode="light" themePreset="default" hostStyle="claude">
          <TestTemplateEditor suiteIterations={suiteIterations} suiteId="suite-1" selectedTestCaseId="case-1" connectedServerNames={new Set(["srv"])} projectId={null} availableModels={compareAvailableModels} openCompareIterationId={routeAnchor._id} />
        </PreferencesStoreProvider>,
      );
    rerenderHistory([routeAnchor, primary, sibling]);
    const modelCompletions = () => analyticsTrackMock.mock.calls.filter(
      ([name, properties]) => name === "compare_model_completed" && properties.model === "openai/gpt-4",
    );
    await waitFor(() => expect(within(getCompareCard("GPT-4")).queryByLabelText("Passed")).not.toBeInTheDocument());
    expect(modelCompletions()).toHaveLength(0);

    rerenderHistory([routeAnchor, primary, { ...sibling, status: "failed", result: "failed" }]);
    await waitFor(() => expect(modelCompletions()).toHaveLength(1));
    await waitFor(() => expect(within(getCompareCard("GPT-4")).getByLabelText("Failed")).toBeInTheDocument());
    expect(modelCompletions()).toHaveLength(1);
    expect(modelCompletions()[0]?.[1]).toMatchObject({ result: "execution_failed" });
    expect(modelCompletions()[0]?.[1]).not.toHaveProperty("duration_ms");
    expect(modelCompletions()[0]?.[1]).not.toHaveProperty("tool_call_count");
    expect(modelCompletions()[0]?.[1]).not.toHaveProperty("mismatch_count");
  });

  it("keeps the failed live aggregate when history already contains its passing representative", async () => {
    const savedRepresentative = {
      ...makeCompletedIteration({
        id: "iter-saved-sibling-before-completion",
        provider: "openai",
        model: "gpt-4",
        durationMs: 900,
        tokensUsed: 90,
        toolCallCount: 1,
        compareRunId: "prior-compare",
      }),
      createdAt: 20_000,
      startedAt: 20_000,
      updatedAt: 20_900,
    };
    let releaseCompletion!: () => void;
    const completionGate = new Promise<void>((resolve) => {
      releaseCompletion = resolve;
    });
    const gptSummary = summarizeIterations([
      { status: "failed", result: "failed" },
      {
        iterationId: savedRepresentative._id,
        status: "completed",
        result: "passed",
      },
    ]);
    const staleRouteSummary = summarizeIterations([
      {
        iterationId: savedRepresentative._id,
        status: "completed",
        result: "passed",
      },
    ]);
    const view = await runCompareWithSummaries(
      {
        "gpt-4": gptSummary,
      },
      savedRepresentative,
      {
        initialIterations: [savedRepresentative],
        completionGate,
        routeExecutionSummaries: [
          {
            iterationId: savedRepresentative._id,
            modelValue: "openai/gpt-4",
            summary: staleRouteSummary,
          },
        ],
        openCompareFromRoute: true,
        caseDoc: {
          ...caseDoc,
          models: [{ provider: "openai", model: "gpt-4" }],
        },
      },
    );

    const user = userEvent.setup();
    expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("tab", { name: "View results, run in progress" }),
    ).toBeInTheDocument();
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          simpleCaseEditor
          suiteIterations={[savedRepresentative]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          openCompareIterationId={savedRepresentative._id}
        />,
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("case-run-status")).toHaveTextContent("Running");
    });
    await act(async () => {
      releaseCompletion();
      await Promise.all(
        streamEvalTestCaseMock.mock.results.map((result) =>
          result.type === "return" ? result.value : undefined,
        ),
      );
    });

    const detail = within(getCompareCard("GPT-4"));
    await waitFor(() => {
      expect(detail.getByLabelText("Failed")).toBeInTheDocument();
      expect(detail.queryByLabelText("Passed")).not.toBeInTheDocument();
      expect(screen.getByTestId("case-run-status")).toHaveTextContent("Failed");
      expect(screen.getByTestId("case-run-status")).not.toHaveTextContent(
        "Passed",
      );
    });
    await user.click(detail.getByRole("button", { name: "Scorecard" }));
    const scorecard = detail.getByTestId("trial-scorecard");
    expect(scorecard).not.toHaveTextContent(/\bPassed\b/);
    await user.click(detail.getByRole("button", { name: "Chat" }));
    await waitFor(() => {
      expect(detail.getByTestId("compare-run-chat-surface")).toHaveAttribute(
        "data-iteration",
        savedRepresentative._id,
      );
    });

    const completionEvents = analyticsTrackMock.mock.calls.filter(
      ([name, properties]) =>
        name === "compare_model_completed" &&
        properties.model === "openai/gpt-4",
    );
    expect(completionEvents).toHaveLength(1);
    expect(completionEvents[0]?.[1]).toMatchObject({ result: "execution_failed" });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByTestId("case-run-status")).not.toBeInTheDocument();
    });
    const savedRow = screen.getByTestId("case-run-row");
    await user.click(savedRow);
    await waitFor(() => {
      expect(screen.getByTestId("case-run-status")).toHaveTextContent("Passed");
    });
    rerenderWithProviders(
      view,
      <TestTemplateEditor
        suiteIterations={[savedRepresentative]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={compareAvailableModels}
        openCompareFromRoute
        openCompareIterationId={savedRepresentative._id}
      />,
    );
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: "View results, last run failed" }),
      ).toBeInTheDocument();
    });
    await user.keyboard("{Escape}");
  });

  it("uses the active Quick aggregate for ordinary Edit/Preview navigation", async () => {
    const summary = summarizeIterations([
      {
        iterationId: baseIteration._id,
        status: "completed",
        result: "passed",
      },
      { status: "failed", result: "failed" },
    ]);
    let releaseCompletion!: () => void;
    const completionGate = new Promise<void>((resolve) => {
      releaseCompletion = resolve;
    });
    const view = await runCompareWithSummaries(
      { "gpt-4": summary },
      baseIteration,
      {
        initialIterations: [baseIteration],
        completionGate,
        routeExecutionSummaries: [
          {
            iterationId: baseIteration._id,
            modelValue: "openai/gpt-4",
            summary: summarizeIteration(baseIteration),
          },
        ],
        caseDoc: {
          ...caseDoc,
          models: [{ provider: "openai", model: "gpt-4" }],
        },
        openCompareFromRoute: true,
      },
    );
    expect(
      screen.getByRole("tab", { name: "View results, run in progress" }),
    ).toBeInTheDocument();

    const user = userEvent.setup();
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          simpleCaseEditor
          suiteIterations={[baseIteration]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          openCompareIterationId={baseIteration._id}
          openCompareFromRoute={false}
        />,
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("case-run-status")).toHaveTextContent(
        "Running",
      );
      expect(
        screen
          .getAllByTestId("case-run-row")
          .some(
            (row) =>
              within(row).getByTestId("case-run-number").textContent === "#1",
          ),
      ).toBe(true);
    });
    await act(async () => {
      releaseCompletion();
      await Promise.all(
        streamEvalTestCaseMock.mock.results.map((result) =>
          result.type === "return" ? result.value : undefined,
        ),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("case-run-status")).toHaveTextContent("Failed");
      expect(screen.getByTestId("case-run-status")).not.toHaveTextContent(
        "Passed",
      );
    });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByTestId("case-run-status")).not.toBeInTheDocument();
    });
    const savedRow = screen
      .getAllByTestId("case-run-row")
      .find(
        (row) =>
          within(row).getByTestId("case-run-number").textContent === "#1",
      );
    expect(savedRow).toBeDefined();
    expect(within(savedRow!).getByText("Passed")).toBeInTheDocument();
    await user.click(savedRow!);
    await waitFor(() => {
      expect(screen.getByTestId("case-run-status")).toHaveTextContent(
        "Passed",
      );
    });
    rerenderWithProviders(
      view,
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={compareAvailableModels}
        openCompareIterationId={baseIteration._id}
        openCompareFromRoute={false}
      />,
    );
    const runsTab = await screen.findByRole("tab", { name: /Runs/ });
    expect(within(runsTab).getByText("1")).toBeInTheDocument();
    expect(
      [...runsTab.querySelectorAll("span")].some((badge) =>
        badge.className.includes("bg-destructive/50"),
      ),
    ).toBe(true);
  });

  it("keeps a preparation failure in the active Quick cue without an attempt", async () => {
    const caseWithPreparationFailure = {
      ...caseDoc,
      models: [
        { provider: "openai", model: "gpt-4" },
        { provider: "anthropic", model: "claude" },
      ],
    };
    let releaseCompletion!: () => void;
    const completionGate = new Promise<void>((resolve) => {
      releaseCompletion = resolve;
    });
    prepareSingleTestCaseRunMock.mockRejectedValueOnce(
      new Error("Model preparation failed"),
    );
    const priorAttemptCount = createAttemptIdMock.mock.calls.length;
    const view = await runCompareWithSummaries(
      {
        claude: summarizeIterations([
          { status: "completed", result: "passed" },
        ]),
      },
      baseIteration,
      {
        initialIterations: [baseIteration],
        caseDoc: caseWithPreparationFailure,
        expectedStreamCount: 1,
        completionGate,
        routeExecutionSummaries: [
          {
            iterationId: baseIteration._id,
            modelValue: "openai/gpt-4",
            summary: summarizeIteration(baseIteration),
          },
        ],
        openCompareFromRoute: true,
      },
    );

    expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    expect(streamEvalTestCaseMock.mock.calls[0]?.[0]).toMatchObject({
      model: "claude",
      provider: "anthropic",
    });
    const failedCard = getCompareCard("GPT-4");
    expect(within(failedCard).getByLabelText("Failed")).toBeInTheDocument();
    expect(
      within(failedCard).getAllByText("Model preparation failed").length,
    ).toBeGreaterThan(0);
    expect(
      analyticsTrackMock.mock.calls.filter(
        ([name, properties]) =>
          name === "compare_model_completed" &&
          properties.model === "openai/gpt-4",
      ),
    ).toHaveLength(0);
    expect(createAttemptIdMock).toHaveBeenCalledTimes(priorAttemptCount + 1);
    const user = userEvent.setup();
    await act(async () => {
      releaseCompletion();
      await Promise.all(
        streamEvalTestCaseMock.mock.results.map((result) =>
          result.type === "return" ? result.value : undefined,
        ),
      );
    });
    await waitFor(() => {
      expect(
        within(getCompareCard("Claude")).getByLabelText("Passed"),
      ).toBeInTheDocument();
    });
    const failedCardAfterCompletion = getCompareCard("GPT-4");
    expect(
      within(failedCardAfterCompletion).getByLabelText("Failed"),
    ).toBeInTheDocument();
    expect(
      within(failedCardAfterCompletion).getAllByText("Model preparation failed")
        .length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByRole("tab", { name: "View results, no single outcome" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "View results, last run passed" }),
    ).not.toBeInTheDocument();
    expect(
      analyticsTrackMock.mock.calls.filter(
        ([name, properties]) =>
          name === "compare_model_completed" &&
          properties.model === "openai/gpt-4",
      ),
    ).toHaveLength(0);

    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          simpleCaseEditor
          suiteIterations={[baseIteration]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          openCompareIterationId={baseIteration._id}
          openCompareFromRoute={false}
        />,
      );
    });
    await waitFor(() => {
      expect(
        screen
          .getAllByTestId("case-run-row")
          .some(
            (row) =>
              within(row).getByTestId("case-run-number").textContent === "#1",
          ),
      ).toBe(true);
    });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByTestId("case-run-status")).not.toBeInTheDocument();
    });
    const savedRow = screen
      .getAllByTestId("case-run-row")
      .find(
        (row) =>
          within(row).getByTestId("case-run-number").textContent === "#1",
      );
    expect(savedRow).toBeDefined();
    expect(within(savedRow!).getByText("Passed")).toBeInTheDocument();
    await user.click(savedRow!);
    await waitFor(() => {
      expect(screen.getByTestId("case-run-status")).toHaveTextContent(
        "Passed",
      );
    });
    rerenderWithProviders(
      view,
      <TestTemplateEditor
        suiteIterations={[baseIteration]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={compareAvailableModels}
        openCompareIterationId={baseIteration._id}
        openCompareFromRoute={false}
      />,
    );
    const runsTab = await screen.findByRole("tab", { name: /Runs/ });
    expect(within(runsTab).getByText("1")).toBeInTheDocument();
    expect(runsTab.querySelectorAll("span")).toHaveLength(1);
  });

  it("resets the active Quick group for a new saved compare and failed preflight", async () => {
    const savedRepresentative = makeCompletedIteration({
      id: "iter-prior-compare",
      provider: "openai",
      model: "gpt-4",
      durationMs: 900,
      tokensUsed: 90,
      toolCallCount: 1,
      compareRunId: "prior-compare",
    });
    const targetSavedCompare = makeCompletedIteration({
      id: "iter-target-compare",
      provider: "openai",
      model: "gpt-4",
      durationMs: 700,
      tokensUsed: 70,
      toolCallCount: 2,
      compareRunId: "target-compare",
    });
    const view = await runCompareWithSummaries(
      {
        "gpt-4": summarizeIterations([
          { status: "failed", result: "failed" },
          {
            iterationId: savedRepresentative._id,
            status: "completed",
            result: "passed",
          },
        ]),
      },
      savedRepresentative,
      {
        initialIterations: [savedRepresentative],
        routeExecutionSummaries: [
          {
            iterationId: savedRepresentative._id,
            modelValue: "openai/gpt-4",
            summary: summarizeIteration(savedRepresentative),
          },
        ],
        caseDoc: {
          ...caseDoc,
          models: [{ provider: "openai", model: "gpt-4" }],
        },
        openCompareFromRoute: true,
      },
    );
    const user = userEvent.setup();
    let selectedTab: "edit" | "runs" | null = null;

    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: "View results, last run failed" }),
      ).toBeInTheDocument();
      expect(
        within(getCompareCard("GPT-4")).getByTestId(
          "compare-run-chat-surface",
        ),
      ).toHaveAttribute("data-iteration", savedRepresentative._id);
    });

    const renderEditor = (
      anchor: EvalIteration,
      suiteIterations: EvalIteration[],
      openCompareFromRoute: boolean,
    ) => (
      <TestTemplateEditor
        suiteIterations={suiteIterations}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={compareAvailableModels}
        openCompareIterationId={anchor._id}
        openCompareFromRoute={openCompareFromRoute}
        onSelectTab={(tab) => {
          selectedTab = tab;
        }}
      />
    );

    await act(async () => {
      rerenderWithProviders(
        view,
        renderEditor(savedRepresentative, [savedRepresentative], true),
      );
    });
    await user.click(screen.getByRole("tab", { name: "Edit" }));
    expect(selectedTab).toBe("edit");
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          suiteIterations={[savedRepresentative]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          openCompareIterationId={null}
          openCompareFromRoute={false}
          onSelectTab={(tab) => {
            selectedTab = tab;
          }}
        />,
      );
    });
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          suiteIterations={[savedRepresentative]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          openCompareIterationId={null}
          openCompareFromRoute={true}
          onSelectTab={(tab) => {
            selectedTab = tab;
          }}
        />,
      );
    });
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: "View results, last run failed" }),
      ).toBeInTheDocument();
      expect(
        within(getCompareCard("GPT-4")).getByTestId(
          "compare-run-chat-surface",
        ),
      ).toHaveAttribute("data-iteration", savedRepresentative._id);
    });

    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (
        name === "testSuites:getTestIteration" &&
        (args as { iterationId?: string } | null)?.iterationId ===
          targetSavedCompare._id
      ) {
        return targetSavedCompare;
      }
      return originalQuery?.(name, args);
    });
    window.history.replaceState(
      buildQuickRunNavigationState(
        {
          iteration: targetSavedCompare,
          runs: [
            {
              modelValue: "openai/gpt-4",
              success: true,
              iteration: targetSavedCompare,
              executionSummary: summarizeIteration(targetSavedCompare),
            },
          ],
        },
        targetSavedCompare._id,
      ),
      "",
      `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${targetSavedCompare._id}`,
    );
    await act(async () => {
      rerenderWithProviders(
        view,
        renderEditor(
          targetSavedCompare,
          [savedRepresentative, targetSavedCompare],
          true,
        ),
      );
    });
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /View results/ })).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("tab", { name: "View results, last run passed" }),
    ).toBeInTheDocument();
    expect(
      within(getCompareCard("GPT-4")).getByTestId(
        "compare-run-chat-surface",
      ),
    ).toHaveAttribute("data-iteration", targetSavedCompare._id);

    const priorCompletionCount = analyticsTrackMock.mock.calls.filter(
      ([name, properties]) =>
        name === "compare_model_completed" &&
        properties.model === "openai/gpt-4",
    ).length;
    prepareSingleTestCaseRunMock.mockRejectedValueOnce(
      new Error("Model preparation failed"),
    );
    await user.click(
      screen.queryByRole("button", { name: /run compare|quick run/i }) ??
        screen.getByRole("button", { name: /retry all/i }),
    );
    await waitFor(() => {
      expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      within(getCompareCard("GPT-4")).getAllByText("Model preparation failed")
        .length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole("tab", { name: "View results, last run failed" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "View results, last run passed" }),
    ).not.toBeInTheDocument();
    expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    expect(
      analyticsTrackMock.mock.calls.filter(
        ([name, properties]) =>
          name === "compare_model_completed" &&
          properties.model === "openai/gpt-4",
      ),
    ).toHaveLength(priorCompletionCount);

    await user.click(screen.getByRole("tab", { name: "Edit" }));
    expect(selectedTab).toBe("edit");
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          suiteIterations={[savedRepresentative, targetSavedCompare]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          openCompareIterationId={null}
          openCompareFromRoute={false}
          onSelectTab={(tab) => {
            selectedTab = tab;
          }}
        />,
      );
    });
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          suiteIterations={[savedRepresentative, targetSavedCompare]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          openCompareIterationId={null}
          openCompareFromRoute={true}
          onSelectTab={(tab) => {
            selectedTab = tab;
          }}
        />,
      );
    });
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /View results/ })).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("tab", { name: "View results, last run failed" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "View results, last run passed" }),
    ).not.toBeInTheDocument();
  });

  it("suppresses a duplicate Retry all click while preparation is pending", async () => {
    const savedCompare = makeCompletedIteration({
      id: "iter-double-run-saved",
      provider: "openai",
      model: "gpt-4",
      compareRunId: "double-run-saved",
    });
    let releasePreparation!: () => void;
    const preparationGate = new Promise<void>((resolve) => {
      releasePreparation = resolve;
    });
    const prepare = prepareSingleTestCaseRunMock.getMockImplementation();
    expect(prepare).toBeDefined();
    prepareSingleTestCaseRunMock.mockImplementationOnce(async (...args) => {
      await preparationGate;
      return prepare!(...args);
    });

    let preparationCount = 0;
    const view = await runCompareWithSummaries(
      { "gpt-4": summarizeIteration(savedCompare) },
      savedCompare,
      {
        initialIterations: [savedCompare],
        caseDoc: {
          ...caseDoc,
          models: [{ provider: "openai", model: "gpt-4" }],
        },
        openCompareFromRoute: true,
        expectedStreamCount: 1,
        doubleClickDuringPreparation: {
          afterFirstClick: async () => {
            await waitFor(() => {
              expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(1);
            });
          },
          afterSecondClick: async () => {
            await act(async () => {
              await Promise.resolve();
              await Promise.resolve();
            });
            preparationCount = prepareSingleTestCaseRunMock.mock.calls.length;
            await act(async () => {
              releasePreparation();
              await Promise.resolve();
            });
            expect(preparationCount).toBe(1);
          },
        },
      },
    );

    expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(1);
    expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it.each([
    {
      label: "Retry all then Retry X",
      firstModelCount: 2,
      firstClick: async (
        _view: ReturnType<typeof renderWithProviders>,
        user: ReturnType<typeof userEvent.setup>,
      ) => user.click(screen.getByRole("button", { name: "Retry all" })),
      secondClick: async (
        _view: ReturnType<typeof renderWithProviders>,
        user: ReturnType<typeof userEvent.setup>,
      ) =>
        user.click(
          within(getCompareCard("GPT-4")).getByRole("button", {
            name: "Retry",
          }),
        ),
    },
    {
      label: "Retry X then Retry all",
      firstModelCount: 1,
      firstClick: async (
        _view: ReturnType<typeof renderWithProviders>,
        user: ReturnType<typeof userEvent.setup>,
      ) =>
        user.click(
          within(getCompareCard("GPT-4")).getByRole("button", {
            name: "Retry",
          }),
        ),
      secondClick: async (
        _view: ReturnType<typeof renderWithProviders>,
        user: ReturnType<typeof userEvent.setup>,
      ) => user.click(screen.getByRole("button", { name: "Retry all" })),
    },
  ])("rejects overlapping model admission: $label", async (scenario) => {
    const savedX = makeCompletedIteration({
      id: "iter-overlap-x-saved",
      provider: "openai",
      model: "gpt-4",
      compareRunId: "overlap-saved",
      status: "failed",
      result: "failed",
    });
    const savedY = makeCompletedIteration({
      id: "iter-overlap-y-saved",
      provider: "anthropic",
      model: "claude-4.5-sonnet",
      compareRunId: "overlap-saved",
    });
    expect(savedX._id).not.toBe(savedY._id);
    expect(savedX.result).not.toBe(savedY.result);
    const summaryX = summarizeIteration(savedX);
    const summaryY = summarizeIteration(savedY);
    const preparation = createDeferred();
    const prepare = prepareSingleTestCaseRunMock.getMockImplementation();
    expect(prepare).toBeDefined();
    prepareSingleTestCaseRunMock.mockImplementationOnce(async (...args) => {
      await preparation.promise;
      return prepare!(...args);
    });

    const view = await runCompareWithSummaries(
      {
        "gpt-4": summaryX,
        "claude-4.5-sonnet": summaryY,
      },
      savedX,
      {
        initialIterations: [savedX, savedY],
        routeExecutionSummaries: [
          {
            iterationId: savedX._id,
            modelValue: "openai/gpt-4",
            summary: summaryX,
          },
          {
            iterationId: savedY._id,
            modelValue: "anthropic/claude-4.5-sonnet",
            summary: summaryY,
          },
        ],
        caseDoc: {
          ...caseDoc,
          models: [
            { provider: "openai", model: "gpt-4" },
            { provider: "anthropic", model: "claude-4.5-sonnet" },
          ],
        },
        openCompareFromRoute: true,
        expectedStreamCount: scenario.firstModelCount,
        doubleClickDuringPreparation: {
          firstClick: scenario.firstClick,
          afterFirstClick: async () => {
            await waitFor(() => {
              expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(
                scenario.firstModelCount,
              );
            });
          },
          secondClick: scenario.secondClick,
          afterSecondClick: async () => {
            const preparationCount = prepareSingleTestCaseRunMock.mock.calls.length;
            await act(async () => {
              preparation.resolve();
              await Promise.resolve();
            });
            expect(preparationCount).toBe(scenario.firstModelCount);
          },
        },
      },
    );

    expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(
      scenario.firstModelCount,
    );
    expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(
      scenario.firstModelCount,
    );
    view.unmount();
  });

  it("shares a new Compare group across disjoint retries without a reusable group", async () => {
    const savedX = makeCompletedIteration({
      id: "iter-no-group-x-saved",
      provider: "openai",
      model: "gpt-4",
      durationMs: 100,
      tokensUsed: 1,
      toolCallCount: 0,
      status: "failed",
      result: "failed",
    });
    const savedY = makeCompletedIteration({
      id: "iter-no-group-y-saved",
      provider: "anthropic",
      model: "claude-4.5-sonnet",
      durationMs: 100,
      tokensUsed: 1,
      toolCallCount: 0,
    });
    const failedSummary = summarizeIteration(savedX);
    const passedSummary = summarizeIteration(savedY);
    const preparation = createDeferred();
    const prepare = prepareSingleTestCaseRunMock.getMockImplementation();
    expect(prepare).toBeDefined();
    prepareSingleTestCaseRunMock.mockImplementation(async (...args) => {
      await preparation.promise;
      return prepare!(...args);
    });

    const view = await runCompareWithSummaries(
      {
        "gpt-4": summarizeIterations([
          {
            iterationId: "iter-gpt-4",
            status: "completed",
            result: "failed",
          },
        ]),
        "claude-4.5-sonnet": summarizeIterations([
          {
            iterationId: "iter-claude-4.5-sonnet",
            status: "completed",
            result: "passed",
          },
        ]),
      },
      savedX,
      {
        initialIterations: [savedX, savedY],
        routeExecutionSummaries: [
          {
            iterationId: savedX._id,
            modelValue: "openai/gpt-4",
            summary: failedSummary,
          },
          {
            iterationId: savedY._id,
            modelValue: "anthropic/claude-4.5-sonnet",
            summary: passedSummary,
          },
        ],
        caseDoc: {
          ...caseDoc,
          models: [
            { provider: "openai", model: "gpt-4" },
            { provider: "anthropic", model: "claude-4.5-sonnet" },
          ],
        },
        openCompareFromRoute: true,
        startWithoutRun: true,
      },
    );

    const user = userEvent.setup();
    await user.click(
      within(getCompareCard("GPT-4")).getByRole("button", { name: "Retry" }),
    );
    await waitFor(() => {
      expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(1);
    });
    await user.click(
      within(getCompareCard("Claude 4.5 Sonnet")).getByRole("button", {
        name: "Retry",
      }),
    );
    await waitFor(() => {
      expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(2);
    });
    expect(streamEvalTestCaseMock).not.toHaveBeenCalled();

    await act(async () => {
      preparation.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      await Promise.all(
        streamEvalTestCaseMock.mock.results.map((result) =>
          result.type === "return" ? result.value : undefined,
        ),
      );
    });

    const compareRunIds = streamEvalTestCaseMock.mock.calls.map(
      ([request]) => request.compareRunId,
    );
    expect(new Set(compareRunIds).size).toBe(1);
    expect(
      within(getCompareCard("GPT-4")).getByTestId(
        "compare-run-chat-surface",
      ),
    ).toHaveAttribute("data-iteration", "iter-gpt-4");
    expect(
      within(getCompareCard("Claude 4.5 Sonnet")).getByTestId(
        "compare-run-chat-surface",
      ),
    ).toHaveAttribute("data-iteration", "iter-claude-4.5-sonnet");
    expect(within(getCompareCard("GPT-4")).getByLabelText("Failed"))
      .toBeInTheDocument();
    expect(
      within(getCompareCard("Claude 4.5 Sonnet")).getByLabelText("Passed"),
    ).toBeInTheDocument();
    await user.click(
      within(getCompareCard("GPT-4")).getByRole("button", { name: "Retry" }),
    );
    await waitFor(() => {
      expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(3);
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(3);
    });
    await act(async () => {
      await streamEvalTestCaseMock.mock.results[2]?.value;
    });
    expect(streamEvalTestCaseMock.mock.calls[2]?.[0].compareRunId).toBe(
      compareRunIds[0],
    );
    view.unmount();
  });

  it("keeps anchor reservations through publication and blocks X Retry and Retry all", async () => {
    const savedX = makeCompletedIteration({
      id: "iter-staggered-x-saved",
      provider: "openai",
      model: "gpt-4",
      status: "failed",
      result: "failed",
    });
    const savedY = makeCompletedIteration({
      id: "iter-staggered-y-saved",
      provider: "anthropic",
      model: "claude-4.5-sonnet",
    });
    const targetSavedCompare = makeCompletedIteration({
      id: "iter-staggered-target",
      provider: "openai",
      model: "gpt-4",
      compareRunId: "staggered-target-group",
    });
    const summariesByModel: Record<string, QuickRunExecutionSummary> = {
      "gpt-4": summarizeIterations([
        {
          iterationId: "iter-gpt-4",
          status: "completed",
          result: "failed",
        },
      ]),
      "claude-4.5-sonnet": summarizeIterations([
        {
          iterationId: "iter-claude-4.5-sonnet",
          status: "completed",
          result: "passed",
        },
      ]),
    };
    const xPreparationGate = createDeferred();
    const retryPreparationGate = createDeferred();
    const xStreamGate = createDeferred();
    const prepare = prepareSingleTestCaseRunMock.getMockImplementation();
    expect(prepare).toBeDefined();
    let xPreparationCount = 0;
    prepareSingleTestCaseRunMock.mockImplementation(async (...args) => {
      if (
        (args[0] as { selectedModel?: string }).selectedModel ===
        "openai/gpt-4"
      ) {
        xPreparationCount += 1;
        if (xPreparationCount === 1) await xPreparationGate.promise;
        if (xPreparationCount === 2) await retryPreparationGate.promise;
      }
      return prepare!(...args);
    });
    const view = await runCompareWithSummaries(
      summariesByModel,
      savedX,
      {
        initialIterations: [savedX, savedY],
        routeExecutionSummaries: [
          {
            iterationId: savedX._id,
            modelValue: "openai/gpt-4",
            summary: summarizeIteration(savedX),
          },
          {
            iterationId: savedY._id,
            modelValue: "anthropic/claude-4.5-sonnet",
            summary: summarizeIteration(savedY),
          },
        ],
        caseDoc: {
          ...caseDoc,
          models: [
            { provider: "openai", model: "gpt-4" },
            { provider: "anthropic", model: "claude-4.5-sonnet" },
          ],
        },
        openCompareFromRoute: true,
        startWithoutRun: true,
      },
    );
    const xSignals: AbortSignal[] = [];
    const ySignals: AbortSignal[] = [];
    streamEvalTestCaseMock.mockImplementation(
      async (
        request: {
          model: string;
          provider: string;
          compareRunId?: string;
        },
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
        signal: AbortSignal,
      ) => {
        const iterationId = `iter-${request.model}`;
        const iteration = makeCompletedIteration({
          id: iterationId,
          provider: request.provider,
          model: request.model,
          compareRunId: request.compareRunId,
          ...(request.model === "gpt-4"
            ? { status: "failed" as const, result: "failed" as const }
            : {}),
        });
        const complete = () => {
          onEvent({
            type: "complete",
            iterationId,
            iteration,
            executionSummary: summariesByModel[request.model],
          });
        };
        if (request.model !== "gpt-4") {
          ySignals.push(signal);
          complete();
          return;
        }
        xSignals.push(signal);
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(new DOMException("Aborted", "AbortError"));
          signal.addEventListener("abort", abort, { once: true });
          xStreamGate.promise.then(() => {
            signal.removeEventListener("abort", abort);
            if (signal.aborted) {
              reject(new DOMException("Aborted", "AbortError"));
              return;
            }
            complete();
            resolve();
          });
        });
      },
    );

    const user = userEvent.setup();
    try {
      await user.click(
        within(getCompareCard("GPT-4")).getByRole("button", { name: "Retry" }),
      );
      await waitFor(() => {
        expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(1);
      });
      await user.click(
        within(getCompareCard("Claude 4.5 Sonnet")).getByRole("button", {
          name: "Retry",
        }),
      );
      await waitFor(() => {
        expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
      });
      await act(async () => {
        await Promise.all(
          streamEvalTestCaseMock.mock.results.map((result) =>
            result.type === "return" ? result.value : undefined,
          ),
        );
      });
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Retry all" })).toBeEnabled();
      });
      expect(
        within(getCompareCard("Claude 4.5 Sonnet")).getByLabelText("Passed"),
      ).toBeInTheDocument();

      const retryX = within(getCompareCard("GPT-4")).getByRole("button", {
        name: "Retry",
      });
      expect(retryX).toBeEnabled();
      await user.click(retryX);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(xPreparationCount).toBe(1);
      const retryAll = screen.getByRole("button", { name: "Retry all" });
      expect(retryAll).toBeEnabled();
      await user.click(retryAll);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(xPreparationCount).toBe(1);
      expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(2);
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
      expect(xSignals).toHaveLength(0);

      const originalQuery = useQueryMock.getMockImplementation();
      useQueryMock.mockImplementation((name: string, args: unknown) => {
        if (
          name === "testSuites:getTestIteration" &&
          (args as { iterationId?: string } | null)?.iterationId ===
            targetSavedCompare._id
        ) {
          return targetSavedCompare;
        }
        return originalQuery?.(name, args);
      });
      const targetSummary = summarizeIteration(targetSavedCompare);
      window.history.replaceState(
        buildQuickRunNavigationState(
          {
            iteration: targetSavedCompare,
            runs: [
              {
                modelValue: "openai/gpt-4",
                success: true,
                iteration: targetSavedCompare,
                executionSummary: targetSummary,
              },
            ],
          },
          targetSavedCompare._id,
        ),
        "",
        `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${targetSavedCompare._id}`,
      );
      await act(async () => {
        rerenderWithProviders(
          view,
          <TestTemplateEditor
            suiteIterations={[savedX, savedY, targetSavedCompare]}
            suiteId="suite-1"
            selectedTestCaseId="case-1"
            connectedServerNames={new Set(["srv"])}
            projectId={null}
            availableModels={compareAvailableModels}
            openCompareIterationId={targetSavedCompare._id}
            openCompareFromRoute
          />,
        );
      });
      await waitFor(() => {
        expect(
          within(getCompareCard("GPT-4")).getByTestId(
            "compare-run-chat-surface",
          ),
        ).toHaveAttribute("data-iteration", targetSavedCompare._id);
      });

      await act(async () => {
        xPreparationGate.resolve();
        retryPreparationGate.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(2);
      });
      expect(xSignals).toHaveLength(1);
      expect(xSignals[0]?.aborted).toBe(false);
      expect(ySignals[0]?.aborted).toBe(false);
      expect(streamEvalTestCaseMock.mock.calls[1]?.[0].model).toBe("gpt-4");
      expect(
        streamEvalTestCaseMock.mock.calls.filter(
          ([request]) => request.model === "gpt-4",
        ),
      ).toHaveLength(1);
      expect(streamEvalTestCaseMock.mock.calls[1]?.[0].compareRunId).toBe(
        streamEvalTestCaseMock.mock.calls[0]?.[0].compareRunId,
      );
      await act(async () => {
        xStreamGate.resolve();
        await Promise.all(
          streamEvalTestCaseMock.mock.results.map((result) =>
            result.type === "return" ? result.value : undefined,
          ),
        );
      });
      expect(xSignals[0]?.aborted).toBe(false);
      expect(
        within(getCompareCard("GPT-4")).getByTestId(
          "compare-run-chat-surface",
        ),
      ).toHaveAttribute("data-iteration", targetSavedCompare._id);
    } finally {
      await act(async () => {
        xPreparationGate.resolve();
        retryPreparationGate.resolve();
        xStreamGate.resolve();
        await Promise.resolve();
        await Promise.allSettled(
          streamEvalTestCaseMock.mock.results.map((result) =>
            result.type === "return" ? result.value : undefined,
          ),
        );
      });
      view.unmount();
    }
  });

  it("retains reused Z's preparation lock after the original anchor releases", async () => {
    const savedX = makeCompletedIteration({
      id: "iter-alias-lifetime-x",
      provider: "openai",
      model: "gpt-4",
      status: "failed",
      result: "failed",
    });
    const savedY = makeCompletedIteration({
      id: "iter-alias-lifetime-y",
      provider: "anthropic",
      model: "claude-4.5-sonnet",
    });
    const savedZ = makeCompletedIteration({
      id: "iter-alias-lifetime-z",
      provider: "google",
      model: "gemini-2.5-pro",
      status: "failed",
      result: "failed",
    });
    const summaries = {
      "gpt-4": summarizeIterations([
        { iterationId: "iter-gpt-4", status: "completed", result: "failed" },
      ]),
      "claude-4.5-sonnet": summarizeIterations([
        {
          iterationId: "iter-claude-4.5-sonnet",
          status: "completed",
          result: "passed",
        },
      ]),
      "gemini-2.5-pro": summarizeIterations([
        {
          iterationId: "iter-gemini-2.5-pro",
          status: "completed",
          result: "passed",
        },
      ]),
    };
    const xPreparationGate = createDeferred();
    const zPreparationGate = createDeferred();
    const duplicateZGate = createDeferred();
    const prepare = prepareSingleTestCaseRunMock.getMockImplementation();
    expect(prepare).toBeDefined();
    let zPreparationCount = 0;
    prepareSingleTestCaseRunMock.mockImplementation(async (...args) => {
      const model = (args[0] as { selectedModel?: string }).selectedModel;
      if (model === "openai/gpt-4") await xPreparationGate.promise;
      if (model === "google/gemini-2.5-pro") {
        zPreparationCount += 1;
        if (zPreparationCount === 1) await zPreparationGate.promise;
        if (zPreparationCount === 2) await duplicateZGate.promise;
      }
      return prepare!(...args);
    });
    const view = await runCompareWithSummaries(summaries, savedX, {
      initialIterations: [savedX, savedY, savedZ],
      routeExecutionSummaries: [
        {
          iterationId: savedX._id,
          modelValue: "openai/gpt-4",
          summary: summarizeIteration(savedX),
        },
        {
          iterationId: savedY._id,
          modelValue: "anthropic/claude-4.5-sonnet",
          summary: summarizeIteration(savedY),
        },
        {
          iterationId: savedZ._id,
          modelValue: "google/gemini-2.5-pro",
          summary: summarizeIteration(savedZ),
        },
      ],
      caseDoc: threeModelCompareCase,
      openCompareFromRoute: true,
      startWithoutRun: true,
    });
    const user = userEvent.setup();
    try {
      await user.click(
        within(getCompareCard("GPT-4")).getByRole("button", { name: "Retry" }),
      );
      await waitFor(() => {
        expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(1);
      });
      await user.click(
        within(getCompareCard("Claude 4.5 Sonnet")).getByRole("button", {
          name: "Retry",
        }),
      );
      await waitFor(() => {
        expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
        expect(
          within(getCompareCard("Claude 4.5 Sonnet")).getByLabelText("Passed"),
        ).toBeInTheDocument();
      });
      await user.click(
        within(getCompareCard("Gemini 2.5 Pro")).getByRole("button", {
          name: "Retry",
        }),
      );
      await waitFor(() => {
        expect(zPreparationCount).toBe(1);
      });
      await act(async () => {
        xPreparationGate.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(2);
      });
      await user.click(
        within(getCompareCard("Gemini 2.5 Pro")).getByRole("button", {
          name: "Retry",
        }),
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(zPreparationCount).toBe(1);
      expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(3);
      await act(async () => {
        zPreparationGate.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(3);
      });
      await act(async () => {
        await Promise.all(
          streamEvalTestCaseMock.mock.results.map((result) =>
            result.type === "return" ? result.value : undefined,
          ),
        );
      });
      expect(
        streamEvalTestCaseMock.mock.calls.filter(
          ([request]) => request.model === "gemini-2.5-pro",
        ),
      ).toHaveLength(1);
      expect(
        new Set(streamEvalTestCaseMock.mock.calls.map(([request]) => request.compareRunId))
          .size,
      ).toBe(1);
      expect(
        within(getCompareCard("Gemini 2.5 Pro")).getByTestId(
          "compare-run-chat-surface",
        ),
      ).toHaveAttribute("data-iteration", "iter-gemini-2.5-pro");
    } finally {
      await act(async () => {
        xPreparationGate.resolve();
        zPreparationGate.resolve();
        duplicateZGate.resolve();
        await Promise.resolve();
        await Promise.allSettled(
          streamEvalTestCaseMock.mock.results.map((result) =>
            result.type === "return" ? result.value : undefined,
          ),
        );
      });
      view.unmount();
    }
  });

  it("allows disjoint model retries to keep distinct results in one Compare group", async () => {
    const savedX = makeCompletedIteration({
      id: "iter-disjoint-x-saved",
      provider: "openai",
      model: "gpt-4",
      compareRunId: "disjoint-saved",
      status: "failed",
      result: "failed",
    });
    const savedY = makeCompletedIteration({
      id: "iter-disjoint-y-saved",
      provider: "anthropic",
      model: "claude-4.5-sonnet",
      compareRunId: "disjoint-saved",
    });
    const resultX = makeCompletedIteration({
      id: "iter-disjoint-x-result",
      provider: "openai",
      model: "gpt-4",
      compareRunId: "disjoint-saved",
      status: "failed",
      result: "failed",
    });
    const resultY = makeCompletedIteration({
      id: "iter-disjoint-y-result",
      provider: "anthropic",
      model: "claude-4.5-sonnet",
      compareRunId: "disjoint-saved",
    });
    expect(savedX._id).not.toBe(savedY._id);
    expect(resultX._id).not.toBe(resultY._id);
    expect(resultX.result).not.toBe(resultY.result);

    const preparation = createDeferred();
    const xStream = createDeferred();
    const prepare = prepareSingleTestCaseRunMock.getMockImplementation();
    expect(prepare).toBeDefined();
    prepareSingleTestCaseRunMock.mockImplementationOnce(async (...args) => {
      await preparation.promise;
      return prepare!(...args);
    });
    let xCompletionCount = 0;
    let yCompletionCount = 0;
    const savedXSummary = summarizeIteration(savedX);
    const savedYSummary = summarizeIteration(savedY);
    const resultXSummary = summarizeIteration(resultX);
    const resultYSummary = summarizeIteration(resultY);

    const view = await runCompareWithSummaries(
      {
        "gpt-4": savedXSummary,
        "claude-4.5-sonnet": savedYSummary,
      },
      savedX,
      {
        initialIterations: [savedX, savedY],
        routeExecutionSummaries: [
          {
            iterationId: savedX._id,
            modelValue: "openai/gpt-4",
            summary: savedXSummary,
          },
          {
            iterationId: savedY._id,
            modelValue: "anthropic/claude-4.5-sonnet",
            summary: savedYSummary,
          },
        ],
        caseDoc: {
          ...caseDoc,
          models: [
            { provider: "openai", model: "gpt-4" },
            { provider: "anthropic", model: "claude-4.5-sonnet" },
          ],
        },
        openCompareFromRoute: true,
        completionGate: new Promise<void>(() => {}),
        expectedStreamCount: 2,
        doubleClickDuringPreparation: {
          firstClick: async (_currentView, user) => {
            await user.click(
              within(getCompareCard("GPT-4")).getByRole("button", {
                name: "Retry",
              }),
            );
          },
          afterFirstClick: async () => {
            await waitFor(() => {
              expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(1);
            });
            streamEvalTestCaseMock.mockImplementationOnce(
              async (
                request: { compareRunId?: string },
                onEvent: (event: {
                  type: "complete";
                  iterationId: string;
                  iteration: EvalIteration;
                  executionSummary: QuickRunExecutionSummary;
                }) => void,
              ) => {
                await xStream.promise;
                xCompletionCount += 1;
                onEvent({
                  type: "complete",
                  iterationId: resultX._id,
                  iteration: {
                    ...resultX,
                    metadata: { compareRunId: request.compareRunId },
                  },
                  executionSummary: resultXSummary,
                });
              },
            );
            await act(async () => {
              preparation.resolve();
              await Promise.resolve();
            });
            await waitFor(() => {
              expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
            });
          },
          secondClick: async (_currentView, user) => {
            streamEvalTestCaseMock.mockImplementationOnce(
              async (
                request: { compareRunId?: string },
                onEvent: (event: {
                  type: "complete";
                  iterationId: string;
                  iteration: EvalIteration;
                  executionSummary: QuickRunExecutionSummary;
                }) => void,
              ) => {
                yCompletionCount += 1;
                onEvent({
                  type: "complete",
                  iterationId: resultY._id,
                  iteration: {
                    ...resultY,
                    metadata: { compareRunId: request.compareRunId },
                  },
                  executionSummary: resultYSummary,
                });
              },
            );
            await user.click(
              within(getCompareCard("Claude 4.5 Sonnet")).getByRole(
                "button",
                { name: "Retry" },
              ),
            );
          },
          afterSecondClick: async () => {
            await waitFor(() => {
              expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(2);
              expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(2);
              expect(yCompletionCount).toBe(1);
            });
          },
        },
      },
    );

    await waitFor(() => {
      expect(
        within(getCompareCard("Claude 4.5 Sonnet")).getByTestId(
          "compare-run-chat-surface",
        ),
      ).toHaveAttribute("data-iteration", resultY._id);
    });
    expect(xCompletionCount).toBe(0);
    await act(async () => {
      xStream.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(xCompletionCount).toBe(1));
    expect(
      within(getCompareCard("GPT-4")).getByTestId("compare-run-chat-surface"),
    ).toHaveAttribute("data-iteration", resultX._id);
    expect(
      within(getCompareCard("Claude 4.5 Sonnet")).getByTestId(
        "compare-run-chat-surface",
      ),
    ).toHaveAttribute("data-iteration", resultY._id);
    expect(
      within(getCompareCard("GPT-4")).getByLabelText("Failed"),
    ).toBeInTheDocument();
    expect(
      within(getCompareCard("Claude 4.5 Sonnet")).getByLabelText("Passed"),
    ).toBeInTheDocument();
    view.unmount();
  });

  it("keeps a distinct saved Compare visible while earlier preparation finishes in the background", async () => {
    const savedA = makeCompletedIteration({
      id: "iter-preparation-group-a",
      provider: "openai",
      model: "gpt-4",
      compareRunId: "preparation-group-a",
      status: "failed",
      result: "failed",
    });
    const savedB = makeCompletedIteration({
      id: "iter-preparation-group-b",
      provider: "openai",
      model: "gpt-4",
      compareRunId: "preparation-group-b",
      status: "completed",
      result: "passed",
    });
    expect(savedA._id).not.toBe(savedB._id);
    expect(savedA.result).not.toBe(savedB.result);

    const preparationA = createDeferred();
    let preparationASettled = false;
    const prepare = prepareSingleTestCaseRunMock.getMockImplementation();
    expect(prepare).toBeDefined();
    prepareSingleTestCaseRunMock.mockImplementationOnce(async (...args) => {
      await preparationA.promise;
      const result = await prepare!(...args);
      preparationASettled = true;
      return result;
    });

    const savedBSummary = summarizeIteration(savedB);
    const resultB = makeCompletedIteration({
      id: "iter-preparation-group-b-result",
      provider: "openai",
      model: "gpt-4",
      compareRunId: savedB.compareRunId,
      status: "completed",
      result: "passed",
    });
    const resultBSummary = summarizeIterations([
      { iterationId: resultB._id, status: "completed", result: "passed" },
    ]);
    const resultA = makeCompletedIteration({
      id: "iter-preparation-group-a-result",
      provider: "openai",
      model: "gpt-4",
      compareRunId: savedA.compareRunId,
      status: "failed",
      result: "failed",
    });
    const resultASummary = summarizeIterations([
      { iterationId: resultA._id, status: "failed", result: "failed" },
    ]);
    let stoppedBSignal: AbortSignal | undefined;
    let retriedBSignal: AbortSignal | undefined;
    let backgroundASignal: AbortSignal | undefined;
    let backgroundACompletionCount = 0;
    streamEvalTestCaseMock.mockImplementationOnce(
      async (
        _request: unknown,
        _onEvent: (event: unknown) => void,
        signal: AbortSignal,
      ) => {
        stoppedBSignal = signal;
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      },
    );
    streamEvalTestCaseMock.mockImplementationOnce(
      async (
        request: {
          model: string;
          provider: string;
          compareRunId?: string;
        },
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
        signal: AbortSignal,
      ) => {
        retriedBSignal = signal;
        const iteration = {
          ...resultB,
          provider: request.provider,
          model: request.model,
          compareRunId: request.compareRunId,
        };
        onEvent({
          type: "complete",
          iterationId: iteration._id,
          iteration,
          executionSummary: resultBSummary,
        });
      },
    );

    const user = userEvent.setup();
    const view = await runCompareWithSummaries(
      { "gpt-4": resultBSummary },
      savedA,
      {
        initialIterations: [savedA, savedB],
        completionGate: new Promise<void>(() => {}),
        routeExecutionSummaries: [
          {
            iterationId: savedA._id,
            modelValue: "openai/gpt-4",
            summary: summarizeIteration(savedA),
          },
        ],
        caseDoc: {
          ...caseDoc,
          models: [{ provider: "openai", model: "gpt-4" }],
        },
        openCompareFromRoute: true,
        expectedStreamCount: 3,
        doubleClickDuringPreparation: {
          afterFirstClick: async () => {
            await waitFor(() => {
              expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(1);
              expect(
                screen.getByRole("tab", {
                  name: "View results, last run failed",
                }),
              ).toBeInTheDocument();
            });
          },
          afterSecondClick: async (currentView) => {
            expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(1);
            expect(preparationASettled).toBe(false);

            const originalQuery = useQueryMock.getMockImplementation();
            useQueryMock.mockImplementation((name: string, args: unknown) => {
              if (
                name === "testSuites:getTestIteration" &&
                (args as { iterationId?: string } | null)?.iterationId ===
                  savedB._id
              ) {
                return savedB;
              }
              return originalQuery?.(name, args);
            });
            window.history.replaceState(
              buildQuickRunNavigationState(
                {
                  iteration: savedB,
                  runs: [
                    {
                      modelValue: "openai/gpt-4",
                      success: true,
                      iteration: savedB,
                      executionSummary: savedBSummary,
                    },
                  ],
                },
                savedB._id,
              ),
              "",
              `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${savedB._id}`,
            );
            await act(async () => {
              rerenderWithProviders(
                currentView,
                <TestTemplateEditor
                  suiteIterations={[savedA, savedB]}
                  suiteId="suite-1"
                  selectedTestCaseId="case-1"
                  connectedServerNames={new Set(["srv"])}
                  projectId={null}
                  availableModels={compareAvailableModels}
                  openCompareIterationId={savedB._id}
                  openCompareFromRoute
                />,
              );
            });
            await waitFor(() => {
              expect(
                screen.getByRole("tab", {
                  name: "View results, last run passed",
                }),
              ).toBeInTheDocument();
              expect(
                within(getCompareCard("GPT-4")).getByTestId(
                  "compare-run-chat-surface",
                ),
              ).toHaveAttribute("data-iteration", savedB._id);
            });

            await user.click(
              screen.getByRole("button", { name: "Retry all" }),
            );
            await waitFor(() => {
              expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(2);
              expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(1);
            });
            expect(stoppedBSignal?.aborted).toBe(false);
            await user.click(screen.getByRole("button", { name: "Cancel" }));
            await waitFor(() => expect(stoppedBSignal?.aborted).toBe(true));
            await user.click(screen.getByRole("button", { name: "Retry all" }));
            await waitFor(() => {
              expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(3);
              expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(2);
            });
            expect(retriedBSignal?.aborted).toBe(false);
            await waitFor(() => {
              expect(
                screen.getByRole("tab", {
                  name: "View results, last run passed",
                }),
              ).toBeInTheDocument();
              expect(
                within(getCompareCard("GPT-4")).getByTestId(
                  "compare-run-chat-surface",
                ),
              ).toHaveAttribute("data-iteration", resultB._id);
            });
            expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

            streamEvalTestCaseMock.mockImplementationOnce(
              async (
                request: {
                  model: string;
                  provider: string;
                  compareRunId?: string;
                },
                onEvent: (event: {
                  type: "complete";
                  iterationId: string;
                  iteration: EvalIteration;
                  executionSummary: QuickRunExecutionSummary;
                }) => void,
                signal: AbortSignal,
              ) => {
                backgroundASignal = signal;
                backgroundACompletionCount += 1;
                onEvent({
                  type: "complete",
                  iterationId: resultA._id,
                  iteration: {
                    ...resultA,
                    provider: request.provider,
                    model: request.model,
                    metadata: { compareRunId: request.compareRunId },
                  },
                  executionSummary: resultASummary,
                });
              },
            );
            await act(async () => {
              preparationA.resolve();
              await Promise.resolve();
            });
            await waitFor(() => {
              expect(preparationASettled).toBe(true);
              expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(3);
              expect(backgroundACompletionCount).toBe(1);
            });
            expect(backgroundASignal?.aborted).toBe(false);
            expect(
              screen.getByRole("tab", {
                name: "View results, last run passed",
              }),
            ).toBeInTheDocument();
            expect(
              within(getCompareCard("GPT-4")).getByTestId(
                "compare-run-chat-surface",
              ),
            ).toHaveAttribute("data-iteration", resultB._id);
            expect(
              within(getCompareCard("GPT-4")).getByLabelText("Passed"),
            ).toBeInTheDocument();
          },
        },
      },
    );

    expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(3);
    expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(3);
    view.unmount();
  });

  it("keeps the target saved Compare cue and trace when an old Quick stream completes", async () => {
    const savedCompare = makeCompletedIteration({
      id: "iter-in-flight-compare",
      provider: "openai",
      model: "gpt-4",
      durationMs: 900,
      tokensUsed: 90,
      toolCallCount: 1,
      compareRunId: "in-flight-compare",
    });
    const targetSavedCompare = makeCompletedIteration({
      id: "iter-in-flight-target",
      provider: "openai",
      model: "gpt-4",
      durationMs: 700,
      tokensUsed: 70,
      toolCallCount: 2,
      compareRunId: "in-flight-target",
    });
    let releaseStream!: () => void;
    const streamGate = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    const liveExecutionSummary = summarizeIterations([
      { status: "failed", result: "failed" },
    ]);
    let streamSignal: AbortSignal | undefined;
    let streamedCompletionCount = 0;
    streamEvalTestCaseMock.mockImplementationOnce(
      async (
        request: {
          model: string;
          provider: string;
          compareRunId?: string;
        },
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
        signal: AbortSignal,
      ) => {
        streamSignal = signal;
        await new Promise<void>((resolve, reject) => {
          const rejectOnAbort = () =>
            reject(new DOMException("Aborted", "AbortError"));
          signal.addEventListener("abort", rejectOnAbort, { once: true });
          void streamGate.then(() => {
            signal.removeEventListener("abort", rejectOnAbort);
            resolve();
          });
        });
        const iteration = makeCompletedIteration({
          id: "iter-completed-old-quick-run",
          provider: request.provider,
          model: request.model,
          compareRunId: request.compareRunId,
        });
        streamedCompletionCount += 1;
        onEvent({
          type: "complete",
          iterationId: iteration._id,
          iteration,
          executionSummary: liveExecutionSummary,
        });
      },
    );
    const view = await runCompareWithSummaries(
      { "gpt-4": liveExecutionSummary },
      savedCompare,
      {
        initialIterations: [savedCompare, targetSavedCompare],
        completionGate: streamGate,
        routeExecutionSummaries: [
          {
            iterationId: savedCompare._id,
            modelValue: "openai/gpt-4",
            summary: summarizeIteration(savedCompare),
          },
        ],
        caseDoc: {
          ...caseDoc,
          models: [{ provider: "openai", model: "gpt-4" }],
        },
        openCompareFromRoute: true,
      },
    );
    let cancelledBSignal: AbortSignal | undefined;
    let retriedBSignal: AbortSignal | undefined;
    streamEvalTestCaseMock.mockImplementationOnce(
      async (
        _request: unknown,
        _onEvent: (event: unknown) => void,
        signal: AbortSignal,
      ) => {
        cancelledBSignal = signal;
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      },
    );
    streamEvalTestCaseMock.mockImplementationOnce(
      async (
        _request: unknown,
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
        signal: AbortSignal,
      ) => {
        retriedBSignal = signal;
        onEvent({
          type: "complete",
          iterationId: targetSavedCompare._id,
          iteration: targetSavedCompare,
          executionSummary: summarizeIteration(targetSavedCompare),
        });
      },
    );
    const staleRunErrorToast = vi.spyOn(toast, "error");
    staleRunErrorToast.mockClear();
    const user = userEvent.setup();
    let selectedTab: "edit" | "runs" | null = null;

    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (
        name === "testSuites:getTestIteration" &&
        (args as { iterationId?: string } | null)?.iterationId ===
          targetSavedCompare._id
      ) {
        return targetSavedCompare;
      }
      return originalQuery?.(name, args);
    });
    window.history.replaceState(
      buildQuickRunNavigationState(
        {
          iteration: targetSavedCompare,
          runs: [
            {
              modelValue: "openai/gpt-4",
              success: true,
              iteration: targetSavedCompare,
              executionSummary: summarizeIteration(targetSavedCompare),
            },
          ],
        },
        targetSavedCompare._id,
      ),
      "",
      `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${targetSavedCompare._id}`,
    );
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          suiteIterations={[savedCompare, targetSavedCompare]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          openCompareIterationId={targetSavedCompare._id}
          openCompareFromRoute
          onSelectTab={(tab) => {
            selectedTab = tab;
          }}
        />,
      );
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("tab", { name: "View results, last run passed" }),
      ).toBeInTheDocument();
      expect(
        within(getCompareCard("GPT-4")).getByTestId(
          "compare-run-chat-surface",
        ),
      ).toHaveAttribute("data-iteration", targetSavedCompare._id);
    });
    const staleCancel = screen.queryByRole("button", { name: "Cancel" });
    if (staleCancel) await user.click(staleCancel);

    await user.click(screen.getByRole("button", { name: "Retry all" }));
    await waitFor(() => expect(cancelledBSignal).toBeDefined());
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(cancelledBSignal?.aborted).toBe(true));
    await user.click(screen.getByRole("button", { name: "Retry all" }));
    await waitFor(() => expect(retriedBSignal).toBeDefined());
    expect(retriedBSignal?.aborted).toBe(false);
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: "View results, last run passed" }),
      ).toBeInTheDocument();
      expect(
        within(getCompareCard("GPT-4")).getByTestId(
          "compare-run-chat-surface",
        ),
      ).toHaveAttribute("data-iteration", targetSavedCompare._id);
    });

    await user.click(screen.getByRole("tab", { name: "Edit" }));
    expect(selectedTab).toBe("edit");
    window.history.replaceState(
      {},
      "",
      "/evaluate/suite/suite-1/test/case-1/edit",
    );
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          simpleCaseEditor
          suiteIterations={[savedCompare, targetSavedCompare]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          openCompareIterationId={null}
          openCompareFromRoute={false}
          onSelectTab={(tab) => {
            selectedTab = tab;
          }}
        />,
      );
    });
    window.history.replaceState(
      {},
      "",
      "/evaluate/suite/suite-1/test/case-1/edit?openCompare=1",
    );
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          suiteIterations={[savedCompare, targetSavedCompare]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          openCompareIterationId={null}
          openCompareFromRoute
          onSelectTab={(tab) => {
            selectedTab = tab;
          }}
        />,
      );
    });
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: "View results, last run passed" }),
      ).toBeInTheDocument();
      expect(
        within(getCompareCard("GPT-4")).getByTestId(
          "compare-run-chat-surface",
        ),
      ).toHaveAttribute("data-iteration", targetSavedCompare._id);
    });

    await act(async () => {
      releaseStream();
      await Promise.allSettled(
        streamEvalTestCaseMock.mock.results.map((result) =>
          result.type === "return" ? result.value : undefined,
        ),
      );
    });
    expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(3);
    expect(streamSignal?.aborted).toBe(false);
    expect(staleCancel).toBeNull();
    expect(streamedCompletionCount).toBe(1);
    expect(staleRunErrorToast).not.toHaveBeenCalledWith(
      "Compare run failed for all selected models.",
    );
    await user.click(
      within(getCompareCard("GPT-4")).getByRole("button", { name: "Chat" }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("tab", { name: "View results, last run passed" }),
      ).toBeInTheDocument();
      expect(
        within(getCompareCard("GPT-4")).getByTestId(
          "compare-run-chat-surface",
        ),
      ).toHaveAttribute("data-iteration", targetSavedCompare._id);
    });
  });

  it("keeps Compare B displayed when navigation happens during Quick server readiness", async () => {
    const savedCompare = makeCompletedIteration({
      id: "iter-in-flight-server-readiness",
      provider: "openai",
      model: "gpt-4",
      durationMs: 900,
      tokensUsed: 90,
      toolCallCount: 1,
      compareRunId: "in-flight-server-readiness",
      status: "failed",
      result: "failed",
    });
    const targetSavedCompare = makeCompletedIteration({
      id: "iter-in-flight-server-readiness-target",
      provider: "openai",
      model: "gpt-4",
      durationMs: 700,
      tokensUsed: 70,
      toolCallCount: 2,
      compareRunId: "in-flight-server-readiness-target",
    });
    const result = makeCompletedIteration({
      id: "iter-in-flight-server-readiness-result",
      provider: "openai",
      model: "gpt-4",
      compareRunId: savedCompare.compareRunId,
      status: "failed",
      result: "failed",
    });
    const targetSummary = summarizeIteration(targetSavedCompare);
    const resultSummary = summarizeIteration(result);
    let releaseReadiness!: (result: EnsureServersReadyResult) => void;
    const readinessGate = new Promise<EnsureServersReadyResult>((resolve) => {
      releaseReadiness = resolve;
    });
    const ensureServersReady = vi.fn(() => readinessGate);
    const view = await runCompareWithSummaries(
      { "gpt-4": summarizeIterations([{ status: "failed", result: "failed" }]) },
      savedCompare,
      {
        initialIterations: [savedCompare, targetSavedCompare],
        routeExecutionSummaries: [
          {
            iterationId: savedCompare._id,
            modelValue: "openai/gpt-4",
            summary: summarizeIteration(savedCompare),
          },
        ],
        caseDoc: {
          ...caseDoc,
          models: [{ provider: "openai", model: "gpt-4" }],
        },
        openCompareFromRoute: true,
        connectedServerNames: new Set(["srv"]),
        ensureServersReady,
      },
    );

    const initialPreparationCount = prepareSingleTestCaseRunMock.mock.calls.length;
    const initialStreamCount = streamEvalTestCaseMock.mock.calls.length;
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          suiteIterations={[savedCompare, targetSavedCompare]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set()}
          projectId={null}
          availableModels={compareAvailableModels}
          ensureServersReady={ensureServersReady}
          openCompareIterationId={savedCompare._id}
          openCompareFromRoute
        />,
      );
    });
    expect(ensureServersReady).not.toHaveBeenCalled();
    let admittedSignal: AbortSignal | undefined;
    let completionCount = 0;
    streamEvalTestCaseMock.mockImplementationOnce(
      async (
        request: { compareRunId?: string },
        onEvent: (event: {
          type: "complete";
          iterationId: string;
          iteration: EvalIteration;
          executionSummary: QuickRunExecutionSummary;
        }) => void,
        signal: AbortSignal,
      ) => {
        admittedSignal = signal;
        completionCount += 1;
        onEvent({
          type: "complete",
          iterationId: result._id,
          iteration: {
            ...result,
            metadata: { compareRunId: request.compareRunId },
          },
          executionSummary: resultSummary,
        });
      },
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Retry all" }));
    await waitFor(() => {
      expect(ensureServersReady).toHaveBeenCalledTimes(1);
    });
    expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(
      initialPreparationCount,
    );

    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (
        name === "testSuites:getTestIteration" &&
        (args as { iterationId?: string } | null)?.iterationId ===
          targetSavedCompare._id
      ) {
        return targetSavedCompare;
      }
      return originalQuery?.(name, args);
    });
    window.history.replaceState(
      buildQuickRunNavigationState(
        {
          iteration: targetSavedCompare,
          runs: [
            {
              modelValue: "openai/gpt-4",
              success: true,
              iteration: targetSavedCompare,
              executionSummary: targetSummary,
            },
          ],
        },
        targetSavedCompare._id,
      ),
      "",
      `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${targetSavedCompare._id}`,
    );
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          suiteIterations={[savedCompare, targetSavedCompare]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          ensureServersReady={ensureServersReady}
          openCompareIterationId={targetSavedCompare._id}
          openCompareFromRoute
        />,
      );
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("tab", { name: "View results, last run passed" }),
      ).toBeInTheDocument();
    });
    await act(async () => {
      releaseReadiness({
        readyServerNames: ["srv"],
        missingServerNames: [],
        failedServerNames: [],
        reauthServerNames: [],
      });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("tab", { name: "View results, last run passed" }),
      ).toBeInTheDocument();
      expect(
        within(getCompareCard("GPT-4")).getByTestId(
          "compare-run-chat-surface",
        ),
      ).toHaveAttribute("data-iteration", targetSavedCompare._id);
    });
    await waitFor(() => {
      expect(prepareSingleTestCaseRunMock).toHaveBeenCalledTimes(
        initialPreparationCount + 1,
      );
      expect(streamEvalTestCaseMock).toHaveBeenCalledTimes(
        initialStreamCount + 1,
      );
    });
    expect(completionCount).toBe(1);
    expect(admittedSignal).toBeDefined();
    expect(admittedSignal?.aborted).toBe(false);
  });

  it("does not show an old preparation error after navigating to another Compare", async () => {
    const savedCompare = makeCompletedIteration({
      id: "iter-stale-readiness-old",
      provider: "openai",
      model: "gpt-4",
      compareRunId: "stale-readiness-old",
    });
    const targetSavedCompare = makeCompletedIteration({
      id: "iter-stale-readiness-target",
      provider: "openai",
      model: "gpt-4",
      compareRunId: "stale-readiness-target",
    });
    let releaseReadiness!: (result: EnsureServersReadyResult) => void;
    const readinessGate = new Promise<EnsureServersReadyResult>((resolve) => {
      releaseReadiness = resolve;
    });
    const ensureServersReady = vi.fn(() => readinessGate);
    const view = await runCompareWithSummaries(
      { "gpt-4": summarizeIteration(savedCompare) },
      savedCompare,
      {
        initialIterations: [savedCompare, targetSavedCompare],
        caseDoc: {
          ...caseDoc,
          models: [{ provider: "openai", model: "gpt-4" }],
        },
        openCompareFromRoute: true,
        startWithoutRun: true,
        ensureServersReady,
      },
    );
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          suiteIterations={[savedCompare, targetSavedCompare]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set()}
          projectId={null}
          availableModels={compareAvailableModels}
          ensureServersReady={ensureServersReady}
          openCompareIterationId={savedCompare._id}
          openCompareFromRoute
        />,
      );
    });
    await userEvent.click(screen.getByRole("button", { name: "Retry all" }));
    await waitFor(() => {
      expect(ensureServersReady).toHaveBeenCalledTimes(1);
    });
    const staleErrorToast = vi.spyOn(toast, "error");
    staleErrorToast.mockClear();

    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (
        name === "testSuites:getTestIteration" &&
        (args as { iterationId?: string } | null)?.iterationId ===
          targetSavedCompare._id
      ) {
        return targetSavedCompare;
      }
      return originalQuery?.(name, args);
    });
    window.history.replaceState(
      buildQuickRunNavigationState(
        {
          iteration: targetSavedCompare,
          runs: [
            {
              modelValue: "openai/gpt-4",
              success: true,
              iteration: targetSavedCompare,
              executionSummary: summarizeIteration(targetSavedCompare),
            },
          ],
        },
        targetSavedCompare._id,
      ),
      "",
      `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${targetSavedCompare._id}`,
    );
    await act(async () => {
      rerenderWithProviders(
        view,
        <TestTemplateEditor
          suiteIterations={[savedCompare, targetSavedCompare]}
          suiteId="suite-1"
          selectedTestCaseId="case-1"
          connectedServerNames={new Set(["srv"])}
          projectId={null}
          availableModels={compareAvailableModels}
          ensureServersReady={ensureServersReady}
          openCompareIterationId={targetSavedCompare._id}
          openCompareFromRoute
        />,
      );
    });
    await waitFor(() => {
      expect(
        within(getCompareCard("GPT-4")).getByTestId("compare-run-chat-surface"),
      ).toHaveAttribute("data-iteration", targetSavedCompare._id);
    });
    await act(async () => {
      releaseReadiness({
        readyServerNames: [],
        missingServerNames: ["srv"],
        failedServerNames: [],
        reauthServerNames: [],
      });
      await Promise.resolve();
    });
    expect(staleErrorToast).not.toHaveBeenCalled();
    expect(prepareSingleTestCaseRunMock).not.toHaveBeenCalled();
    expect(
      within(getCompareCard("GPT-4")).getByTestId("compare-run-chat-surface"),
    ).toHaveAttribute("data-iteration", targetSavedCompare._id);
    view.unmount();
  });

  it("shows a routed Quick outcome when no saved row is loaded", async () => {
    const routeAnchorId = "iter-summary-only-route";
    const summary = summarizeIterations([
      { status: "failed", result: "failed" },
    ]);
    activeCaseDoc = {
      ...caseDoc,
      models: [{ provider: "openai", model: "gpt-4" }],
    };
    window.history.replaceState(
      {
        quickRunIterationId: routeAnchorId,
        quickRunExecutionSummaries: [
          {
            iterationId: routeAnchorId,
            modelValue: "openai/gpt-4",
            summary,
          },
        ],
      },
      "",
      `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${routeAnchorId}`,
    );
    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (
        name === "testSuites:getTestIteration" &&
        (args as { iterationId?: string } | null)?.iterationId === routeAnchorId
      ) {
        return null;
      }
      return originalQuery?.(name, args);
    });

    renderWithProviders(
      <TestTemplateEditor
        suiteIterations={[]}
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={compareAvailableModels}
        openCompareFromRoute
        openCompareIterationId={routeAnchorId}
      />,
    );

    await waitFor(() => {
      const runsTab = screen.getByRole("tab", {
        name: "View results, last run failed",
      });
      expect(runsTab.querySelector("span")).not.toBeNull();
    });
  });

  it("shows a natural setup-failure heading and the next step", async () => {
    const caseWithSetupTarget = { ...caseDoc, models: [...caseDoc.models, { provider: "anthropic", model: "claude" }] };
    activeCaseDoc = caseWithSetupTarget;
    window.history.replaceState({
      quickRunIterationId: baseIteration._id,
      quickRunExecutionSummaries: [{ modelValue: "anthropic/claude", summary: {
        total: 1, completed: 0, failed: 1, inProgress: 0,
        iterations: [{ status: "setup_failed", result: "failed" }],
      } }],
    }, "", `/evaluate/suite/suite-1/test/case-1/edit?openCompare=1&iteration=${baseIteration._id}`);
    renderWithProviders(<TestTemplateEditor suiteIterations={[baseIteration]} suiteId="suite-1" selectedTestCaseId="case-1" connectedServerNames={new Set(["srv"])} projectId={null} availableModels={[{ id: "gpt-4", name: "GPT-4", provider: "openai" }, { id: "claude", name: "Claude", provider: "anthropic" }]} openCompareFromRoute openCompareIterationId={baseIteration._id} />);

    const card = getCompareCard("Claude");
    await waitFor(() => expect(within(card).getByText("Claude setup failed")).toBeInTheDocument());
    expect(within(card).getByRole("alert")).toHaveTextContent("Couldn't complete 1 iteration. Check the case history.");
  });

  it("shows timeout and unavailable iterations without presenting a pass or active spinner", async () => {
    const summariesByModel: Record<string, QuickRunExecutionSummary> = {
      "gpt-4": summarizeIterations([
        { status: "completed", result: "passed" },
        { status: "completed", result: "passed" },
      ]),
      "claude-4.5-sonnet": summarizeIterations([
        { status: "completed", result: "passed" },
        { status: "timed_out", result: "failed" },
      ]),
      "gemini-2.5-pro": summarizeIterations([
        { status: "completed", result: "passed" },
        { status: "unavailable", result: "unavailable" },
      ]),
    };
    await runCompareWithSummaries(summariesByModel);

    const timedOutCard = getCompareCard("Claude 4.5 Sonnet");
    const unavailableCard = getCompareCard("Gemini 2.5 Pro");
    await waitFor(() => {
      expect(within(timedOutCard).getByRole("alert")).toHaveTextContent(
        "Couldn't complete 1 iteration. Check the case history.",
      );
      expect(within(unavailableCard).getByRole("alert")).toHaveTextContent(
        "Couldn't complete the quick run. Check the case history.",
      );
    });
    expect(
      within(timedOutCard).queryByLabelText("Passed"),
    ).not.toBeInTheDocument();
    expect(
      within(unavailableCard).queryByLabelText("Passed"),
    ).not.toBeInTheDocument();
    expect(getMetricRunningSpinnerCount(unavailableCard)).toBe(0);
  });
});
