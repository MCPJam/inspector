import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { useAppRouteContext } from "@/lib/app-route-context";
import type { ServerWithName } from "@/state/app-types";
import { HomeChecklist } from "../HomeChecklist";
import { useChecklistChromeStore } from "../checklist-chrome-store";

type MockRouteContext = Partial<ReturnType<typeof useAppRouteContext>> & {
  projectServers: Record<string, ServerWithName>;
  appState: {
    servers: Record<string, ServerWithName>;
    selectedServer?: string;
  };
};

const {
  mockNavigate,
  mockEnsureServersReady,
  mockReconnectServerWithResult,
  mockReportCaught,
  mockContext,
} = vi.hoisted(() => {
  const mockNavigate = vi.fn();
  const mockEnsureServersReady = vi.fn();
  const mockReconnectServerWithResult = vi.fn();
  const mockReportCaught = vi.fn();
  const mockContext: MockRouteContext = {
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
    mockReportCaught,
    mockContext,
  };
});

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/error-reporting", () => ({
  reportCaught: mockReportCaught,
}));
vi.mock("@/lib/app-navigation", () => ({
  useAppNavigate: () => mockNavigate,
  routePaths: { playground: "/playground", conformance: "/conformance" },
  buildConformanceRunPath: (id: string) => `/conformance/runs/${id}`,
  buildConformanceSetupPath: () => "/conformance?setup=1",
  buildEvaluatePath: () => "/evaluate",
  buildEvaluateSuiteRunPath: (id: string) => `/evaluate/${id}`,
}));
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: () => ({ data: [] }),
}));
vi.mock("@/lib/app-route-context", () => ({
  useAppRouteContext: () => mockContext,
}));

const panelTitle = () => screen.getByRole("heading", { level: 3 });

function setSingleServer(
  name: string,
  overrides: Partial<ServerWithName> = {},
) {
  const server: ServerWithName = {
    name,
    config: { url: new URL("https://example.com/mcp") },
    lastConnectionTime: new Date(0),
    connectionStatus: "disconnected",
    retryCount: 0,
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
  delete window.isElectron;
});

it("shows the first unfinished step, then the step the user picks", () => {
  render(<HomeChecklist onFinished={vi.fn()} />);
  expect(screen.getByText("Finish setting up your project")).toBeVisible();
  expect(panelTitle()).toHaveTextContent("Connect your server");
  const agent = screen.getByRole("button", {
    name: /Add MCPJam to your coding agent/,
  });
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
    const view = render(<HomeChecklist onFinished={vi.fn()} />);
    fireEvent.click(
      screen.getByRole("button", { name: /Run your first eval/i }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open evals" }));
    });
    return view;
  }

  it("disables Sign in while OAuth starts, unlocks on pageshow or timeout, and cleans up on unmount", async () => {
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
      let resolveReconnect!: (value: {
        status: string;
        error?: string;
      }) => void;
      mockReconnectServerWithResult.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveReconnect = resolve;
          }),
      );

      const { unmount } = await openEvalsAndHitReauth("oauth-srv");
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

      // Unmounting while held after reauth cleans up listeners cleanly.
      mockReconnectServerWithResult.mockResolvedValueOnce({
        status: "reauth",
        error: "Reauthenticate oauth-srv to continue.",
      });
      await act(async () => {
        fireEvent.click(signInButton);
      });
      unmount();
      act(() => {
        window.dispatchEvent(new Event("pageshow"));
        timeoutControllers[timeoutControllers.length - 1].abort();
      });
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

  it("switches ErrorCard from row to card density and surfaces the reason when sign-in fails", async () => {
    setSingleServer("oauth-srv", { authMethod: "oauth" });
    mockReconnectServerWithResult.mockResolvedValue({
      status: "failed",
      error: "Dynamic client registration failed",
    });

    await openEvalsAndHitReauth("oauth-srv");
    expect(screen.getByRole("alert")).toHaveAttribute("data-compact");
    const signInButton = screen.getByTestId("error-card-action");

    await act(async () => {
      fireEvent.click(signInButton);
    });

    expect(mockEnsureServersReady).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).not.toHaveAttribute("data-compact");
    const retryButton = screen.getByTestId("error-card-action");
    expect(retryButton).not.toBeDisabled();
    expect(retryButton).toHaveTextContent("Sign in");
    expect(
      screen.getByText("Dynamic client registration failed"),
    ).toBeVisible();
  });

  it("reports thrown reconnect errors and surfaces them on the card", async () => {
    setSingleServer("oauth-srv", { authMethod: "oauth" });
    const thrown = new TypeError("Unexpected reconnect failure");
    mockReconnectServerWithResult.mockRejectedValueOnce(thrown);

    await openEvalsAndHitReauth("oauth-srv");
    await act(async () => {
      fireEvent.click(screen.getByTestId("error-card-action"));
    });

    expect(mockReportCaught).toHaveBeenCalledWith(thrown, {
      source: "home_checklist_reconnect",
    });
    expect(screen.getByRole("alert")).not.toHaveAttribute("data-compact");
    expect(screen.getByText("Unexpected reconnect failure")).toBeVisible();
    expect(screen.getByTestId("error-card-action")).not.toBeDisabled();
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
    expect(screen.queryByTestId("error-card-action")).not.toBeInTheDocument();
  });

  it("follows a superseded sign-in with ensureServersReady and navigates when the newer attempt connects", async () => {
    setSingleServer("oauth-srv", { authMethod: "oauth" });
    mockReconnectServerWithResult.mockResolvedValue({
      status: "superseded",
      error: "Reconnection superseded",
    });

    await openEvalsAndHitReauth("oauth-srv");
    mockEnsureServersReady.mockResolvedValueOnce({
      readyServerNames: ["oauth-srv"],
      missingServerNames: [],
      failedServerNames: [],
      reauthServerNames: [],
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("error-card-action"));
    });

    expect(mockEnsureServersReady).toHaveBeenCalledTimes(2);
    expect(mockNavigate).toHaveBeenCalledWith("/evaluate");
    expect(screen.queryByTestId("error-card-action")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Reconnection superseded/i),
    ).not.toBeInTheDocument();
  });

  it("follows a superseded sign-in with ensureServersReady and leaves a working card when the newer attempt fails", async () => {
    setSingleServer("oauth-srv", { authMethod: "oauth" });
    mockReconnectServerWithResult.mockResolvedValueOnce({
      status: "superseded",
      error: "Reconnection superseded",
    });

    await openEvalsAndHitReauth("oauth-srv");
    mockEnsureServersReady.mockResolvedValueOnce({
      readyServerNames: [],
      missingServerNames: [],
      failedServerNames: ["oauth-srv"],
      failedServerErrors: { "oauth-srv": "Server unreachable" },
      reauthServerNames: [],
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("error-card-action"));
    });

    expect(mockEnsureServersReady).toHaveBeenCalledTimes(2);
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(
      screen.queryByText(/Reconnection superseded/i),
    ).not.toBeInTheDocument();
    const retryButton = screen.getByTestId("error-card-action");
    expect(retryButton).not.toBeDisabled();
    expect(retryButton).toHaveTextContent("Reconnect");

    // Clicking the button after the superseded failure works normally.
    mockReconnectServerWithResult.mockResolvedValueOnce({
      status: "connected",
    });
    await act(async () => {
      fireEvent.click(retryButton);
    });
    expect(mockReconnectServerWithResult).toHaveBeenCalledTimes(2);
    expect(mockNavigate).toHaveBeenCalledWith("/evaluate");
  });
});
