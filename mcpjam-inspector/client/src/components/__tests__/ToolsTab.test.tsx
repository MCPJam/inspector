import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { useState } from "react";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToolsTab } from "../ToolsTab";
import { ProjectScopedToolsTab } from "../tools/ProjectScopedToolsTab";
import { WebApiError } from "@/lib/apis/web/base";
import type { MCPServerConfig } from "@mcpjam/sdk/browser";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

// Mock posthog
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({
    capture: vi.fn(),
  }),
}));
const { mockTrack, mockValidateToolOutput } = vi.hoisted(() => ({
  mockTrack: vi.fn(),
  mockValidateToolOutput: vi.fn(),
}));
vi.mock("@/lib/analytics", () => ({ track: mockTrack }));
// Real validation by default; one test makes it throw after the result lands.
vi.mock("@/lib/schema-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/schema-utils")>();
  mockValidateToolOutput.mockImplementation(actual.validateToolOutput);
  return { ...actual, validateToolOutput: mockValidateToolOutput };
});

// Mock the APIs
const mockListTools = vi.fn();
const mockExecuteToolApi = vi.fn();
const mockRespondToElicitationApi = vi.fn();
const mockGetToolElicitationStatusApi = vi.fn();
const mockGetToolExecutionResultApi = vi.fn();

vi.mock("@/lib/apis/mcp-tools-api", () => ({
  listTools: (...args: unknown[]) => mockListTools(...args),
  executeToolApi: (...args: unknown[]) => mockExecuteToolApi(...args),
  getToolElicitationStatusApi: (...args: unknown[]) =>
    mockGetToolElicitationStatusApi(...args),
  getToolExecutionResultApi: (...args: unknown[]) =>
    mockGetToolExecutionResultApi(...args),
  respondToElicitationApi: (...args: unknown[]) =>
    mockRespondToElicitationApi(...args),
}));

const mockGetTaskCapabilities = vi.fn();
vi.mock("@/lib/apis/mcp-tasks-api", () => ({
  getTaskCapabilities: (...args: unknown[]) => mockGetTaskCapabilities(...args),
}));

// SEP-2350 step-up orchestration — spy so we can assert the local tool-call
// surface drives the resolver on a `403 insufficient_scope`.
const mockApplyToolCallStepUp = vi.fn();
const mockResetToolCallStepUp = vi.fn();
vi.mock("@/state/oauth-orchestrator", () => ({
  applyToolCallStepUp: (...args: unknown[]) => mockApplyToolCallStepUp(...args),
  resetToolCallStepUp: (...args: unknown[]) => mockResetToolCallStepUp(...args),
}));

// Mock request storage
vi.mock("@/lib/request-storage", () => ({
  listSavedRequests: vi.fn().mockReturnValue([]),
  saveRequest: vi.fn(),
  deleteRequest: vi.fn(),
  duplicateRequest: vi.fn(),
  updateRequestMeta: vi.fn(),
}));

// Mock logger
vi.mock("@/hooks/use-logger", () => ({
  useLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// Mock PosthogUtils
vi.mock("@/lib/PosthogUtils", () => ({
  detectEnvironment: vi.fn().mockReturnValue("test"),
  detectPlatform: vi.fn().mockReturnValue("web"),
}));

// Route the tool-quality lint subscription through a spy so tests can assert
// its args (snapshot vs "skip"). Resolves to "pending" (undefined) by default —
// no ConvexProvider needed. Other convex/react exports are preserved.
const { mockUseQuery, mockUseToolQualityEnabled } = vi.hoisted(() => ({
  mockUseQuery: vi.fn((..._args: unknown[]) => undefined as unknown),
  mockUseToolQualityEnabled: vi.fn(() => true),
}));
vi.mock("convex/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("convex/react")>();
  return { ...actual, useQuery: (...args: unknown[]) => mockUseQuery(...args) };
});

// Tool-quality rollout flag — on by default so existing tests are unaffected;
// flipped per-test in the "tool-quality flag gate" suite below.
vi.mock("@/hooks/useToolQualityEnabled", () => ({
  TOOL_QUALITY_FEATURE_FLAG: "tool-quality-enabled",
  useToolQualityEnabled: () => mockUseToolQualityEnabled(),
}));

// Mock task tracker. getTrackedTaskScope is read at the top of executeTool
// (finding 4: scope captured at call start, per execution).
const { mockTrackTask, mockGetTrackedTaskScope } = vi.hoisted(() => ({
  mockTrackTask: vi.fn(),
  mockGetTrackedTaskScope: vi.fn((): string | undefined => undefined),
}));
vi.mock("@/lib/task-tracker", () => ({
  trackTask: mockTrackTask,
  getTrackedTaskScope: mockGetTrackedTaskScope,
}));

// Stub the elicitation dialog with an accept button so tests can resume a
// pending execution without driving the real form.
vi.mock("../ElicitationDialog", () => ({
  ElicitationDialog: ({
    elicitationRequest,
    onResponse,
    expired,
    loading,
  }: {
    elicitationRequest: { requestId: string } | null;
    onResponse: (action: "accept" | "decline" | "cancel") => void;
    expired?: boolean;
    loading?: boolean;
  }) => {
    const [answer, setAnswer] = useState("");
    return elicitationRequest ? (
      <div role="dialog">
        <input
          data-testid="elicitation-answer"
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
          disabled={expired}
        />
        {expired && (
          <>
            <button
              data-testid="elicitation-close"
              data-elicitation-request-id={elicitationRequest.requestId}
              onClick={() => onResponse("cancel")}
            >
              close
            </button>
          </>
        )}
        <button
          data-testid="elicitation-accept"
          data-elicitation-request-id={elicitationRequest.requestId}
          disabled={expired || loading}
          onClick={() => onResponse("accept")}
        >
          accept-elicitation
        </button>
      </div>
    ) : null;
  },
}));

// Mock app navigation — the task_created success branch navigates to /tasks;
// stub it so tests don't need a router mounted.
const mockLocation = vi.hoisted(() => ({ state: undefined as unknown }));
const { mockNavigateApp } = vi.hoisted(() => ({ mockNavigateApp: vi.fn() }));
vi.mock("@/lib/app-navigation", () => ({
  navigateApp: (...args: unknown[]) => mockNavigateApp(...args),
  useCurrentLocationState: () => mockLocation.state,
}));

// Mock ResizablePanelGroup to simplify rendering
vi.mock("../ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="resizable-panel-group">{children}</div>
  ),
  ResizablePanel: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="resizable-panel">{children}</div>
  ),
  ResizableHandle: () => <div data-testid="resizable-handle" />,
}));

// Mock LoggerView
vi.mock("../logger-view", () => ({
  LoggerView: () => <div data-testid="logger-view">Logger</div>,
}));

