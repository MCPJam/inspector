import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeChecklist } from "../HomeChecklist";
import { useChecklistChromeStore } from "../checklist-chrome-store";

const { mockNavigate, mockEnsureServersReady, mockReconnectServerWithResult, mockContext } =
  vi.hoisted(() => {
    const mockNavigate = vi.fn();
    const mockEnsureServersReady = vi.fn();
    const mockReconnectServerWithResult = vi.fn();
    const mockContext: Record<string, any> = {
      projectServers: {},
      appState: { servers: {} },
      convexProjectId: "p",
      currentUser: { _id: "me" },
      activeProject: { name: "Default" },
      ensureServersReady: mockEnsureServersReady,
      reconnectServerWithResult: mockReconnectServerWithResult,
      setSelectedServer: vi.fn(),
      setSelectedMCPConfigs: vi.fn(),
    };
    return {
      mockNavigate,
      mockEnsureServersReady,
      mockReconnectServerWithResult,
      mockContext,
    };
  });

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/app-navigation", () => ({
  useAppNavigate: () => mockNavigate,
  routePaths: { playground: "/playground", conformance: "/conformance" },
  buildConformanceRunPath: (id: string) => `/conformance/runs/${id}`,
  buildConformanceSetupPath: () => "/conformance?setup=1",
  buildEvaluatePath: () => "/evaluate",
  buildEvaluateSuiteRunPath: (id: string) => `/evaluate/${id}`,
}));
vi.mock("@/hooks/use-soft-query", () => ({ useSoftQuery: () => ({ data: [] }) }));
vi.mock("@/components/ui/error-card", () => ({
  ErrorCard: ({
    error,
    action,
  }: {
    error: unknown;
    action?: { label: string; onClick: () => void; disabled?: boolean };
  }) => (
    <div data-testid="mock-error-card">
      <span>{String(error)}</span>
      {action ? (
        <button
          type="button"
          data-testid="error-card-action"
          disabled={action.disabled}
          onClick={action.onClick}
        >
          {action.label}
        </button>
      ) : null}
    </div>
  ),
}));
vi.mock("@/lib/app-route-context", () => ({
  useAppRouteContext: () => mockContext,
}));

const panelTitle = () => screen.getByRole("heading", { level: 3 });

function setSingleServer(name: string, overrides: Record<string, unknown> = {}) {
  const server = {
    name,
    config: { type: "http", url: "https://example.com/mcp" },
    connectionStatus: "disconnected",
    enabled: true,
    useOAuth: true,
    authMethod: "oauth",
    ...overrides,
  };
  mockContext.projectServers = { [name]: server };
  mockContext.appState = { servers: { [name]: server }, selectedServer: name };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockContext.projectServers = {};
  mockContext.appState = { servers: {} };
  delete window.isElectron;
});

afterEach(() => {
  vi.useRealTimers();
  delete window.isElectron;
});

it("shows the first unfinished step, then the step the user picks", () => {
  render(<HomeChecklist onFinished={vi.fn()} />);
  expect(screen.getByText("Finish setting up your project")).toBeVisible();
  expect(panelTitle()).toHaveTextContent("Connect your server");
  const agent = screen.getByRole("button", { name: /Add MCPJam to your coding agent/ });
  fireEvent.click(agent);
  expect(panelTitle()).toHaveTextContent("Add MCPJam to your coding agent");
  expect(agent).toHaveAttribute("aria-current", "step");
  fireEvent.click(agent);
  expect(panelTitle()).toHaveTextContent("Add MCPJam to your coding agent");
  expect(screen.getByText("Step 3 of 5")).toBeVisible();
});

it("keeps the app header up only while the checklist is on screen", () => {
  const { unmount } = render(<HomeChecklist onFinished={vi.fn()} />);
  expect(useChecklistChromeStore.getState().checklistShown).toBe(true);
  unmount();
  expect(useChecklistChromeStore.getState().checklistShown).toBe(false);
});

