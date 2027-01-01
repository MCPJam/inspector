import {
  SAVE_CALL_FOR_SIGN_IN_FAILED_MESSAGE,
  markPendingDirectScopeStepUpReplayReady,
  savePendingDirectScopeStepUpReplay,
} from "@/lib/scope-step-up-replay";
import { CHAT_AUTH_RECOVERY_MESSAGE } from "@/lib/chat-auth-recovery";
import { saveRequest } from "@/lib/request-storage";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render as renderBare, screen, fireEvent, waitFor } from "@testing-library/react";
import { ToolsTab } from "../ToolsTab";
import {
  connectAuthChallenge,
  registerAuthChallengeHostProfile,
  settleSignInCallback,
  useAuthChallengeCardStore,
} from "@/lib/auth-challenge-lifecycle";
import type { MCPServerConfig } from "@mcpjam/sdk/browser";
import type { TasksSupport } from "@/lib/apis/mcp-tasks-api";
import type { ReactElement } from "react";
import { inspectorSignIn, withPageServices } from "@/test/page-services";

// The Inspector's sign-in, whose cards this test expects.
const render = (ui: ReactElement) =>
  renderBare(ui, { wrapper: withPageServices({ signIn: inspectorSignIn }) });

// Mock posthog
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({
    capture: vi.fn(),
  }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

// Mock the APIs
const mockListTools = vi.fn();
const mockExecuteToolApi = vi.fn();
const mockRespondToElicitationApi = vi.fn();

vi.mock("@/lib/apis/mcp-tools-api", () => ({
  listTools: (...args: unknown[]) => mockListTools(...args),
  executeToolApi: (...args: unknown[]) => mockExecuteToolApi(...args),
  respondToElicitationApi: (...args: unknown[]) =>
    mockRespondToElicitationApi(...args),
}));

const mockGetTaskCapabilities = vi.fn();
vi.mock("@/lib/apis/mcp-tasks-api", () => ({
  getTaskCapabilities: (...args: unknown[]) => mockGetTaskCapabilities(...args),
}));

// The real orchestrator and lifecycle run; only the OAuth state machine and
// the reset spies are stubbed, so the test sees exactly what a click starts.
const { initiateOAuthMock, mockResetToolCallStepUp, mockResetAuthChallenge } =
  vi.hoisted(() => ({
    initiateOAuthMock: vi.fn(),
    mockResetToolCallStepUp: vi.fn(),
    mockResetAuthChallenge: vi.fn(),
  }));
const readStoredDiscoveryScopesMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/oauth/mcp-oauth", () => ({
  clearOAuthData: vi.fn(),
  clearOAuthFlowState: vi.fn(),
  hasOAuthConfig: vi.fn(),
  initiateOAuth: initiateOAuthMock,
  readStoredDiscoveryScopes: readStoredDiscoveryScopesMock,
  readStoredOAuthConfig: vi.fn(() => ({})),
  resolveStoredIssuer: vi.fn(() => "https://as.example"),
}));
vi.mock("@/state/oauth-orchestrator", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/state/oauth-orchestrator")>();
  return {
    ...actual,
    resetToolCallStepUp: (...args: unknown[]) =>
      mockResetToolCallStepUp(...args),
    resetAuthChallenge: (...args: unknown[]) => mockResetAuthChallenge(...args),
  };
});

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
  }: {
    elicitationRequest: unknown;
    onResponse: (action: "accept") => void;
  }) =>
    elicitationRequest ? (
      <button
        data-testid="elicitation-accept"
        onClick={() => onResponse("accept")}
      >
        accept-elicitation
      </button>
    ) : null,
}));

