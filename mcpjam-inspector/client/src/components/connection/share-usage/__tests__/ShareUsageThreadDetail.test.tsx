import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { AppRouteReactContext } from "@/lib/app-route-context";
import { ToolPart } from "@/components/chat-v2/thread/parts/tool-part";
import { TooltipProvider } from "@mcpjam/design-system/tooltip";
import { refusedCallResult, SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { SAVED_CONVERSATION_LOAD_ERROR } from "@/components/evals/turn-trace-spans";
import { ShareUsageThreadDetail } from "../ShareUsageThreadDetail";
import { withDevtools } from "@/test/devtools";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import { REPLAY_TOOL_VIEWS } from "@/components/playground-tools/replay-views";

// The trace viewer gives a saved chat's tool cards a replay's review tools.
const ReplayTools = withDevtools(
  createPlaygroundTools("replays", REPLAY_TOOL_VIEWS),
);

vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  HOSTED_MODE: true,
}));

const {
  mockMessageView,
  mockAdaptTraceToUiMessages,
  mockRequestJudge,
  mockRequestAutomaticJudge,
  mockNavigateApp,
  mockUseQuery,
  mockConvexQuery,
  mockConvexClient,
  mockThreadState,
  mockBrowserArtifactsState,
  mockHydrateTurnTraceSpans,
  mockTraceViewer,
  mockTurnTracesState,
  mockHostConfigState,
  mockCopyToClipboard,
  mockScoreState,
} = vi.hoisted(() => {
  const query = vi.fn().mockResolvedValue({
    eligible: true,
    automaticPolicy: "enabled",
  });
  return {
    mockScoreState: { error: false },
    mockMessageView: vi.fn(),
    mockAdaptTraceToUiMessages: vi.fn(),
    mockRequestJudge: vi.fn().mockResolvedValue(null),
    mockRequestAutomaticJudge: vi.fn().mockResolvedValue({ ok: true }),
    mockNavigateApp: vi.fn(),
    mockUseQuery: vi.fn(() => undefined),
    mockConvexQuery: query,
    mockConvexClient: { query },
    mockThreadState: {
      sourceType: "scenario",
      synthetic: false as boolean,
      readiness: undefined as unknown,
      goalScore: undefined as unknown,
      runAttemptStatus: undefined as unknown,
      runAttemptErrorCode: undefined as unknown,
      runAttemptErrorMessage: undefined as unknown,
      journeyRunId: undefined as string | undefined,
      messageCount: 2,
      messagesBlobUrl: "https://storage.example.com/thread.json",
      analysisPhase: undefined as string | undefined,
    },
    mockBrowserArtifactsState: {
      artifacts: undefined as unknown,
    },
    mockHydrateTurnTraceSpans: vi.fn(
      async (..._args: unknown[]) => [] as unknown[],
    ),
    mockTraceViewer: vi.fn(),
    mockTurnTracesState: {
      traces: [] as unknown[],
    },
    mockCopyToClipboard: vi.fn().mockResolvedValue(true),
    mockHostConfigState: {
      config: null as {
        hostStyle?: string;
        currentHostName?: string | null;
        modelId?: string;
      } | null | undefined,
    },
  };
});

// `useQuery` is here for SessionChecksSection, which subscribes to
// `chatSessionChecks:getCheckRunsForSession`. Undefined = still loading, which
// is the state that keeps the panel out of every assertion in this file; the
// panel's own behavior is covered in SessionChecksSection.test.tsx. The args
// are captured so the id WIRING can be asserted here — that is the one thing
// the panel's own suite cannot check, since it is handed the id directly.
vi.mock("@/hooks/use-actor-can-query", () => ({ useActorCanQuery: () => true }));
vi.mock("convex/react", () => ({
  useQueries: () => ({}),
  useAction: (action: unknown) => {
    const actionPath =
      action && typeof action === "object"
        ? Reflect.get(action, Symbol.for("functionName"))
        : undefined;
    return actionPath === "swarmJudge:requestSwarmSessionAutomaticJudge"
      ? mockRequestAutomaticJudge
      : mockRequestJudge;
  },
  useMutation: () => vi.fn().mockResolvedValue({ queued: true }),
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useConvex: () => mockConvexClient,
}));

// Analyze now is offered to members only; the check is a Convex query.
vi.mock("@/hooks/use-is-member-actor", () => ({
  useIsMemberActor: () => true,
}));

vi.mock("@/hooks/useSharedChatThreads", () => ({
  useSharedChatThread: () => ({
    thread: {
      // The chatSessions doc id the checks panel keys on. Distinct field from
      // the `threadId` prop on purpose — the component must read this one.
      _id: "session-doc-1",
      chatSessionId: "wire-uuid",
      projectId: "project-1",
      sourceType: mockThreadState.sourceType,
      synthetic: mockThreadState.synthetic,
      readiness: mockThreadState.readiness,
      goalScore: mockThreadState.goalScore,
      runAttemptStatus: mockThreadState.runAttemptStatus,
      runAttemptErrorCode: mockThreadState.runAttemptErrorCode,
      runAttemptErrorMessage: mockThreadState.runAttemptErrorMessage,
      journeyRunId: mockThreadState.journeyRunId,
      analysisPhase: mockThreadState.analysisPhase,
      messagesBlobUrl: mockThreadState.messagesBlobUrl,
      modelId: "openai/gpt-oss-120b",
      recordedContext: {
        toolSnapshots: [
          {
            hash: "frozen-catalog",
            snapshot: {
              servers: [
                { serverId: "recorded-server", tools: [{ name: "search" }] },
              ],
            },
          },
        ],
      },
      visitorDisplayName: "Marcelo Jimenez",
      messageCount: mockThreadState.messageCount,
      startedAt: Date.now() - 1000,
      lastActivityAt: Date.now(),
    },
  }),
  useSharedChatWidgetSnapshots: () => ({
    snapshots: [],
  }),
  // Absent from this factory the transcript subtree threw on every test in the
  // file and rendered the ErrorBoundary fallback instead — green, but not
  // exercising the tree it claims to. The assertions here sit outside that
  // boundary, so nothing was wrong, just unwatched.
  useSharedChatTurnScores: () => {
    if (mockScoreState.error) throw new Error("scores unavailable");
    return { scores: [] };
  },
  useSharedChatTurnTraces: () => ({
    traces: mockTurnTracesState.traces,
  }),
  useSessionBrowserArtifacts: () => ({
    artifacts: mockBrowserArtifactsState.artifacts,
  }),
  useSessionHistoricalHostConfig: () => ({
    config: mockHostConfigState.config,
  }),
}));

// The header chip resolves model NAMES through the hosted catalog. Pinned to
// the static fallback here so the label under test is the component's
// resolution order and not a live fetch.
vi.mock("@/lib/clipboard", () => ({
  copyToClipboard: (...args: unknown[]) => mockCopyToClipboard(...args),
}));

vi.mock("@/hooks/use-hosted-model-catalog", () => ({
  useHostedModelCatalog: () => ({
    hostedCatalog: [
      {
        id: "openai/gpt-oss-120b",
        name: "GPT-OSS 120B",
        provider: "openai",
        hosted: true,
      },
    ],
    status: "live",
  }),
}));

vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: vi.fn() }),
  useFeatureFlagEnabled: () => false,
}));

// The `sessionAnchored` decision is made HERE, not in the utility, so the
// utility's own suite cannot catch this component passing the wrong flag.
// Only the fetching helper is replaced — `expectedTurnTraceSpanCount` and
// `turnTraceWallClockRange` are pure and stay real, so the span-load-failure
// and anchor assertions below exercise the wiring rather than a stub of it.
vi.mock("@/components/evals/turn-trace-spans", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/evals/turn-trace-spans")
  >()),
  hydrateTurnTraceSpans: (...args: unknown[]) =>
    mockHydrateTurnTraceSpans(...args),
}));

// Stubbed so the Trace tab is cheap to render AND so the wall-clock anchor it
// is handed can be asserted — the offsets alone do not tell the reader when
// anything happened.
vi.mock("@/components/evals/trace-viewer", () => ({
  TraceViewer: (props: Record<string, unknown>) => {
    mockTraceViewer(props);
    return <div data-testid="trace-viewer" />;
  },
}));