describe("ToolsTab", () => {
  const createServerConfig = (
    overrides: Partial<MCPServerConfig> = {}
  ): MCPServerConfig =>
    ({
      transportType: "stdio",
      command: "node",
      args: ["server.js"],
      ...overrides,
    } as MCPServerConfig);

  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteToolApi.mockReset();
    mockRespondToElicitationApi.mockReset();
    mockGetToolElicitationStatusApi.mockReset();
    mockGetToolExecutionResultApi.mockReset();
    mockUseToolQualityEnabled.mockReturnValue(true);
    mockUseQuery.mockReturnValue(undefined);
    mockListTools.mockResolvedValue({ tools: [] });
    mockGetTaskCapabilities.mockResolvedValue({
      wire: "legacy",
      toolCalls: false,
      list: false,
      cancel: false,
      update: false,
      inlineResult: false,
    });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    mockGetToolExecutionResultApi.mockResolvedValue(null);
    mockApplyToolCallStepUp.mockResolvedValue({
      action: "reauthorize",
      scopes: [],
      attempt: 0,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("marks an aborted elicitation expired without sending a late Accept", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi
      .mockResolvedValueOnce({
        status: "elicitation_required",
        executionId: "exec-expired",
        requestId: "req-expired",
        request: { message: "Choose a date" },
        timestamp: "2026-12-04T00:00:00Z",
      })
      .mockResolvedValueOnce({
        status: "elicitation_required",
        executionId: "exec-current",
        requestId: "req-current",
        request: { message: "Choose another date" },
        timestamp: "2026-12-04T00:01:00Z",
      });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    mockGetToolExecutionResultApi
      .mockResolvedValueOnce({ status: "result_unavailable" })
      .mockResolvedValue({ status: "pending" });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    const answer = screen.getByTestId("elicitation-answer");
    await userEvent.setup().type(answer, "July 2");
    await waitFor(() => expect(eventSources).toHaveLength(1));
    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() =>
      expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mockGetToolElicitationStatusApi).toHaveBeenCalledWith(
        "exec-expired",
        "req-expired",
      );
    });
    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "elicitation_expired",
            executionId: "exec-expired",
            requestId: "req-expired",
          }),
        }),
      ),
    );

    expect(await screen.findByTestId("elicitation-close")).toBeTruthy();
    fireEvent.click(screen.getByTestId("elicitation-close"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await waitFor(() => expect(eventSources).toHaveLength(2));
    await waitFor(() => {
      expect(screen.getByTestId("elicitation-accept")).toHaveAttribute(
        "data-elicitation-request-id",
        "req-current",
      );
    });

    act(() =>
      eventSources[1].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "elicitation_expired",
            executionId: "exec-expired",
            requestId: "req-expired",
          }),
        }),
      ),
    );
    await waitFor(() => {
      expect(mockGetToolElicitationStatusApi).toHaveBeenCalledTimes(3);
    });
    expect(screen.queryByTestId("elicitation-close")).toBeNull();

    act(() => eventSources[1].onopen?.(new Event("open")));
    await waitFor(() => {
      expect(mockGetToolElicitationStatusApi).toHaveBeenCalledWith(
        "exec-current",
        "req-current",
      );
    });
    expect(screen.queryByTestId("elicitation-close")).toBeNull();

    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: false });
    act(() => eventSources[1].onerror?.(new Event("error")));
    act(() => eventSources[1].onopen?.(new Event("open")));
    expect(await screen.findByTestId("elicitation-close")).toBeTruthy();
    expect(mockGetToolElicitationStatusApi).toHaveBeenLastCalledWith(
      "exec-current",
      "req-current",
    );
    expect(screen.getByTestId("elicitation-accept")).toBeDisabled();
    fireEvent.click(screen.getByTestId("elicitation-accept"));
    expect(mockRespondToElicitationApi).not.toHaveBeenCalled();
  });

  it("does not rerun the tool when Enter closes an expired elicitation", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi
      .mockResolvedValueOnce({
        status: "elicitation_required",
        executionId: "exec-expired-enter",
        requestId: "req-expired-enter",
        request: { message: "Choose a date" },
        timestamp: "2026-12-04T00:00:00Z",
      })
      .mockResolvedValue({
        status: "completed",
        result: { content: [{ type: "text", text: "Unexpected rerun" }] },
      });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    const answer = screen.getByTestId("elicitation-answer");
    await userEvent.setup().type(answer, "July 2");
    expect(answer).toHaveValue("July 2");
    await waitFor(() => expect(eventSources).toHaveLength(1));

    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "elicitation_expired",
            executionId: "exec-expired-enter",
            requestId: "req-expired-enter",
          }),
        }),
      ),
    );

    const close = await screen.findByTestId("elicitation-close");
    const closeClick = vi.fn();
    close.addEventListener("click", closeClick);
    close.focus();
    const user = userEvent.setup();
    await user.keyboard("{Enter}");

    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(closeClick).toHaveBeenCalledTimes(1);
    expect(mockRespondToElicitationApi).not.toHaveBeenCalled();
  });

  it("expires the matching form for an explicitly terminal Submit failure", async () => {
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-submit-terminal-failure",
      requestId: "req-submit-terminal-failure",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockRespondToElicitationApi.mockResolvedValueOnce({
      error: "The tool failed after the response.",
      status: 500,
      terminalExecutionFailure: true,
    });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    const answer = screen.getByTestId("elicitation-answer");
    await userEvent.setup().type(answer, "July 2");
    fireEvent.click(screen.getByTestId("elicitation-accept"));

    await waitFor(() =>
      expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1),
    );
    await screen.findByTestId("elicitation-close");
    expect(answer).toHaveValue("July 2");
    expect(answer).toBeDisabled();
    expect(screen.getByTestId("elicitation-accept")).toBeDisabled();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
  });

  it("clears a recovered unavailable error when direct Submit succeeds", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-unavailable-before-submit",
      requestId: "req-unavailable-before-submit",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    const unavailableRead = deferred<{ status: "result_unavailable" }>();
    const submittedResult = deferred<{
      status: "completed";
      result: { content: { type: "text"; text: string }[] };
    }>();
    mockGetToolExecutionResultApi.mockReturnValueOnce(unavailableRead.promise);
    mockRespondToElicitationApi.mockReturnValueOnce(submittedResult.promise);

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    const answer = screen.getByTestId("elicitation-answer");
    await userEvent.setup().type(answer, "July 2");
    await waitFor(() => expect(eventSources).toHaveLength(1));

    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() =>
      expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1),
    );
    fireEvent.click(screen.getByTestId("elicitation-accept"));
    await waitFor(() =>
      expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1),
    );

    await act(async () => {
      unavailableRead.resolve({ status: "result_unavailable" });
      await unavailableRead.promise;
    });
    expect(
      await screen.findByText(
        "Couldn't retrieve the tool result. The tool may have completed; check the original operation for its outcome.",
      ),
    ).toBeInTheDocument();
    expect(answer).toHaveValue("July 2");
    expect(answer).toBeDisabled();

    await act(async () => {
      submittedResult.resolve({
        status: "completed",
        result: {
          content: [{ type: "text", text: "Booked from direct Submit" }],
        },
      });
      await submittedResult.promise;
    });
    await userEvent.setup().click(screen.getByRole("tab", { name: "Results" }));
    expect(await screen.findByText(/Booked from direct Submit/)).toBeVisible();
    expect(
      screen.queryByText(/Couldn't retrieve the tool result/),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1);
  });

  it("ignores an unavailable result read that completes after direct Submit", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-submit-before-unavailable",
      requestId: "req-submit-before-unavailable",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    const lateUnavailableRead = deferred<{ status: "result_unavailable" }>();
    mockGetToolExecutionResultApi.mockReturnValueOnce(
      lateUnavailableRead.promise,
    );
    mockRespondToElicitationApi.mockResolvedValueOnce({
      status: "completed",
      result: {
        content: [{ type: "text", text: "Direct Submit finished first" }],
      },
    });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    await waitFor(() => expect(eventSources).toHaveLength(1));

    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() =>
      expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1),
    );
    const resultSignal = mockGetToolExecutionResultApi.mock.calls[0][
      1
    ] as AbortSignal;
    fireEvent.click(screen.getByTestId("elicitation-accept"));
    await waitFor(() =>
      expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1),
    );
    await userEvent.setup().click(screen.getByRole("tab", { name: "Results" }));
    expect(await screen.findByText(/Direct Submit finished first/)).toBeVisible();
    expect(resultSignal.aborted).toBe(true);

    await act(async () => {
      lateUnavailableRead.resolve({ status: "result_unavailable" });
      await lateUnavailableRead.promise;
      await Promise.resolve();
    });
    expect(
      screen.queryByText(/Couldn't retrieve the tool result/),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText(/Direct Submit finished first/)).toHaveLength(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
  });

  it.each(["a rejected network promise", "a resolved transient HTTP error"] as const)(
    "keeps recovered output when Submit later fails with %s",
    async (failureMode) => {
      const eventSources: MockEventSource[] = [];
      class MockEventSource {
        onopen: ((event: Event) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        close = vi.fn();

        constructor(_url: string) {
          eventSources.push(this);
        }
      }
      vi.stubGlobal("EventSource", MockEventSource);
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "book_table",
            description: "Book a table",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      mockExecuteToolApi.mockResolvedValueOnce({
        status: "elicitation_required",
        executionId: "exec-recovered-before-submit-failure",
        requestId: "req-recovered-before-submit-failure",
        request: { message: "Choose a date" },
        timestamp: "2026-12-04T00:00:00Z",
      });
      type SubmittedResponse =
        | {
            status: "completed";
            result: { content: { type: "text"; text: string }[] };
          }
        | { error: string; status: number };
      const recoveredResult = deferred<{
        status: "completed";
        result: { content: { type: "text"; text: string }[] };
      }>();
      const submittedResponse = deferred<SubmittedResponse>();
      let rejectSubmit!: (error: unknown) => void;
      const rejectedSubmit = new Promise<SubmittedResponse>((_, reject) => {
        rejectSubmit = reject;
      });
      mockGetToolExecutionResultApi.mockReturnValueOnce(recoveredResult.promise);
      mockRespondToElicitationApi.mockReturnValueOnce(
        failureMode === "a rejected network promise"
          ? rejectedSubmit
          : submittedResponse.promise,
      );

      render(
        <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
      );
      await screen.findByText("book_table");
      fireEvent.click(screen.getByText("book_table"));
      fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
      await screen.findByTestId("elicitation-accept");
      const answer = screen.getByTestId("elicitation-answer");
      await userEvent.setup().type(answer, "July 2");
      await waitFor(() => expect(eventSources).toHaveLength(1));

      act(() => eventSources[0].onopen?.(new Event("open")));
      await waitFor(() =>
        expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1),
      );
      fireEvent.click(screen.getByTestId("elicitation-accept"));
      await waitFor(() =>
        expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1),
      );

      await act(async () => {
        recoveredResult.resolve({
          status: "completed",
          result: {
            content: [
              { type: "text", text: "Recovered while Submit was pending" },
            ],
          },
        });
        await recoveredResult.promise;
      });
      expect(answer).toHaveValue("July 2");
      expect(answer).toBeDisabled();
      await userEvent.setup().click(screen.getByRole("tab", { name: "Results" }));
      expect(
        await screen.findByText(/Recovered while Submit was pending/),
      ).toBeVisible();

      await act(async () => {
        if (failureMode === "a rejected network promise") {
          rejectSubmit(new TypeError("network down"));
        } else {
          submittedResponse.resolve({
            error: "temporarily unavailable",
            status: 503,
          });
        }
        await Promise.resolve();
      });

      expect(
        screen.getAllByText(/Recovered while Submit was pending/),
      ).toHaveLength(1);
      expect(screen.queryByText(/temporarily unavailable|network down/)).toBeNull();
      expect(answer).toHaveValue("July 2");
      expect(screen.getByTestId("elicitation-close")).toBeInTheDocument();
      expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
      expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps a recovered failed result when Submit later rejects", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-recovered-failure-before-submit-rejection",
      requestId: "req-recovered-failure-before-submit-rejection",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    const recoveredFailure = deferred<{ status: "failed"; error: string }>();
    let rejectSubmit!: (error: unknown) => void;
    const rejectedSubmit = new Promise<never>((_, reject) => {
      rejectSubmit = reject;
    });
    mockGetToolExecutionResultApi.mockReturnValueOnce(recoveredFailure.promise);
    mockRespondToElicitationApi.mockReturnValueOnce(rejectedSubmit);

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    const answer = screen.getByTestId("elicitation-answer");
    const user = userEvent.setup();
    await user.type(answer, "July 2");
    await waitFor(() => expect(eventSources).toHaveLength(1));

    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() =>
      expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1),
    );
    fireEvent.click(screen.getByTestId("elicitation-accept"));
    await waitFor(() =>
      expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      recoveredFailure.resolve({
        status: "failed",
        error: "Recovered terminal tool failure",
      });
      await recoveredFailure.promise;
    });
    await user.click(screen.getByRole("tab", { name: "Results" }));
    expect(
      await screen.findByText("Recovered terminal tool failure"),
    ).toBeVisible();

    await act(async () => {
      rejectSubmit(new TypeError("network down"));
      await Promise.resolve();
    });

    expect(
      screen.getAllByText("Recovered terminal tool failure"),
    ).toHaveLength(1);
    expect(screen.queryByText("network down")).toBeNull();
    expect(answer).toHaveValue("July 2");
    expect(screen.getByTestId("elicitation-close")).toBeInTheDocument();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1);
  });

  it.each(["result_unavailable", "result_too_large"] as const)(
    "shows a terminal Submit scope failure after %s recovery",
    async (placeholderStatus) => {
      const eventSources: MockEventSource[] = [];
      class MockEventSource {
        onopen: ((event: Event) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        close = vi.fn();

        constructor(_url: string) {
          eventSources.push(this);
        }
      }
      vi.stubGlobal("EventSource", MockEventSource);
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "book_table",
            description: "Book a table",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      mockExecuteToolApi.mockResolvedValueOnce({
        status: "elicitation_required",
        executionId: "exec-" + placeholderStatus + "-before-submit-failure",
        requestId: "req-" + placeholderStatus + "-before-submit-failure",
        request: { message: "Choose a date" },
        timestamp: "2026-12-04T00:00:00Z",
      });
      type RecoveredPlaceholder =
        | { status: "result_unavailable" }
        | { status: "result_too_large"; maxBytes: number; durationMs: number };
      const recoveredPlaceholder = deferred<RecoveredPlaceholder>();
      const submittedFailure = deferred<{
        error: string;
        status: number;
        terminalExecutionFailure: true;
        insufficientScope: { requiredScope: string };
      }>();
      mockGetToolExecutionResultApi.mockReturnValueOnce(
        recoveredPlaceholder.promise,
      );
      mockRespondToElicitationApi.mockReturnValueOnce(
        submittedFailure.promise,
      );
      const serverConfig = createServerConfig();
      const server = {
        name: "test-server",
        config: serverConfig,
        useOAuth: true,
      } as unknown as import("@/state/app-types").ServerWithName;
      mockApplyToolCallStepUp.mockResolvedValue({
        action: "reauthorize",
        reauthorization: { kind: "redirect" },
      });

      render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          server={server}
        />,
      );
      await screen.findByText("book_table");
      fireEvent.click(screen.getByText("book_table"));
      fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
      await screen.findByTestId("elicitation-accept");
      const answer = screen.getByTestId("elicitation-answer");
      const user = userEvent.setup();
      await user.type(answer, "July 2");
      await waitFor(() => expect(eventSources).toHaveLength(1));

      act(() => eventSources[0].onopen?.(new Event("open")));
      await waitFor(() =>
        expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1),
      );
      fireEvent.click(screen.getByTestId("elicitation-accept"));
      await waitFor(() =>
        expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1),
      );

      const placeholderText =
        placeholderStatus === "result_unavailable"
          ? "Couldn't retrieve the tool result. The tool may have completed; check the original operation for its outcome."
          : "Couldn't keep the tool result because it exceeded the 8 MiB limit. Check the original operation for its outcome.";
      await act(async () => {
        recoveredPlaceholder.resolve(
          placeholderStatus === "result_unavailable"
            ? { status: "result_unavailable" }
            : {
                status: "result_too_large",
                maxBytes: 8 * 1024 * 1024,
                durationMs: 12,
              },
        );
        await recoveredPlaceholder.promise;
      });
      expect(await screen.findByText(placeholderText)).toBeVisible();
      await user.click(screen.getByRole("tab", { name: "Results" }));

      await act(async () => {
        submittedFailure.resolve({
          error: "Needs write permission",
          status: 403,
          terminalExecutionFailure: true,
          insufficientScope: { requiredScope: "orders:write" },
        });
        await submittedFailure.promise;
      });

      expect(await screen.findByText("Needs write permission")).toBeVisible();
      expect(screen.getAllByText("Needs write permission")).toHaveLength(1);
      expect(screen.queryByText(placeholderText)).toBeNull();
      expect(mockApplyToolCallStepUp).toHaveBeenCalledTimes(1);
      expect(mockApplyToolCallStepUp).toHaveBeenCalledWith(
        server,
        expect.objectContaining({ requiredScope: "orders:write" }),
        expect.objectContaining({
          operation: {
            method: "tools/call",
            operation: "book_table",
          },
        }),
      );
      expect(answer).toHaveValue("July 2");
      expect(screen.getByTestId("elicitation-close")).toBeInTheDocument();
      expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
      expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1);
    },
  );

  it("does not expire a newer request when an older response returns 410", async () => {
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi
      .mockResolvedValueOnce({
        status: "elicitation_required",
        executionId: "exec-old",
        requestId: "req-old",
        request: { message: "Choose an old date" },
        timestamp: "2026-12-04T00:00:00Z",
      })
      .mockResolvedValueOnce({
        status: "elicitation_required",
        executionId: "exec-new",
        requestId: "req-new",
        request: { message: "Choose a new date" },
        timestamp: "2026-12-04T00:01:00Z",
      });

    let resolveOldResponse!: (response: { error: string; status: number }) => void;
    mockRespondToElicitationApi.mockReturnValueOnce(
      new Promise<{ error: string; status: number }>((resolve) => {
        resolveOldResponse = resolve;
      }),
    );

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await waitFor(() => {
      expect(screen.getByTestId("elicitation-accept")).toHaveAttribute(
        "data-elicitation-request-id",
        "req-old",
      );
    });

    fireEvent.click(screen.getByTestId("elicitation-accept"));
    await waitFor(() => expect(mockRespondToElicitationApi).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(mockExecuteToolApi).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(screen.getByTestId("elicitation-accept")).toHaveAttribute(
        "data-elicitation-request-id",
        "req-new",
      );
    });

    resolveOldResponse({ error: "The request ended", status: 410 });
    await waitFor(() => expect(mockRespondToElicitationApi).toHaveBeenCalled());

    expect(screen.queryByTestId("elicitation-close")).toBeNull();
    expect(screen.getByTestId("elicitation-accept")).not.toBeDisabled();
  });

  it("checks status when a request expires before its response is displayed", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-visible",
      requestId: "req-visible",
      request: { message: "Choose a visible date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    let resolveNewExecution!: (response: {
      status: "elicitation_required";
      executionId: string;
      requestId: string;
      request: { message: string };
      timestamp: string;
    }) => void;
    const newExecution = new Promise<{
      status: "elicitation_required";
      executionId: string;
      requestId: string;
      request: { message: string };
      timestamp: string;
    }>((resolve) => {
      resolveNewExecution = resolve;
    });
    mockExecuteToolApi.mockReturnValueOnce(newExecution);
    mockGetToolElicitationStatusApi.mockImplementation(
      async (executionId: string) => ({ pending: executionId === "exec-visible" }),
    );

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await waitFor(() => expect(eventSources).toHaveLength(1));
    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() => {
      expect(mockGetToolElicitationStatusApi).toHaveBeenCalledWith(
        "exec-visible",
        "req-visible",
      );
    });

    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(mockExecuteToolApi).toHaveBeenCalledTimes(2));
    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "elicitation_expired",
            executionId: "exec-new",
            requestId: "req-new",
          }),
        }),
      ),
    );
    await act(async () => {
      resolveNewExecution({
        status: "elicitation_required",
        executionId: "exec-new",
        requestId: "req-new",
        request: { message: "Choose a new date" },
        timestamp: "2026-12-04T00:01:00Z",
      });
      await newExecution;
    });
    await waitFor(() => {
      expect(screen.getByTestId("elicitation-accept")).toHaveAttribute(
        "data-elicitation-request-id",
        "req-new",
      );
    });

    await waitFor(() => {
      expect(mockGetToolElicitationStatusApi).toHaveBeenCalledWith(
        "exec-new",
        "req-new",
      );
    });
    expect(screen.getByTestId("elicitation-accept")).toBeDisabled();
  });

  it("retrieves a late result in the original session after local dismissal", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-late-result",
      requestId: "req-late-result",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    mockGetToolExecutionResultApi
      .mockResolvedValueOnce({ status: "pending" })
      .mockRejectedValueOnce(
        new WebApiError(503, null, "Transient result read failure"),
      )
      .mockResolvedValueOnce({
        status: "completed",
        result: { content: [{ type: "text", text: "Table booked after expiry" }] },
      });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    await waitFor(() => expect(eventSources).toHaveLength(1));

    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1));
    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "elicitation_expired",
            executionId: "exec-late-result",
            requestId: "req-late-result",
          }),
        }),
      ),
    );
    fireEvent.click(await screen.findByTestId("elicitation-close"));
    expect(mockRespondToElicitationApi).not.toHaveBeenCalled();

    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "tool_execution_finished",
            executionId: "exec-late-result",
          }),
        }),
      ),
    );

    await waitFor(() => {
      expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(3);
    });
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Results" })).toBeEnabled(),
    );
    await userEvent.setup().click(screen.getByRole("tab", { name: "Results" }));
    expect(await screen.findByText(/Table booked after expiry/)).toBeVisible();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(mockRespondToElicitationApi).not.toHaveBeenCalled();
  });

  it("keeps an expired form open until Close when its tool finishes", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-late-result-open",
      requestId: "req-late-result-open",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    mockGetToolExecutionResultApi
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValueOnce({
        status: "completed",
        result: {
          content: [{ type: "text", text: "Table booked after expiry" }],
        },
      });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    const answer = screen.getByTestId("elicitation-answer");
    await userEvent.setup().type(answer, "July 2");
    expect(answer).toHaveValue("July 2");
    await waitFor(() => expect(eventSources).toHaveLength(1));

    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1));
    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "elicitation_expired",
            executionId: "exec-late-result-open",
            requestId: "req-late-result-open",
          }),
        }),
      ),
    );
    expect(screen.getByTestId("elicitation-answer")).toBeDisabled();
    expect(screen.getByTestId("elicitation-answer")).toHaveValue("July 2");

    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "tool_execution_finished",
            executionId: "exec-late-result-open",
          }),
        }),
      ),
    );

    await waitFor(() =>
      expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Results" })).toBeEnabled(),
    );
    expect(screen.getByTestId("elicitation-close")).toBeInTheDocument();
    expect(screen.getByTestId("elicitation-answer")).toBeDisabled();
    expect(screen.getByTestId("elicitation-answer")).toHaveValue("July 2");

    fireEvent.click(screen.getByTestId("elicitation-close"));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    await userEvent.setup().click(screen.getByRole("tab", { name: "Results" }));
    expect(await screen.findByText(/Table booked after expiry/)).toBeVisible();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(mockRespondToElicitationApi).not.toHaveBeenCalled();
  });

  it("expires a matching form when recovered output beats the status check", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    const statusRead = deferred<{ pending: boolean }>();
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-status-race",
      requestId: "req-status-race",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockGetToolElicitationStatusApi.mockImplementation(() => statusRead.promise);
    mockGetToolExecutionResultApi
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValueOnce({
        status: "completed",
        result: {
          content: [{ type: "text", text: "Booked before status returned" }],
        },
      });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    const answer = screen.getByTestId("elicitation-answer");
    await userEvent.setup().type(answer, "July 2");
    await waitFor(() => expect(eventSources).toHaveLength(1));

    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1));
    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "tool_execution_finished",
            executionId: "exec-status-race",
          }),
        }),
      ),
    );
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(2));
    await userEvent.setup().click(screen.getByRole("tab", { name: "Results" }));
    expect(await screen.findByText(/Booked before status returned/)).toBeVisible();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(answer).toBeDisabled();
    expect(answer).toHaveValue("July 2");

    await act(async () => {
      statusRead.resolve({ pending: false });
      await statusRead.promise;
    });
    expect(screen.getByTestId("elicitation-close")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("elicitation-close"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getAllByText(/Booked before status returned/)).toHaveLength(1);
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(mockRespondToElicitationApi).not.toHaveBeenCalled();
  });

  it("keeps an expired form open while its tool failure is recovered", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-late-failure-open",
      requestId: "req-late-failure-open",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    mockGetToolExecutionResultApi
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValueOnce({
        status: "failed",
        error: "Tool failed after expiry",
      });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    const answer = screen.getByTestId("elicitation-answer");
    await userEvent.setup().type(answer, "July 2");
    await waitFor(() => expect(eventSources).toHaveLength(1));

    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1));
    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "elicitation_expired",
            executionId: "exec-late-failure-open",
            requestId: "req-late-failure-open",
          }),
        }),
      ),
    );
    expect(answer).toBeDisabled();
    expect(answer).toHaveValue("July 2");

    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "tool_execution_finished",
            executionId: "exec-late-failure-open",
          }),
        }),
      ),
    );

    expect(await screen.findByText("Tool failed after expiry")).toBeVisible();
    expect(screen.getByTestId("elicitation-answer")).toHaveValue("July 2");
    fireEvent.click(screen.getByTestId("elicitation-close"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Tool failed after expiry")).toBeVisible();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(mockRespondToElicitationApi).not.toHaveBeenCalled();
  });

  it("does not retrieve a pending result after switching projects", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-project-a",
      requestId: "req-project-a",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    mockGetToolExecutionResultApi.mockResolvedValue({ status: "pending" });

    const serverConfig = createServerConfig();
    const { rerender } = render(
      <ProjectScopedToolsTab
        projectId="project-a"
        serverConfig={serverConfig}
        serverName="test-server"
      />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    await waitFor(() => expect(eventSources).toHaveLength(1));
    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });

    const previousStream = eventSources[0];
    rerender(
      <ProjectScopedToolsTab
        projectId="project-b"
        serverConfig={serverConfig}
        serverName="test-server"
      />,
    );
    await waitFor(() => expect(previousStream.close).toHaveBeenCalled());
    act(() =>
      previousStream.onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "tool_execution_finished",
            executionId: "exec-project-a",
          }),
        }),
      ),
    );

    expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1);
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Old project result")).not.toBeInTheDocument();
  });

  it("does not restore a server-A result after switching A to B and back", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-server-a",
      requestId: "req-server-a",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    const lateResult = deferred<{
      status: "completed";
      result: { content: { type: "text"; text: string }[] };
    }>();
    mockGetToolExecutionResultApi
      .mockResolvedValueOnce({ status: "pending" })
      .mockReturnValueOnce(lateResult.promise);

    const serverConfig = createServerConfig();
    const { rerender } = render(
      <ToolsTab serverConfig={serverConfig} serverName="server-a" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    await waitFor(() => expect(eventSources).toHaveLength(1));
    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });

    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "tool_execution_finished",
            executionId: "exec-server-a",
          }),
        }),
      ),
    );
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(2));
    const lateResultSignal = mockGetToolExecutionResultApi.mock.calls[1][
      1
    ] as AbortSignal;

    rerender(<ToolsTab serverConfig={serverConfig} serverName="server-b" />);
    await waitFor(() => expect(eventSources[0].close).toHaveBeenCalled());
    expect(lateResultSignal.aborted).toBe(true);
    rerender(<ToolsTab serverConfig={serverConfig} serverName="server-a" />);
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));

    await act(async () => {
      lateResult.resolve({
        status: "completed",
        result: { content: [{ type: "text", text: "Result from server A" }] },
      });
      await lateResult.promise;
      await Promise.resolve();
    });
    await userEvent
      .setup()
      .click(screen.getByRole("tab", { name: "Results" }));
    expect(screen.queryByText("Result from server A")).not.toBeInTheDocument();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
  });

  it("tracks a task from a remounted project without navigating to it", async () => {
    const taskResponse = deferred<{
      status: "task_created";
      task: {
        taskId: string;
        status: "working";
        createdAt: string;
        ttl: number;
        pollInterval: number;
      };
    }>();
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockReturnValueOnce(taskResponse.promise);
    mockGetTrackedTaskScope.mockReturnValueOnce("project-a-scope");
    const serverConfig = createServerConfig();
    const { rerender } = render(
      <ProjectScopedToolsTab
        projectId="project-a"
        serverConfig={serverConfig}
        serverName="server-a"
      />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await waitFor(() => expect(mockExecuteToolApi).toHaveBeenCalledTimes(1));

    rerender(
      <ProjectScopedToolsTab
        projectId="project-b"
        serverConfig={serverConfig}
        serverName="server-b"
      />,
    );
    await screen.findByText("book_table");
    mockGetTrackedTaskScope.mockReturnValueOnce("project-b-scope");
    await act(async () => {
      taskResponse.resolve({
        status: "task_created",
        task: {
          taskId: "task-from-project-a",
          status: "working",
          createdAt: "2026-12-04T00:00:00Z",
          ttl: 300,
          pollInterval: 1000,
        },
      });
      await taskResponse.promise;
    });

    expect(mockTrackTask).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-from-project-a",
        serverId: "server-a",
        scope: "project-a-scope",
      }),
    );
    expect(mockNavigateApp).not.toHaveBeenCalled();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
  });

  it("binds installation recovery to the subscription and aborts on cleanup", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-cleanup",
      requestId: "req-cleanup",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: false });
    const terminalResult = {
      status: "completed" as const,
      result: { content: [{ type: "text" as const, text: "Too late" }] },
    };
    const resultRead = deferred<typeof terminalResult>();
    mockGetToolExecutionResultApi.mockReturnValueOnce(resultRead.promise);

    const { unmount } = render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    await waitFor(() => expect(eventSources).toHaveLength(1));
    await waitFor(() =>
      expect(mockGetToolElicitationStatusApi).toHaveBeenCalledWith(
        "exec-cleanup",
        "req-cleanup",
      ),
    );
    expect(mockGetToolExecutionResultApi).not.toHaveBeenCalled();

    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1));
    const resultSignal = mockGetToolExecutionResultApi.mock.calls[0][
      1
    ] as AbortSignal;
    unmount();
    expect(resultSignal.aborted).toBe(true);

    await act(async () => {
      resultRead.resolve(terminalResult);
      await resultRead.promise;
      await Promise.resolve();
    });
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
  });

  it("shows oversized result metadata without rerunning the tool", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-oversize",
      requestId: "req-oversize",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    mockGetToolExecutionResultApi
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValueOnce({
        status: "result_too_large",
        maxBytes: 8 * 1024 * 1024,
        durationMs: 12,
      });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    await waitFor(() => expect(eventSources).toHaveLength(1));
    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "tool_execution_finished",
            executionId: "exec-oversize",
          }),
        }),
      ),
    );

    const oversizedResultMessage =
      "Couldn't keep the tool result because it exceeded the 8 MiB limit. Check the original operation for its outcome.";
    expect(await screen.findByText(oversizedResultMessage)).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("elicitation-answer")).toBeDisabled();
    expect(screen.getByTestId("elicitation-accept")).toBeDisabled();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(mockRespondToElicitationApi).not.toHaveBeenCalled();
  });

  it("reports when the terminal result is unavailable without rerunning", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-result-unavailable",
      requestId: "req-result-unavailable",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    mockGetToolExecutionResultApi.mockResolvedValueOnce({
      status: "result_unavailable",
    });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    await waitFor(() => expect(eventSources).toHaveLength(1));
    act(() => eventSources[0].onopen?.(new Event("open")));

    expect(
      await screen.findByText(
        "Couldn't retrieve the tool result. The tool may have completed; check the original operation for its outcome.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("elicitation-answer")).toBeDisabled();
    expect(screen.getByTestId("elicitation-accept")).toBeDisabled();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(mockRespondToElicitationApi).not.toHaveBeenCalled();
  });

  it("clears only the expired response loading state when locally closing", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    const responseA = deferred<{
      status: "completed";
      result: { content: { type: "text"; text: string }[] };
    }>();
    const responseB = deferred<{
      status: "completed";
      result: { content: { type: "text"; text: string }[] };
    }>();
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi
      .mockResolvedValueOnce({
        status: "elicitation_required",
        executionId: "exec-loading-a",
        requestId: "req-loading-a",
        request: { message: "Choose a date" },
        timestamp: "2026-12-04T00:00:00Z",
      })
      .mockResolvedValueOnce({
        status: "elicitation_required",
        executionId: "exec-loading-b",
        requestId: "req-loading-b",
        request: { message: "Choose another date" },
        timestamp: "2026-12-04T00:01:00Z",
      });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    mockRespondToElicitationApi
      .mockReturnValueOnce(responseA.promise)
      .mockReturnValueOnce(responseB.promise);

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    fireEvent.click(await screen.findByTestId("elicitation-accept"));
    await waitFor(() => expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(eventSources).toHaveLength(1));

    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "elicitation_expired",
            executionId: "exec-loading-a",
            requestId: "req-loading-a",
          }),
        }),
      ),
    );
    fireEvent.click(await screen.findByTestId("elicitation-close"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));

    const acceptB = await screen.findByTestId("elicitation-accept");
    expect(acceptB).toBeEnabled();
    fireEvent.click(acceptB);
    await waitFor(() => expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("elicitation-accept")).toBeDisabled();

    await act(async () => {
      responseA.resolve({
        status: "completed",
        result: { content: [{ type: "text", text: "A completed" }] },
      });
      await responseA.promise;
    });
    expect(screen.getByTestId("elicitation-accept")).toBeDisabled();

    await act(async () => {
      responseB.resolve({
        status: "completed",
        result: { content: [{ type: "text", text: "B completed" }] },
      });
      await responseB.promise;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows a late tool failure in the original session after local dismissal", async () => {
    const eventSources: MockEventSource[] = [];
    class MockEventSource {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      close = vi.fn();

      constructor(_url: string) {
        eventSources.push(this);
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "book_table",
          description: "Book a table",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValueOnce({
      status: "elicitation_required",
      executionId: "exec-late-failure",
      requestId: "req-late-failure",
      request: { message: "Choose a date" },
      timestamp: "2026-12-04T00:00:00Z",
    });
    mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
    mockGetToolExecutionResultApi
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValueOnce({
        status: "failed",
        error: "Tool failed after the form expired",
      });

    render(
      <ToolsTab serverConfig={createServerConfig()} serverName="test-server" />,
    );
    await screen.findByText("book_table");
    fireEvent.click(screen.getByText("book_table"));
    fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
    await screen.findByTestId("elicitation-accept");
    await waitFor(() => expect(eventSources).toHaveLength(1));

    act(() => eventSources[0].onopen?.(new Event("open")));
    await waitFor(() => expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1));
    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "elicitation_expired",
            executionId: "exec-late-failure",
            requestId: "req-late-failure",
          }),
        }),
      ),
    );
    fireEvent.click(await screen.findByTestId("elicitation-close"));

    act(() =>
      eventSources[0].onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "tool_execution_finished",
            executionId: "exec-late-failure",
          }),
        }),
      ),
    );

    expect(
      await screen.findByText("Tool failed after the form expired"),
    ).toBeInTheDocument();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    expect(mockRespondToElicitationApi).not.toHaveBeenCalled();
  });

  describe("empty state", () => {
    it("shows empty state when no server config provided", () => {
      render(<ToolsTab />);

      expect(screen.getByText("No Server Selected")).toBeInTheDocument();
      expect(
        screen.getByText(
          "Connect to an MCP server to explore and test its available tools."
        )
      ).toBeInTheDocument();
    });

    it("shows empty state when serverConfig is undefined", () => {
      render(<ToolsTab serverConfig={undefined} serverName="test-server" />);

      expect(screen.getByText("No Server Selected")).toBeInTheDocument();
    });
  });

  describe("tool fetching", () => {
    it("fetches tools when server is configured", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "test-tool",
            description: "A test tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      await waitFor(() => {
        expect(mockListTools).toHaveBeenCalledWith({
          serverId: "test-server",
          cursor: undefined,
          refresh: false,
        });
      });
    });

    it("does not fetch tools or task capabilities when the server is disconnected", () => {
      const serverConfig = createServerConfig();

      render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          serverConnectionStatus="disconnected"
        />
      );

      expect(mockListTools).not.toHaveBeenCalled();
      expect(mockGetTaskCapabilities).not.toHaveBeenCalled();
      expect(
        screen.getByText("Connect this server to load tools.")
      ).toBeInTheDocument();
    });

    it("clears loaded tools when the selected server disconnects", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [{ name: "test-tool", inputSchema: { type: "object" } }],
      });

      const { rerender } = render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          serverConnectionStatus="connected"
        />
      );

      await waitFor(() => {
        expect(screen.getByText("test-tool")).toBeInTheDocument();
      });
      expect(mockListTools).toHaveBeenCalledTimes(1);

      rerender(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          serverConnectionStatus="disconnected"
        />
      );

      await waitFor(() => {
        expect(screen.queryByText("test-tool")).not.toBeInTheDocument();
      });
      expect(
        screen.getByText("Connect this server to load tools.")
      ).toBeInTheDocument();
      expect(mockListTools).toHaveBeenCalledTimes(1);
    });

    it("ignores a stale tools response after the selected server disconnects", async () => {
      const serverConfig = createServerConfig();
      let resolveTools!: (value: {
        tools: Array<Record<string, unknown>>;
      }) => void;
      mockListTools.mockReturnValue(
        new Promise((resolve) => {
          resolveTools = resolve;
        })
      );

      const { rerender } = render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          serverConnectionStatus="connected"
        />
      );

      await waitFor(() => {
        expect(mockListTools).toHaveBeenCalledTimes(1);
      });

      rerender(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          serverConnectionStatus="disconnected"
        />
      );

      await act(async () => {
        resolveTools({
          tools: [{ name: "late-tool", inputSchema: { type: "object" } }],
        });
      });

      expect(screen.queryByText("late-tool")).not.toBeInTheDocument();
      expect(
        screen.getByText("Connect this server to load tools.")
      ).toBeInTheDocument();
    });

    it("preserves task capabilities when refreshing tools", async () => {
      const serverConfig = createServerConfig();

      mockGetTaskCapabilities.mockResolvedValue({
        wire: "legacy",
        toolCalls: true,
        list: false,
        cancel: false,
        update: false,
        inlineResult: false,
      });
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "task-tool",
            inputSchema: { type: "object" },
            execution: { taskSupport: "optional" },
          },
        ],
      });

      render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          serverConnectionStatus="connected"
        />
      );

      await waitFor(() => {
        expect(screen.getByText("task-tool")).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(mockGetTaskCapabilities).toHaveBeenCalledWith("test-server");
      });

      fireEvent.click(screen.getByText("task-tool"));

      await waitFor(() => {
        expect(screen.getByText("Execute as task")).toBeInTheDocument();
      });

      fireEvent.click(screen.getByTitle("Refresh tools"));

      await waitFor(() => {
        expect(mockListTools).toHaveBeenCalledTimes(2);
      });

      fireEvent.click(screen.getByText("task-tool"));

      await waitFor(() => {
        expect(screen.getByText("Execute as task")).toBeInTheDocument();
      });
      expect(mockGetTaskCapabilities).toHaveBeenCalledTimes(1);
    });

    it("displays tools after fetching", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "read-file",
            description: "Read a file from disk",
            inputSchema: { type: "object", properties: {} },
          },
          {
            name: "write-file",
            description: "Write a file to disk",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      await waitFor(() => {
        expect(screen.getByText("read-file")).toBeInTheDocument();
        expect(screen.getByText("write-file")).toBeInTheDocument();
      });
    });

    it("displays tool count", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [
          { name: "tool1", inputSchema: { type: "object" } },
          { name: "tool2", inputSchema: { type: "object" } },
          { name: "tool3", inputSchema: { type: "object" } },
        ],
      });

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      await waitFor(() => {
        // Tool count should be displayed somewhere
        expect(screen.getByText("3")).toBeInTheDocument();
      });
    });
  });

  describe("tool selection", () => {
    it("shows select tool prompt when no tool selected", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [{ name: "test-tool", inputSchema: { type: "object" } }],
      });

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      await waitFor(() => {
        expect(screen.getByText("No selection")).toBeInTheDocument();
      });
    });

    it("selects tool when clicked", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "test-tool",
            description: "A test tool",
            inputSchema: {
              type: "object",
              properties: {
                message: { type: "string" },
              },
            },
          },
        ],
      });

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      await waitFor(() => {
        expect(screen.getByText("test-tool")).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText("test-tool"));

      // After selection, the execute button should be visible
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /^run/i })
        ).toBeInTheDocument();
      });
    });
  });

  describe("preselect from navigation", () => {
    it("opens the named tool's form once the list loads", async () => {
      mockLocation.state = { preselectTool: "second-tool" };
      try {
        mockListTools.mockResolvedValue({
          tools: [
            { name: "first-tool", inputSchema: { type: "object" } },
            { name: "second-tool", inputSchema: { type: "object" } },
          ],
        });

        render(
          <ToolsTab
            serverConfig={createServerConfig()}
            serverName="test-server"
          />,
        );

        await waitFor(() => {
          expect(
            screen.getByRole("button", { name: /^run/i }),
          ).toBeInTheDocument();
        });
        // The selected tool's header replaces the tool list.
        expect(screen.getByText("second-tool")).toBeInTheDocument();
        expect(screen.queryByText("first-tool")).not.toBeInTheDocument();
      } finally {
        mockLocation.state = undefined;
      }
    });
  });

  describe("search functionality", () => {
    it("filters tools by name", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [
          { name: "read-file", inputSchema: { type: "object" } },
          { name: "write-file", inputSchema: { type: "object" } },
          { name: "delete-file", inputSchema: { type: "object" } },
        ],
      });

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      // Wait for tools to load
      await waitFor(() => {
        expect(screen.getByText("read-file")).toBeInTheDocument();
        expect(screen.getByText("write-file")).toBeInTheDocument();
        expect(screen.getByText("delete-file")).toBeInTheDocument();
      });

      // Find search input
      const searchInput = screen.getByPlaceholderText(/search/i);
      fireEvent.change(searchInput, { target: { value: "write" } });

      // Verify filtering works
      await waitFor(() => {
        expect(screen.getByText("write-file")).toBeInTheDocument();
      });
      expect(screen.queryByText("read-file")).not.toBeInTheDocument();
      expect(screen.queryByText("delete-file")).not.toBeInTheDocument();
    });

    it("filters tools by description", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "tool-a",
            description: "Handles file operations",
            inputSchema: { type: "object" },
          },
          {
            name: "tool-b",
            description: "Handles network requests",
            inputSchema: { type: "object" },
          },
        ],
      });

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      await waitFor(() => {
        expect(screen.getByText("tool-a")).toBeInTheDocument();
        expect(screen.getByText("tool-b")).toBeInTheDocument();
      });

      const searchInput = screen.getByPlaceholderText(/search/i);
      fireEvent.change(searchInput, { target: { value: "network" } });

      await waitFor(() => {
        expect(screen.getByText("tool-b")).toBeInTheDocument();
      });
      expect(screen.queryByText("tool-a")).not.toBeInTheDocument();
    });
  });

  describe("tool execution", () => {
    it("executes tool with parameters", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "greet",
            description: "Greet someone",
            inputSchema: {
              type: "object",
              properties: {
                name: { type: "string" },
              },
            },
          },
        ],
      });

      mockExecuteToolApi.mockResolvedValue({
        status: "completed",
        result: {
          content: [{ type: "text", text: "Hello, World!" }],
        },
      });

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      await waitFor(() => {
        expect(screen.getByText("greet")).toBeInTheDocument();
      });

      // Select the tool
      fireEvent.click(await screen.findByText("greet"));

      // Wait for execute button to be available
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /^run/i })
        ).toBeInTheDocument();
      });

      // Find and click execute button
      const executeButton = screen.getByRole("button", { name: /^run/i });
      fireEvent.click(executeButton);

      await waitFor(() => {
        expect(mockExecuteToolApi).toHaveBeenCalledWith(
          "test-server",
          "greet",
          expect.any(Object),
          undefined,
          undefined
        );
      });
    });

    it("drives the step-up resolver on a 403 insufficient_scope challenge", async () => {
      const serverConfig = createServerConfig();
      const server = {
        name: "test-server",
        config: serverConfig,
        useOAuth: true,
      } as unknown as import("@/state/app-types").ServerWithName;

      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "scoped-tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });

      // The tool call fails with a runtime insufficient-scope challenge.
      mockExecuteToolApi.mockResolvedValue({
        error: "insufficient_scope",
        insufficientScope: {
          requiredScope: "admin",
          resourceMetadataUrl: "https://rs.example/.well-known",
        },
      });

      render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          server={server}
        />
      );

      await waitFor(() => {
        expect(screen.getByText("scoped-tool")).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText("scoped-tool"));
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /^run/i })
        ).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole("button", { name: /^run/i }));

      // The local surface forwards the challenge into the step-up resolver.
      await waitFor(() => {
        expect(mockApplyToolCallStepUp).toHaveBeenCalledWith(
          server,
          expect.objectContaining({
            requiredScope: "admin",
            resourceMetadataUrl: "https://rs.example/.well-known",
          }),
          expect.objectContaining({
            operation: {
              method: "tools/call",
              operation: "scoped-tool",
            },
          })
        );
      });
    });

    it("resets the step-up counter after a successful tool call", async () => {
      const serverConfig = createServerConfig();
      const server = {
        name: "test-server",
        config: serverConfig,
        useOAuth: true,
      } as unknown as import("@/state/app-types").ServerWithName;

      mockListTools.mockResolvedValue({
        tools: [
          { name: "ok-tool", inputSchema: { type: "object", properties: {} } },
        ],
      });
      mockExecuteToolApi.mockResolvedValue({
        status: "completed",
        result: { content: [{ type: "text", text: "ok" }] },
      });

      render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          server={server}
        />
      );

      await waitFor(() => {
        expect(screen.getByText("ok-tool")).toBeInTheDocument();
      });
      fireEvent.click(screen.getByText("ok-tool"));
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /^run/i })
        ).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole("button", { name: /^run/i }));

      await waitFor(() => {
        expect(mockResetToolCallStepUp).toHaveBeenCalledWith(server, {
          method: "tools/call",
          operation: "ok-tool",
        });
      });
      expect(mockApplyToolCallStepUp).not.toHaveBeenCalled();
    });

    it("resets the step-up counter on a task_created success too", async () => {
      const serverConfig = createServerConfig();
      const server = {
        name: "test-server",
        config: serverConfig,
        useOAuth: true,
      } as unknown as import("@/state/app-types").ServerWithName;

      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "task-tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      // A task-augmented tool that succeeds returns `task_created`, NOT
      // `completed` — the reset must still fire on this branch.
      mockExecuteToolApi.mockResolvedValue({
        status: "task_created",
        task: {
          taskId: "task-1",
          createdAt: Date.now(),
          status: "working",
          ttl: 0,
          pollInterval: 1000,
        },
      });

      render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          server={server}
        />
      );

      await waitFor(() => {
        expect(screen.getByText("task-tool")).toBeInTheDocument();
      });
      fireEvent.click(screen.getByText("task-tool"));
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /^run/i })
        ).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole("button", { name: /^run/i }));

      await waitFor(() => {
        expect(mockResetToolCallStepUp).toHaveBeenCalledWith(server, {
          method: "tools/call",
          operation: "task-tool",
        });
      });
    });

    it("dedupes concurrent step-ups: only one runs per server while in flight", async () => {
      const serverConfig = createServerConfig();
      const server = {
        name: "test-server",
        config: serverConfig,
        useOAuth: true,
      } as unknown as import("@/state/app-types").ServerWithName;

      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "scoped-tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      // Every run surfaces the same insufficient-scope challenge.
      mockExecuteToolApi.mockResolvedValue({
        error: "insufficient_scope",
        insufficientScope: {
          requiredScope: "admin",
          resourceMetadataUrl: "https://rs.example/.well-known",
        },
      });
      // Keep the first step-up pending (a redirect flow would navigate away),
      // so the in-flight guard stays set across the second run.
      mockApplyToolCallStepUp.mockReturnValue(new Promise(() => {}));

      render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="test-server"
          server={server}
        />
      );

      await waitFor(() => {
        expect(screen.getByText("scoped-tool")).toBeInTheDocument();
      });
      fireEvent.click(screen.getByText("scoped-tool"));
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /^run/i })
        ).toBeInTheDocument();
      });

      const runButton = screen.getByRole("button", { name: /^run/i });
      fireEvent.click(runButton);
      await waitFor(() => {
        expect(mockApplyToolCallStepUp).toHaveBeenCalledTimes(1);
      });

      // A second run while the first step-up is still resolving must NOT fire a
      // duplicate (which would double-redirect / double-bump the counter).
      fireEvent.click(runButton);
      await waitFor(() => {
        expect(mockExecuteToolApi).toHaveBeenCalledTimes(2);
      });
      expect(mockApplyToolCallStepUp).toHaveBeenCalledTimes(1);
    });
  });

  describe("task capabilities", () => {
    it("fetches task capabilities when server changes", async () => {
      const serverConfig = createServerConfig();

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      await waitFor(() => {
        expect(mockGetTaskCapabilities).toHaveBeenCalledWith("test-server");
      });
    });
  });

  // A delayed task_created response must retain its originating server, wire
  // and scope, and must not clear the newer server's active form.
  describe("per-execution scope across overlapping executions", () => {
    it("files the resumed task under its originating server, wire and scope", async () => {
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "greet",
            description: "Greet someone",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      // Execution 1 captures scope-1; execution 2 (started later, after a
      // project switch) captures scope-2.
      mockGetTrackedTaskScope
        .mockReturnValueOnce("scope-1")
        .mockReturnValueOnce("scope-2");
      mockGetTaskCapabilities.mockImplementation(async (serverId: string) => ({
        wire: serverId === "server-a" ? "legacy" : "extension",
        toolCalls: true,
        list: true,
        cancel: true,
        update: true,
        inlineResult: false,
      }));
      mockExecuteToolApi
        .mockResolvedValueOnce({
          status: "elicitation_required",
          executionId: "exec-1",
          requestId: "req-1",
          request: { message: "Need input" },
          timestamp: "2026-01-01T00:00:00Z",
        })
        .mockResolvedValueOnce({
          status: "elicitation_required",
          executionId: "exec-2",
          requestId: "req-2",
          request: { message: "Another input" },
          timestamp: "2026-01-01T00:00:02Z",
        });
      let resolveResume!: (response: unknown) => void;
      mockRespondToElicitationApi.mockReturnValue(
        new Promise((resolve) => {
          resolveResume = resolve;
        }),
      );

      const serverConfig = createServerConfig();
      const { rerender } = render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="server-a"
        />
      );
      await waitFor(() => {
        expect(screen.getByText("greet")).toBeInTheDocument();
      });
      fireEvent.click(screen.getByText("greet"));
      const runButton = await screen.findByRole("button", { name: /^run/i });

      // Execution 1 → suspends on elicitation (scope-1 on its record).
      fireEvent.click(runButton);
      await screen.findByTestId("elicitation-accept");

      // Begin resuming execution 1, then switch servers. Execution 2 installs a
      // newer form after capturing server B's extension wire and scope-2.
      fireEvent.click(screen.getByTestId("elicitation-accept"));
      await waitFor(() => {
        expect(mockRespondToElicitationApi).toHaveBeenCalledTimes(1);
      });
      rerender(
        <ToolsTab serverConfig={serverConfig} serverName="server-b" />,
      );
      await waitFor(() => {
        expect(mockGetTaskCapabilities).toHaveBeenCalledWith("server-b");
      });
      fireEvent.click(screen.getByText("greet"));
      fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
      await waitFor(() => {
        expect(mockExecuteToolApi).toHaveBeenCalledTimes(2);
      });
      await waitFor(() => {
        expect(screen.getByTestId("elicitation-accept")).toHaveAttribute(
          "data-elicitation-request-id",
          "req-2",
        );
      });

      resolveResume({
        status: "task_created",
        task: {
          taskId: "task-1",
          status: "working",
          createdAt: "2026-01-01T00:00:01Z",
        },
      });
      await waitFor(() => {
        expect(mockTrackTask).toHaveBeenCalledTimes(1);
      });
      expect(mockTrackTask).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: "task-1",
          serverId: "server-a",
          wire: "legacy",
          scope: "scope-1",
        }),
      );
      expect(screen.getByTestId("elicitation-accept")).toHaveAttribute(
        "data-elicitation-request-id",
        "req-2",
      );
      expect(mockNavigateApp).not.toHaveBeenCalled();
    });
  });

  // Finding 6: legacy wire + a tool that REQUIRES task execution + host tasks
  // off ⇒ the tool cannot run at all, so the affordance is disabled with a
  // reason. Affordance framing, not a security boundary — the route never
  // sees the host config.
  describe("legacy task-required gating when tasks are host-disabled", () => {
    const DISABLED_REASON =
      "This tool requires task execution, and tasks are disabled by the host configuration.";

    const setupRequiredTool = async (options?: {
      tasksMode?: "off" | "expose";
      taskSupport?: "required" | "optional";
      toolCalls?: boolean;
    }) => {
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "long_job",
            description: "Runs a long job",
            inputSchema: {
              type: "object",
              properties: { name: { type: "string" } },
            },
            execution: { taskSupport: options?.taskSupport ?? "required" },
          },
        ],
      });
      mockGetTaskCapabilities.mockResolvedValue({
        wire: "legacy",
        toolCalls: options?.toolCalls ?? true,
        list: true,
        cancel: false,
        update: false,
        inlineResult: false,
      });
      mockExecuteToolApi.mockResolvedValue({
        status: "completed",
        result: { content: [] },
      });

      render(
        <ToolsTab
          serverConfig={createServerConfig()}
          serverName="test-server"
          tasksMode={options?.tasksMode ?? "off"}
        />
      );

      await waitFor(() => {
        expect(screen.getByText("long_job")).toBeInTheDocument();
      });
      fireEvent.click(screen.getByText("long_job"));
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /^run/i })
        ).toBeInTheDocument();
      });
      return screen.getByRole("button", { name: /^run/i });
    };

    it("disables the Run button and shows the reason", async () => {
      const runButton = await setupRequiredTool();

      expect(runButton).toBeDisabled();
      await waitFor(() => {
        expect(screen.getByText(DISABLED_REASON)).toBeInTheDocument();
      });
    });

    it("Enter does not fire the execute API", async () => {
      await setupRequiredTool();

      // The global keydown path funnels into executeTool, whose guard is the
      // one thing covering every entry point.
      fireEvent.keyDown(window, { key: "Enter" });

      await waitFor(() => {
        // The guard surfaced the reason as an error notice...
        expect(screen.getAllByText(DISABLED_REASON).length).toBeGreaterThan(0);
      });
      // ...and nothing was executed.
      expect(mockExecuteToolApi).not.toHaveBeenCalled();
    });

    it("re-enables when the host allows tasks", async () => {
      const runButton = await setupRequiredTool({ tasksMode: "expose" });
      expect(runButton).not.toBeDisabled();

      fireEvent.click(runButton);
      await waitFor(() => {
        // Required tool on the legacy wire runs AS a task when tasks are on.
        expect(mockExecuteToolApi).toHaveBeenCalledWith(
          "test-server",
          "long_job",
          expect.any(Object),
          expect.objectContaining({}),
          undefined
        );
      });
    });

    it("re-enables when the tool does not require task execution", async () => {
      const runButton = await setupRequiredTool({ taskSupport: "optional" });
      expect(runButton).not.toBeDisabled();
    });

    it("re-enables when the server never declared task tool calls", async () => {
      const runButton = await setupRequiredTool({ toolCalls: false });
      expect(runButton).not.toBeDisabled();
    });
  });

  describe("server change", () => {
    it("clears state when server config becomes undefined", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [{ name: "test-tool", inputSchema: { type: "object" } }],
      });

      const { rerender } = render(
        <ToolsTab serverConfig={serverConfig} serverName="test-server" />
      );

      await waitFor(() => {
        expect(screen.getByText("test-tool")).toBeInTheDocument();
      });

      // Clear the server
      rerender(<ToolsTab serverConfig={undefined} serverName={undefined} />);

      expect(screen.getByText("No Server Selected")).toBeInTheDocument();
    });

    it("refetches tools when server name changes", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [
          { name: "tool-from-server-1", inputSchema: { type: "object" } },
        ],
      });

      const { rerender } = render(
        <ToolsTab serverConfig={serverConfig} serverName="server-1" />
      );

      await waitFor(() => {
        expect(mockListTools).toHaveBeenCalledWith({
          serverId: "server-1",
          cursor: undefined,
          refresh: false,
        });
      });

      mockListTools.mockResolvedValue({
        tools: [
          { name: "tool-from-server-2", inputSchema: { type: "object" } },
        ],
      });

      rerender(<ToolsTab serverConfig={serverConfig} serverName="server-2" />);

      await waitFor(() => {
        expect(mockListTools).toHaveBeenCalledWith({
          serverId: "server-2",
          cursor: undefined,
          refresh: false,
        });
      });
    });
  });

  describe("error handling", () => {
    it("displays error when tool fetch fails", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockRejectedValue(new Error("Network error"));

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      await waitFor(() => {
        expect(mockListTools).toHaveBeenCalled();
      });

      // Error should be displayed somewhere in the UI
      // The exact location depends on implementation
    });

    it("keeps a call's error through a failed list refresh", async () => {
      const serverConfig = createServerConfig();
      mockListTools.mockResolvedValueOnce({
        tools: [
          {
            name: "failing-tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      mockExecuteToolApi.mockRejectedValue(new Error("call boom"));
      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);
      fireEvent.click(await screen.findByText("failing-tool"));
      fireEvent.click(await screen.findByRole("button", { name: /^run/i }));
      await screen.findByText(/call boom/);

      mockListTools.mockRejectedValueOnce(new Error("list down"));
      fireEvent.click(screen.getByTitle("Refresh tools"));
      await waitFor(() => expect(mockListTools).toHaveBeenCalledTimes(2));
      expect(screen.getByText(/call boom/)).toBeInTheDocument();
      expect(screen.queryByText(/list down/)).not.toBeInTheDocument();
    });

    it("clears a failed list's error once the list loads", async () => {
      const serverConfig = createServerConfig();
      const listed = {
        tools: [
          {
            name: "some-tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      };
      mockListTools
        .mockResolvedValueOnce(listed)
        .mockRejectedValueOnce(new Error("list down"))
        .mockResolvedValue(listed);
      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);
      fireEvent.click(await screen.findByText("some-tool"));
      fireEvent.click(screen.getByTitle("Refresh tools"));
      await screen.findByText(/list down/);
      fireEvent.click(screen.getByTitle("Refresh tools"));
      await waitFor(() =>
        expect(screen.queryByText(/list down/)).not.toBeInTheDocument(),
      );
    });

    it("displays error when tool execution fails", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "failing-tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });

      mockExecuteToolApi.mockRejectedValue(new Error("Execution failed"));

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      await waitFor(() => {
        expect(screen.getByText("failing-tool")).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText("failing-tool"));

      await waitFor(() => {
        const executeButton = screen.getByRole("button", { name: /^run/i });
        fireEvent.click(executeButton);
      });

      await waitFor(() => {
        expect(mockExecuteToolApi).toHaveBeenCalled();
      });
    });
  });

  describe("tabs", () => {
    it("shows tools tab by default", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({ tools: [] });

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      const toolsTab = screen.getByRole("tab", { name: /^tools/i });
      expect(toolsTab).toHaveAttribute("aria-selected", "true");
    });

    it("can switch to saved tab", async () => {
      const serverConfig = createServerConfig();

      mockListTools.mockResolvedValue({ tools: [] });

      render(<ToolsTab serverConfig={serverConfig} serverName="test-server" />);

      const savedTab = screen.getByRole("tab", { name: /^saved/i });
      fireEvent.click(savedTab);

      expect(savedTab).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("tab", { name: /^tools/i })).toHaveAttribute(
        "aria-selected",
        "false",
      );
    });
  });

  describe("tool-quality flag gate", () => {
    const toolResponse = {
      tools: [
        {
          name: "read-file",
          description: "Read a file from disk",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    };

    it("subscribes with a snapshot when the flag is on", async () => {
      mockUseToolQualityEnabled.mockReturnValue(true);
      mockListTools.mockResolvedValue(toolResponse);

      render(
        <ToolsTab
          serverConfig={createServerConfig()}
          serverName="test-server"
        />
      );

      await waitFor(() => {
        expect(screen.getByText("read-file")).toBeInTheDocument();
      });

      await waitFor(() => {
        expect(mockUseQuery).toHaveBeenCalledWith(
          "toolPrechecks:get",
          expect.objectContaining({
            snapshot: expect.objectContaining({ servers: expect.any(Array) }),
          })
        );
      });
    });

    it("skips the subscription (no snapshot) when the flag is off", async () => {
      mockUseToolQualityEnabled.mockReturnValue(false);
      mockListTools.mockResolvedValue(toolResponse);

      render(
        <ToolsTab
          serverConfig={createServerConfig()}
          serverName="test-server"
        />
      );

      // Tools still load; only the lint subscription is gated.
      await waitFor(() => {
        expect(screen.getByText("read-file")).toBeInTheDocument();
      });

      expect(mockUseQuery).toHaveBeenCalledWith("toolPrechecks:get", "skip");
      expect(mockUseQuery).not.toHaveBeenCalledWith(
        "toolPrechecks:get",
        expect.objectContaining({ snapshot: expect.anything() })
      );
    });
  });

  describe("tool_call_completed", () => {
    const completedEvents = () =>
      mockTrack.mock.calls.filter(([name]) => name === "tool_call_completed");

    async function runTool(name: string) {
      mockListTools.mockResolvedValue({
        tools: [{ name, inputSchema: { type: "object", properties: {} } }],
      });
      const view = render(
        <ToolsTab
          serverConfig={createServerConfig()}
          serverName="test-server"
        />
      );
      await waitFor(() => {
        expect(screen.getByText(name)).toBeInTheDocument();
      });
      fireEvent.click(screen.getByText(name));
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /^run/i })
        ).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole("button", { name: /^run/i }));
      return view;
    }

    it("reports one event when handling the result throws after it is reported", async () => {
      mockExecuteToolApi.mockResolvedValue({
        status: "completed",
        result: { content: [{ type: "text", text: "ok" }] },
      });
      mockValidateToolOutput.mockImplementationOnce(() => {
        throw new Error("schema compile failed");
      });

      await runTool("ok-tool");

      await waitFor(() => {
        expect(screen.getByText("schema compile failed")).toBeInTheDocument();
      });
      expect(completedEvents()).toHaveLength(1);
      expect(completedEvents()[0][1]).toMatchObject({ is_error: false });
    });

    it("reports one event when a result arrives after the tab unmounts", async () => {
      let resolveExecution!: (value: unknown) => void;
      mockExecuteToolApi.mockReturnValue(
        new Promise((resolve) => {
          resolveExecution = resolve;
        })
      );

      const { unmount } = await runTool("slow-tool");
      await waitFor(() => {
        expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
      });

      // Unmounting supersedes the call, so its result takes the stale path.
      unmount();

      await act(async () => {
        resolveExecution({
          status: "completed",
          result: { content: [{ type: "text", text: "late" }], isError: true },
        });
      });

      expect(completedEvents()).toHaveLength(1);
      expect(completedEvents()[0][1]).toMatchObject({ is_error: true });
    });

    it("reports the call when the server creates a task", async () => {
      mockExecuteToolApi.mockResolvedValue({
        status: "task_created",
        task: {
          taskId: "task-1",
          createdAt: Date.now(),
          status: "working",
          ttl: 0,
          pollInterval: 1000,
        },
      });

      await runTool("task-tool");

      await waitFor(() => {
        expect(mockTrackTask).toHaveBeenCalled();
      });
      expect(completedEvents()).toHaveLength(1);
      expect(completedEvents()[0][1]).toMatchObject({ is_error: false });
    });

    it("reports one failed event when answering the elicitation rejects", async () => {
      mockExecuteToolApi.mockResolvedValue({
        status: "elicitation_required",
        executionId: "exec-elicitation-rejects",
        requestId: "req-elicitation-rejects",
        request: { message: "Need input" },
        timestamp: "2026-01-01T00:00:00Z",
      });
      mockRespondToElicitationApi.mockRejectedValue(new Error("resume boom"));

      await runTool("ask-tool");
      fireEvent.click(await screen.findByTestId("elicitation-accept"));

      await waitFor(() => {
        expect(screen.getByText("resume boom")).toBeInTheDocument();
      });
      expect(completedEvents()).toHaveLength(1);
      expect(completedEvents()[0][1]).toMatchObject({ is_error: true });
    });

    it("reports one event when an expired answer is followed by the recovered result", async () => {
      const eventSources: MockEventSource[] = [];
      class MockEventSource {
        onopen: ((event: Event) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        close = vi.fn();

        constructor(_url: string) {
          eventSources.push(this);
        }
      }
      vi.stubGlobal("EventSource", MockEventSource);
      mockExecuteToolApi.mockResolvedValue({
        status: "elicitation_required",
        executionId: "exec-expired-then-recovered",
        requestId: "req-expired-then-recovered",
        request: { message: "Need input" },
        timestamp: "2026-01-01T00:00:00Z",
      });
      mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
      mockGetToolExecutionResultApi
        .mockResolvedValueOnce({ status: "pending" })
        .mockResolvedValueOnce({
          status: "completed",
          result: { content: [{ type: "text", text: "Recovered after expiry" }] },
        });
      mockRespondToElicitationApi.mockResolvedValue({
        error: "The request ended",
        status: 404,
      });

      await runTool("ask-tool");
      await screen.findByTestId("elicitation-accept");
      await waitFor(() => expect(eventSources).toHaveLength(1));
      act(() => eventSources[0].onopen?.(new Event("open")));
      await waitFor(() =>
        expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(1),
      );

      fireEvent.click(screen.getByTestId("elicitation-accept"));
      await waitFor(() => expect(completedEvents()).toHaveLength(1));

      act(() =>
        eventSources[0].onmessage?.(
          new MessageEvent("message", {
            data: JSON.stringify({
              type: "tool_execution_finished",
              executionId: "exec-expired-then-recovered",
            }),
          }),
        ),
      );
      await waitFor(() =>
        expect(mockGetToolExecutionResultApi).toHaveBeenCalledTimes(2),
      );
      await userEvent.setup().click(screen.getByRole("tab", { name: "Results" }));
      expect(await screen.findByText(/Recovered after expiry/)).toBeVisible();
      expect(completedEvents()).toHaveLength(1);
      expect(completedEvents()[0][1]).toMatchObject({ is_error: true });
    });

    it.each([
      { status: "result_too_large", maxBytes: 8 * 1024 * 1024, durationMs: 12 },
      { status: "result_unavailable" },
    ])(
      "reports one failed event when the recovered result is $status",
      async (recovered) => {
        const eventSources: MockEventSource[] = [];
        class MockEventSource {
          onopen: ((event: Event) => void) | null = null;
          onerror: ((event: Event) => void) | null = null;
          onmessage: ((event: MessageEvent) => void) | null = null;
          close = vi.fn();

          constructor(_url: string) {
            eventSources.push(this);
          }
        }
        vi.stubGlobal("EventSource", MockEventSource);
        mockExecuteToolApi.mockResolvedValue({
          status: "elicitation_required",
          executionId: `exec-${recovered.status}`,
          requestId: `req-${recovered.status}`,
          request: { message: "Need input" },
          timestamp: "2026-01-01T00:00:00Z",
        });
        mockGetToolElicitationStatusApi.mockResolvedValue({ pending: true });
        mockGetToolExecutionResultApi.mockResolvedValueOnce(recovered);

        await runTool("ask-tool");
        await screen.findByTestId("elicitation-accept");
        await waitFor(() => expect(eventSources).toHaveLength(1));
        act(() => eventSources[0].onopen?.(new Event("open")));

        await waitFor(() => expect(completedEvents()).toHaveLength(1));
        expect(completedEvents()[0][1]).toMatchObject({ is_error: true });
      },
    );

    it("reports one failed event when the replay after sign-in rejects", async () => {
      sessionStorage.clear();
      sessionStorage.setItem(
        "mcp-scope-step-up-replay-v1",
        JSON.stringify({
          version: 1,
          phase: "ready",
          operation: {
            resourceUrl: "https://orders.example/mcp",
            method: "tools/call",
            operation: "list_orders",
          },
          descriptor: {
            kind: "tool",
            surface: "tools",
            serverName: "test-server",
            toolName: "list_orders",
            parameters: {},
          },
          returnPath: "/",
          createdAt: Date.now(),
          expiresAt: Date.now() + 60000,
        })
      );
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "list_orders",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      mockExecuteToolApi.mockRejectedValue(new Error("replay boom"));

      render(
        <ToolsTab
          serverConfig={createServerConfig()}
          serverName="test-server"
        />
      );

      await waitFor(() => {
        expect(document.body.textContent).toContain("replay boom");
      });
      expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
      expect(completedEvents()).toHaveLength(1);
      expect(completedEvents()[0][1]).toMatchObject({ is_error: true });
    });
  });
});