// Mock app navigation — the task_created success branch navigates to /tasks;
// stub it so tests don't need a router mounted.
vi.mock("@/lib/app-navigation", () => ({
  navigateApp: vi.fn(),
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

const PRM = "https://orders.example/.well-known/oauth-protected-resource/mcp";

const serverConfig = {
  type: "http",
  url: "https://orders.example/mcp",
} as unknown as MCPServerConfig;
const server = {
  name: "orders",
  config: serverConfig,
  useOAuth: false,
} as unknown as import("@/state/app-types").ServerWithName;

function signal(overrides: Record<string, unknown> = {}) {
  return {
    source: "http_401",
    requiredScope: "orders:read",
    resourceMetadataUrl: PRM,
    effectiveAuth: "discover",
    facets: {
      challengeHeader: "bearer",
      hasResourceMetadata: true,
      hasScope: true,
      hasErrorParams: false,
    },
    ...overrides,
  };
}

async function runTool(
  name: string,
  readOnlyHint = true,
  toolServer = server,
  orderId?: string,
) {
  mockListTools.mockResolvedValue({
    tools: [
      {
        name,
        inputSchema: {
          type: "object",
          properties: orderId
            ? {
                orderId: { type: "string" },
                status: { type: "string", default: "closed" },
              }
            : {},
          ...(orderId ? { required: ["orderId"] } : {}),
        },
        annotations: { readOnlyHint },
      },
    ],
  });
  const view = render(
    <ToolsTab
      serverConfig={serverConfig}
      serverName="orders"
      server={toolServer}
    />,
  );
  await waitFor(() => expect(screen.getByText(name)).toBeInTheDocument());
  fireEvent.click(screen.getByText(name));
  if (orderId) {
    fireEvent.change(await screen.findByPlaceholderText("Enter orderId"), {
      target: { value: orderId },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "skip" }));
  }
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^run/i })).toBeInTheDocument(),
  );
  fireEvent.click(screen.getByRole("button", { name: /^run/i }));
  return view;
}