vi.mock("@/components/evals/trace-viewer-adapter", () => ({
  adaptTraceToUiMessages: (...args: unknown[]) =>
    mockAdaptTraceToUiMessages(...args),
  snapshotsToTraceWidgetSnapshots: (snapshots: unknown[]) => snapshots,
}));

vi.mock("@/components/chat-v2/thread/message-view", () => ({
  MessageView: (props: Record<string, unknown>) => {
    mockMessageView(props);
    return <div data-testid="message-view" />;
  },
}));

vi.mock("@mcpjam/chat-ui", () => ({
  hydrateMessageTimestamps: (messages: unknown[]) => messages,

}));

vi.mock(
  "@/components/chat-v2/history/convert-promotable-session-dialog",
  () => ({
    ConvertPromotableSessionDialog: ({
      open,
      sessionId,
      onImported,
    }: {
      open: boolean;
      sessionId: string | null;
      onImported: (r: { suiteId: string; testCaseId: string }) => void;
    }) => (
      <div
        data-testid="promote-dialog"
        data-open={String(open)}
        data-session-id={sessionId ?? ""}
      >
        <button
          type="button"
          onClick={() =>
            onImported({ suiteId: "suite-1", testCaseId: "case-1" })
          }
        >
          simulate import
        </button>
      </div>
    ),
  }),
);

// Stubs, not reimplementations of the real builders (those are covered in
// lib/__tests__/eval-route-url.test.ts). The route TYPE is in the stub path
// on purpose: without it a promote that asked for the wrong kind of eval
// route would produce the same URL and pass unnoticed.
vi.mock("@/lib/app-navigation", () => ({
  navigateApp: (...args: unknown[]) => mockNavigateApp(...args),
  buildEvalsPath: (route: Record<string, unknown>) =>
    `/evals/${route.type}/${route.suiteId}/${route.testId}`,
  buildEvaluatePath: (route: Record<string, unknown>) =>
    `/evaluate/${route.type}/${route.suiteId}/${route.testId}`,
}));

async function expectTranscriptContentRendered() {
  expect(await screen.findByTestId("trace-viewer")).toBeInTheDocument();
  expect(mockTraceViewer).toHaveBeenCalledWith(
    expect.objectContaining({
      adaptedTrace: expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({
            id: "assistant-1",
            parts: expect.arrayContaining([
              expect.objectContaining({
                text: "Collapsed in share usage traces",
              }),
            ]),
          }),
        ]),
      }),
    }),
  );
}