describe("Sign in recovery on Home checklist", () => {
  async function openEvalsAndHitReauth(serverName: string) {
    mockEnsureServersReady.mockResolvedValue({
      readyServerNames: [],
      missingServerNames: [],
      failedServerNames: [],
      reauthServerNames: [serverName],
    });
    render(<HomeChecklist onFinished={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Run your first eval/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open evals" }));
    });
  }

  it("disables Sign in while OAuth starts, forces OAuth for explicit OAuth servers, and unlocks on pageshow or timeout", async () => {
    const timeoutControllers: AbortController[] = [];
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() => {
        const controller = new AbortController();
        timeoutControllers.push(controller);
        return controller.signal;
      });
    try {
      setSingleServer("oauth-srv", { authMethod: "oauth" });
      let resolveReconnect!: (value: { status: string; error?: string }) => void;
      mockReconnectServerWithResult.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveReconnect = resolve;
          }),
      );

      await openEvalsAndHitReauth("oauth-srv");
      expect(mockEnsureServersReady).toHaveBeenCalledTimes(1);

      const signInButton = screen.getByTestId("error-card-action");
      expect(signInButton).toHaveTextContent("Sign in");
      expect(signInButton).not.toBeDisabled();

      fireEvent.click(signInButton);
      expect(signInButton).toBeDisabled();
      expect(signInButton).toHaveTextContent("Signing in…");
      expect(screen.getByRole("button", { name: "Open evals" })).toBeDisabled();
      expect(mockReconnectServerWithResult).toHaveBeenCalledWith("oauth-srv", {
        allowInteractiveOAuthFlow: true,
        forceOAuthFlow: true,
      });

      // Clicking again while in-flight does nothing.
      fireEvent.click(signInButton);
      expect(mockReconnectServerWithResult).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveReconnect({
          status: "reauth",
          error: "Reauthenticate oauth-srv to continue.",
        });
      });

      // Does not call ensureServersReady again after redirect starts.
      expect(mockEnsureServersReady).toHaveBeenCalledTimes(1);
      expect(signInButton).toBeDisabled();
      expect(timeoutSpy).toHaveBeenCalledWith(5000);

      // Browser Back via bfcache (pageshow) unlocks immediately.
      act(() => {
        window.dispatchEvent(new Event("pageshow"));
      });
      expect(signInButton).not.toBeDisabled();
      expect(signInButton).toHaveTextContent("Sign in");

      // If navigation is cancelled without pageshow, the 5s safety timeout unlocks it.
      mockReconnectServerWithResult.mockResolvedValueOnce({
        status: "reauth",
        error: "Reauthenticate oauth-srv to continue.",
      });
      await act(async () => {
        fireEvent.click(signInButton);
      });
      expect(signInButton).toBeDisabled();
      act(() => {
        timeoutControllers[timeoutControllers.length - 1].abort();
      });
      expect(signInButton).not.toBeDisabled();
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("re-enables Sign in immediately on Electron after opening the external browser", async () => {
    window.isElectron = true;
    setSingleServer("oauth-srv", { authMethod: "oauth" });
    mockReconnectServerWithResult.mockResolvedValue({
      status: "reauth",
      error: "Reauthenticate oauth-srv to continue.",
    });

    await openEvalsAndHitReauth("oauth-srv");
    const signInButton = screen.getByTestId("error-card-action");

    await act(async () => {
      fireEvent.click(signInButton);
    });

    expect(signInButton).not.toBeDisabled();
    expect(signInButton).toHaveTextContent("Sign in");
    expect(mockEnsureServersReady).toHaveBeenCalledTimes(1);
  });

  it("keeps Auto servers on gateAutoEscalation without forceOAuthFlow", async () => {
    setSingleServer("auto-srv", { authMethod: "auto" });
    mockReconnectServerWithResult.mockResolvedValue({
      status: "reauth",
      error: "Reauthenticate auto-srv to continue.",
    });

    await openEvalsAndHitReauth("auto-srv");
    await act(async () => {
      fireEvent.click(screen.getByTestId("error-card-action"));
    });

    expect(mockReconnectServerWithResult).toHaveBeenCalledWith("auto-srv", {
      allowInteractiveOAuthFlow: true,
      forceOAuthFlow: false,
    });
  });

  it("keeps saved mock servers on mockSignInTarget without forceOAuthFlow", async () => {
    setSingleServer("mock-srv", {
      config: { type: "http", url: "https://mock.mcpjam.invalid/mock-123" },
      useOAuth: false,
      authMethod: undefined,
    });
    mockReconnectServerWithResult.mockResolvedValue({
      status: "reauth",
      error: "Reauthenticate mock-srv to continue.",
    });

    await openEvalsAndHitReauth("mock-srv");
    await act(async () => {
      fireEvent.click(screen.getByTestId("error-card-action"));
    });

    expect(mockReconnectServerWithResult).toHaveBeenCalledWith("mock-srv", {
      allowInteractiveOAuthFlow: true,
      forceOAuthFlow: false,
    });
  });

  it("surfaces the OAuth error and keeps Sign in when sign-in fails", async () => {
    setSingleServer("oauth-srv", { authMethod: "oauth" });
    mockReconnectServerWithResult.mockResolvedValue({
      status: "failed",
      error: "Dynamic client registration failed",
    });

    await openEvalsAndHitReauth("oauth-srv");
    const signInButton = screen.getByTestId("error-card-action");

    await act(async () => {
      fireEvent.click(signInButton);
    });

    expect(mockEnsureServersReady).toHaveBeenCalledTimes(1);
    expect(signInButton).not.toBeDisabled();
    expect(signInButton).toHaveTextContent("Sign in");
    expect(screen.getByTestId("mock-error-card")).toHaveTextContent(
      "Dynamic client registration failed",
    );
  });

  it("navigates directly when reconnectServerWithResult returns connected", async () => {
    setSingleServer("oauth-srv", { authMethod: "oauth" });
    mockReconnectServerWithResult.mockResolvedValue({ status: "connected" });

    await openEvalsAndHitReauth("oauth-srv");
    await act(async () => {
      fireEvent.click(screen.getByTestId("error-card-action"));
    });

    expect(mockEnsureServersReady).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith("/evaluate");
    expect(screen.queryByTestId("mock-error-card")).not.toBeInTheDocument();
  });
});
