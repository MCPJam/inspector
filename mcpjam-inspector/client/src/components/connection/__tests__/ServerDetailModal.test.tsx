import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ServerWithName } from "@/hooks/use-app-state";
import {
  resetSignInsForTests,
  withSignIn,
} from "@/lib/oauth/sign-in-claims";
import { PendingSignInDialog } from "../AutoOAuthAuthorizationDialog";
import type { ListToolsResultWithMetadata } from "@/lib/apis/mcp-tools-api";

const settingsFixture = vi.hoisted(() => ({ available: false, mounts: 0 }));
vi.mock("../../host-workspace/use-server-settings", () => ({ useServerSettingsAvailability: (scope: unknown) => ({ available: !!scope && settingsFixture.available, failed: false, retry: vi.fn() }) }));
vi.mock("../../host-workspace/ServerSettingsPanel", async () => {
  const { useState, useLayoutEffect } = await import("react");
  const { useSettingsDialogPresentation } =
    await import("../../host-workspace/settings-dialog-presentation");
  return {
    ServerSettingsPanel: () => {
      const presentation = useSettingsDialogPresentation();
      const [active, setActive] = useState(false);
      useLayoutEffect(() => {
        if (!active || !presentation) return;
        presentation.claim("project-settings-child", "fullscreen", () =>
          setActive(false),
        );
        return () => presentation.release("project-settings-child");
      }, [active, presentation?.claim, presentation?.release]);
      return (
        <div data-testid="settings-view">
          Shared settings view
          <button onClick={() => setActive(true)}>Open test App</button>
        </div>
      );
    },
  };
});
const mockCapture = vi.fn();
const mockUseFeatureFlagEnabled = vi.hoisted(() => vi.fn(() => false));
const mockUseQuery = vi.hoisted(() => vi.fn(() => undefined));
const mockDbUserReady = vi.hoisted(() => ({ value: true }));
const mockSetProjectServerConfig = vi.hoisted(() => vi.fn());

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: { email: "tester@example.com" } }),
}));

vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({
    capture: mockCapture,
  }),
  // ServerDetailModal calls `useFeatureFlagEnabled("stateless-mcp-enabled")`
  // to gate the per-server protocol-version dropdown. Default `false` here
  // so the existing test setup exercises the pre-flag UI shape; tests that
  // need the dropdown enabled should override per-test via
  // `vi.mocked(useFeatureFlagEnabled).mockReturnValue(true)`.
  useFeatureFlagEnabled: (...args: unknown[]) =>
    mockUseFeatureFlagEnabled(...args),
}));

vi.mock("@/lib/analytics", () => ({
  track: (...args: unknown[]) => mockCapture(...args),
}));

vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => mockDbUserReady.value,
}));

// ServerDetailModal reads + writes the project-server config via Convex
// (`useQuery("projectServerConfig:getConfig")` + `useMutation` for save).
// The tests don't exercise that round-trip; stub both to no-ops so the
// component mounts. `useQuery` returns `undefined` (matches the
// pre-loaded Convex state); `useMutation` returns a no-op function.
vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => mockSetProjectServerConfig,
  useAction: () => vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
  },
}));

const mockListTools = vi.fn().mockResolvedValue({
  tools: [],
  toolsMetadata: {},
});

vi.mock("@/lib/apis/mcp-tools-api", () => ({
  listTools: (...args: unknown[]) => mockListTools(...args),
}));

vi.mock("@/lib/mcp-ui/mcp-apps-utils", () => {
  const hasUiResourceUri = (meta: Record<string, unknown>) =>
    Boolean(
      ((meta["ui"] as { resourceUri?: unknown } | undefined)?.resourceUri ??
        meta["ui.resourceUri"]) as unknown
    );

  return {
    isMCPApp: (toolsData: { toolsMetadata?: Record<string, unknown> } | null) =>
      Object.values(toolsData?.toolsMetadata ?? {}).some((meta) =>
        hasUiResourceUri((meta ?? {}) as Record<string, unknown>)
      ),
    isOpenAIApp: (
      toolsData: {
        toolsMetadata?: Record<string, unknown>;
      } | null
    ) =>
      Object.values(toolsData?.toolsMetadata ?? {}).some((meta) =>
        Boolean(
          (meta as Record<string, unknown>)?.["openai/outputTemplate"] &&
            !hasUiResourceUri((meta ?? {}) as Record<string, unknown>)
        )
      ),
    isOpenAIAppAndMCPApp: (
      toolsData: {
        toolsMetadata?: Record<string, unknown>;
      } | null
    ) =>
      Object.values(toolsData?.toolsMetadata ?? {}).some((meta) =>
        Boolean(
          (meta as Record<string, unknown>)?.["openai/outputTemplate"] &&
            hasUiResourceUri((meta ?? {}) as Record<string, unknown>)
        )
      ),
    UIType: {
      MCP_APPS: "mcp-apps",
      OPENAI_SDK: "openai-sdk",
      OPENAI_SDK_AND_MCP_APPS: "openai-sdk-and-mcp-apps",
      MCP_UI: "mcp-ui",
    },
  };
});

import { ServerDetailModal } from "../ServerDetailModal";

const installPointerCaptureMocks = () => {
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: vi.fn(() => false),
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: vi.fn(),
  });
};

const getProtocolVersionCombobox = () => {
  const comboboxes = screen.getAllByRole("combobox");
  return comboboxes[comboboxes.length - 1];
};