describe("ShareUsageThreadDetail", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRequestJudge.mockReset().mockResolvedValue(null);
    mockRequestAutomaticJudge.mockReset().mockResolvedValue({ ok: true });
    mockConvexQuery.mockReset().mockResolvedValue({
      eligible: true,
      automaticPolicy: "enabled",
    });
    mockScoreState.error = false;
    mockThreadState.sourceType = "scenario";
    mockThreadState.journeyRunId = undefined;
    mockTurnTracesState.traces = [];
    mockHydrateTurnTraceSpans.mockResolvedValue([]);
    mockThreadState.synthetic = false;
    mockThreadState.readiness = undefined;
    mockThreadState.goalScore = undefined;
    mockThreadState.analysisPhase = undefined;
    mockBrowserArtifactsState.artifacts = undefined;
    mockHostConfigState.config = { hostStyle: "claude" };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ role: "assistant", content: [] }],
    } as Response);
    mockAdaptTraceToUiMessages.mockReturnValue({
      messages: [
        {
          id: "assistant-1",
          role: "assistant",
          parts: [
            {
              type: "reasoning",
              text: "Collapsed in share usage traces",
              state: "done",
            },
          ],
        },
      ],
      toolRenderOverrides: {},
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("fetches the transcript once per transcript, not once per link to it", async () => {
    // Artifact links expire and are re-minted with a new expiry for the same
    // object. A renewed link is not new content: refetching would swap the
    // viewer (and its live widgets) for the loading state for nothing.
    const signedLink = (storageId: string, expiresAt: number) => {
      const body = btoa(
        JSON.stringify({ v: 1, s: storageId, k: "json", e: expiresAt }),
      )
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
      return `https://test.convex.site/web/artifact?t=${body}.c2ln`;
    };
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    try {
      mockThreadState.messagesBlobUrl = signedLink(
        "kg-transcript",
        1_800_000_000,
      );
      const { rerender } = render(
        <ShareUsageThreadDetail threadId="thread-1" />,
      );
      await waitFor(() => expect(mockTraceViewer).toHaveBeenCalled());
      expect(fetchMock).toHaveBeenCalledTimes(1);

      mockThreadState.messagesBlobUrl = signedLink(
        "kg-transcript",
        1_800_003_600,
      );
      rerender(<ShareUsageThreadDetail threadId="thread-1" />);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      mockThreadState.messagesBlobUrl = signedLink("kg-next", 1_800_003_600);
      rerender(<ShareUsageThreadDetail threadId="thread-1" />);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    } finally {
      mockThreadState.messagesBlobUrl =
        "https://storage.example.com/thread.json";
    }
  });

  it("retries a failed transcript load when a renewed link arrives", async () => {
    // The flip side of fetching once per transcript: a load that FAILED (an
    // expired link nothing renewed in time, a transient 5xx) must be retried
    // by the next link to the same transcript, not stay failed until reload.
    const signedLink = (expiresAt: number) => {
      const body = btoa(
        JSON.stringify({ v: 1, s: "kg-retry", k: "json", e: expiresAt }),
      )
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
      return `https://test.convex.site/web/artifact?t=${body}.c2ln`;
    };
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({}),
    } as Response);
    try {
      mockThreadState.messagesBlobUrl = signedLink(1_800_000_000);
      const onBack = vi.fn();
      const { rerender } = render(
        <ShareUsageThreadDetail
          threadId="thread-1"
          headerTitle="Transcript"
          headerLeading={
            <button type="button" onClick={onBack}>
              Back to sessions
            </button>
          }
        />,
      );
      expect(
        await screen.findByText(SAVED_CONVERSATION_LOAD_ERROR),
      ).toBeInTheDocument();
      expect(screen.queryByText(/503/)).not.toBeInTheDocument();
      expect(consoleError).toHaveBeenCalledWith(
        "Failed to load thread messages:",
        expect.objectContaining({ message: "Failed to fetch messages: 503" }),
      );
      expect(screen.getByRole("heading", { name: "Transcript" })).toBeVisible();
      await userEvent.click(
        screen.getByRole("button", { name: "Back to sessions" }),
      );
      expect(onBack).toHaveBeenCalledOnce();

      mockThreadState.messagesBlobUrl = signedLink(1_800_003_600);
      rerender(<ShareUsageThreadDetail threadId="thread-1" />);
      await waitFor(() => expect(mockTraceViewer).toHaveBeenCalled());
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(
        screen.queryByText(SAVED_CONVERSATION_LOAD_ERROR),
      ).not.toBeInTheDocument();
    } finally {
      mockThreadState.messagesBlobUrl =
        "https://storage.example.com/thread.json";
      consoleError.mockRestore();
    }
  });

  it("shows readable copy without raw fetch errors when fetching messages throws", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    try {
      render(<ShareUsageThreadDetail threadId="thread-1" />);
      expect(
        await screen.findByText(SAVED_CONVERSATION_LOAD_ERROR),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Failed to fetch/i)).not.toBeInTheDocument();
      expect(consoleError).toHaveBeenCalledWith(
        "Failed to load thread messages:",
        expect.any(TypeError),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("keeps the configured transcript after a ratings failure and retries on session change", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockScoreState.error = true;
    const { rerender } = render(<ShareUsageThreadDetail threadId="thread-1" />);
    await waitFor(() => expect(mockTraceViewer).toHaveBeenCalledWith(expect.objectContaining({
      hostSnapshot: expect.objectContaining({ hostStyle: "claude" }),
      widgetPolicy: "live", frame: "none", interactive: false,
    })));
    expect(mockTraceViewer.mock.lastCall?.[0].renderAssistantTurnFooter).toBeUndefined();
    mockScoreState.error = false;
    rerender(<ShareUsageThreadDetail threadId="thread-2" />);
    await waitFor(() => expect(mockTraceViewer.mock.lastCall?.[0].renderAssistantTurnFooter).toEqual(expect.any(Function)));
    consoleError.mockRestore();
  });

  it("waits for the pinned host before mounting Chat and leaves Raw accessible", async () => {
    mockHostConfigState.config = undefined;
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    expect(await screen.findByText("Loading host configuration…")).toBeInTheDocument();
    expect(mockTraceViewer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Raw" }));
    await waitFor(() => expect(mockTraceViewer).toHaveBeenCalled());
  });

  it("shows a chat that saved no host configuration in the fallback host style", async () => {
    mockHostConfigState.config = null;
    const { unmount } = render(<ShareUsageThreadDetail threadId="thread-1" />);
    expect(await screen.findByText("Could not load this session's host configuration.")).toBeInTheDocument();
    unmount();
    render(<ShareUsageThreadDetail threadId="thread-1" fallbackHostStyle="mcpjam" />);
    await waitFor(() =>
      expect(mockTraceViewer).toHaveBeenCalledWith(
        expect.objectContaining({ hostSnapshot: { hostStyle: "mcpjam" } }),
      ),
    );
  });

  it("offers Analyze now in the header of a User Testing session still waiting on its pass", async () => {
    mockThreadState.analysisPhase = "owed";
    const { rerender } = render(
      <ShareUsageThreadDetail threadId="thread-1" />,
    );
    expect(
      await screen.findByTestId("share-usage-analyze-now"),
    ).toHaveTextContent("Analyze now");
    // Final: nothing Analyze now could change, so no button.
    mockThreadState.analysisPhase = "final";
    rerender(<ShareUsageThreadDetail threadId="thread-1" />);
    await waitFor(() =>
      expect(
        screen.queryByTestId("share-usage-analyze-now"),
      ).not.toBeInTheDocument(),
    );
  });

  it("links a direct session to its Playground conversation", async () => {
    mockThreadState.sourceType = "direct";
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    expect(
      await screen.findByRole("link", { name: "Open in Playground" }),
    ).toHaveAttribute(
      "href",
      "/playground?conversation=wire-uuid&project=project-1",
    );
  });

  it("renders formatted share traces with collapsed reasoning", async () => {
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Chat" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Trace" })).toBeInTheDocument();
      expect(mockAdaptTraceToUiMessages).toHaveBeenCalledWith(
        expect.objectContaining({
          toolResultDisplay: "attached-to-tool",
          hideInternalScreenshotCalls: false,
        }),
      );
      expect(mockTraceViewer).toHaveBeenCalledWith(
        expect.objectContaining({
          reasoningDisplayMode: "collapsible",
          widgetPolicy: "live",
        }),
      );
    });
  });

  it("passes identified spans to opted-in Swarm Chat while preserving Raw trace data", async () => {
    mockThreadState.sourceType = "swarm";
    const internalSpan = {
      id: "internal-shot",
      name: "computer",
      category: "tool",
      startMs: 1,
      endMs: 2,
      status: "ok",
      toolCallId: "internal-shot-call",
      toolName: "computer",
      toolOrigin: "builtin",
    };
    const call = {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "internal-shot-call",
          toolName: "computer",
          input: { action: "screenshot" },
        },
      ],
    };
    const result = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "internal-shot-call",
          toolName: "computer",
          output: { screenshotBase64: "synthetic-frame" },
        },
      ],
    };
    mockTurnTracesState.traces = [
      {
        promptIndex: 0,
        startedAt: 1_000,
        endedAt: 2_000,
        spanCount: 1,
        spansBlobUrl: "https://synthetic.invalid/spans.json",
      },
    ];
    mockHydrateTurnTraceSpans.mockResolvedValue([internalSpan]);
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [call, result],
    } as Response);

    render(
      <ShareUsageThreadDetail
        threadId="thread-1"
        hideInternalScreenshotCalls
      />,
    );

    await waitFor(() =>
      expect(mockAdaptTraceToUiMessages).toHaveBeenCalledWith(
        expect.objectContaining({
          hideInternalScreenshotCalls: true,
          trace: expect.objectContaining({ spans: [internalSpan] }),
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Trace" }));
    await waitFor(() =>
      expect(mockTraceViewer.mock.lastCall?.[0].trace).toMatchObject({
        spans: [internalSpan],
        messages: [call, result],
      }),
    );
  });

  it.each([
    { trusted: true, label: "Refused by client" },
    { trusted: false, label: "Error" },
  ])("renders $label in saved Swarm Chat", async ({ trusted, label }) => {
    const { adaptTraceToUiMessages } = await vi.importActual<
      typeof import("@/components/evals/trace-viewer-adapter")
    >("@/components/evals/trace-viewer-adapter");
    mockAdaptTraceToUiMessages.mockImplementation(adaptTraceToUiMessages);
    mockThreadState.sourceType = "swarm";
    mockTurnTracesState.traces = [
      { promptIndex: 0, startedAt: 1000, endedAt: 1100, spanCount: 1 },
    ];
    mockHydrateTurnTraceSpans.mockResolvedValue([{
      id: "echo-span", name: "echo", category: "tool", status: "error",
      startMs: 0, endMs: 1, toolCallId: "echo-call",
      ...(trusted ? { clientRefused: true } : {}),
    }]);
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { role: "assistant", content: [
          { type: "tool-call", toolName: "echo", toolCallId: "echo-call", input: {} },
        ] },
        { role: "tool", content: [
          {
            type: "tool-result", toolName: "echo", toolCallId: "echo-call",
            ...(trusted
              ? { output: { type: "error-text", value: SYNTHETIC_SESSION_APPROVAL_DENIAL } }
              : { result: refusedCallResult() }),
          },
        ] },
      ],
    } as Response);

    render(<ShareUsageThreadDetail threadId="thread-1" />);
    await waitFor(() => {
      expect(mockAdaptTraceToUiMessages.mock.lastCall?.[0].trace.spans).toHaveLength(1);
      expect(mockTraceViewer.mock.lastCall?.[0].adaptedTrace).toBeTruthy();
    });
    const adapted = mockTraceViewer.mock.lastCall?.[0].adaptedTrace as ReturnType<
      typeof adaptTraceToUiMessages
    >;
    const parts = adapted.messages.flatMap((message) => message.parts);
    const echo = parts.find((part) => "toolCallId" in part && part.toolCallId === "echo-call");
    if (!echo) throw new Error("Expected the saved echo call");
    const siblingError = parts.find((part) => part.type === "text" && part.text.startsWith("Tool error:"));
    render(
      <PreferencesStoreProvider themeMode="light" themePreset="default">
        <TooltipProvider>
          <ToolPart part={echo} />
        </TooltipProvider>
      </PreferencesStoreProvider>,
      { wrapper: ReplayTools },
    );
    await userEvent.click(screen.getByRole("button", { name: /echo/i }));
    expect(screen.getByText(SYNTHETIC_SESSION_APPROVAL_DENIAL).previousElementSibling)
      .toHaveTextContent(label);
    expect(screen.queryByText(trusted ? "Error" : "Refused by client")).not.toBeInTheDocument();
    expect(Boolean(siblingError)).toBe(!trusted);
  });

  it("passes saved turn usage even when the recorded model span has no usage", async () => {
    const usage = { inputTokens: 50, outputTokens: 12, totalTokens: 62 };
    mockTurnTracesState.traces = [
      { turnId: "turn-1", promptIndex: 0, startedAt: 1000, endedAt: 1010, usage, spanCount: 1 },
    ];
    mockHydrateTurnTraceSpans.mockResolvedValue([
      { id: "model", name: "Claude", category: "llm", startMs: 0, endMs: 10 },
    ]);
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Trace" }));
    await waitFor(() =>
      expect(mockTraceViewer.mock.lastCall?.[0].trace).toMatchObject({
        turns: [{ turnId: "turn-1", promptIndex: 0, usage }],
      }),
    );
  });

  it("fades Raw's scroll edges from the same switch as Chat", async () => {
    // Both panes of a session scroll, and the complaint that started this was
    // about the edge, not about what was behind it — so one flag covers both
    // rather than a caller having to remember two.
    render(<ShareUsageThreadDetail threadId="thread-1" fadeScrollEdges />);

    // `TraceViewer` only mounts off the Chat tab, so the assertion has to get
    // there first — asserting on the landing tab would pass for the wrong
    // reason (a spy that was never called cannot disagree).
    fireEvent.click(await screen.findByRole("button", { name: "Raw" }));

    await waitFor(() => {
      expect(mockTraceViewer).toHaveBeenCalledWith(
        expect.objectContaining({ rawFadeScrollEdges: true }),
      );
    });
  });

  it("passes the frozen tool catalog into the shared Raw trace viewer", async () => {
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Raw" }));
    await waitFor(() =>
      expect(mockTraceViewer).toHaveBeenCalledWith(
        expect.objectContaining({
          trace: expect.objectContaining({
            recordedContext: expect.objectContaining({
              toolSnapshots: expect.arrayContaining([
                expect.objectContaining({ hash: "frozen-catalog" }),
              ]),
            }),
          }),
        }),
      ),
    );
  });

  it("leaves Raw alone on a surface that did not ask for the fade", async () => {
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    fireEvent.click(await screen.findByRole("button", { name: "Raw" }));

    await waitFor(() => {
      expect(mockTraceViewer).toHaveBeenCalledWith(
        expect.objectContaining({ rawFadeScrollEdges: false }),
      );
    });
  });

  it("uses the inspector renderer with the pinned host and live MCP Apps", async () => {
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() => {
      expect(mockTraceViewer).toHaveBeenCalledWith(
        expect.objectContaining({ frame: "none", widgetPolicy: "live", interactive: false, hostSnapshot: expect.objectContaining({ hostStyle: "claude" }), adaptedTrace: expect.objectContaining({ messages: expect.any(Array) }) }),
      );
    });
  });

  it("renders scenario threads with collapsible reasoning in chat mode", async () => {
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() => {
      expect(mockTraceViewer).toHaveBeenCalledWith(
        expect.objectContaining({
          reasoningDisplayMode: "collapsible",
        }),
      );
    });
  });

  it("auto-runs through the automatic action when the backend enables grading", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.journeyRunId = "run-1";
    mockConvexQuery.mockResolvedValue({
      eligible: true,
      automaticPolicy: "enabled",
    });

    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() => {
      expect(mockRequestAutomaticJudge).toHaveBeenCalledWith({
        sessionId: "thread-1",
      });
    });
    expect(mockRequestJudge).not.toHaveBeenCalled();
    expect(mockConvexQuery).toHaveBeenCalledWith(expect.anything(), {
      sessionId: "thread-1",
    });
  });

  it("treats automatic already_running as idempotent while the reactive score completes", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.journeyRunId = "run-1";
    mockRequestAutomaticJudge.mockResolvedValueOnce({
      ok: false,
      reason: "already_running",
    });
    const { rerender } = render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() => {
      expect(mockRequestAutomaticJudge).toHaveBeenCalledWith({
        sessionId: "thread-1",
      });
    });
    expect(mockRequestJudge).not.toHaveBeenCalled();

    mockThreadState.goalScore = {
      status: "running",
      generationId: "sched:attempt-1",
      requestedAt: 1,
    };
    rerender(<ShareUsageThreadDetail threadId="thread-1" />);
    expect(
      screen.getByText(/Judging against the journey goal/),
    ).toBeInTheDocument();

    mockThreadState.goalScore = {
      status: "completed",
      generationId: "sched:attempt-1",
      requestedAt: 1,
      score: 0.82,
      passed: true,
      reason: "Completed after the other reader claimed it",
    };
    rerender(<ShareUsageThreadDetail threadId="thread-1" />);

    expect(screen.getByText("82%")).toBeInTheDocument();
    expect(screen.queryByText(/already running/i)).not.toBeInTheDocument();
    expect(mockRequestJudge).not.toHaveBeenCalled();
  });

  it("uses the backend-resolved default for a present snapshot without optional judge config", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.journeyRunId = "run-1";
    mockConvexQuery.mockResolvedValue({
      eligible: true,
      automaticPolicy: "enabled",
    });

    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() => {
      expect(mockRequestAutomaticJudge).toHaveBeenCalledWith({
        sessionId: "thread-1",
      });
    });
  });

  it("does not auto-run when the backend reports disabled policy", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.journeyRunId = "run-1";
    mockConvexQuery.mockResolvedValue({
      eligible: true,
      automaticPolicy: "disabled",
    });

    render(<ShareUsageThreadDetail threadId="thread-1" />);

    expect(mockRequestAutomaticJudge).not.toHaveBeenCalled();
    expect(mockRequestJudge).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("button", { name: /^grade$/i }),
    ).toBeInTheDocument();
  });

  it("keeps the transcript available and does not auto-run when policy is unknown", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.journeyRunId = "run-1";
    mockConvexQuery.mockResolvedValue({
      eligible: false,
      automaticPolicy: "unknown",
    });

    render(<ShareUsageThreadDetail threadId="thread-1" />);

    expect(mockRequestAutomaticJudge).not.toHaveBeenCalled();
    expect(mockRequestJudge).not.toHaveBeenCalled();
    await expectTranscriptContentRendered();
    expect(
      await screen.findByRole("button", { name: /^grade$/i }),
    ).toBeInTheDocument();
  });

  it("does not automatically grade a swarm session without run metadata", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.journeyRunId = undefined;

    render(<ShareUsageThreadDetail threadId="thread-1" />);

    expect(mockConvexQuery).not.toHaveBeenCalled();
    expect(mockRequestAutomaticJudge).not.toHaveBeenCalled();
    expect(mockRequestJudge).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("button", { name: /^grade$/i }),
    ).toBeInTheDocument();
  });

  it("keeps the transcript readable and suppresses auto-run when policy read fails", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.journeyRunId = "run-1";
    mockConvexQuery.mockRejectedValueOnce(new Error("private error detail"));

    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await expectTranscriptContentRendered();
    expect(screen.queryByText("private error detail")).not.toBeInTheDocument();
    expect(mockRequestAutomaticJudge).not.toHaveBeenCalled();
    expect(mockRequestJudge).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("button", { name: /^grade$/i }),
    ).toBeInTheDocument();
  });

  it("does not apply an old policy read after switching sessions", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.journeyRunId = "run-1";
    let resolveOldRead: ((value: unknown) => void) | undefined;
    mockConvexQuery.mockImplementation(
      (_query: unknown, args: { sessionId: string }) =>
        args.sessionId === "thread-1"
          ? new Promise((resolve) => {
              resolveOldRead = resolve;
            })
          : Promise.resolve({ eligible: true, automaticPolicy: "disabled" }),
    );

    const view = render(<ShareUsageThreadDetail threadId="thread-1" />);
    view.rerender(<ShareUsageThreadDetail threadId="thread-2" />);
    await waitFor(() => {
      expect(mockConvexQuery).toHaveBeenCalledWith(expect.anything(), {
        sessionId: "thread-2",
      });
    });
    await act(async () => {
      resolveOldRead?.({ eligible: true, automaticPolicy: "enabled" });
    });

    expect(mockRequestAutomaticJudge).not.toHaveBeenCalled();
    expect(mockRequestJudge).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("button", { name: /^grade$/i }),
    ).toBeInTheDocument();
  });

  it("hides the Replay tab when the session has no browser artifacts", async () => {
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Chat" })).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: "Replay" }),
    ).not.toBeInTheDocument();
  });

  it("shows the Replay tab and renders the artifacts view when artifacts exist", async () => {
    mockBrowserArtifactsState.artifacts = {
      widgetRenderObservations: [
        {
          toolCallId: "tc-1",
          toolName: "create_view",
          serverId: "server-1",
          promptIndex: 0,
          status: "rendered",
          screenshotUrl: null,
          elapsedMs: 1200,
          ts: 1,
        },
      ],
      browserInteractionSteps: [
        {
          toolCallId: "tc-1",
          stepIndex: 0,
          promptIndex: 0,
          action: "left_click",
          coordinateX: 10,
          coordinateY: 20,
          screenshotUrl: null,
          elapsedMs: 80,
          ts: 2,
        },
      ],
    };

    render(<ShareUsageThreadDetail threadId="thread-1" />);

    const appTab = await screen.findByRole("button", { name: "Replay" });
    await userEvent.click(appTab);

    // Render-observation card from BrowserArtifactsView (the same component the
    // eval replay uses). The per-step interaction timeline now lives on the
    // Trace tab (`Interact · …` spans), not in the Replay tab.
    expect(
      await screen.findByTestId("browser-artifacts-view"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("render-observation-card")).toBeInTheDocument();
    expect(screen.queryByText("Computer Use timeline")).toBeNull();
  });

  it("falls back to Chat when the active browser view loses its artifacts (session switch)", async () => {
    // Cursor Bugbot (PR 2610): viewMode is component state that survives a
    // threadId switch; with the Browser tab hidden, a stale "browser" mode
    // must not strand the user on an orphaned empty panel.
    mockBrowserArtifactsState.artifacts = {
      widgetRenderObservations: [
        {
          toolCallId: "tc-1",
          toolName: "create_view",
          serverId: "server-1",
          promptIndex: 0,
          status: "rendered",
          screenshotUrl: null,
          elapsedMs: 1200,
          ts: 1,
        },
      ],
      browserInteractionSteps: [],
    };

    const { rerender } = render(<ShareUsageThreadDetail threadId="thread-1" />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Replay" }),
    );
    expect(
      await screen.findByTestId("browser-artifacts-view"),
    ).toBeInTheDocument();

    // The next session has no artifacts (same mounted component instance).
    mockBrowserArtifactsState.artifacts = {
      widgetRenderObservations: [],
      browserInteractionSteps: [],
    };
    rerender(<ShareUsageThreadDetail threadId="thread-2" />);

    await waitFor(() => {
      expect(
        screen.queryByTestId("browser-artifacts-view"),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: "Replay" }),
    ).not.toBeInTheDocument();
    // Chat content renders instead of a blank panel. findBy: the messages
    // blob re-fetch on thread switch is async — don't depend on the previous
    // thread's messages state being retained (CodeRabbit, PR 2610).
    expect(
      await screen.findByTestId("trace-viewer"),
    ).toBeInTheDocument();
  });
});