describe("ToolsTab mid-session sign-in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    useAuthChallengeCardStore.setState({ cards: {} });
    mockUseToolQualityEnabled.mockReturnValue(true);
    mockUseQuery.mockReturnValue(undefined);
    mockGetTaskCapabilities.mockResolvedValue({
      wire: "legacy",
      toolCalls: false,
      list: false,
      cancel: false,
      update: false,
      inlineResult: false,
    });
    initiateOAuthMock.mockResolvedValue({ success: true });
  });

  it("shows a Connect card for a 401 challenge, and a scripted click does not sign in", async () => {
    mockExecuteToolApi.mockResolvedValue({
      error: "Sign in required",
      status: 401,
      authChallenge: signal(),
    });
    await runTool("list_orders");

    const card = await screen.findByTestId("auth-challenge-card");
    expect(card).toHaveTextContent(
      "orders (https://orders.example) needs you to sign in to use list_orders.",
    );
    expect(card).toHaveTextContent("It runs again after you sign in.");
    // fireEvent dispatches an untrusted event, like a script would.
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(screen.getByTestId("auth-challenge-notice")).toHaveTextContent(
        "Sign-in did not start. Try again.",
      ),
    );
    expect(initiateOAuthMock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("mcp-scope-step-up-replay-v1")).toBeNull();
  });

  it.each(["before", "after"] as const)("restores a saved-secret tool form without replaying its write when sign-in settles %s mount", async (settles) => {
    const savedServer = { ...server, hasClientSecret: true };
    initiateOAuthMock.mockImplementationOnce(async (options) => {
      await options.onAuthorizationRedirect?.({ state: "member-sign-in" });
      return { success: true };
    });
    mockExecuteToolApi
      .mockResolvedValueOnce({
        error: "Sign in required",
        status: 401,
        authChallenge: signal(),
      })
      .mockResolvedValueOnce({
        status: "completed",
        result: { content: [{ type: "text", text: "order-updated" }] },
      });
    const view = await runTool("update_order", false, savedServer, "order-123");
    expect(await screen.findByTestId("auth-challenge-card")).toHaveTextContent(
      "After you sign in, select Run to try again.",
    );
    const [card] = Object.values(useAuthChallengeCardStore.getState().cards);
    await act(async () => {
      expect(
        await connectAuthChallenge(card, savedServer, { isTrusted: true }),
      ).toEqual({ kind: "started" });
    });
    view.unmount();
    const settle = () =>
      settleSignInCallback(savedServer.name, {
        state: "member-sign-in",
        credentialId: "member-credential",
      });
    if (settles === "before") await settle();
    const toolList: { tools: unknown[] } =
      await mockListTools.mock.results[0].value;
    const deferredTools = Promise.withResolvers<typeof toolList>();
    mockListTools.mockReturnValueOnce(deferredTools.promise);
    render(
      <ToolsTab
        serverConfig={serverConfig}
        serverName="orders"
        server={savedServer}
      />,
    );
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
    if (settles === "after") {
      await act(async () => {
        await settle();
      });
    }
    await act(async () => deferredTools.resolve(toolList));
    expect(await screen.findByDisplayValue("order-123")).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "skip" })).toBeChecked();
    expect(sessionStorage.getItem("mcp-scope-step-up-replay-v1")).toBeNull();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);

    expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
    fireEvent.keyDown(document.body, { key: "Enter" });
    await waitFor(() => expect(mockExecuteToolApi).toHaveBeenCalledTimes(2));
    expect(mockExecuteToolApi.mock.lastCall?.slice(0, 3)).toEqual([
      "orders",
      "update_order",
      { orderId: "order-123" },
    ]);
  });

  it("keeps a restored call synchronous after switching from a task server", async () => {
    const capabilities: TasksSupport = {
      wire: "extension",
      toolCalls: true,
      list: false,
      cancel: false,
      update: false,
      inlineResult: false,
    };
    mockGetTaskCapabilities
      .mockResolvedValueOnce(capabilities)
      .mockResolvedValueOnce({ ...capabilities, wire: "legacy" });
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "update_order",
          inputSchema: { type: "object" },
          execution: { taskSupport: "optional" },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValue({
      status: "completed",
      result: { content: [] },
    });
    const previousServer = { ...server, name: "previous" };
    const view = render(
      <ToolsTab
        serverConfig={serverConfig}
        serverName="previous"
        server={previousServer}
      />,
    );
    await screen.findByText("update_order");
    savePendingDirectScopeStepUpReplay({
      operation: {
        resourceUrl: "https://orders.example/mcp",
        method: "tools/call",
        operation: "update_order",
      },
      descriptor: {
        kind: "tool",
        surface: "tools",
        serverName: "orders",
        toolName: "update_order",
        parameters: {},
        restoreOnly: true,
      },
    });
    markPendingDirectScopeStepUpReplayReady("orders");

    await act(async () => {
      view.rerender(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="orders"
          server={{ ...server, hasClientSecret: true }}
        />,
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(mockExecuteToolApi).toHaveBeenCalledExactlyOnceWith(
      "orders",
      "update_order",
      {},
      undefined,
      undefined,
      expect.any(Function),
    );
  });

  it.each([
    {
      wire: "legacy",
      taskSupport: "optional",
      taskOptions: { ttl: 10_000 },
      retry: true,
    },
    { wire: "legacy", taskSupport: "required", taskOptions: { ttl: 10_000 } },
    { wire: "extension", taskSupport: "optional", allowTaskResult: false },
  ] satisfies Array<{
    wire: TasksSupport["wire"];
    taskSupport: "required" | "optional";
    taskOptions?: { ttl?: number };
    allowTaskResult?: boolean;
    retry?: boolean;
  }>)("restores saved $wire task settings for a tool with $taskSupport task support", async ({
    wire,
    taskSupport,
    taskOptions,
    allowTaskResult,
    retry,
  }) => {
    savePendingDirectScopeStepUpReplay({
      operation: {
        resourceUrl: "https://orders.example/mcp",
        method: "tools/call",
        operation: "update_order",
      },
      descriptor: {
        kind: "tool",
        surface: "tools",
        serverName: "orders",
        toolName: "update_order",
        parameters: { orderId: "order-123" },
        restoreOnly: true,
        taskOptions,
        allowTaskResult,
      },
    });
    markPendingDirectScopeStepUpReplayReady("orders");
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "update_order",
          inputSchema: {
            type: "object",
            properties: { orderId: { type: "string" } },
            required: ["orderId"],
          },
          execution: { taskSupport },
        },
        { name: "get_order", inputSchema: { type: "object" } },
      ],
    });
    const deferredCapabilities = Promise.withResolvers<TasksSupport>();
    if (retry) {
      mockGetTaskCapabilities.mockRejectedValueOnce(new Error("offline"));
    }
    mockGetTaskCapabilities.mockReturnValueOnce(deferredCapabilities.promise);
    mockExecuteToolApi.mockResolvedValue({
      status: "completed",
      result: { content: [] },
    });
    await act(async () => {
      render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="orders"
          server={{ ...server, hasClientSecret: true }}
        />,
      );
    });

    const run = screen.getByRole("button", { name: "Run" });
    const save = screen.getByTitle("Save request");
    expect(run).toBeDisabled();
    expect(save).toBeDisabled();
    if (retry) {
      expect(run).toHaveAttribute(
        "title",
        "Couldn't verify task support. Refresh to try again.",
      );
      fireEvent.keyDown(document.body, { key: "Enter" });
      expect(mockExecuteToolApi).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTitle("Refresh tools"));
      expect(run).toBeDisabled();
      expect(save).toBeDisabled();
    }
    await act(async () => {
      deferredCapabilities.resolve({
        wire,
        toolCalls: true,
        list: false,
        cancel: false,
        update: false,
        inlineResult: false,
      });
    });
    expect(mockExecuteToolApi).not.toHaveBeenCalled();
    expect(run).toBeEnabled();
    expect(save).toBeEnabled();
    fireEvent.click(run);
    expect(mockExecuteToolApi).toHaveBeenLastCalledWith(
      "orders",
      "update_order",
      { orderId: "order-123" },
      taskOptions,
      allowTaskResult,
      expect.any(Function),
    );
    if (retry) {
      fireEvent.click(save);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(saveRequest).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ parameters: { orderId: "order-123" } }),
      );
    }
    if (taskSupport === "required") {
      fireEvent.click(screen.getByTitle("Show full tool list"));
      fireEvent.click(await screen.findByText("get_order"));
      fireEvent.click(screen.getByRole("button", { name: "Run" }));
      expect(mockExecuteToolApi).toHaveBeenLastCalledWith(
        "orders",
        "get_order",
        {},
        undefined,
        undefined,
        expect.any(Function),
      );
    }
  });

  it("can load the saved tool from a later page after expanding the list", async () => {
    savePendingDirectScopeStepUpReplay({
      operation: {
        resourceUrl: "https://orders.example/mcp",
        method: "tools/call",
        operation: "update_order",
      },
      descriptor: {
        kind: "tool",
        surface: "tools",
        serverName: "orders",
        toolName: "update_order",
        parameters: {},
        restoreOnly: true,
      },
    });
    markPendingDirectScopeStepUpReplayReady("orders");
    mockListTools.mockResolvedValueOnce({
      tools: [{ name: "get_order", inputSchema: { type: "object" } }],
      nextCursor: "page-2",
    });
    await act(async () => {
      render(<ToolsTab serverConfig={serverConfig} serverName="orders" />);
    });
    const run = screen.getByRole("button", { name: "Run" });
    expect(run).toBeDisabled();
    const observer = vi.mocked(IntersectionObserver);
    const before = observer.mock.calls.length;
    fireEvent.click(screen.getByTitle("Show full tool list"));
    expect(observer.mock.calls.length).toBeGreaterThan(before);

    mockListTools.mockResolvedValueOnce({
      tools: [{ name: "update_order", inputSchema: { type: "object" } }],
    });
    await act(async () => {
      const [intersect] = observer.mock.lastCall ?? [];
      const instance = observer.mock.results.at(-1)?.value;
      if (!intersect || !instance) throw new Error("Missing page observer");
      const bounds = document.body.getBoundingClientRect();
      intersect(
        [{
          boundingClientRect: bounds,
          intersectionRatio: 1,
          intersectionRect: bounds,
          isIntersecting: true,
          rootBounds: null,
          target: document.body,
          time: 0,
        }],
        instance,
      );
    });
    expect(mockListTools).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "page-2" }),
    );
    fireEvent.click(screen.getByText("update_order"));
    expect(run).toBeEnabled();
    expect(mockExecuteToolApi).not.toHaveBeenCalled();
  });

  it("shows only the card for a hosted sign-in refusal, not a 403 error panel", async () => {
    // Hosted answers a mid-call sign-in request as 403 UPSTREAM_AUTH_FAILED.
    mockExecuteToolApi.mockResolvedValue({
      error: 'Server "orders" asked for sign-in to complete this request.',
      status: 403,
      code: "UPSTREAM_AUTH_FAILED",
      authChallenge: signal(),
    });
    await runTool("list_orders");

    await screen.findByTestId("auth-challenge-card");
    expect(
      screen.queryByText(/asked for sign-in to complete this request/),
    ).toBeNull();
    expect(screen.queryByText(/Forbidden/)).toBeNull();
    expect(
      screen.getByText("Execute a tool to see results here"),
    ).toBeInTheDocument();
  });

  it("keeps the error panel for a scope upgrade it cannot start", async () => {
    mockExecuteToolApi.mockResolvedValue({
      error: "Needs write permission",
      status: 403,
      insufficientScope: { requiredScope: "orders:write" },
    });
    await runTool("list_orders");
    await waitFor(() =>
      expect(
        screen.queryByText("Execute a tool to see results here"),
      ).toBeNull(),
    );
    expect(screen.queryByTestId("auth-challenge-card")).toBeNull();
  });

  it("explains instead of prompting when the server's auth method cannot sign in", async () => {
    mockExecuteToolApi.mockResolvedValue({
      error: "Sign in required",
      status: 401,
      authChallenge: signal({ effectiveAuth: "xaa" }),
    });
    await runTool("list_orders");
    await waitFor(() =>
      expect(screen.getByTestId("auth-challenge-notice")).toHaveTextContent(
        /Cross-App Access/,
      ),
    );
    expect(screen.queryByTestId("auth-challenge-card")).toBeNull();
  });

  it("keeps the call failed when the selected host passes a 401 through", async () => {
    const unregister = registerAuthChallengeHostProfile(() => ({
      unauthorizedChallenge: "passthrough",
    }));
    try {
      // Hosted reports the sign-in request as 403 UPSTREAM_AUTH_FAILED; the
      // refusal shown must say sign-in, not a permissions problem.
      mockExecuteToolApi.mockResolvedValue({
        error: 'Server "orders" asked for sign-in to complete this request.',
        status: 403,
        code: "UPSTREAM_AUTH_FAILED",
        authChallenge: signal({ errorDescription: "Sign in to see orders" }),
      });
      await runTool("list_orders");

      await screen.findByTestId("auth-challenge-notice");
      expect(
        await screen.findByText(
          "The call failed because the server requires sign-in. The server said: Sign in to see orders. Change Mid-session sign-in in Connect settings.",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("auth-challenge-card")).toBeNull();
      expect(
        screen.queryByText("Execute a tool to see results here"),
      ).toBeNull();
    } finally {
      unregister();
    }
  });

  it("does not count a _meta-challenged result as a success", async () => {
    mockExecuteToolApi.mockResolvedValue({
      status: "completed",
      result: {
        isError: true,
        content: [{ type: "text", text: "Sign in" }],
      },
      authChallenge: signal({
        source: "tool_result_meta",
        error: "insufficient_scope",
        errorDescription: "You need to login to continue",
        facets: {
          challengeHeader: "bearer",
          hasResourceMetadata: true,
          hasScope: false,
          hasErrorParams: true,
        },
      }),
      toolSecuritySchemes: { schemes: [{ type: "oauth2" }], source: "tool" },
    });
    await runTool("list_orders");
    // Spec default: the `_meta` challenge passes through, with the reason.
    await waitFor(() =>
      expect(screen.getByTestId("auth-challenge-notice")).toHaveTextContent(
        /ignores _meta/,
      ),
    );
    expect(mockResetToolCallStepUp).not.toHaveBeenCalled();
    expect(mockResetAuthChallenge).not.toHaveBeenCalled();
  });

  it("resets the step-up budget after an ordinary success", async () => {
    mockExecuteToolApi.mockResolvedValue({
      status: "completed",
      result: { content: [{ type: "text", text: "ok" }] },
    });
    await runTool("list_orders");
    await waitFor(() => expect(mockResetToolCallStepUp).toHaveBeenCalled());
    // The sign-in ledger is kept per call attempt; a call that never had one
    // has nothing there to clear.
    expect(mockResetAuthChallenge).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "keeps replay success/error visible through config refresh (error=%s)",
    async (failed) => {
      sessionStorage.setItem(
        "mcp-scope-step-up-replay-v1",
        JSON.stringify({
          version: 1,
          phase: "ready",
          operation: {
            resourceUrl: "https://orders.example/mcp",
            ...{ method: "tools/call", operation: "list_orders" },
          },
          descriptor: {
            kind: "tool",
            surface: "tools",
            serverName: "orders",
            toolName: "list_orders",
            parameters: {},
          },
          returnPath: "/",
          createdAt: Date.now(),
          expiresAt: Date.now() + 60000,
        }),
      );
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "list_orders",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      if (failed)
        mockExecuteToolApi.mockRejectedValue(
          new Error("replayed-orders-failure"),
        );
      else
        mockExecuteToolApi.mockResolvedValue({
          status: "completed",
          result: { content: [{ type: "text", text: "replayed-orders" }] },
        });
      const view = render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="orders"
          server={server}
        />,
      );
      await waitFor(() => expect(mockExecuteToolApi).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.queryByText("No selection")).not.toBeInTheDocument(),
      );
      view.rerender(
        <ToolsTab
          serverConfig={{ ...serverConfig }}
          serverName="orders"
          server={{ ...server }}
        />,
      );
      await waitFor(() =>
        expect(mockListTools.mock.calls.length).toBeGreaterThan(1),
      );
      expect(screen.queryByText("No selection")).not.toBeInTheDocument();
      expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
      expect(document.body.textContent).toContain(
        failed ? "replayed-orders-failure" : "replayed-orders",
      );
    },
  );

  it("keeps edited replay inputs through tool-list refresh", async () => {
    sessionStorage.setItem(
      "mcp-scope-step-up-replay-v1",
      JSON.stringify({
        version: 1,
        phase: "ready",
        operation: {
          resourceUrl: "https://orders.example/mcp",
          method: "tools/call",
          operation: "lookup",
        },
        descriptor: {
          kind: "tool",
          surface: "tools",
          serverName: "orders",
          toolName: "lookup",
          parameters: { id: "original" },
        },
        returnPath: "/",
        createdAt: Date.now(),
        expiresAt: Date.now() + 60000,
      }),
    );
    mockListTools.mockImplementation(async () => ({
      tools: [
        {
          name: "lookup",
          inputSchema: {
            type: "object",
            properties: { id: { type: "string" } },
          },
        },
      ],
    }));
    mockExecuteToolApi.mockResolvedValue({
      status: "completed",
      result: { content: [{ type: "text", text: "done" }] },
    });
    const view = render(
      <ToolsTab
        serverConfig={serverConfig}
        serverName="orders"
        server={server}
      />,
    );
    const field = await screen.findByDisplayValue("original");
    fireEvent.change(field, { target: { value: "edited" } });
    view.rerender(
      <ToolsTab
        serverConfig={{ ...serverConfig }}
        serverName="orders"
        server={{ ...server }}
      />,
    );
    await waitFor(() =>
      expect(mockListTools.mock.calls.length).toBeGreaterThan(1),
    );
    expect(screen.getByDisplayValue("edited")).toBeInTheDocument();
  });

  it.each([false, true])(
    "restores a second flow and bounds refusal (refuses=%s)",
    async (refuses) => {
      const configuredServer = { ...server, useOAuth: true };
      sessionStorage.setItem(
        "mcp-scope-step-up-replay-v1",
        JSON.stringify({
          version: 1,
          phase: "ready",
          operation: {
            resourceUrl: "https://orders.example/mcp",
            method: "tools/call",
            operation: "cancel_order",
          },
          descriptor: {
            kind: "tool",
            surface: "tools",
            serverName: "orders",
            toolName: "cancel_order",
            parameters: { id: "42" },
          },
          returnPath: "/",
          createdAt: Date.now(),
          expiresAt: Date.now() + 60000,
          reason: "authorization_required",
        }),
      );
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "cancel_order",
            inputSchema: {
              type: "object",
              properties: { id: { type: "string" } },
            },
          },
        ],
      });
      initiateOAuthMock.mockImplementation(async (options) => {
        await options.onAuthorizationRedirect?.({ state: "second-flow" });
        return { success: true };
      });
      mockExecuteToolApi.mockResolvedValue({
        error: "Needs write permission",
        insufficientScope: { requiredScope: "orders:write" },
      });
      const view = render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="orders"
          server={configuredServer}
        />,
      );
      await waitFor(() => expect(initiateOAuthMock).toHaveBeenCalledTimes(1));
      await waitFor(() => {
        const pending = JSON.parse(
          sessionStorage.getItem("mcp-scope-step-up-replay-v1") ?? "null",
        );
        expect(pending?.phase).toBe("awaiting_oauth");
        expect(pending?.descriptor.parameters).toEqual({ id: "42" });
        expect(pending).not.toHaveProperty("requiresConfirmation");
        expect(pending?.flowDigest).toBeTruthy();
      });
      const pending = JSON.parse(
        sessionStorage.getItem("mcp-scope-step-up-replay-v1")!,
      );
      view.unmount();
      markPendingDirectScopeStepUpReplayReady("orders", pending.flowDigest);
      mockExecuteToolApi.mockResolvedValue(
        refuses
          ? {
              error: "Still needs write permission",
              insufficientScope: { requiredScope: "orders:write" },
            }
          : {
              status: "completed",
              result: {
                content: [{ type: "text", text: "write completed once" }],
              },
            },
      );
      const expectedText = refuses
        ? CHAT_AUTH_RECOVERY_MESSAGE
        : "write completed once";
      const restored = render(
        <ToolsTab
          serverConfig={serverConfig}
          serverName="orders"
          server={configuredServer}
        />,
      );
      await waitFor(() =>
        expect(document.body.textContent).toContain(expectedText),
      );
      expect(mockExecuteToolApi).toHaveBeenCalledTimes(2);
      expect(mockExecuteToolApi).toHaveBeenLastCalledWith(
        "orders",
        "cancel_order",
        { id: "42" },
        undefined,
        undefined,
      );
      restored.rerender(
        <ToolsTab
          serverConfig={{ ...serverConfig }}
          serverName="orders"
          server={{ ...configuredServer }}
        />,
      );
      await waitFor(() =>
        expect(mockListTools.mock.calls.length).toBeGreaterThan(2),
      );
      expect(screen.queryByText("No selection")).not.toBeInTheDocument();
      expect(document.body.textContent).toContain(expectedText);
      expect(sessionStorage.getItem("mcp-scope-step-up-replay-v1")).toBeNull();
      expect(initiateOAuthMock).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps another pending call and explains why a scope upgrade cannot start", async () => {
    // Saved from this page, so it is a live sign-in rather than an abandoned one.
    savePendingDirectScopeStepUpReplay({
      operation: {
        resourceUrl: "https://other.example/mcp",
        method: "tools/call",
        operation: "read_other",
      },
      descriptor: {
        kind: "tool",
        surface: "tools",
        serverName: "other",
        toolName: "read_other",
        parameters: {},
      },
    });
    const pending = sessionStorage.getItem("mcp-scope-step-up-replay-v1");
    expect(pending).not.toBeNull();
    mockExecuteToolApi.mockResolvedValue({
      error: "Needs permission",
      insufficientScope: { requiredScope: "orders:read" },
    });
    await runTool("list_orders");
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "Another call is waiting for sign-in.",
      ),
    );
    expect(initiateOAuthMock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("mcp-scope-step-up-replay-v1")).toBe(pending);
    expect(
      sessionStorage.getItem("mcp-chat-auth-recovery-v1") ?? "",
    ).not.toContain("save_failed");
  });

  it.each([false, true])(
    "stays on the tool when the next save fails (throws=%s)",
    async (throws) => {
      sessionStorage.setItem(
        "mcp-scope-step-up-replay-v1",
        JSON.stringify({
          version: 1,
          phase: "ready",
          operation: {
            resourceUrl: "https://orders.example/mcp",
            method: "tools/call",
            operation: "cancel_order",
          },
          descriptor: {
            kind: "tool",
            surface: "tools",
            serverName: "orders",
            toolName: "cancel_order",
            parameters: { id: "42" },
          },
          returnPath: "/",
          createdAt: Date.now(),
          expiresAt: Date.now() + 60000,
        }),
      );
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "cancel_order",
            inputSchema: {
              type: "object",
              properties: { id: { type: "string" } },
            },
          },
        ],
      });
      let restoreStorage = () => {};
      mockExecuteToolApi.mockImplementation(async () => {
        const original = Storage.prototype.setItem;
        const storageSpy = vi
          .spyOn(Storage.prototype, "setItem")
          .mockImplementation(function (this: Storage, key, value) {
            if (key === "mcp-scope-step-up-replay-v1") {
              if (throws) throw new Error("quota");
              return;
            }
            return original.call(this, key, value);
          });
        restoreStorage = () => storageSpy.mockRestore();
        return {
          error: "Needs write permission",
          insufficientScope: { requiredScope: "orders:write" },
        };
      });
      try {
        render(
          <ToolsTab
            serverConfig={serverConfig}
            serverName="orders"
            server={{ ...server, useOAuth: true }}
          />,
        );
        await waitFor(() =>
          expect(document.body.textContent).toContain(
            SAVE_CALL_FOR_SIGN_IN_FAILED_MESSAGE,
          ),
        );
        expect(initiateOAuthMock).not.toHaveBeenCalled();
        expect(screen.queryByText("No selection")).not.toBeInTheDocument();
      } finally {
        restoreStorage();
      }
    },
  );

  it("clears a restored call that the server challenges again", async () => {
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
          serverName: "orders",
          toolName: "list_orders",
          parameters: {},
        },
        returnPath: "/",
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      }),
    );
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "list_orders",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true },
        },
      ],
    });
    mockExecuteToolApi.mockResolvedValue({
      error: "Sign in required",
      status: 401,
      authChallenge: signal(),
    });
    render(
      <ToolsTab
        serverConfig={serverConfig}
        serverName="orders"
        server={server}
      />,
    );

    await screen.findByTestId("auth-challenge-card");
    await waitFor(() =>
      expect(sessionStorage.getItem("mcp-scope-step-up-replay-v1")).toBeNull(),
    );
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
  });

  it("replays an already requested write using the existing approval policy", async () => {
    sessionStorage.setItem(
      "mcp-scope-step-up-replay-v1",
      JSON.stringify({
        version: 1,
        phase: "ready",
        operation: {
          resourceUrl: "https://orders.example/mcp",
          method: "tools/call",
          operation: "cancel_order",
        },
        descriptor: {
          kind: "tool",
          surface: "tools",
          serverName: "orders",
          toolName: "cancel_order",
          parameters: { id: "42" },
        },
        returnPath: "/",
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        reason: "authorization_required",
      }),
    );
    mockListTools.mockResolvedValue({ tools: [] });
    mockExecuteToolApi.mockResolvedValue({
      status: "completed",
      result: { content: [{ type: "text", text: "cancelled" }] },
    });
    render(
      <ToolsTab
        serverConfig={serverConfig}
        serverName="orders"
        server={server}
      />,
    );
    await waitFor(() =>
      expect(mockExecuteToolApi).toHaveBeenCalledWith(
        "orders",
        "cancel_order",
        { id: "42" },
        undefined,
        undefined,
      ),
    );
    expect(
      screen.queryByRole("button", { name: "Run again" }),
    ).not.toBeInTheDocument();
    expect(mockExecuteToolApi).toHaveBeenCalledTimes(1);
  });
});