/** Leaves `serverName` waiting for approval in the browser. */
async function openSignIn(serverName: string, restart = vi.fn()) {
  await act(() =>
    withSignIn(
      { serverName, restart },
      () => undefined,
      async ({ control }) => {
        control.onStart?.(vi.fn());
        control.onAuthorizationState?.(`state-${serverName}`);
        control.onBrowserOpened?.();
        return undefined;
      },
    ),
  );
  return restart;
}

afterEach(resetSignInsForTests);

describe("ServerDetailModal", () => {
  const createServer = (
    overrides: Partial<ServerWithName> = {}
  ): ServerWithName => ({
    name: "test-server",
    lastConnectionTime: new Date(),
    connectionStatus: "connected",
    enabled: true,
    retryCount: 0,
    useOAuth: false,
    config: {
      url: "https://example.com/mcp",
    },
    ...overrides,
  });

  const defaultProps = {
    isOpen: true,
    onClose: vi.fn(),
    server: createServer(),
    defaultTab: "configuration" as const,
    onSubmit: vi.fn().mockResolvedValue({
      ok: true,
      serverName: "test-server",
    }),
    onDisconnect: vi.fn(),
    onReconnect: vi.fn().mockResolvedValue(undefined),
    existingServerNames: ["test-server"],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    settingsFixture.available = false;
    mockDbUserReady.value = true;
    mockUseFeatureFlagEnabled.mockReturnValue(false);
    mockUseQuery.mockReturnValue(undefined);
    mockSetProjectServerConfig.mockResolvedValue({
      projectId: "jh7abc123def456ghi789jk",
      serverIds: [],
      overrides: {},
    });
    localStorage.clear();
    sessionStorage.clear();
    mockListTools.mockResolvedValue({
      tools: [],
      toolsMetadata: {},
    });
  });

  it("opens the shared settings inline and keeps it mounted while switching detail tabs", async () => {
    settingsFixture.available = true;
    const user = userEvent.setup();
    render(<ServerDetailModal {...defaultProps} hostedServerId="server" extensionSettingsScope={{ projectId: "project", hostId: "host", threadId: "thread", pluginWorkspace: { version: 1, workspaceId: "workspace" } }} />);
    expect(screen.queryByTestId("settings-view")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    const panel = screen.getByTestId("settings-view");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    expect(screen.getByTestId("settings-view")).toBe(panel);
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.getByTestId("settings-view")).toBe(panel);
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });

  it("uses the same project dialog for an App and dismisses its claim before the parent", async () => {
    settingsFixture.available = true;
    const user = userEvent.setup();
    render(
      <ServerDetailModal
        {...defaultProps}
        hostedServerId="server"
        extensionSettingsScope={{
          projectId: "project",
          hostId: "host",
          threadId: "thread",
          pluginWorkspace: { version: 1, workspaceId: "workspace" },
        }}
      />,
    );
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.click(screen.getByRole("button", { name: "Open test App" }));
    const parent = screen.getByRole("dialog");
    expect(parent).toHaveAttribute("data-settings-dialog-fullscreen", "true");
    expect(parent).toHaveStyle({ width: "100vw", height: "100dvh" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.keyDown(parent, { key: "Escape" });
    await waitFor(() =>
      expect(parent).not.toHaveAttribute("data-settings-dialog-app"),
    );
    expect(defaultProps.onClose).not.toHaveBeenCalled();
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(parent, { key: "Escape" });
    await waitFor(() => expect(defaultProps.onClose).toHaveBeenCalledOnce());
  });

  it("prevents browser translation from rewriting the portaled dialog", () => {
    render(<ServerDetailModal {...defaultProps} />);

    expect(screen.getByRole("dialog")).toHaveAttribute("translate", "no");
    expect(screen.getByRole("dialog")).toHaveClass("notranslate");
  });

  // Regression: local mode used to hand this modal the LOCAL project id (a
  // `crypto.randomUUID()` value). `projectServerConfig:getConfig` validates
  // `projectId` as `v.id("projects")`, so the query rejected during render
  // and — with no route ErrorBoundary — replaced the entire page with the
  // router error screen the moment you opened a server's Config.
  it.each([
    ["a local UUID project id", "d0b25b78-8daa-429e-b7cc-9af4716cbe84"],
    ["a local_ placeholder project id", "local_pending"],
    ["no project id", null],
  ])("skips the project-server-config query for %s", (_label, projectId) => {
    render(<ServerDetailModal {...defaultProps} projectId={projectId} />);

    const configCalls = mockUseQuery.mock.calls.filter(
      ([name]) => name === "projectServerConfig:getConfig"
    );
    expect(configCalls.length).toBeGreaterThan(0);
    for (const [, args] of configCalls) {
      expect(args).toBe("skip");
    }
  });

  it("queries the project-server config for a real Convex project id", () => {
    render(
      <ServerDetailModal
        {...defaultProps}
        projectId="jh7abc123def456ghi789jk"
        hostedServerId="server_123"
      />
    );

    const configCalls = mockUseQuery.mock.calls.filter(
      ([name]) => name === "projectServerConfig:getConfig"
    );
    expect(configCalls.length).toBeGreaterThan(0);
    expect(configCalls.at(-1)?.[1]).toEqual({
      projectId: "jh7abc123def456ghi789jk",
    });
  });

  it("skips hosted config and history while the database user is not ready", () => {
    mockDbUserReady.value = false;

    render(
      <ServerDetailModal
        {...defaultProps}
        projectId="jh7abc123def456ghi789jk"
        hostedServerId="server_123"
      />
    );

    const configCalls = mockUseQuery.mock.calls.filter(
      ([name]) => name === "projectServerConfig:getConfig"
    );
    expect(configCalls.length).toBeGreaterThan(0);
    expect(configCalls.at(-1)?.[1]).toBe("skip");
    expect(screen.queryByRole("tab", { name: "History" })).toBeNull();
  });

  it("keeps the footer in the DOM but visually hidden when not on configuration tab", () => {
    render(<ServerDetailModal {...defaultProps} defaultTab="authorization" />);

    const footer = screen.getByTestId("modal-footer");
    expect(footer).toBeInTheDocument();
    expect(footer.style.visibility).toBe("hidden");
  });

  it("bounds the Tools layout while keeping other overlay tabs scrollable", async () => {
    const toolsData: ListToolsResultWithMetadata = {
      tools: [
        {
          name: "search",
          description: "Searches documents",
          inputSchema: { type: "object" },
          _meta: { write: false, "ui.resourceUri": "ui://widget/search" },
        },
      ],
      toolsMetadata: {
        search: {
          "ui.resourceUri": "ui://widget/search",
        },
      },
    };
    mockListTools.mockResolvedValue(toolsData);

    // Authorization keeps the shared overlay scrolling behavior.
    const { unmount } = render(
      <ServerDetailModal {...defaultProps} defaultTab="authorization" />
    );

    const authorizationPanel = document.querySelector(
      '[role="tabpanel"][data-state="active"]'
    );
    expect(authorizationPanel).toBeInTheDocument();
    expect(authorizationPanel?.className).toContain("overflow-y-auto");
    unmount();

    // Tools owns its scroll containers so the catalog stays in view.
    render(<ServerDetailModal {...defaultProps} defaultTab="tools-metadata" />);

    await waitFor(() => {
      const toolsPanel = document.querySelector(
        '[role="tabpanel"][data-state="active"]'
      );
      expect(toolsPanel).toBeInTheDocument();
      expect(toolsPanel?.className).toContain("overflow-hidden");
      expect(toolsPanel?.className).not.toContain("overflow-y-auto");
    });
    expect(
      await screen.findByRole("searchbox", { name: "Search tools" })
    ).toBeInTheDocument();
  });

  it("shows tool metadata for connected non-app servers", async () => {
    const user = userEvent.setup();
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "search",
          description: "Searches documents",
          _meta: { title: "Search tool", write: false },
        },
      ],
      toolsMetadata: {
        search: {
          title: "Search tool",
          write: false,
        },
      },
    });

    render(<ServerDetailModal {...defaultProps} defaultTab="tools-metadata" />);

    expect(
      await screen.findByRole("heading", { name: "search" })
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Connect to view tools metadata")
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Metadata" }));
    expect(screen.getByTestId("metadata-value-title")).toHaveTextContent(
      '"Search tool"',
    );
    expect(screen.getByTestId("metadata-value-write")).toHaveTextContent("false");
  });

  it("shows a connect prompt in overview when the server is disconnected", () => {
    render(
      <ServerDetailModal
        {...defaultProps}
        server={createServer({ connectionStatus: "disconnected" })}
        defaultTab="overview"
      />
    );

    expect(
      screen.getByText("Connect to view server overview")
    ).toBeInTheDocument();
  });

  it("allows interactive OAuth fallback when toggling on from the detail modal", () => {
    const onReconnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ServerDetailModal
        {...defaultProps}
        server={createServer({ connectionStatus: "disconnected" })}
        onReconnect={onReconnect}
      />
    );

    fireEvent.click(screen.getByRole("switch"));

    expect(onReconnect).toHaveBeenCalledWith("test-server", {
      allowInteractiveOAuthFlow: true,
    });
  });

  it("allows interactive OAuth fallback when toggling on an OAuth server with existing tokens", () => {
    const onReconnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ServerDetailModal
        {...defaultProps}
        server={createServer({
          connectionStatus: "failed",
          useOAuth: true,
          oauthTokens: {
            access_token: "stale-token",
            token_type: "Bearer",
          },
        })}
        onReconnect={onReconnect}
      />
    );

    fireEvent.click(screen.getByRole("switch"));

    expect(onReconnect).toHaveBeenCalledWith("test-server", {
      allowInteractiveOAuthFlow: true,
    });
  });

  it("allows interactive OAuth fallback when clicking Reconnect in the configuration footer", () => {
    const onReconnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ServerDetailModal
        {...defaultProps}
        defaultTab="configuration"
        server={createServer({
          connectionStatus: "connected",
          useOAuth: true,
          oauthTokens: {
            access_token: "stale-token",
            token_type: "Bearer",
          },
        })}
        onReconnect={onReconnect}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));

    expect(onReconnect).toHaveBeenCalledWith("test-server", {
      allowInteractiveOAuthFlow: true,
    });
  });

  it("allows interactive OAuth fallback when toggling on an OAuth server without tokens", () => {
    const onReconnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ServerDetailModal
        {...defaultProps}
        server={createServer({
          connectionStatus: "disconnected",
          useOAuth: true,
        })}
        onReconnect={onReconnect}
      />
    );

    fireEvent.click(screen.getByRole("switch"));

    expect(onReconnect).toHaveBeenCalledWith("test-server", {
      allowInteractiveOAuthFlow: true,
    });
  });

  it("allows setting a protocol override before the server is in auto-connect", async () => {
    const user = userEvent.setup();
    installPointerCaptureMocks();
    mockUseFeatureFlagEnabled.mockReturnValue(true);
    mockUseQuery.mockReturnValue({
      projectId: "jh7abc123def456ghi789jk",
      serverIds: [],
      overrides: {},
    });

    render(
      <ServerDetailModal
        {...defaultProps}
        projectId="jh7abc123def456ghi789jk"
        hostedServerId="server_123"
        hostDefaultMcpProtocolVersion="2026-07-28"
      />
    );

    await user.click(
      screen.getByRole("button", { name: /connection overrides/i })
    );
    const protocolSelect = getProtocolVersionCombobox();
    expect(protocolSelect).toHaveTextContent("Client default");
    expect(protocolSelect).toBeEnabled();

    await user.click(protocolSelect);
    await user.click(await screen.findByRole("option", { name: "2025-11-25" }));

    await waitFor(() => {
      expect(mockSetProjectServerConfig).toHaveBeenCalledWith({
        projectId: "jh7abc123def456ghi789jk",
        input: {
          serverIds: ["server_123"],
          overrides: {
            server_123: {
              mcpProtocolVersionOverride: "2025-11-25",
            },
          },
        },
      });
    });
  });

  it("keeps Save blocked until the last overlapping wire-mode reconnect settles", async () => {
    // Two quick override changes run two reconnects at once. A boolean guard
    // was cleared by whichever finished first, which let a configuration save
    // through while the other reconnect was still in flight.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      installPointerCaptureMocks();
      mockUseFeatureFlagEnabled.mockReturnValue(true);
      // The read-back never reports the new override, so each change reaches
      // the reconnect through its own 1.5s safety net.
      mockUseQuery.mockReturnValue({
        projectId: "jh7abc123def456ghi789jk",
        serverIds: [],
        overrides: {},
      });
      const settle: Array<() => void> = [];
      const onReconnect = vi.fn(
        () => new Promise<void>((resolve) => settle.push(resolve))
      );

      render(
        <ServerDetailModal
          {...defaultProps}
          onReconnect={onReconnect}
          projectId="jh7abc123def456ghi789jk"
          hostedServerId="server_123"
          hostDefaultMcpProtocolVersion="2026-07-28"
        />
      );

      await user.click(
        screen.getByRole("button", { name: /connection overrides/i })
      );

      const startReconnectFor = async (version: RegExp) => {
        await user.click(getProtocolVersionCombobox());
        await user.click(await screen.findByRole("option", { name: version }));
        await act(async () => {
          vi.advanceTimersByTime(1500);
        });
      };

      await startReconnectFor(/2025-11-25/);
      await waitFor(() => expect(onReconnect).toHaveBeenCalledTimes(1));
      await startReconnectFor(/2026-07-28/);
      await waitFor(() => expect(onReconnect).toHaveBeenCalledTimes(2));

      // The footer's only button; its label tracks the reconnect, so match it
      // by position rather than by text.
      const saveButton = () =>
        within(screen.getByTestId("modal-footer")).getByRole("button");
      expect(saveButton()).toBeDisabled();

      await act(async () => {
        settle[0]();
      });
      expect(saveButton()).toBeDisabled();

      await act(async () => {
        settle[1]();
      });
      await waitFor(() => expect(saveButton()).toBeEnabled());
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not fire the fallback reconnect after the modal closes", async () => {
    // The 1.5s safety net is armed by the override change and nothing else
    // cancels it, so an unmount in that window used to reconnect a server the
    // user had already navigated away from.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      installPointerCaptureMocks();
      mockUseFeatureFlagEnabled.mockReturnValue(true);
      // The read-back never reports the new override, so only the fallback
      // timer can drive the reconnect.
      mockUseQuery.mockReturnValue({
        projectId: "jh7abc123def456ghi789jk",
        serverIds: [],
        overrides: {},
      });
      const onReconnect = vi.fn().mockResolvedValue(undefined);

      const { unmount } = render(
        <ServerDetailModal
          {...defaultProps}
          onReconnect={onReconnect}
          projectId="jh7abc123def456ghi789jk"
          hostedServerId="server_123"
          hostDefaultMcpProtocolVersion="2026-07-28"
        />
      );

      await user.click(
        screen.getByRole("button", { name: /connection overrides/i })
      );
      await user.click(getProtocolVersionCombobox());
      await user.click(
        await screen.findByRole("option", { name: "2025-11-25" })
      );

      await waitFor(() => {
        expect(mockSetProjectServerConfig).toHaveBeenCalled();
      });

      unmount();
      vi.advanceTimersByTime(2000);

      expect(onReconnect).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes implicit auto-connect enrollment when clearing a modal-created protocol override", async () => {
    const user = userEvent.setup();
    installPointerCaptureMocks();
    mockUseFeatureFlagEnabled.mockReturnValue(true);
    let projectServerConfig = {
      projectId: "jh7abc123def456ghi789jk",
      serverIds: [] as string[],
      overrides: {},
    };
    mockUseQuery.mockImplementation(() => projectServerConfig);

    const renderModal = () => (
      <ServerDetailModal
        {...defaultProps}
        projectId="jh7abc123def456ghi789jk"
        hostedServerId="server_123"
        hostDefaultMcpProtocolVersion="2026-07-28"
      />
    );
    const { unmount } = render(renderModal());

    await user.click(
      screen.getByRole("button", { name: /connection overrides/i })
    );
    const hostDefaultSelect = getProtocolVersionCombobox();
    expect(hostDefaultSelect).toHaveTextContent("Client default");

    await user.click(hostDefaultSelect);
    await user.click(await screen.findByRole("option", { name: "2025-11-25" }));

    await waitFor(() => {
      expect(mockSetProjectServerConfig).toHaveBeenCalledWith({
        projectId: "jh7abc123def456ghi789jk",
        input: {
          serverIds: ["server_123"],
          overrides: {
            server_123: {
              mcpProtocolVersionOverride: "2025-11-25",
            },
          },
        },
      });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("option", { name: "2025-11-25" })
      ).not.toBeInTheDocument();
    });
    unmount();

    projectServerConfig = {
      projectId: "jh7abc123def456ghi789jk",
      serverIds: ["server_123"],
      overrides: {
        server_123: {
          mcpProtocolVersionOverride: "2025-11-25",
        },
      },
    };
    mockSetProjectServerConfig.mockClear();
    render(renderModal());

    await user.click(
      screen.getByRole("button", { name: /connection overrides/i })
    );

    const latestSelect = getProtocolVersionCombobox();
    expect(latestSelect).toHaveTextContent("2025-11-25");

    await user.click(latestSelect);
    await user.click(
      await screen.findByRole("option", { name: "Client default" })
    );

    await waitFor(() => {
      expect(mockSetProjectServerConfig).toHaveBeenCalledWith({
        projectId: "jh7abc123def456ghi789jk",
        input: {
          serverIds: [],
          overrides: {},
        },
      });
    });
  });

  it("keeps explicit auto-connect enrollment when clearing a protocol override", async () => {
    const user = userEvent.setup();
    installPointerCaptureMocks();
    mockUseFeatureFlagEnabled.mockReturnValue(true);
    mockUseQuery.mockReturnValue({
      projectId: "jh7abc123def456ghi789jk",
      serverIds: ["server_123"],
      overrides: {
        server_123: {
          mcpProtocolVersionOverride: "2025-11-25",
        },
      },
    });

    render(
      <ServerDetailModal
        {...defaultProps}
        projectId="jh7abc123def456ghi789jk"
        hostedServerId="server_123"
        hostDefaultMcpProtocolVersion="2026-07-28"
      />
    );

    await user.click(
      screen.getByRole("button", { name: /connection overrides/i })
    );
    const protocolSelect = getProtocolVersionCombobox();
    expect(protocolSelect).toHaveTextContent("2025-11-25");

    await user.click(protocolSelect);
    await user.click(
      await screen.findByRole("option", { name: "Client default" })
    );

    await waitFor(() => {
      expect(mockSetProjectServerConfig).toHaveBeenCalledWith({
        projectId: "jh7abc123def456ghi789jk",
        input: {
          serverIds: ["server_123"],
          overrides: {},
        },
      });
    });
  });

  it("does not show a conformance launch button in overview", () => {
    render(<ServerDetailModal {...defaultProps} defaultTab="authorization" />);

    expect(
      screen.queryByRole("button", { name: "Run conformance" })
    ).not.toBeInTheDocument();
  });

  it("summarizes a bearer-token server's auth and links to Config", async () => {
    render(
      <ServerDetailModal
        {...defaultProps}
        server={createServer({
          authMethod: "bearer",
          config: {
            url: "https://example.com/mcp",
            requestInit: { headers: { Authorization: "Bearer secret-token" } },
          },
        })}
        defaultTab="authorization"
      />
    );

    const authPanel = screen
      .getAllByRole("tabpanel", { hidden: true })
      .find((panel) => panel.getAttribute("data-state") === "active");
    expect(within(authPanel!).getByText("Bearer Token")).toBeInTheDocument();
    expect(within(authPanel!).getByText("****************")).toBeInTheDocument();
    expect(within(authPanel!).queryByText("secret-token")).toBeNull();

    fireEvent.click(
      within(authPanel!).getByRole("button", { name: "Edit in Config" })
    );
    await waitFor(() =>
      expect(
        screen.getByRole("tab", { name: "Configuration" })
      ).toHaveAttribute("data-state", "active")
    );
  });

  it("overlays the auth panel instead of stacking under the config panel", () => {
    // The configuration panel is force-mounted and stays `invisible` while
    // inactive, which still occupies its full height. A sibling panel in
    // normal flow therefore renders BELOW that height and spills out of the
    // dialog, so every non-configuration tab has to overlay it.
    render(<ServerDetailModal {...defaultProps} defaultTab="authorization" />);
    // The dialog is portalled, so query the document rather than the container.
    const panels = screen.getAllByRole("tabpanel", { hidden: true });
    const auth = panels.find(
      (panel) => panel.getAttribute("data-state") === "active",
    );
    expect(auth).toBeTruthy();
    for (const positioning of ["absolute", "inset-0", "overflow-y-auto"])
      expect(auth?.className).toContain(positioning);
    expect(auth?.className).not.toContain("max-h-[60vh]");
  });

  const connectedServerInfo = {
    serverVersion: {
      name: "Linear MCP",
      title: "Linear MCP",
    },
    protocolVersion: "2026-07-28",
    transport: "streamable-http",
    instructions: "When passing string values to tools, send the content directly.",
    serverCapabilities: { tools: { listChanged: false } },
  };

  it("keeps handshake metadata on overview, not the auth tab", () => {
    const server = createServer({
      useOAuth: true,
      initializationInfo: connectedServerInfo,
      oauthTokens: {
        access_token: "local-access-token",
        refresh_token: "local-refresh-token",
        token_type: "Bearer",
      },
    });

    const { unmount } = render(
      <ServerDetailModal
        {...defaultProps}
        server={server}
        defaultTab="authorization"
      />
    );

    const authPanel = screen
      .getAllByRole("tabpanel", { hidden: true })
      .find((panel) => panel.getAttribute("data-state") === "active");
    expect(authPanel).toBeTruthy();
    expect(within(authPanel!).getByText("OAuth Tokens")).toBeInTheDocument();
    expect(
      within(authPanel!).queryByText("MCP Protocol Version")
    ).not.toBeInTheDocument();
    expect(within(authPanel!).queryByText("Transport")).not.toBeInTheDocument();
    expect(
      within(authPanel!).queryByText("Instructions")
    ).not.toBeInTheDocument();
    expect(
      within(authPanel!).queryByText("Server Capabilities")
    ).not.toBeInTheDocument();
    unmount();

    render(
      <ServerDetailModal
        {...defaultProps}
        server={server}
        defaultTab="overview"
      />
    );

    const overviewPanel = screen
      .getAllByRole("tabpanel", { hidden: true })
      .find((panel) => panel.getAttribute("data-state") === "active");
    expect(overviewPanel).toBeTruthy();
    expect(within(overviewPanel!).getByText("Server Name")).toBeInTheDocument();
    expect(
      within(overviewPanel!).getByText("MCP Protocol Version")
    ).toBeInTheDocument();
    expect(within(overviewPanel!).getByText("Instructions")).toBeInTheDocument();
    expect(
      within(overviewPanel!).queryByText("OAuth Tokens")
    ).not.toBeInTheDocument();
  });

  it("keeps successful OAuth trace payloads closed until a step is opened", async () => {
    const user = userEvent.setup();
    render(
      <ServerDetailModal
        {...defaultProps}
        server={createServer({
          lastOAuthTrace: {
            version: 1,
            source: "hosted_callback",
            currentStep: "complete",
            steps: [
              {
                step: "request_authorization_server_metadata",
                title: "Fetch Authorization Server Metadata",
                status: "success",
                message: "Authorization server metadata loaded.",
                details: {
                  request: {
                    url: "https://multiaccount.mcpjam.com/.well-known/oauth-authorization-server",
                  },
                },
                startedAt: 1,
              },
              {
                step: "token_request",
                title: "Token Request",
                status: "error",
                error: "token endpoint rejected the grant",
                startedAt: 2,
              },
            ],
            httpHistory: [
              {
                step: "request_authorization_server_metadata",
                timestamp: 1,
                request: {
                  method: "GET",
                  url: "https://hidden.example/http-history",
                  headers: {},
                },
              },
            ],
          },
        })}
        defaultTab="authorization"
      />
    );

    const authPanel = screen
      .getAllByRole("tabpanel", { hidden: true })
      .find((panel) => panel.getAttribute("data-state") === "active");
    expect(authPanel).toBeTruthy();
    const trace = within(authPanel!)
      .getByText("Last OAuth Trace")
      .closest("details");
    expect(trace).not.toBeNull();
    expect(trace).not.toHaveAttribute("open");

    await user.click(within(authPanel!).getByText("Last OAuth Trace"));
    expect(trace).toHaveAttribute("open");

    const successStep = within(authPanel!)
      .getByText("Fetch Authorization Server Metadata")
      .closest("details");
    const httpHistory = within(authPanel!)
      .getByText("HTTP History")
      .closest("details");
    const errorStep = within(authPanel!)
      .getByText("Token Request")
      .closest("details");
    expect(successStep).not.toBeNull();
    expect(httpHistory).not.toBeNull();
    expect(errorStep).not.toBeNull();
    expect(successStep).not.toHaveAttribute("open");
    expect(httpHistory).not.toHaveAttribute("open");
    expect(errorStep).toHaveAttribute("open");
    expect(
      within(authPanel!).getByText("Fetch Authorization Server Metadata")
    ).toHaveClass("text-success");
    expect(within(authPanel!).getByText("success")).toHaveClass("sr-only");
    expect(within(authPanel!).getByText("Token Request")).toHaveClass(
      "text-destructive"
    );
    expect(
      within(authPanel!).getByText("token endpoint rejected the grant")
    ).toBeInTheDocument();

    await user.click(
      within(authPanel!).getByText("Fetch Authorization Server Metadata")
    );
    expect(successStep).toHaveAttribute("open");

    await user.click(within(authPanel!).getByText("HTTP History"));
    expect(httpHistory).toHaveAttribute("open");
  });

  it("renders local OAuth tokens from localStorage on the auth tab", () => {
    localStorage.setItem(
      "mcp-tokens-test-server",
      JSON.stringify({
        access_token: "local-access-token",
        refresh_token: "local-refresh-token",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "read",
      })
    );

    render(
      <ServerDetailModal
        {...defaultProps}
        server={createServer({ useOAuth: true })}
        defaultTab="authorization"
      />
    );

    expect(screen.getByText("local-access-token")).toBeInTheDocument();
    expect(screen.getByText("local-refresh-token")).toBeInTheDocument();
    expect(screen.getByText("Scope: read")).toBeInTheDocument();
  });

  it("submits the configuration form without closing the modal", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({
      ok: true,
      serverName: "test-server",
    });
    const onClose = vi.fn();

    render(
      <ServerDetailModal
        {...defaultProps}
        onSubmit={onSubmit}
        onClose={onClose}
      />
    );

    // Edit a field so the form has changes and "Save & Connect" is active
    // (connected servers with no changes show "Reconnect" instead).
    const nameInput = screen.getByDisplayValue("test-server");
    await user.clear(nameInput);
    await user.type(nameInput, "test-server-renamed");

    const form = screen
      .getByRole("button", { name: "Save & Connect" })
      .closest("form");

    expect(form).not.toBeNull();
    fireEvent.submit(form!);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ name: "test-server-renamed" }),
        "test-server"
      );
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("pressing Enter in configuration submits without closing the modal", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({
      ok: true,
      serverName: "test-server",
    });
    const onClose = vi.fn();

    render(
      <ServerDetailModal
        {...defaultProps}
        onSubmit={onSubmit}
        onClose={onClose}
      />
    );

    const input = screen.getByDisplayValue("test-server");
    await user.click(input);
    await user.type(input, "-edited");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not submit on Enter while the server is signing in", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    await openSignIn("test-server");
    render(<ServerDetailModal {...defaultProps} onSubmit={onSubmit} />);

    const input = screen.getByDisplayValue("test-server");
    await user.type(input, "-edited{Enter}");
    fireEvent.submit(input.closest("form")!);

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("reopens the pending sign-in from the switch", async () => {
    const onReconnect = vi.fn();
    render(
      <>
        <ServerDetailModal
          {...defaultProps}
          server={createServer({ connectionStatus: "oauth-flow" })}
          onReconnect={onReconnect}
        />
        <PendingSignInDialog />
      </>,
    );
    await act(() => openSignIn("test-server"));
    fireEvent.click(screen.getByRole("button", { name: "Finish in browser" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.click(screen.getByRole("switch", { name: "Server connection" }));

    expect(screen.getByRole("alertdialog")).toHaveTextContent("test-server");
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it("does not submit when Enter is pressed in overview", () => {
    const onSubmit = vi.fn().mockResolvedValue({
      ok: true,
      serverName: "test-server",
    });

    render(
      <ServerDetailModal
        {...defaultProps}
        defaultTab="authorization"
        onSubmit={onSubmit}
      />
    );

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the draft when Connect points users to Save & Connect", async () => {
    const user = userEvent.setup();
    const onReconnect = vi.fn();
    const onSubmit = vi.fn();
    render(
      <ServerDetailModal
        {...defaultProps}
        server={createServer({ connectionStatus: "disconnected" })}
        onReconnect={onReconnect}
        onSubmit={onSubmit}
      />
    );

    const url = screen.getByDisplayValue("https://example.com/mcp");
    fireEvent.change(url, { target: { value: "https://example.com/mcp/v2" } });
    await user.click(screen.getByRole("switch", { name: "Server connection" }));

    expect(url).toHaveValue("https://example.com/mcp/v2");
    expect(screen.getByText("Save your changes to connect.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save & Connect" })).toHaveFocus();
    expect(onReconnect).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("focuses the save guidance when an invalid draft disables Save & Connect", async () => {
    const user = userEvent.setup();
    render(
      <ServerDetailModal
        {...defaultProps}
        server={createServer({ connectionStatus: "disconnected" })}
        existingServerNames={["another-server"]}
      />
    );

    fireEvent.change(screen.getByDisplayValue("test-server"), {
      target: { value: "another-server" },
    });
    const save = screen.getByRole("button", { name: "Save & Connect" });
    expect(save).toBeDisabled();
    await user.click(screen.getByRole("switch", { name: "Server connection" }));

    expect(screen.getByDisplayValue("another-server")).toBeInTheDocument();
    expect(screen.getByText("Save your changes to connect.")).toHaveFocus();
  });

  it("returns a draft to Config and moves focus only when the switch is used", async () => {
    const user = userEvent.setup();
    render(
      <ServerDetailModal
        {...defaultProps}
        server={createServer({ connectionStatus: "disconnected" })}
      />
    );

    fireEvent.change(screen.getByDisplayValue("https://example.com/mcp"), {
      target: { value: "https://example.com/mcp/v2" },
    });
    const overview = screen.getByRole("tab", { name: "Overview" });
    const config = screen.getByRole("tab", { name: "Configuration" });
    await user.click(overview);
    expect(overview).toHaveAttribute("aria-selected", "true");

    await user.click(screen.getByRole("switch", { name: "Server connection" }));
    expect(config).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Save & Connect" })).toHaveFocus();
    expect(screen.getByDisplayValue("https://example.com/mcp/v2")).toBeVisible();

    await user.click(overview);
    await user.click(config);
    expect(config).toHaveFocus();
    expect(screen.getByText("Save your changes to connect.")).toBeVisible();
  });

  it("disconnects without saving or dropping a draft", async () => {
    const user = userEvent.setup();
    const onDisconnect = vi.fn();
    const props = { ...defaultProps, onDisconnect };
    const { rerender } = render(<ServerDetailModal {...props} />);
    const url = screen.getByDisplayValue("https://example.com/mcp");
    fireEvent.change(url, { target: { value: "https://example.com/mcp/v2" } });
    const connection = screen.getByRole("switch", { name: "Server connection" });

    await user.click(connection);
    expect(onDisconnect).toHaveBeenCalledExactlyOnceWith("test-server");
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();

    rerender(
      <ServerDetailModal
        {...props}
        server={createServer({ connectionStatus: "disconnected" })}
      />
    );
    expect(connection).not.toBeChecked();
    expect(url).toHaveValue("https://example.com/mcp/v2");
    expect(screen.getByRole("button", { name: "Save & Connect" })).toBeEnabled();

    await user.click(connection);
    expect(screen.getByText("Save your changes to connect.")).toBeVisible();
    fireEvent.change(url, { target: { value: "https://example.com/mcp" } });
    expect(screen.queryByText("Save your changes to connect.")).toBeNull();
  });

  it("does not submit when Enter is pressed in tools metadata", async () => {
    const onSubmit = vi.fn().mockResolvedValue({
      ok: true,
      serverName: "test-server",
    });
    mockListTools.mockResolvedValue({
      tools: [
        {
          name: "search",
          description: "Searches documents",
          _meta: { write: false, "ui.resourceUri": "ui://widget/search" },
        },
      ],
      toolsMetadata: {
        search: {
          "ui.resourceUri": "ui://widget/search",
        },
      },
    });

    render(
      <ServerDetailModal
        {...defaultProps}
        defaultTab="tools-metadata"
        onSubmit={onSubmit}
      />
    );

    expect(
      await screen.findByRole("heading", { name: "search" })
    ).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("shows a reconnect message instead of crashing when stored auth data is invalid", () => {
    localStorage.setItem("mcp-tokens-test-server", '{"access_token":"broken"');

    render(<ServerDetailModal {...defaultProps} defaultTab="authorization" />);

    expect(
      screen.getByText(
        "Saved auth data is invalid. Reconnect this server to refresh tokens."
      )
    ).toBeInTheDocument();
  });

  it("disables the save button while an async save is pending", async () => {
    const user = userEvent.setup();
    let resolveSubmit:
      | ((value: { ok: boolean; serverName: string }) => void)
      | undefined;
    const onSubmit = vi.fn(
      () =>
        new Promise<{ ok: boolean; serverName: string }>((resolve) => {
          resolveSubmit = resolve;
        })
    );

    render(<ServerDetailModal {...defaultProps} onSubmit={onSubmit} />);

    // Make a change so the save button becomes enabled
    const input = screen.getByDisplayValue("test-server");
    await user.type(input, "-edited");

    const saveButton = screen.getByRole("button", { name: "Save & Connect" });
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Saving..." })).toBeDisabled();
    });

    resolveSubmit?.({ ok: true, serverName: "test-server" });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Save & Connect" })
      ).toBeEnabled();
    });
  });

  it("stops Enter from bubbling out of the modal", () => {
    const onKeyDown = vi.fn();

    render(
      <div onKeyDown={onKeyDown}>
        <ServerDetailModal {...defaultProps} />
      </div>
    );

    fireEvent.keyDown(screen.getByDisplayValue("test-server"), {
      key: "Enter",
    });

    expect(onKeyDown).not.toHaveBeenCalled();
  });

  // Regression: an "Auto" OAuth server with no stored protocol era must bake
  // the SAME era the plan preview showed. The submit path resolves "auto"
  // against the PROP-FIRST resolved host default (the value the chip and the
  // preview use), NOT the raw ActiveMcpProfile context — otherwise a modal
  // rendered without an ActiveMcpProfileProvider (context undefined) would
  // save the 2025 default while the chip/host advertise 2026.
  describe("preserves Auto OAuth intent independently of wire pins", () => {
    const renameAndSave = async (name = "test-server-renamed") => {
      const nameInput = screen.getByDisplayValue("test-server");
      fireEvent.change(nameInput, { target: { value: name } });
      const form = screen
        .getByRole("button", { name: "Save & Connect" })
        .closest("form");
      expect(form).not.toBeNull();
      fireEvent.submit(form!);
    };

    it("keeps Auto when the host default is pinned to 2026", async () => {
      const onSubmit = vi.fn().mockResolvedValue({
        ok: true,
        serverName: "test-server",
      });

      render(
        <ServerDetailModal
          {...defaultProps}
          server={createServer({ authMethod: "auto" })}
          onSubmit={onSubmit}
          hostDefaultMcpProtocolVersion="2026-07-28"
        />
      );

      await renameAndSave();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({
            authMethod: "auto",
            useOAuth: true,
            oauthProtocolMode: "auto",
          }),
          "test-server"
        );
      });
    });

    it("keeps Auto when the host is not pinned", async () => {
      const onSubmit = vi.fn().mockResolvedValue({
        ok: true,
        serverName: "test-server",
      });

      render(
        <ServerDetailModal
          {...defaultProps}
          server={createServer({ authMethod: "auto" })}
          onSubmit={onSubmit}
        />
      );

      await renameAndSave();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({
            authMethod: "auto",
            useOAuth: true,
            oauthProtocolMode: "auto",
          }),
          "test-server"
        );
      });
    });

    it("keeps Auto when a per-server wire override is pinned to 2026", async () => {
      const onSubmit = vi.fn().mockResolvedValue({
        ok: true,
        serverName: "test-server",
      });
      // The per-server wire pin controls negotiation but must not replace the
      // user's canonical OAuth Auto intent.
      mockUseQuery.mockReturnValue({
        projectId: "jh7abc123def456ghi789jk",
        serverIds: ["server_123"],
        overrides: {
          server_123: { mcpProtocolVersionOverride: "2026-07-28" },
        },
      });

      render(
        <ServerDetailModal
          {...defaultProps}
          server={createServer({ authMethod: "auto" })}
          onSubmit={onSubmit}
          projectId="jh7abc123def456ghi789jk"
          hostedServerId="server_123"
        />
      );

      await renameAndSave();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({
            authMethod: "auto",
            useOAuth: true,
            oauthProtocolMode: "auto",
          }),
          "test-server"
        );
      });
    });
  });
});