describe("ShareUsageThreadDetail — promote affordance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockThreadState.sourceType = "scenario";
    mockThreadState.synthetic = false;
    mockThreadState.readiness = undefined;
    mockThreadState.goalScore = undefined;
    mockThreadState.runAttemptStatus = undefined;
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ role: "assistant", content: [] }],
    } as Response);
    mockAdaptTraceToUiMessages.mockReturnValue({
      messages: [{ id: "assistant-1", role: "assistant", parts: [] }],
      toolRenderOverrides: {},
    });
  });

  const PROMOTE = { projectId: "proj-1", canPromote: true };
  const drawerShareTarget = {
    projectId: "projectsource1234",
    resourceType: "swarm session" as const,
    resourceName: "Swarm session",
    path: "/swarms/run-1?tab=sessions&session=thread-1",
  };
  const drawerShareUrl = `${window.location.origin}/p/${drawerShareTarget.projectId}${drawerShareTarget.path}`;

  function renderSwarmDrawer(
    header: HTMLElement,
    shareTarget: typeof drawerShareTarget | null = drawerShareTarget,
  ) {
    return render(
      <AppRouteReactContext.Provider
        value={{
          activeProject: { sharedProjectId: drawerShareTarget.projectId, name: "Commerce" },
          isAuthenticated: true,
          workOsUser: { id: "user" },
        }}
      >
        <ShareUsageThreadDetail
          threadId="thread-1"
          shareTarget={shareTarget}
          promote={PROMOTE}
          hideHeader
          actionMenuContainer={header}
        />
      </AppRouteReactContext.Provider>,
    );
  }

  it("renders for a member on a User Testing session", async () => {
    render(<ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />);
    expect(
      await screen.findByTestId("share-usage-promote-to-test-case"),
    ).toBeInTheDocument();
  });

  it("puts the Swarm reader actions in a supplied header and keeps them functional", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.runAttemptStatus = "succeeded";
    const user = userEvent.setup();
    const header = document.createElement("header");
    document.body.appendChild(header);
    try {
      renderSwarmDrawer(header);

      const actions = await within(header).findByRole("button", { name: "Session actions" });
      expect(screen.queryByTestId("share-usage-promote-to-test-case")).not.toBeInTheDocument();
      await user.click(actions);
      await user.click(await screen.findByRole("menuitem", { name: "Share" }));
      await user.click(await screen.findByRole("button", { name: "Copy link" }));
      expect(mockCopyToClipboard).toHaveBeenCalledWith(drawerShareUrl);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(actions).toHaveFocus());
      await user.click(actions);
      await user.click(await screen.findByRole("menuitem", { name: "Save as test case" }));
      await waitFor(() => expect(screen.getByTestId("promote-dialog")).toHaveAttribute("data-open", "true"));
    } finally {
      header.remove();
    }
  });

  it("keeps Share available in the supplied header when the transcript is empty", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.runAttemptStatus = "failed";
    const previousBlobUrl = mockThreadState.messagesBlobUrl;
    mockThreadState.messagesBlobUrl = null;
    const user = userEvent.setup();
    const header = document.createElement("header");
    document.body.appendChild(header);
    try {
      renderSwarmDrawer(header);

      await user.click(await within(header).findByRole("button", { name: "Share Swarm session" }));
      expect(within(header).queryByRole("button", { name: "Session actions" })).not.toBeInTheDocument();
      await user.click(await screen.findByRole("button", { name: "Copy link" }));
      expect(mockCopyToClipboard).toHaveBeenCalledWith(drawerShareUrl);
    } finally {
      mockThreadState.messagesBlobUrl = previousBlobUrl;
      header.remove();
    }
  });

  it.each([
    [null, true],
    [{ ...drawerShareTarget, projectId: "otherproject1234" }, false],
  ] as const)(
    "copies the session reference from the drawer for target %j",
    async (shareTarget, hasTranscript) => {
      mockThreadState.sourceType = "swarm";
      mockThreadState.runAttemptStatus = "succeeded";
      if (!hasTranscript) {
        mockAdaptTraceToUiMessages.mockReturnValue({
          messages: [],
          toolRenderOverrides: {},
        });
      }
      const user = userEvent.setup();
      const header = document.createElement("header");
      document.body.appendChild(header);
      try {
        const drawer = renderSwarmDrawer(header, shareTarget);
        if (hasTranscript) {
          await user.click(
            await within(header).findByRole("button", { name: "Session actions" }),
          );
          await user.click(
            await screen.findByRole("menuitem", { name: "Copy session reference" }),
          );
        } else {
          await user.click(
            await within(header).findByRole("button", { name: "Copy session reference" }),
          );
        }
        expect(mockCopyToClipboard).toHaveBeenCalledWith("wire-uuid");
        await waitFor(() => {
          expect(within(header).getByText("Session reference copied")).toBeVisible();
        });
        drawer.unmount();
        expect(
          toast.getToasts().some((entry) => "toasterId" in entry),
        ).toBe(false);
      } finally {
        header.remove();
      }
    },
  );

  it("copies the session reference from the session header outside a shareable project", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.runAttemptStatus = "succeeded";
    render(
      <ShareUsageThreadDetail threadId="thread-1" shareTarget={drawerShareTarget} />,
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Copy session reference" }),
    );
    expect(mockCopyToClipboard).toHaveBeenCalledWith("wire-uuid");
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
  });

  it("keeps Share available in the supplied header when transcript loading fails", async () => {
    mockThreadState.sourceType = "swarm";
    mockThreadState.runAttemptStatus = "succeeded";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
    } as Response);
    const user = userEvent.setup();
    const header = document.createElement("header");
    document.body.appendChild(header);
    try {
      renderSwarmDrawer(header);

      expect(
        await screen.findByText(SAVED_CONVERSATION_LOAD_ERROR),
      ).toBeInTheDocument();
      expect(screen.queryByText(/500/)).not.toBeInTheDocument();
      expect(consoleError).toHaveBeenCalledWith(
        "Failed to load thread messages:",
        expect.objectContaining({ message: "Failed to fetch messages: 500" }),
      );
      await user.click(await within(header).findByRole("button", { name: "Share Swarm session" }));
      await user.click(await screen.findByRole("button", { name: "Copy link" }));
      expect(mockCopyToClipboard).toHaveBeenCalledWith(drawerShareUrl);
    } finally {
      consoleError.mockRestore();
      header.remove();
    }
  });

  it("is absent for a project guest", async () => {
    render(
      <ShareUsageThreadDetail
        threadId="thread-1"
        promote={{ ...PROMOTE, canPromote: false }}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Chat/ })).toBeInTheDocument(),
    );
    expect(
      screen.queryByTestId("share-usage-promote-to-test-case"),
    ).not.toBeInTheDocument();
    // Nor does the guest pay for the dialog's project queries.
    expect(screen.queryByTestId("promote-dialog")).not.toBeInTheDocument();
  });

  it("is absent entirely when the surface passes no capability", async () => {
    // The host share-usage dialog: no project scope, no promote UI. Assert
    // the BUTTON, not the dialog — the dialog is never mounted without the
    // prop, so asserting its absence would pass even if the button leaked.
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Chat/ })).toBeInTheDocument(),
    );
    expect(
      screen.queryByTestId("share-usage-promote-to-test-case"),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("promote-dialog")).not.toBeInTheDocument();
  });

  it("is absent on a direct session, which keeps its own adapter", async () => {
    mockThreadState.sourceType = "direct";
    render(<ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Chat/ })).toBeInTheDocument(),
    );
    expect(
      screen.queryByTestId("share-usage-promote-to-test-case"),
    ).not.toBeInTheDocument();
  });

  /**
   * A swarm session is promotable only when its run attempt SUCCEEDED. The
   * transcript renders the same either way, so before BB-247 the button was
   * live on every row and a non-succeeded one answered with a raw Convex
   * stack trace inside the dialog.
   */
  describe("swarm sessions whose run did not succeed", () => {
    beforeEach(() => {
      mockThreadState.sourceType = "swarm";
    });

    it("stays enabled when the attempt succeeded", async () => {
      mockThreadState.runAttemptStatus = "succeeded";
      render(<ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />);

      const button = await screen.findByTestId(
        "share-usage-promote-to-test-case",
      );
      expect(button).toBeEnabled();
      expect(button).not.toHaveAttribute("aria-disabled");
      expect(
        screen.queryByTestId("share-usage-promote-blocked"),
      ).not.toBeInTheDocument();
    });

    it.each([
      ["failed", /did not finish/i],
      ["rate_limited", /rate limit/i],
      ["running", /still running/i],
      // What the backend actually sends for an attempt it could not identify
      // (`chatSessions.ts` returns the literal `null`, never `undefined`), so
      // this is the real unclaimed-session path rather than a synthetic one.
      [null, /outcome is unknown/i],
    ])("disables the button on a %s attempt", async (status, copy) => {
      mockThreadState.runAttemptStatus = status;
      const user = userEvent.setup();
      render(<ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />);

      const button = await screen.findByTestId(
        "share-usage-promote-to-test-case",
      );
      // `aria-disabled`, not `disabled`: the control keeps focus so keyboard
      // and touch users can reach its explanation.
      expect(button).toHaveAttribute("aria-disabled", "true");

      // Inert all the same — opening the dialog is the path that rendered the
      // server error.
      await user.click(button);
      expect(
        screen.getByTestId("promote-dialog").getAttribute("data-open"),
      ).toBe("false");

      // The reason reaches a mouse (title) and assistive tech (description).
      expect(button).toHaveAttribute("title", expect.stringMatching(copy));
      expect(button).toHaveAccessibleDescription(copy);
    });

    /**
     * A failed attempt often persists no transcript at all, and that shell
     * renders before the header — so neither the disabled button nor its
     * hover reason is reachable there. The reason has to appear in the empty
     * state itself or the reader is left guessing.
     */
    it("explains the blocked state when there is no transcript either", async () => {
      mockThreadState.runAttemptStatus = "failed";
      mockAdaptTraceToUiMessages.mockReturnValue({
        messages: [],
        toolRenderOverrides: {},
      });
      render(<ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />);

      expect(
        await screen.findByTestId("share-usage-empty-promote-blocked"),
      ).toHaveTextContent(/did not finish/i);
    });

    it("blocks when the backend reports no status at all", async () => {
      // Older backend, or an attempt row that claims no session. Absence is
      // not permission.
      mockThreadState.runAttemptStatus = undefined;
      render(<ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />);

      expect(
        await screen.findByTestId("share-usage-promote-to-test-case"),
      ).toHaveAttribute("aria-disabled", "true");
    });
  });

  it("opens the dialog on this thread and navigates to the created case", async () => {
    const user = userEvent.setup();
    render(<ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />);

    const dialog = await screen.findByTestId("promote-dialog");
    expect(dialog.getAttribute("data-open")).toBe("false");
    expect(dialog.getAttribute("data-session-id")).toBe("thread-1");

    await user.click(screen.getByTestId("share-usage-promote-to-test-case"));
    await waitFor(() =>
      expect(
        screen.getByTestId("promote-dialog").getAttribute("data-open"),
      ).toBe("true"),
    );

    // Default behavior lands the user on the artifact they just created.
    await user.click(screen.getByText("simulate import"));
    await waitFor(() =>
      expect(mockNavigateApp).toHaveBeenCalledWith("/evaluate/test-edit/suite-1/case-1"),
    );
  });

  it("lets a surface override onImported instead of navigating", async () => {
    const user = userEvent.setup();
    const onImported = vi.fn();
    render(
      <ShareUsageThreadDetail
        threadId="thread-1"
        promote={{ ...PROMOTE, onImported }}
      />,
    );

    await user.click(
      await screen.findByTestId("share-usage-promote-to-test-case"),
    );
    await user.click(screen.getByText("simulate import"));

    await waitFor(() =>
      expect(onImported).toHaveBeenCalledWith({
        suiteId: "suite-1",
        testCaseId: "case-1",
      }),
    );
    // The override REPLACES the default navigation; it must not also fire.
    expect(mockNavigateApp).not.toHaveBeenCalled();
  });

  it("closes an open dialog when the capability is withdrawn", async () => {
    // A parent can withdraw `promote` while this component stays mounted on
    // the same thread — e.g. filtering a selected swarm row out of the list.
    // Without resetting, restoring the filter would resurrect a dialog the
    // user had implicitly dismissed.
    const user = userEvent.setup();
    const { rerender } = render(
      <ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />,
    );

    await user.click(
      await screen.findByTestId("share-usage-promote-to-test-case"),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("promote-dialog").getAttribute("data-open"),
      ).toBe("true"),
    );

    rerender(
      <ShareUsageThreadDetail
        threadId="thread-1"
        promote={{ ...PROMOTE, canPromote: false }}
      />,
    );
    await waitFor(() =>
      expect(screen.queryByTestId("promote-dialog")).not.toBeInTheDocument(),
    );

    // Restoring the capability must NOT bring the dialog back open.
    rerender(<ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />);
    await waitFor(() =>
      expect(
        screen.getByTestId("promote-dialog").getAttribute("data-open"),
      ).toBe("false"),
    );
  });
});

/**
 * BB-153 span anchoring, at the level where the DECISION is made.
 *
 * `hydrateTurnTraceSpans` has its own suite, but it is handed `sessionAnchored`
 * — it cannot notice this component computing the flag from the wrong field, or
 * inverting it. These two cases are the whole routing contract.
 */
describe("ShareUsageThreadDetail — span anchoring by sourceType", () => {
  const TRACES = [{ turnIndex: 0, spanCount: 2, blobUrl: "https://b/0.json" }];

  const anchoredArg = () =>
    (
      mockHydrateTurnTraceSpans.mock.calls[0] as unknown as [
        unknown,
        { sessionAnchored?: boolean } | undefined,
      ]
    )[1]?.sessionAnchored;

  beforeEach(() => {
    mockTurnTracesState.traces = TRACES;
  });

  it("keeps an eval session's own offsets", async () => {
    // Eval blobs are already anchored at the run start; rebasing them would
    // displace every span by the persist round-trip.
    mockThreadState.sourceType = "eval";
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() => expect(mockHydrateTurnTraceSpans).toHaveBeenCalled());
    expect(anchoredArg()).toBe(true);
  });

  // `"scenario"` IS the User Testing tab: `/user-testing/:id` → Sessions →
  // `ScenarioUsagePanel` → this component. Prathmesh reported the 0.0s
  // collapse on Swarm AND User Testing; both reach the fix through this one
  // call, and this is the case that says so.
  it("rebases a User Testing session", async () => {
    mockThreadState.sourceType = "scenario";
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() => expect(mockHydrateTurnTraceSpans).toHaveBeenCalled());
    expect(anchoredArg()).toBe(false);
  });

  it("rebases a swarm session — the sourceType this component was built for", async () => {
    mockThreadState.sourceType = "swarm";
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() => expect(mockHydrateTurnTraceSpans).toHaveBeenCalled());
    expect(anchoredArg()).toBe(false);
  });
});

/**
 * The other half of BB-153, on the surface that used to stay quiet about it.
 *
 * With no recorded spans the viewer does not draw a blank timeline — it
 * synthesizes one from `estimatedDurationMs`. The swarm pane says so; this
 * detail did not, so two views of the same session disagreed about whether
 * anything was wrong.
 */
describe("ShareUsageThreadDetail — span load failure", () => {
  const openTrace = async () => {
    // The tab bar only mounts once the transcript blob has resolved.
    await userEvent.click(await screen.findByRole("button", { name: "Trace" }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockThreadState.sourceType = "scenario";
    mockThreadState.synthetic = false;
    mockThreadState.readiness = undefined;
    mockThreadState.goalScore = undefined;
    mockThreadState.analysisPhase = undefined;
    mockBrowserArtifactsState.artifacts = undefined;
    // The transcript must load: the Trace tab only exists once the detail is
    // past its loader.
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ role: "assistant", content: [] }],
    } as Response);
    mockAdaptTraceToUiMessages.mockReturnValue({
      messages: [{ id: "assistant-1", role: "assistant", parts: [] }],
      toolRenderOverrides: {},
    });
    mockTurnTracesState.traces = [
      {
        turnIndex: 0,
        startedAt: 1_000_000,
        endedAt: 1_005_000,
        spanCount: 2,
        spansBlobUrl: "https://b/0.json",
      },
    ];
  });

  it("says the durations are estimated when rows claim spans and none load", async () => {
    mockHydrateTurnTraceSpans.mockResolvedValue([]);
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    await openTrace();

    const warning = await screen.findByTestId("share-usage-span-error");
    // The wording has to correct the timeline, not agree with it: with no
    // spans and no `estimatedDurationMs` the viewer prints "No timing data
    // recorded", which is a claim about the session (cubic).
    expect(warning).toHaveTextContent("not because none was recorded");
    // The transcript is unaffected — that is why this cannot share `error`,
    // whose branch replaces the whole viewer.
    expect(screen.getByTestId("trace-viewer")).toBeInTheDocument();
  });

  it("stays quiet when the spans loaded", async () => {
    mockHydrateTurnTraceSpans.mockResolvedValue([
      { id: "s1", name: "step", category: "step", startMs: 0, endMs: 10 },
    ]);
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    await openTrace();

    await waitFor(() =>
      expect(screen.getByTestId("trace-viewer")).toBeInTheDocument(),
    );
    expect(
      screen.queryByTestId("share-usage-span-error"),
    ).not.toBeInTheDocument();
  });

  it("stays quiet for a session that recorded no spans at all", async () => {
    // Nothing to load is not a failure, and calling it one would put a warning
    // on every session traced before spans were captured.
    mockTurnTracesState.traces = [
      { turnIndex: 0, startedAt: 1_000_000, endedAt: 1_005_000, spanCount: 0 },
    ];
    mockHydrateTurnTraceSpans.mockResolvedValue([]);
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    await openTrace();

    await waitFor(() =>
      expect(screen.getByTestId("trace-viewer")).toBeInTheDocument(),
    );
    expect(
      screen.queryByTestId("share-usage-span-error"),
    ).not.toBeInTheDocument();
  });

  it("gives an eval session no absolute anchor rather than a wrong one", async () => {
    // Eval spans are anchored at the RUN start (that is why they are not
    // rebased), while these rows carry each turn's PERSIST time — the earliest
    // of which lands after turn 1 finished. Handing that to the timeline would
    // label span offset 0 with a clock time minutes off (coderabbit).
    mockThreadState.sourceType = "eval";
    mockTurnTracesState.traces = [
      { turnIndex: 0, startedAt: 1_000_000, endedAt: 1_005_000, spanCount: 0 },
      { turnIndex: 1, startedAt: 1_008_000, endedAt: 1_012_000, spanCount: 0 },
    ];
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    await openTrace();

    await waitFor(() => expect(mockTraceViewer).toHaveBeenCalled());
    expect(mockTraceViewer).toHaveBeenLastCalledWith(
      expect.objectContaining({
        traceStartedAtMs: null,
        traceEndedAtMs: null,
      }),
    );
  });

  it("anchors the timeline on the earliest turn start", async () => {
    mockTurnTracesState.traces = [
      { turnIndex: 1, startedAt: 1_008_000, endedAt: 1_012_000, spanCount: 0 },
      { turnIndex: 0, startedAt: 1_000_000, endedAt: 1_005_000, spanCount: 0 },
    ];
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    await openTrace();

    await waitFor(() => expect(mockTraceViewer).toHaveBeenCalled());
    expect(mockTraceViewer).toHaveBeenLastCalledWith(
      expect.objectContaining({
        traceStartedAtMs: 1_000_000,
        traceEndedAtMs: 1_012_000,
      }),
    );
  });

  it("gives the timeline the event that started each turn", async () => {
    const event = {
      name: "comment.created",
      receivedAt: 1_007_000,
      delivery: "webhook",
      origin: "server",
      triggerId: "trg_1",
    };
    mockThreadState.sourceType = "direct";
    mockTurnTracesState.traces = [
      { promptIndex: 0, startedAt: 1_000_000, endedAt: 1_005_000, spanCount: 0 },
      {
        promptIndex: 1,
        startedAt: 1_008_000,
        endedAt: 1_012_000,
        spanCount: 0,
        eventAtTurn: event,
      },
    ];
    render(<ShareUsageThreadDetail threadId="thread-1" />);
    await openTrace();

    await waitFor(() => expect(mockTraceViewer).toHaveBeenCalled());
    expect(mockTraceViewer.mock.lastCall?.[0].trace).toMatchObject({
      turnEvents: [{ promptIndex: 1, turnStartedAtMs: 1_008_000, event }],
    });
  });
});

/**
 * BB-197 — session identity in the header.
 *
 * Research (Sep 4): a reader with the transcript open forgot which model
 * produced it, and share was an icon they did not read as "send this to
 * someone". Both answers now live in the header of the ONE detail component
 * Swarm and User Testing share.
 */
describe("ShareUsageThreadDetail — session identity header", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockThreadState.sourceType = "scenario";
    mockThreadState.synthetic = false;
    mockThreadState.readiness = undefined;
    mockThreadState.goalScore = undefined;
    mockThreadState.analysisPhase = undefined;
    mockBrowserArtifactsState.artifacts = undefined;
    mockHostConfigState.config = null;
    mockCopyToClipboard.mockResolvedValue(true);
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ role: "assistant", content: [] }],
    } as Response);
    mockAdaptTraceToUiMessages.mockReturnValue({
      messages: [{ id: "assistant-1", role: "assistant", parts: [] }],
      toolRenderOverrides: {},
    });
  });

  it("names the client and the model in the session header", async () => {
    // The whole point of the chip: the reader learns which model produced the
    // transcript without opening Raw or the trace tabs.
    mockHostConfigState.config = {
      hostStyle: "chatgpt",
      currentHostName: "Emmanuel's staging bot",
      modelId: "openai/gpt-oss-120b",
    };
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() =>
      expect(screen.getByTestId("session-client-model")).toHaveTextContent(
        "ChatGPT · GPT-OSS 120B",
      ),
    );
  });

  it("still names the model when the session pinned no client", async () => {
    // No pinned host config is the ordinary state for older sessions. The
    // model is still known, and half an answer beats none.
    mockHostConfigState.config = null;
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await waitFor(() =>
      expect(screen.getByTestId("session-client-model")).toHaveTextContent(
        "GPT-OSS 120B",
      ),
    );
  });

  it("copies the session link from a labeled share control", async () => {
    // Labeled, not an icon: readers did not recognize the copy icon as the way
    // to send a session to a teammate.
    render(
      <ShareUsageThreadDetail
        threadId="thread-1"
        sessionLink="https://app.test/swarms/session-doc-1"
      />,
    );

    const share = await screen.findByRole("button", {
      name: /share this session/i,
    });
    await userEvent.click(share);

    await waitFor(() =>
      expect(mockCopyToClipboard).toHaveBeenCalledWith(
        "https://app.test/swarms/session-doc-1",
      ),
    );
  });
});

/**
 * #5188: a swarm session refused before it recorded a message. The pane used
 * to hedge "May not have run" under a judge that tried to grade it, with the
 * only explanation worded around promoting it to a test case.
 */
describe("ShareUsageThreadDetail — a swarm session that never ran", () => {
  const PROMOTE = { projectId: "proj-1", canPromote: true };

  beforeEach(() => {
    vi.clearAllMocks();
    mockThreadState.sourceType = "swarm";
    mockThreadState.synthetic = true;
    mockThreadState.goalScore = undefined;
    mockThreadState.messageCount = 0;
    mockThreadState.runAttemptStatus = "failed";
    mockThreadState.runAttemptErrorCode = "session_failed";
    mockThreadState.runAttemptErrorMessage =
      "Persona turn failed: 400 invalid identity";
    mockTurnTracesState.traces = [];
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [],
    } as Response);
    mockAdaptTraceToUiMessages.mockReturnValue({
      messages: [],
      toolRenderOverrides: {},
    });
  });

  afterEach(() => {
    mockThreadState.sourceType = "scenario";
    mockThreadState.synthetic = false;
    mockThreadState.messageCount = 2;
    mockThreadState.runAttemptStatus = undefined;
    mockThreadState.runAttemptErrorCode = undefined;
    mockThreadState.runAttemptErrorMessage = undefined;
  });

  it("says it never ran, and why, instead of guessing", async () => {
    render(<ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />);

    expect(
      await screen.findByTestId("swarm-session-not-run"),
    ).toHaveTextContent("This session didn't run");
    expect(
      screen.getByTestId("swarm-session-not-run-reason"),
    ).toHaveTextContent("Couldn't complete the session");
    expect(screen.queryByText("May not have run.")).not.toBeInTheDocument();
    // There is no conversation to promote, so the promote refusal has
    // nothing to explain.
    expect(
      screen.queryByTestId("share-usage-empty-promote-blocked"),
    ).not.toBeInTheDocument();
  });

  it("does not ask the judge to grade a session that never ran", async () => {
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    await screen.findByTestId("swarm-session-not-run");
    expect(mockRequestJudge).not.toHaveBeenCalled();
    expect(screen.queryByText(/Not ready to judge/)).not.toBeInTheDocument();
  });

  it.each([0, 2])(
    "shares the selected session when no transcript loads (%i recorded messages)",
    async (messageCount) => {
      mockThreadState.messageCount = messageCount;
      const projectId = "projectsource1234";
      const path = "/swarms/run-1?tab=sessions&session=thread-1";
      const user = userEvent.setup();
      render(
        <AppRouteReactContext.Provider
          value={{
            activeProject: { sharedProjectId: projectId, name: "Commerce" },
            isAuthenticated: true,
            workOsUser: { id: "user" },
          }}
        >
          <ShareUsageThreadDetail
            threadId="thread-1"
            shareTarget={{
              projectId,
              resourceName: "Swarm session",
              resourceType: "swarm session",
              path,
            }}
          />
        </AppRouteReactContext.Provider>,
      );

      await user.click(await screen.findByRole("button", { name: "Share" }));
      await user.click(screen.getByRole("button", { name: "Copy link" }));
      expect(mockCopyToClipboard).toHaveBeenCalledWith(
        `${window.location.origin}/p/${projectId}${path}`,
      );
    },
  );

  it("falls back to the attempt status when no reason was recorded", async () => {
    // An older backend sends no error fields at all.
    mockThreadState.runAttemptStatus = "rate_limited";
    mockThreadState.runAttemptErrorCode = undefined;
    mockThreadState.runAttemptErrorMessage = undefined;
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    expect(
      await screen.findByTestId("swarm-session-not-run-reason"),
    ).toHaveTextContent(/A rate limit stopped its attempt/);
  });

  it("keeps the empty-transcript state for a session that did record messages", async () => {
    // Its attempt failed, but not before the conversation started: the
    // transcript is missing, not the session.
    mockThreadState.messageCount = 2;
    render(<ShareUsageThreadDetail threadId="thread-1" promote={PROMOTE} />);

    expect(
      await screen.findByTestId("share-usage-empty-promote-blocked"),
    ).toHaveTextContent(/did not finish/i);
    expect(
      screen.queryByTestId("swarm-session-not-run"),
    ).not.toBeInTheDocument();
  });

  it("shows an unfinished-turn error with a saved prompt while judging", async () => {
    mockThreadState.messageCount = 2;
    mockThreadState.goalScore = { status: "running" };
    const rawError =
      "Harness session synthetic-session has an unfinished turn and must be continued before accepting a new prompt.";
    mockThreadState.runAttemptErrorMessage = rawError;
    mockAdaptTraceToUiMessages.mockReturnValue({
      messages: [
        {
          id: "prompt-1",
          role: "user",
          parts: [{ type: "text", text: "Saved prompt" }],
        },
      ],
      toolRenderOverrides: {},
    });
    render(<ShareUsageThreadDetail threadId="thread-1" />);

    expect(
      await screen.findByText(/Judging against the journey goal/),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("swarm-session-attempt-failure"),
    ).toBeInTheDocument();
    const failure = screen.getByTestId("swarm-session-attempt-failure");
    expect(failure).toHaveTextContent(
      "The session stopped with an unfinished turn. This view cannot resume it. Select Show details to read the error.",
    );
    fireEvent.click(
      within(failure).getByRole("button", { name: /show details/i }),
    );
    expect(failure).toHaveTextContent(rawError);
    expect(
      screen.getByText(/Judging against the journey goal/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /continue/i }),
    ).not.toBeInTheDocument();
  });

  it.each([false, true])(
    "shows a saved cancellation (with transcript: %s)",
    async (hasTranscript) => {
      mockThreadState.runAttemptErrorCode = "canceled";
      mockThreadState.runAttemptErrorMessage = "Run canceled.";
      mockThreadState.messageCount = hasTranscript ? 1 : 0;
      if (hasTranscript) {
        mockAdaptTraceToUiMessages.mockReturnValue({
          messages: [
            {
              id: "prompt-1",
              role: "user",
              parts: [{ type: "text", text: "Saved prompt" }],
            },
          ],
          toolRenderOverrides: {},
        });
      }
      render(<ShareUsageThreadDetail threadId="thread-1" />);

      expect(await screen.findByText("Canceled · Not graded")).toBeVisible();
      const emptyState = screen.queryByText(
        "No messages to display for this canceled session.",
      );
      if (hasTranscript) expect(emptyState).toBeNull();
      else expect(emptyState).toBeVisible();
      expect(screen.queryByTestId("swarm-session-attempt-failure")).toBeNull();
      expect(screen.queryByTestId("swarm-session-not-run-reason")).toBeNull();
      expect(screen.queryByRole("button", { name: "Grade" })).toBeNull();
      if (hasTranscript) {
        fireEvent.click(screen.getByRole("button", { name: "Raw" }));
        expect(mockTraceViewer).toHaveBeenCalledWith(
          expect.objectContaining({ forcedViewMode: "raw" }),
        );
      }
    },
  );
});
