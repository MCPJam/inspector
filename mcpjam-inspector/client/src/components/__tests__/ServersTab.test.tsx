import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import {
  render as rtlRender,
  screen,
  fireEvent,
  act,
  waitFor,
  within,
  type RenderOptions,
} from "@testing-library/react";
import { HostsConnectAddServerSlotContext } from "@/components/hosts/HostsConnectAddServerSlotContext";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { useState, type ReactElement, type ReactNode } from "react";
import type { ServerWithName, ServerUpdateResult } from "@/hooks/use-app-state";
import type { Project } from "@/state/app-types";
import type { ServerFormData } from "@/shared/types.js";
import {
  captureServerDetailModalOAuthResume,
  readServerDetailModalOAuthResume,
  writeOpenServerDetailModalState,
} from "@/lib/server-detail-modal-resume";
import { writePendingQuickConnect } from "@/lib/quick-connect-pending";
import { savePreviewedHostId } from "@/lib/previewed-client-storage";
import type { EnrichedRegistryCatalogCard } from "@/hooks/useRegistryServers";
import { getRegistryServerName } from "@/hooks/useRegistryServers";
import { useClientConfigStore } from "@/stores/client-config-store";
import { DbUserReadyProvider } from "@/contexts/db-user-ready-context";
import { describeError } from "@mcpjam/sdk/browser";
import { toast } from "@/lib/toast";

const { captureException, posthogCaptureException } = vi.hoisted(() => ({
  captureException: vi.fn(),
  posthogCaptureException: vi.fn(),
}));
vi.mock("@sentry/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/react")>()),
  captureException,
}));
vi.mock("posthog-js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("posthog-js")>();
  return {
    ...actual,
    default: { ...actual.default, captureException: posthogCaptureException },
  };
});
vi.mock("@/lib/session-privacy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-privacy")>()),
  isErrorCaptureSurface: () => true,
  isCredentialBearingPath: () => false,
}));

// The header Auto-connect switch reads the real preferences store, which
// throws without a provider — wrap every render in one.
function PreferencesWrapper({ children }: { children: ReactNode }) {
  return (
    <PreferencesStoreProvider themeMode="light" themePreset="default">
      {children}
    </PreferencesStoreProvider>
  );
}
const render = (ui: ReactElement, options?: RenderOptions) =>
  rtlRender(ui, { wrapper: PreferencesWrapper, ...options });

function createLinearCatalogCard(): EnrichedRegistryCatalogCard {
  const server = {
    _id: "linear-1",
    name: "app.linear.mcp",
    displayName: "Linear",
    description: "Interact with Linear issues.",
    publisher: "MCPJam",
    publishStatus: "verified" as const,
    scope: "global" as const,
    transport: {
      transportType: "http" as const,
      url: "https://mcp.linear.app/mcp",
      useOAuth: true,
      oauthScopes: ["read", "write"],
    },
    status: "approved" as const,
    createdBy: "u",
    createdAt: 0,
    updatedAt: 0,
    connectionStatus: "not_connected" as const,
  };
  return {
    registryCardKey: "card-linear",
    catalogSortOrder: 1,
    variants: [server],
    starCount: 42,
    isStarred: false,
    hasDualType: false,
  };
}

function createNotionCatalogCard(): EnrichedRegistryCatalogCard {
  const server = {
    _id: "notion-1",
    name: "com.notion.mcp",
    displayName: "Notion",
    description: "Access Notion pages.",
    publisher: "MCPJam",
    publishStatus: "verified" as const,
    scope: "global" as const,
    transport: {
      transportType: "http" as const,
      url: "https://mcp.notion.com/mcp",
      useOAuth: true,
    },
    status: "approved" as const,
    createdBy: "u",
    createdAt: 0,
    updatedAt: 0,
    connectionStatus: "not_connected" as const,
  };
  return {
    registryCardKey: "card-notion",
    catalogSortOrder: 2,
    variants: [server],
    starCount: 5,
    isStarred: false,
    hasDualType: false,
  };
}

function createDualTypeCatalogCard(): EnrichedRegistryCatalogCard {
  const shared = {
    name: "app.dual.mcp",
    displayName: "DualServer",
    description: "Dual-type MCP.",
    publisher: "Acme",
    publishStatus: "verified" as const,
    scope: "global" as const,
    status: "approved" as const,
    createdBy: "u",
    createdAt: 0,
    updatedAt: 0,
    connectionStatus: "not_connected" as const,
  };
  const app = {
    ...shared,
    _id: "dual-app",
    clientType: "app" as const,
    transport: {
      transportType: "http" as const,
      url: "https://example.com/app",
      useOAuth: true,
    },
  };
  const text = {
    ...shared,
    _id: "dual-text",
    clientType: "text" as const,
    transport: {
      transportType: "http" as const,
      url: "https://example.com/text",
      useOAuth: true,
    },
  };
  return {
    registryCardKey: "card-dual",
    catalogSortOrder: 1,
    variants: [app, text],
    starCount: 10,
    isStarred: false,
    hasDualType: true,
  };
}

let mockIsAuthenticated = false;
const mockUseQuery = vi.fn((..._args: unknown[]): unknown => undefined);
let mockCatalogCards: EnrichedRegistryCatalogCard[] = [];
let mockRegistryLoading = false;
let mockJsonRpcPanelVisible = false;
let mockViewProjectServers: Array<any> | undefined;
const mockConnectRegistry = vi.fn();
const mockLoggerView = vi.fn();
const mockUseRegistryServers = vi.fn();
const mockUseProjectBillingGate = vi.fn();
const mockMoveServerToProject = vi.fn();

const mockEnabledFlags = new Set<string>();
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({
    capture: vi.fn(),
  }),
  useFeatureFlagEnabled: (flag: string) => mockEnabledFlags.has(flag),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
const mockPluginExtensionsAccess = vi.fn(
  (_input: unknown): { enabled: boolean; status: string } => ({
    enabled: false,
    status: "skipped",
  }),
);
vi.mock("@/hooks/usePluginExtensionsAccess", () => ({
  usePluginExtensionsAccess: (input: unknown) =>
    mockPluginExtensionsAccess(input),
}));

const mockUseAppReady = vi.fn(() => ({
  status: "ready",
  projectId: "ws_local",
}));
const mockUseAppReadyMessage = vi.fn(() => null as string | null);
vi.mock("@/hooks/use-app-ready", () => ({
  useAppReady: () => mockUseAppReady(),
  useAppReadyMessage: () => mockUseAppReadyMessage(),
}));

const mockResetAutoConnectAttempts = vi.hoisted(() => vi.fn());
const mockUseAutoConnectProjectServers = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useAutoConnectProjectServers", () => ({
  useAutoConnectProjectServers: mockUseAutoConnectProjectServers,
  resetAutoConnectAttempts: mockResetAutoConnectAttempts,
}));

vi.mock("@/lib/billing-gates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing-gates")>();
  return {
    ...actual,
    useProjectBillingGate: (...args: unknown[]) =>
      mockUseProjectBillingGate(...args),
  };
});

vi.mock("@/hooks/usePluginServerSignIn", () => ({
  usePluginServerSignIn: () => ({
    available: false,
    pendingKey: null,
    signIn: vi.fn(),
  }),
}));

// Soft reads (`useSoftQuery`, e.g. the active-plugins read) go through
// `useQueries`; `withUseQueries` answers them from the same `mockUseQuery`.
vi.mock("convex/react", async () =>
  (await import("@/test/mocks/convex-use-queries")).withUseQueries({
    useConvexAuth: () => ({
      isAuthenticated: mockIsAuthenticated,
    }),
    useQuery: (...args: unknown[]) => mockUseQuery(...args),
    useMutation: () => vi.fn(),
    useAction: () => vi.fn(),
  })
);

vi.mock("@/hooks/useRegistryServers", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/hooks/useRegistryServers")
  >();
  return {
    ...actual,
    useRegistryServers: (args: unknown) => {
      mockUseRegistryServers(args);
      return {
        catalogCards: mockCatalogCards,
        isLoading: mockRegistryLoading,
        connect: mockConnectRegistry,
      };
    },
  };
});

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    getAccessToken: vi.fn().mockResolvedValue("mock-access-token"),
    user: null,
  }),
}));

vi.mock("@/hooks/use-ai-provider-keys", () => ({
  useAiProviderKeys: () => ({
    getToken: vi.fn().mockReturnValue("mock-api-key"),
    hasToken: vi.fn().mockReturnValue(true),
  }),
}));

vi.mock("@/hooks/use-json-rpc-panel", () => ({
  useJsonRpcPanelVisibility: () => ({
    isVisible: mockJsonRpcPanelVisible,
    toggle: vi.fn(),
  }),
}));

vi.mock("@/hooks/useProjects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useProjects")>();
  return {
    ...actual,
    useProjectServers: () => ({
      servers: mockViewProjectServers,
      serversRecord: Object.fromEntries(
        (mockViewProjectServers ?? []).map((server) => [server.name, server])
      ),
    }),
    useServerMutations: () => ({
      moveServerToProject: mockMoveServerToProject,
    }),
    useProjectQueries: () => ({
      allProjects: undefined,
      projects: [],
      sortedProjects: [],
      isLoading: false,
      hasProjects: false,
      hasAnyProjects: false,
    }),
  };
});

vi.mock("@/hooks/useViews", () => ({
  useProjectServers: () => ({
    servers: mockViewProjectServers,
    serversByName: new Map(
      (mockViewProjectServers ?? []).map((server) => [server.name, server._id])
    ),
    serversById: new Map(
      (mockViewProjectServers ?? []).map((server) => [server._id, server.name])
    ),
    isLoading: false,
  }),
}));

vi.mock("../connection/ServerConnectionCard", () => ({
  ServerConnectionCard: ({
    server,
    onReconnect,
    onOpenDetailModal,
    moveTargets,
    onMoveToProject,
    isMovingToProject,
  }: {
    server: ServerWithName;
    onReconnect?: (
      serverName: string,
      options?: {
        forceOAuthFlow?: boolean;
        allowInteractiveOAuthFlow?: boolean;
      }
    ) => Promise<void>;
    onOpenDetailModal?: (server: ServerWithName, defaultTab: string) => void;
    moveTargets?: Array<{ id: string; name: string }>;
    onMoveToProject?: (serverName: string, targetProjectId: string) => void;
    isMovingToProject?: boolean;
  }) => (
    <div>
      <button onClick={() => onOpenDetailModal?.(server, "configuration")}>
        Open {server.name}
      </button>
      <button onClick={() => void onReconnect?.(server.name)}>
        Reconnect {server.name}
      </button>
      {moveTargets?.map((target) => (
        <button
          key={target.id}
          onClick={() => onMoveToProject?.(server.name, target.id)}
        >
          Move {server.name} to {target.name}
        </button>
      ))}
      {isMovingToProject ? <span>Moving {server.name}</span> : null}
      <div data-testid={`server-card-${server.name}`}>
        {server.name}:{server.connectionStatus}
      </div>
    </div>
  ),
}));

vi.mock("../server-canvas/ServerCanvasPage", () => ({
  ServerCanvasPage: ({
    server,
    projectId,
    hostedServerId,
    onBack,
  }: {
    server: ServerWithName;
    projectId: string;
    hostedServerId: string;
    onBack: () => void;
  }) => (
    <div data-testid="server-canvas-page">
      {server.name}:{projectId}:{hostedServerId}
      <button onClick={onBack}>Back to servers</button>
    </div>
  ),
}));

vi.mock("../connection/ServerDetailModal", () => ({
  ServerDetailModal: ({
    isOpen,
    server,
    plugin,
    defaultTab,
    onSubmit,
    onClose,
    extensionSettingsScope,
  }: {
    isOpen: boolean;
    server: ServerWithName;
    plugin?: { pluginId: string; serverName: string };
    defaultTab: string;
    extensionSettingsScope?: unknown;
    onSubmit: (
      formData: ServerFormData,
      originalServerName: string
    ) => Promise<ServerUpdateResult>;
    onClose: () => void;
  }) =>
    isOpen && plugin ? (
      <div role="dialog" data-testid="plugin-server-modal">
        {plugin.serverName}
        <button onClick={onClose}>Close Modal</button>
      </div>
    ) : isOpen ? (
      <div role="dialog">
        <div data-testid="modal-server-name">{server.name}</div>
        <div data-testid="modal-connection-status">
          {server.connectionStatus}
        </div>
        <div data-testid="modal-default-tab">{defaultTab}</div>
        <div data-testid="modal-settings-scope">
          {extensionSettingsScope ? "settings" : "none"}
        </div>
        <button
          onClick={() =>
            void onSubmit(
              {
                name: server.name,
                type: "stdio",
                command: "npx",
                args: ["-y", "@modelcontextprotocol/server-test"],
              },
              server.name
            )
          }
        >
          Save Same
        </button>
        <button
          onClick={() =>
            void onSubmit(
              {
                name: "renamed-server",
                type: "stdio",
                command: "npx",
                args: ["-y", "@modelcontextprotocol/server-test"],
              },
              server.name
            )
          }
        >
          Save Rename
        </button>
        <button onClick={onClose}>Close Modal</button>
      </div>
    ) : null,
}));

vi.mock("../connection/AddServerModal", () => ({
  AddServerModal: () => null,
}));

vi.mock("../connection/JsonImportModal", () => ({
  JsonImportModal: ({ onImport }: { onImport: (servers: ServerFormData[]) => void }) => (
    <button onClick={() => onImport([
      { name: "Imported-X", type: "http", url: "https://example.com/mcp" },
      { name: "Imported-Y", type: "http", url: "https://example.com/mcp" },
    ])}>Import Fixtures</button>
  ),
}));

vi.mock("../project/ProjectShareButton", () => ({
  ProjectShareButton: () => null,
}));

vi.mock("../project/ProjectMembersFacepile", () => ({
  ProjectMembersFacepile: () => null,
}));

vi.mock("../logger-view", () => ({
  LoggerView: (props: {
    serverIds?: string[];
    sinceTimestamp?: number;
    onClose?: () => void;
  }) => {
    mockLoggerView(props);
    return <div data-testid="logger-view-stub" />;
  },
}));

vi.mock("../ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ResizablePanel: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ResizableHandle: () => null,
}));

vi.mock("../ui/collapsed-panel-strip", () => ({
  CollapsedPanelStrip: () => null,
}));

vi.mock("@mcpjam/design-system/skeleton", () => ({
  Skeleton: () => <div>Skeleton</div>,
}));

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  closestCenter: vi.fn(),
  PointerSensor: class PointerSensor {},
  useSensor: vi.fn().mockReturnValue({}),
  useSensors: vi.fn().mockReturnValue([]),
  DragOverlay: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@dnd-kit/sortable", () => ({
  arrayMove: (items: string[]) => items,
  SortableContext: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  useSortable: () => ({
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
  rectSortingStrategy: {},
}));

vi.mock("@dnd-kit/utilities", () => ({
  CSS: {
    Translate: {
      toString: () => "",
    },
  },
}));

import { ServersTab } from "../ServersTab";

function createServer(overrides: Partial<ServerWithName> = {}): ServerWithName {
  return {
    name: "test-server",
    config: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-test"],
    },
    lastConnectionTime: new Date(),
    connectionStatus: "connected",
    retryCount: 0,
    enabled: true,
    useOAuth: false,
    ...overrides,
  };
}

function createProject(servers: Record<string, ServerWithName>): Project {
  return {
    id: "project-1",
    name: "Project",
    servers,
    createdAt: new Date(),
    updatedAt: new Date(),
    isDefault: true,
  };
}

describe("ServersTab shared detail modal", () => {
  const server = createServer();
  const projectServers = { [server.name]: server };
  const projects = {
    "project-1": createProject(projectServers),
  };

  const defaultProps = {
    projectServers,
    onConnect: vi.fn(),
    onDisconnect: vi.fn(),
    onCancelSignIn: vi.fn(),
    onReconnect: vi.fn().mockResolvedValue(undefined),
    onUpdate: vi.fn().mockResolvedValue({
      ok: true,
      serverName: "test-server",
    }),
    onRemove: vi.fn(),
    onSaveServerConfig: vi.fn().mockResolvedValue(true),
    projects,
    activeProjectId: "project-1",
    organizationId: "org-1",
    isBillingContextPending: false,
    onSwitchProject: vi.fn(),
    onCreateProject: vi.fn().mockResolvedValue("project-2"),
    onUpdateProject: vi.fn(),
    onDeleteProject: vi.fn(),
    isLoadingProjects: false,
    onProjectShared: vi.fn(),
    onLeaveProject: vi.fn(),
    isRegistryEnabled: true,
    onNavigateToRegistry: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    mockIsAuthenticated = false;
    mockCatalogCards = [];
    mockRegistryLoading = false;
    mockJsonRpcPanelVisible = false;
    mockViewProjectServers = undefined;
    mockMoveServerToProject.mockReset();
    mockLoggerView.mockReset();
    mockUseProjectBillingGate.mockImplementation(
      ({
        organizationId,
        gate,
      }: {
        organizationId: string | null;
        gate: unknown;
      }) => ({
        organizationId,
        gate,
        decision: null,
        currentPlan: "team",
        upgradePlan: null,
        canManageBilling: true,
        isLoading: false,
        isDenied: false,
        denialMessage: null,
      })
    );
    mockConnectRegistry.mockReset();
    mockConnectRegistry.mockImplementation(async (server) => {
      defaultProps.onConnect({
        name: getRegistryServerName(server),
        type: server.transport.transportType,
        url: server.transport.url,
        useOAuth: server.transport.useOAuth,
        oauthScopes: server.transport.oauthScopes,
        oauthCredentialKey: server.transport.oauthCredentialKey,
        registryServerId: server._id,
      });
    });
  });

  it("opens the shared modal from a server card on configuration", () => {
    render(<ServersTab {...defaultProps} />);

    fireEvent.click(screen.getByText("Open test-server"));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("modal-server-name")).toHaveTextContent(
      "test-server"
    );
    expect(screen.getByTestId("modal-default-tab")).toHaveTextContent(
      "configuration"
    );
  });

  it("suspends route-level auto-connect while onboarding is open", () => {
    render(<ServersTab {...defaultProps} suspendAutoConnect />);

    expect(mockUseAutoConnectProjectServers).toHaveBeenCalledWith(
      expect.objectContaining({ suspendAutoConnect: true }),
    );
  });

  it("moves a server through the backend action and then removes it locally", async () => {
    mockIsAuthenticated = true;
    mockViewProjectServers = [
      {
        _id: "server-source-1",
        projectId: "shared-source",
        name: "test-server",
        enabled: true,
        transportType: "stdio",
        command: "npx",
        args: ["server.js"],
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    mockMoveServerToProject.mockResolvedValue({ serverId: "server-target-1" });
    const onDisconnect = vi.fn().mockResolvedValue(undefined);
    const onRemove = vi.fn().mockResolvedValue(undefined);

    render(
      <ServersTab
        {...defaultProps}
        onDisconnect={onDisconnect}
        onRemove={onRemove}
        projects={{
          "project-1": {
            ...createProject(projectServers),
            id: "project-1",
            sharedProjectId: "shared-source",
            organizationId: "org-1",
          },
          "project-2": {
            ...createProject({}),
            id: "project-2",
            name: "Target project",
            sharedProjectId: "shared-target",
            organizationId: "org-1",
            isDefault: false,
          },
        }}
      />
    );

    fireEvent.click(screen.getByText("Move test-server to Target project"));

    await waitFor(() => {
      expect(mockMoveServerToProject).toHaveBeenCalledWith({
        serverId: "server-source-1",
        targetProjectId: "shared-target",
      });
    });
    await waitFor(() => {
      expect(onDisconnect).toHaveBeenCalledWith("test-server");
      expect(onRemove).toHaveBeenCalledWith("test-server");
    });
  });

  it("does not remove the local server when the backend move fails", async () => {
    mockIsAuthenticated = true;
    mockViewProjectServers = [
      {
        _id: "server-source-1",
        projectId: "shared-source",
        name: "test-server",
        enabled: true,
        transportType: "stdio",
        command: "npx",
        args: ["server.js"],
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    mockMoveServerToProject.mockRejectedValue(
      new Error('Target project already has a server named "test-server"')
    );
    const onDisconnect = vi.fn().mockResolvedValue(undefined);
    const onRemove = vi.fn().mockResolvedValue(undefined);
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      render(
        <ServersTab
          {...defaultProps}
          onDisconnect={onDisconnect}
          onRemove={onRemove}
          projects={{
            "project-1": {
              ...createProject(projectServers),
              id: "project-1",
              sharedProjectId: "shared-source",
              organizationId: "org-1",
            },
            "project-2": {
              ...createProject({}),
              id: "project-2",
              name: "Target project",
              sharedProjectId: "shared-target",
              organizationId: "org-1",
              isDefault: false,
            },
          }}
        />
      );

      fireEvent.click(screen.getByText("Move test-server to Target project"));

      await waitFor(() => {
        expect(mockMoveServerToProject).toHaveBeenCalledWith({
          serverId: "server-source-1",
          targetProjectId: "shared-target",
        });
      });
      expect(onDisconnect).not.toHaveBeenCalled();
      expect(onRemove).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("shows a full-tab loading state while billing context is pending", () => {
    render(<ServersTab {...defaultProps} isBillingContextPending={true} />);

    expect(screen.getByTestId("servers-loading-skeleton")).toBeInTheDocument();
    expect(screen.queryByText("Add Server")).not.toBeInTheDocument();
    expect(mockUseProjectBillingGate).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: null,
        organizationId: null,
      })
    );
  });

  it("the addServer command is denied while billing is denied", async () => {
    const { executeInspectorCommand } = await import(
      "@/lib/inspector-command-handlers"
    );
    mockUseProjectBillingGate.mockImplementation(() => ({
      organizationId: null,
      gate: null,
      decision: null,
      currentPlan: "free",
      upgradePlan: "team",
      canManageBilling: true,
      isLoading: false,
      isDenied: true,
      denialMessage: "Upgrade required to add more servers",
    }));
    render(<ServersTab {...defaultProps} />);

    // The command path must honor the SAME gate the visible Add button does —
    // a chat command can't do what the disabled button can't.
    const res = await executeInspectorCommand({
      id: "c1",
      type: "addServer",
      payload: { draft: { name: "x", url: "https://e.com/mcp" } },
    });
    expect(res.status).toBe("error");
    expect((res as any).error.message).toContain("Upgrade required");
    expect(defaultProps.onSaveServerConfig).not.toHaveBeenCalled();
  });

  it("the addServer command is denied while the app is still bootstrapping", async () => {
    mockUseAppReady.mockReturnValue({
      status: "bootstrapping",
      projectId: "ws_local",
    });
    mockUseAppReadyMessage.mockReturnValue("Finishing setup.");
    const { executeInspectorCommand } = await import(
      "@/lib/inspector-command-handlers"
    );
    render(<ServersTab {...defaultProps} />);

    const res = await executeInspectorCommand({
      id: "c2",
      type: "addServer",
      payload: { draft: { name: "x", url: "https://e.com/mcp" } },
    });
    expect(res.status).toBe("error");
    expect((res as any).error.message).toContain("Finishing setup");
    expect(defaultProps.onSaveServerConfig).not.toHaveBeenCalled();

    mockUseAppReady.mockReturnValue({ status: "ready", projectId: "ws_local" });
    mockUseAppReadyMessage.mockReturnValue(null);
  });

  it("renders Add Server actions in the hosts connect header slot when a slot container is provided", () => {
    const slotEl = document.createElement("div");
    document.body.appendChild(slotEl);
    try {
      render(
        <HostsConnectAddServerSlotContext.Provider value={slotEl}>
          <ServersTab {...defaultProps} />
        </HostsConnectAddServerSlotContext.Provider>,
      );

      expect(within(slotEl).getByText("Add Server")).toBeInTheDocument();
      expect(screen.getAllByText("Add Server")).toHaveLength(1);
    } finally {
      document.body.removeChild(slotEl);
    }
  });

  it("shows a no-project state when there is no selected project", () => {
    render(
      <ServersTab
        {...defaultProps}
        projects={{}}
        activeProjectId="none"
        projectServers={{}}
      />
    );

    expect(screen.getByTestId("servers-no-project")).toBeInTheDocument();
    expect(screen.queryByText("Add Your First Server")).not.toBeInTheDocument();
  });

  it("shows an existing pending dashboard OAuth server as connecting", () => {
    const pendingServer = createServer({
      name: "demo-server",
      connectionStatus: "disconnected",
      enabled: false,
    });

    render(
      <ServersTab
        {...defaultProps}
        projectServers={{ "demo-server": pendingServer }}
        projects={{
          "project-1": createProject({ "demo-server": pendingServer }),
        }}
        pendingDashboardOAuth={{
          serverName: "demo-server",
          serverUrl: "https://example.com/mcp",
          startedAt: Date.now(),
        }}
      />
    );

    expect(screen.getByTestId("server-card-demo-server")).toHaveTextContent(
      "demo-server:connecting"
    );
  });

  it("scopes the logger panel to the reconnect target server", async () => {
    mockJsonRpcPanelVisible = true;

    const linearServer = createServer({ name: "linear" });
    const asanaServer = createServer({ name: "asana" });
    const projectServers = {
      linear: linearServer,
      asana: asanaServer,
    };

    render(
      <ServersTab
        {...defaultProps}
        projectServers={projectServers}
        projects={{
          "project-1": createProject(projectServers),
        }}
      />
    );

    expect(mockLoggerView).toHaveBeenLastCalledWith(
      expect.objectContaining({
        serverIds: undefined,
      })
    );

    fireEvent.click(screen.getByText("Reconnect linear"));

    await waitFor(() => {
      expect(defaultProps.onReconnect).toHaveBeenCalledWith(
        "linear",
        undefined
      );
    });

    expect(mockLoggerView).toHaveBeenLastCalledWith(
      expect.objectContaining({
        serverIds: ["linear"],
        sinceTimestamp: expect.any(Number),
      })
    );
  });

  it("preserves explicit logger focus across remounts and does not widen it to other pending servers", async () => {
    mockJsonRpcPanelVisible = true;

    const linearServer = createServer({ name: "linear" });
    const asanaServer = createServer({ name: "asana" });
    const initialServers = {
      linear: linearServer,
      asana: asanaServer,
    };

    const firstRender = render(
      <ServersTab
        {...defaultProps}
        projectServers={initialServers}
        projects={{
          "project-1": createProject(initialServers),
        }}
      />
    );

    fireEvent.click(screen.getByText("Reconnect linear"));

    await waitFor(() => {
      expect(defaultProps.onReconnect).toHaveBeenCalledWith(
        "linear",
        undefined
      );
    });

    const focusedLoggerProps = mockLoggerView.mock.lastCall?.[0] as
      | {
          serverIds?: string[];
          sinceTimestamp?: number;
        }
      | undefined;
    expect(focusedLoggerProps?.serverIds).toEqual(["linear"]);
    expect(focusedLoggerProps?.sinceTimestamp).toEqual(expect.any(Number));

    firstRender.unmount();
    mockLoggerView.mockReset();

    const remountedServers = {
      linear: createServer({ name: "linear" }),
      asana: createServer({ name: "asana", connectionStatus: "connecting" }),
    };

    render(
      <ServersTab
        {...defaultProps}
        projectServers={remountedServers}
        projects={{
          "project-1": createProject(remountedServers),
        }}
      />
    );

    expect(mockLoggerView).toHaveBeenLastCalledWith(
      expect.objectContaining({
        serverIds: ["linear"],
        sinceTimestamp: focusedLoggerProps?.sinceTimestamp,
      })
    );
  });

  it("keeps persisted logger focus until the matching hosted project hydrates", async () => {
    mockJsonRpcPanelVisible = true;
    const persistedSinceTimestamp = Date.now();

    const asanaServer = createServer({ name: "asana" });
    const projectOne = createProject({ asana: asanaServer });
    const projectTwo = {
      ...createProject({ asana: asanaServer }),
      id: "project-2",
      name: "Hosted Project",
    };

    sessionStorage.setItem(
      "mcp-server-logger-focus",
      JSON.stringify({
        projectId: "project-2",
        serverName: "asana",
        sinceTimestamp: persistedSinceTimestamp,
      })
    );

    const { rerender } = render(
      <ServersTab
        {...defaultProps}
        activeProjectId="project-1"
        projectServers={{ asana: asanaServer }}
        projects={{
          "project-1": projectOne,
          "project-2": projectTwo,
        }}
      />
    );

    expect(sessionStorage.getItem("mcp-server-logger-focus")).toContain(
      '"projectId":"project-2"'
    );

    rerender(
      <ServersTab
        {...defaultProps}
        activeProjectId="project-2"
        projectServers={{ asana: asanaServer }}
        projects={{
          "project-1": projectOne,
          "project-2": projectTwo,
        }}
      />
    );

    await waitFor(() => {
      expect(mockLoggerView).toHaveBeenLastCalledWith(
        expect.objectContaining({
          serverIds: ["asana"],
          sinceTimestamp: persistedSinceTimestamp,
        })
      );
    });
  });

  it("keeps the shared modal open after saving without a rename", async () => {
    render(<ServersTab {...defaultProps} />);

    fireEvent.click(screen.getByText("Open test-server"));
    fireEvent.click(screen.getByText("Save Same"));

    await waitFor(() => {
      expect(defaultProps.onUpdate).toHaveBeenCalledWith(
        "test-server",
        expect.objectContaining({ name: "test-server" })
      );
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("modal-server-name")).toHaveTextContent(
      "test-server"
    );
  });

  it("keeps the shared modal open with the latest connection state after save churn", async () => {
    function TestHarness() {
      const [servers, setServers] = useState(projectServers);

      const onUpdate = vi.fn().mockImplementation(async () => {
        setServers({
          "test-server": createServer({
            connectionStatus: "connecting",
          }),
        });
        await Promise.resolve();
        setServers({});

        return {
          ok: true,
          serverName: "test-server",
        } satisfies ServerUpdateResult;
      });

      return (
        <ServersTab
          {...defaultProps}
          projectServers={servers}
          projects={{
            "project-1": createProject(servers),
          }}
          onUpdate={onUpdate}
        />
      );
    }

    render(<TestHarness />);

    fireEvent.click(screen.getByText("Open test-server"));
    fireEvent.click(screen.getByText("Save Same"));

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByTestId("modal-connection-status")).toHaveTextContent(
        "connecting"
      );
    });
  });

  it("keeps the shared modal open and retargets it after a rename", async () => {
    const onUpdate = vi.fn().mockResolvedValue({
      ok: true,
      serverName: "renamed-server",
    });

    const view = render(<ServersTab {...defaultProps} onUpdate={onUpdate} />);

    fireEvent.click(screen.getByText("Open test-server"));
    fireEvent.click(screen.getByText("Save Rename"));

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith(
        "test-server",
        expect.objectContaining({ name: "renamed-server" })
      );
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("modal-server-name")).toHaveTextContent(
      "renamed-server"
    );
    const renamed = { "renamed-server": createServer({ name: "renamed-server" }) };
    view.rerender(<ServersTab {...defaultProps} onUpdate={onUpdate} projectServers={renamed} projects={{ "project-1": createProject(renamed) }} />);
  });

  it("retains the original modal name and card order on a refused rename", async () => {
    const onUpdate = vi.fn().mockResolvedValue({ ok: false, serverName: "test-server" });
    render(<ServersTab {...defaultProps} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByText("Open test-server"));
    fireEvent.click(screen.getByText("Save Rename"));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledOnce());
    expect(screen.getByTestId("modal-server-name")).toHaveTextContent("test-server");
    expect(JSON.parse(localStorage.getItem("mcp-server-order")!)["project-1"]).toEqual(["test-server"]);
  });

  it("wires JSON import intent before independent saves and retains catalog group order", async () => {
    const callbacks = new Map<string, (() => void) | undefined>();
    const onConnect = vi.fn((_form: ServerFormData, options?: { onConfigSaved?: () => void }) => {
      return new Promise<void>((resolve) => callbacks.set(_form.name, () => {
        options?.onConfigSaved?.();
        resolve();
      }));
    });
    const view = render(<ServersTab {...defaultProps} onConnect={onConnect} />);
    fireEvent.click(screen.getByText("Import Fixtures"));
    expect(onConnect).toHaveBeenCalledTimes(2);
    // Catalog delivery can lag the confirmed save and can arrive out of order.
    await waitFor(() => expect(callbacks.get("Imported-Y")).toBeTypeOf("function"));
    await act(async () => {
      callbacks.get("Imported-Y")!();
      callbacks.get("Imported-X")!();
    });
    const withY = { ...projectServers, "Imported-Y": createServer({ name: "Imported-Y" }) };
    view.rerender(<ServersTab {...defaultProps} onConnect={onConnect} projectServers={withY} projects={{ "project-1": createProject(withY) }} />);
    expect(screen.getAllByTestId(/^server-card-/).map((card) => card.dataset.testid)).toEqual(["server-card-Imported-Y", "server-card-test-server"]);
    const complete = { ...projectServers, "Imported-X": createServer({ name: "Imported-X" }), "Imported-Y": withY["Imported-Y"] };
    view.rerender(<ServersTab {...defaultProps} onConnect={onConnect} projectServers={complete} projects={{ "project-1": createProject(complete) }} />);
    expect(screen.getAllByTestId(/^server-card-/).map((card) => card.dataset.testid)).toEqual(["server-card-Imported-X", "server-card-Imported-Y", "server-card-test-server"]);
  });

  it("reopens the shared modal on configuration after returning from OAuth", async () => {
    writeOpenServerDetailModalState("test-server");
    captureServerDetailModalOAuthResume("test-server");

    render(<ServersTab {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByTestId("modal-server-name")).toHaveTextContent(
        "test-server"
      );
      expect(screen.getByTestId("modal-default-tab")).toHaveTextContent(
        "configuration"
      );
    });
    expect(
      localStorage.getItem("mcp-server-detail-modal-oauth-resume")
    ).toBeNull();
  });

  it("closes the shared modal only through explicit close actions", () => {
    render(<ServersTab {...defaultProps} />);

    fireEvent.click(screen.getByText("Open test-server"));
    fireEvent.click(screen.getByText("Close Modal"));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders Quick Connect module helper copy and Browse Registry in the section header", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];

    render(<ServersTab {...defaultProps} projectServers={{}} />);

    expect(screen.getByText("Quick Connect")).toBeInTheDocument();
    expect(
      screen.getByTestId("servers-quick-connect-browse-registry")
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("servers-quick-connect-mini-card")
    ).toBeInTheDocument();
  });

  it("keeps quick connect visible after clicking a quick connect server", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];

    render(<ServersTab {...defaultProps} projectServers={{}} />);

    fireEvent.click(screen.getByRole("button", { name: "Connect Linear" }));

    expect(defaultProps.onConnect).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Linear",
        type: "http",
        url: "https://mcp.linear.app/mcp",
        useOAuth: true,
        registryServerId: "linear-1",
      })
    );
    expect(screen.getByText("Quick Connect")).toBeInTheDocument();
    expect(screen.getByText("Connecting Linear...")).toBeInTheDocument();
    expect(screen.getAllByText("Authorizing...").length).toBeGreaterThanOrEqual(
      1
    );
    expect(
      screen.getByRole("button", { name: "Connect Linear" })
    ).toBeDisabled();
  });

  it.each([
    ["user_server", false],
    ["mcpjam", true],
  ] as const)(
    "handles %s quick-connect errors without losing the toast",
    async (origin, reported) => {
      mockIsAuthenticated = true;
      mockCatalogCards = [createLinearCatalogCard()];
      const error = Object.assign(new Error("Registry connection failed"), {
        normalized: {
          ...describeError(new Error("Registry connection failed")),
          origin,
        },
      });
      mockConnectRegistry.mockRejectedValueOnce(error);
      const showError = vi.spyOn(toast, "error").mockReturnValue("error-toast");
      try {
        render(<ServersTab {...defaultProps} projectServers={{}} />);
        fireEvent.click(screen.getByRole("button", { name: "Connect Linear" }));
        await waitFor(() => expect(showError).toHaveBeenCalledWith(error.message));
        expect(captureException).toHaveBeenCalledTimes(reported ? 1 : 0);
        expect(posthogCaptureException).toHaveBeenCalledTimes(reported ? 1 : 0);
        if (reported) {
          expect(captureException).toHaveBeenCalledWith(
            error,
            expect.objectContaining({
              tags: expect.objectContaining({ source: "registry_quick_connect" }),
            })
          );
        }
        expect(localStorage.getItem("mcp-quick-connect-pending")).toBeNull();
        expect(
          screen.getByRole("button", { name: "Connect Linear" })
        ).toBeEnabled();
      } finally {
        showError.mockRestore();
      }
    }
  );

  it("keeps quick connect visible during oauth-flow after return", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];
    writePendingQuickConnect({
      serverName: "Linear",
      registryServerId: "linear-1",
      displayName: "Linear",
      sourceTab: "servers",
      createdAt: 123,
    });

    render(
      <ServersTab
        {...defaultProps}
        projectServers={{
          Linear: createServer({
            name: "Linear",
            connectionStatus: "oauth-flow",
            useOAuth: true,
          }),
        }}
        projects={{
          "project-1": createProject({
            Linear: createServer({
              name: "Linear",
              connectionStatus: "oauth-flow",
              useOAuth: true,
            }),
          }),
        }}
      />
    );

    expect(screen.getByText("Quick Connect")).toBeInTheDocument();
    expect(screen.getByText("Connecting Linear...")).toBeInTheDocument();
    expect(screen.getAllByText("Authorizing...").length).toBeGreaterThanOrEqual(
      1
    );
    expect(screen.getByTestId("server-card-Linear")).toHaveTextContent(
      "Linear:oauth-flow"
    );
  });

  it("shows finishing setup copy while the pending quick connect is connecting", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];
    writePendingQuickConnect({
      serverName: "Linear",
      registryServerId: "linear-1",
      displayName: "Linear",
      sourceTab: "servers",
      createdAt: 123,
    });

    render(
      <ServersTab
        {...defaultProps}
        projectServers={{
          Linear: createServer({
            name: "Linear",
            connectionStatus: "connecting",
            useOAuth: true,
          }),
        }}
        projects={{
          "project-1": createProject({
            Linear: createServer({
              name: "Linear",
              connectionStatus: "connecting",
              useOAuth: true,
            }),
          }),
        }}
      />
    );

    expect(
      screen.getAllByText("Finishing setup...").length
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId("server-card-Linear")).toHaveTextContent(
      "Linear:connecting"
    );
  });

  it("clears pending quick connect UI once the server is fully connected", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard(), createNotionCatalogCard()];
    writePendingQuickConnect({
      serverName: "Linear",
      registryServerId: "linear-1",
      displayName: "Linear",
      sourceTab: "servers",
      createdAt: 123,
    });

    render(
      <ServersTab
        {...defaultProps}
        projectServers={{
          Linear: createServer({
            name: "Linear",
            connectionStatus: "connected",
            useOAuth: true,
          }),
        }}
        projects={{
          "project-1": createProject({
            Linear: createServer({
              name: "Linear",
              connectionStatus: "connected",
              useOAuth: true,
            }),
          }),
        }}
      />
    );

    expect(screen.queryByText("Connecting Linear...")).not.toBeInTheDocument();
    expect(screen.getByText("Quick Connect")).toBeInTheDocument();
    const mini = screen.getAllByTestId("servers-quick-connect-mini-card");
    expect(mini).toHaveLength(1);
    expect(mini[0]).toHaveTextContent("Notion");
    expect(localStorage.getItem("mcp-quick-connect-pending")).toBeNull();
  });

  it("shows full quick connect with one or two servers and a minimized strip with three or more", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];

    const s1 = createServer({ name: "a" });
    const s2 = createServer({ name: "b" });
    const three = { a: s1, b: s2, c: createServer({ name: "c" }) };

    const { rerender } = render(
      <ServersTab
        {...defaultProps}
        projectServers={{ a: s1 }}
        projects={{
          "project-1": createProject({ a: s1 }),
        }}
      />
    );
    expect(
      screen.getByTestId("servers-quick-connect-section")
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("servers-quick-connect-section")
    ).not.toHaveAttribute("data-minimized", "true");
    expect(
      screen.getByTestId("servers-quick-connect-mini-card")
    ).toBeInTheDocument();

    rerender(
      <ServersTab
        {...defaultProps}
        projectServers={{ a: s1, b: s2 }}
        projects={{
          "project-1": createProject({ a: s1, b: s2 }),
        }}
      />
    );
    expect(
      screen.getByTestId("servers-quick-connect-section")
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("servers-quick-connect-section")
    ).not.toHaveAttribute("data-minimized", "true");
    expect(
      screen.getByTestId("servers-quick-connect-mini-card")
    ).toBeInTheDocument();

    rerender(
      <ServersTab
        {...defaultProps}
        projectServers={three}
        projects={{
          "project-1": createProject(three),
        }}
      />
    );
    const minimized = screen.getByTestId("servers-quick-connect-section");
    expect(minimized).toBeInTheDocument();
    expect(minimized).toHaveAttribute("data-minimized", "true");
    expect(
      screen.getByTestId("servers-quick-connect-mini-cards-toggle")
    ).toHaveTextContent(/Show \(1\)/);
    expect(
      screen.queryByTestId("servers-tab-browse-registry-header-fallback")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("servers-quick-connect-mini-card")
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByTestId("servers-quick-connect-mini-cards-toggle")
    );
    expect(
      screen.getByTestId("servers-quick-connect-mini-card")
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("servers-quick-connect-mini-cards-toggle")
    ).toHaveTextContent(/Hide \(1\)/);
  });

  it("keeps quick connect visible with three or more servers while a quick connect is pending", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];
    writePendingQuickConnect({
      serverName: "Linear",
      registryServerId: "linear-1",
      displayName: "Linear",
      sourceTab: "servers",
      createdAt: 123,
    });

    const s1 = createServer({ name: "a" });
    const s2 = createServer({ name: "b" });
    const s3 = createServer({ name: "c" });
    const three = { a: s1, b: s2, c: s3 };

    render(
      <ServersTab
        {...defaultProps}
        projectServers={{
          ...three,
          Linear: createServer({
            name: "Linear",
            connectionStatus: "oauth-flow",
            useOAuth: true,
          }),
        }}
        projects={{
          "project-1": createProject({
            ...three,
            Linear: createServer({
              name: "Linear",
              connectionStatus: "oauth-flow",
              useOAuth: true,
            }),
          }),
        }}
      />
    );

    expect(
      screen.getByTestId("servers-quick-connect-section")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("servers-tab-browse-registry-header-fallback")
    ).not.toBeInTheDocument();
  });

  it("renders mini-card metadata and read-only star count on the Servers tab", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];

    render(<ServersTab {...defaultProps} projectServers={{}} />);

    expect(screen.getByText("Linear")).toBeInTheDocument();
    expect(screen.getByText("MCPJam")).toBeInTheDocument();
    expect(screen.getByLabelText("Verified publisher")).toBeInTheDocument();
    expect(screen.getByLabelText("42 stars")).toBeInTheDocument();
    expect(
      screen.getByText("Interact with Linear issues.")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /star this server/i })
    ).not.toBeInTheDocument();
  });

  it("renders a compact connect dropdown for dual-type catalog cards", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createDualTypeCatalogCard()];

    render(<ServersTab {...defaultProps} projectServers={{}} />);

    expect(screen.getByTestId("connect-dropdown-trigger")).toBeInTheDocument();
  });

  it("shows quick connect and browse registry for guests when catalog is available", () => {
    mockIsAuthenticated = false;
    mockCatalogCards = [createLinearCatalogCard()];

    const { rerender } = render(
      <ServersTab {...defaultProps} projectServers={{}} />
    );
    expect(
      screen.getByTestId("servers-quick-connect-section")
    ).toBeInTheDocument();

    const s1 = createServer({ name: "a" });
    const s2 = createServer({ name: "b" });
    const s3 = createServer({ name: "c" });
    const three = { a: s1, b: s2, c: s3 };

    rerender(
      <ServersTab
        {...defaultProps}
        projectServers={three}
        projects={{
          "project-1": createProject(three),
        }}
      />
    );

    const minimized = screen.getByTestId("servers-quick-connect-section");
    expect(minimized).toBeInTheDocument();
    expect(minimized).toHaveAttribute("data-minimized", "true");
    expect(
      screen.queryByTestId("servers-tab-browse-registry-header-fallback")
    ).not.toBeInTheDocument();
  });

  it("hides quick connect and browse registry when the registry flag is disabled", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];

    render(
      <ServersTab
        {...defaultProps}
        isRegistryEnabled={false}
        onNavigateToRegistry={undefined}
        projectServers={{}}
      />
    );

    expect(
      screen.queryByTestId("servers-quick-connect-section")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("servers-tab-browse-registry-header-fallback")
    ).not.toBeInTheDocument();
    expect(mockUseRegistryServers).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false,
      })
    );
  });

  it("passes the shared project id to registry queries instead of the local project key", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];

    render(
      <ServersTab
        {...defaultProps}
        projects={{
          "project-1": {
            ...createProject(defaultProps.projectServers),
            sharedProjectId: "ws_shared_123",
          },
        }}
      />
    );

    expect(mockUseRegistryServers).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false,
        projectId: "ws_shared_123",
      })
    );
  });

  it("skips Convex project registry queries when the active project is local-only", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];

    render(
      <ServersTab
        {...defaultProps}
        projects={{
          "project-1": createProject(defaultProps.projectServers),
        }}
      />
    );

    expect(mockUseRegistryServers).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false,
        projectId: null,
      })
    );
  });

  it("excludes single-variant quick connect cards when that server is already in the project", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createLinearCatalogCard()];

    render(
      <ServersTab
        {...defaultProps}
        projectServers={{
          Linear: createServer({ name: "Linear" }),
        }}
        projects={{
          "project-1": createProject({
            Linear: createServer({ name: "Linear" }),
          }),
        }}
      />
    );

    expect(
      screen.queryByTestId("servers-quick-connect-section")
    ).not.toBeInTheDocument();
  });

  it("does not render a Connection Settings entry point", () => {
    render(<ServersTab {...defaultProps} />);

    expect(
      screen.queryByRole("button", { name: /connection settings/i })
    ).not.toBeInTheDocument();
  });

  it("excludes a dual-type quick connect card when any variant is already in the project", () => {
    mockIsAuthenticated = true;
    mockCatalogCards = [createDualTypeCatalogCard()];

    render(
      <ServersTab
        {...defaultProps}
        projectServers={{
          "DualServer (App)": createServer({ name: "DualServer (App)" }),
        }}
        projects={{
          "project-1": createProject({
            "DualServer (App)": createServer({ name: "DualServer (App)" }),
          }),
        }}
      />
    );

    expect(
      screen.queryByTestId("servers-quick-connect-section")
    ).not.toBeInTheDocument();
  });

  describe("ServersTab auto-connect switch", () => {
    const sharedProject = {
      "project-1": {
        ...createProject({}),
        sharedProjectId: "ws_shared_123",
      },
    };
    const catalog = [
      {
        _id: "server-1",
        projectId: "ws_shared_123",
        name: "alpha",
        enabled: true,
        transportType: "http",
        url: "https://alpha.example.com/mcp",
        createdAt: 0,
        updatedAt: 0,
      },
    ];

    beforeEach(() => {
      vi.clearAllMocks();
      localStorage.clear();
      mockIsAuthenticated = true;
      mockViewProjectServers = catalog;
    });

    it("renders for any signed-in member without the project config DTO or admin rights", () => {
      // `useQuery` is stubbed to `undefined` above, so the config DTO never
      // hydrates and no admin check runs — the switch must still be usable.
      render(<ServersTab {...defaultProps} projects={sharedProject} />);
      const toggle = screen.getByRole("switch", {
        name: "Auto-connect servers on this device",
      });
      expect(toggle).not.toBeDisabled();
      expect(toggle).toHaveAttribute("data-state", "unchecked");
    });

    it("stays hidden when the project has no servers to connect", () => {
      mockViewProjectServers = [];
      render(<ServersTab {...defaultProps} projects={sharedProject} />);
      expect(
        screen.queryByRole("switch", {
          name: "Auto-connect servers on this device",
        })
      ).not.toBeInTheDocument();
    });

    it("clears the attempt log when flipped ON so servers connect now", () => {
      localStorage.setItem("mcpjam-auto-connect-servers", "false");
      render(<ServersTab {...defaultProps} projects={sharedProject} />);
      const toggle = screen.getByRole("switch", {
        name: "Auto-connect servers on this device",
      });
      expect(toggle).toHaveAttribute("data-state", "unchecked");

      fireEvent.click(toggle);

      expect(localStorage.getItem("mcpjam-auto-connect-servers")).toBe("true");
      expect(mockResetAutoConnectAttempts).toHaveBeenCalledWith("project-1");
      expect(mockResetAutoConnectAttempts).toHaveBeenCalledWith(
        "ws_shared_123"
      );
    });

    it("does not touch the attempt log when flipped OFF", () => {
      localStorage.setItem("mcpjam-auto-connect-servers", "true");
      render(<ServersTab {...defaultProps} projects={sharedProject} />);
      fireEvent.click(
        screen.getByRole("switch", {
          name: "Auto-connect servers on this device",
        })
      );
      expect(localStorage.getItem("mcpjam-auto-connect-servers")).toBe("false");
      expect(mockResetAutoConnectAttempts).not.toHaveBeenCalled();
    });
  });

  // `projectServerConfig:getConfig` validates `projectId` as
  // `v.id("projects")`. A local UUID in `sharedProjectId` made it reject
  // during render (Sentry CONVEX-HQ, Kestral PLB-47).
  describe("project server config query", () => {
    function renderReady(sharedProjectId: string) {
      mockIsAuthenticated = true;
      render(
        <DbUserReadyProvider isUserReady>
          <ServersTab
            {...defaultProps}
            projects={{
              "project-1": {
                ...createProject({}),
                sharedProjectId,
              },
            }}
          />
        </DbUserReadyProvider>
      );
      return mockUseQuery.mock.calls.filter(
        ([name]) => name === "projectServerConfig:getConfig"
      );
    }

    it("skips it for a local UUID project id", () => {
      const calls = renderReady("c10f759d-0262-4805-b599-0aa7fa1c1cc1");

      expect(calls.length).toBeGreaterThan(0);
      for (const [, args] of calls) expect(args).toBe("skip");
    });

    it("queries it for a Convex project id", () => {
      const calls = renderReady("jh7abc123def456ghi789jk");

      expect(calls.at(-1)?.[1]).toEqual({
        projectId: "jh7abc123def456ghi789jk",
      });
    });
  });
});

describe("ServersTab installed plugins", () => {
  const server = createServer();
  const projectServers = { [server.name]: server };
  const projects = {
    "project-1": {
      ...createProject(projectServers),
      sharedProjectId: "convex-project-1",
    },
  };
  const props = {
    projectServers,
    onConnect: vi.fn(),
    onDisconnect: vi.fn(),
    onCancelSignIn: vi.fn(),
    onReconnect: vi.fn().mockResolvedValue(undefined),
    onUpdate: vi.fn(),
    onRemove: vi.fn(),
    onSaveServerConfig: vi.fn().mockResolvedValue(true),
    projects,
    activeProjectId: "project-1",
    organizationId: "org-1",
    isBillingContextPending: false,
    isLoadingProjects: false,
  };
  const plugin = {
    pluginId: "pl_bits",
    projectId: "convex-project-1",
    name: "bits-and-bolts",
    displayName: "Bits & Bolts",
    enabled: true,
    activeVersionId: "pv_1",
    createdAt: 1,
    updatedAt: 1,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockEnabledFlags.clear();
    mockEnabledFlags.add("plugins-enabled");
    mockIsAuthenticated = true;
    mockViewProjectServers = undefined;
    mockUseProjectBillingGate.mockImplementation(() => ({
      decision: null,
      isLoading: false,
      isDenied: false,
      denialMessage: null,
    }));
    mockUseQuery.mockImplementation((name: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      switch (name) {
        case "plugins:listProjectPlugins":
          return [plugin];
        case "plugins:getPluginVersion":
          return {
            pluginVersionId: "pv_1",
            servers: [
              {
                componentId: "c_1",
                componentKey: "server:cad",
                declaredName: "cad",
                placement: "remote",
                authenticationPolicy: "on_install",
                materializedServerId: "s_cad",
              },
            ],
            skills: [],
          };
        case "plugins:resolveActivePlugins":
          return {
            enabled: true,
            plugins: [
              {
                pluginId: "pl_bits",
                pluginVersionId: "pv_1",
                name: "bits-and-bolts",
                displayName: "Bits & Bolts",
                status: "active",
                servers: [],
                skills: [],
              },
            ],
          };
        default:
          return undefined;
      }
    });
  });

  afterAll(() => {
    mockEnabledFlags.clear();
    mockUseQuery.mockImplementation(() => undefined);
  });

  it("renders a plugin's server as a server card beside the project's own", () => {
    render(<ServersTab {...props} />);

    const card = screen.getByTestId("plugin-server-card");
    expect(card).toHaveTextContent("cad");
    expect(card).toHaveTextContent("from Bits & Bolts");
    expect(screen.getByTestId("plugin-server-status")).toHaveTextContent(
      "Active"
    );
    // The plugin group card is gone.
    expect(screen.queryByTestId("plugins-section")).toBeNull();

    fireEvent.click(card);
    expect(screen.getByTestId("plugin-server-modal")).toHaveTextContent("cad");
  });

  it("opens the first server's Settings from a plugin permalink", () => {
    render(<ServersTab {...props} routePluginId="pl_bits" />);
    expect(screen.getByTestId("plugin-server-modal")).toHaveTextContent("cad");
  });

  it("keeps a plugin's Settings modal with the server canvas on", () => {
    mockEnabledFlags.add("server-canvas");
    render(<ServersTab {...props} routePluginId="pl_bits" />);
    expect(screen.getByTestId("plugin-server-modal")).toHaveTextContent("cad");
    expect(screen.queryByTestId("server-canvas-page")).toBeNull();
  });

  it("says a permalinked plugin that is gone is not available", () => {
    render(<ServersTab {...props} routePluginId="pl_gone" />);
    expect(
      screen.getByTestId("plugin-permalink-unavailable")
    ).toBeInTheDocument();
    expect(screen.queryByTestId("plugin-server-modal")).toBeNull();
  });

  it("keeps an installed plugin with no active version reachable, even with no other servers", () => {
    const installOnly = { ...plugin, activeVersionId: undefined };
    mockUseQuery.mockImplementation((name: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      switch (name) {
        case "plugins:listProjectPlugins":
          return [installOnly];
        case "plugins:resolveActivePlugins":
          return {
            enabled: true,
            plugins: [
              {
                pluginId: "pl_bits",
                pluginVersionId: null,
                name: "bits-and-bolts",
                displayName: "Bits & Bolts",
                status: "skipped",
                reason: "no_active_version",
                servers: [],
                skills: [],
              },
            ],
          };
        default:
          return undefined;
      }
    });
    render(<ServersTab {...props} projectServers={{}} />);

    expect(screen.queryByTestId("plugin-server-card")).toBeNull();
    const card = screen.getByTestId("plugin-card");
    expect(card).toHaveTextContent("Bits & Bolts");
    expect(screen.getByTestId("plugin-server-status")).toHaveTextContent(
      "Not activated"
    );

    // Its Settings: where a version is activated or the plugin uninstalled.
    fireEvent.click(card);
    expect(screen.getByTestId("plugin-server-modal")).toHaveTextContent(
      "Bits & Bolts"
    );
  });

  it("shows no plugin cards outside the plugins rollout", () => {
    mockEnabledFlags.clear();
    render(<ServersTab {...props} />);
    expect(screen.queryByTestId("plugin-server-card")).toBeNull();
  });
});

describe("ServersTab server canvas route", () => {
  const server = createServer();
  const local = createServer({ name: "local-only" });
  const projectServers = { [server.name]: server, [local.name]: local };
  const props = {
    projectServers,
    onConnect: vi.fn(),
    onDisconnect: vi.fn(),
    onCancelSignIn: vi.fn(),
    onReconnect: vi.fn().mockResolvedValue(undefined),
    onUpdate: vi.fn(),
    onRemove: vi.fn(),
    onSaveServerConfig: vi.fn().mockResolvedValue(true),
    projects: {
      "project-1": {
        ...createProject(projectServers),
        sharedProjectId: "convex-project-1",
      },
    },
    activeProjectId: "project-1",
    organizationId: "org-1",
    isBillingContextPending: false,
    isLoadingProjects: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/servers");
    mockEnabledFlags.clear();
    mockIsAuthenticated = true;
    mockViewProjectServers = [{ _id: "srv_1", name: "test-server" }];
    mockUseQuery.mockImplementation(() => undefined);
    mockUseProjectBillingGate.mockImplementation(() => ({
      decision: null,
      isLoading: false,
      isDenied: false,
      denialMessage: null,
    }));
  });

  afterAll(() => {
    mockEnabledFlags.clear();
    mockViewProjectServers = undefined;
  });

  it("opens the modal from /servers/:serverId while the flag is off", () => {
    render(<ServersTab {...props} routeServerId="srv_1" />);
    expect(screen.getByTestId("modal-server-name")).toHaveTextContent(
      "test-server"
    );
    expect(screen.queryByTestId("server-canvas-page")).toBeNull();
  });

  it("renders the canvas page for /servers/:serverId with the flag on", () => {
    mockEnabledFlags.add("server-canvas");
    render(<ServersTab {...props} routeServerId="srv_1" />);
    expect(screen.getByTestId("server-canvas-page")).toHaveTextContent(
      "test-server:convex-project-1:srv_1"
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Open test-server")).toBeNull();
  });

  it("keeps the list and its notice for a permalink to a gone server", () => {
    mockEnabledFlags.add("server-canvas");
    render(<ServersTab {...props} routeServerId="srv_gone" />);
    expect(screen.getByTestId("permalink-unavailable")).toBeInTheDocument();
    expect(screen.queryByTestId("server-canvas-page")).toBeNull();
  });

  it("waits for the permalink to resolve instead of flashing the list", () => {
    mockEnabledFlags.add("server-canvas");
    mockViewProjectServers = undefined;
    render(<ServersTab {...props} routeServerId="srv_1" />);
    expect(screen.queryByText("Open test-server")).toBeNull();
    expect(screen.queryByTestId("server-canvas-page")).toBeNull();
  });

  it("opens a project server's page from its card with the flag on", () => {
    mockEnabledFlags.add("server-canvas");
    render(<ServersTab {...props} />);
    fireEvent.click(screen.getByText("Open test-server"));
    expect(window.location.pathname).toBe("/servers/srv_1");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("still opens the modal for a server not saved to the project", () => {
    mockEnabledFlags.add("server-canvas");
    render(<ServersTab {...props} />);
    fireEvent.click(screen.getByText("Open local-only"));
    expect(screen.getByTestId("modal-server-name")).toHaveTextContent(
      "local-only"
    );
    expect(window.location.pathname).toBe("/servers");
  });

  it("opens the modal from a card with the flag off", () => {
    render(<ServersTab {...props} />);
    fireEvent.click(screen.getByText("Open test-server"));
    expect(screen.getByTestId("modal-server-name")).toHaveTextContent(
      "test-server"
    );
    expect(window.location.pathname).toBe("/servers");
  });

  it("leaves an OAuth return to the canvas page instead of reopening the modal", () => {
    mockEnabledFlags.add("server-canvas");
    writeOpenServerDetailModalState("test-server");
    captureServerDetailModalOAuthResume("test-server");
    render(<ServersTab {...props} routeServerId="srv_1" />);
    expect(screen.getByTestId("server-canvas-page")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes the modal a route opened before the flag turned on", () => {
    const { rerender } = render(
      <ServersTab {...props} routeServerId="srv_1" />
    );
    expect(screen.getByTestId("modal-server-name")).toHaveTextContent(
      "test-server"
    );

    mockEnabledFlags.add("server-canvas");
    rerender(<ServersTab {...props} routeServerId="srv_1" />);
    expect(screen.getByTestId("server-canvas-page")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes the modal an OAuth return reopened before the flag turned on", () => {
    writeOpenServerDetailModalState("test-server");
    captureServerDetailModalOAuthResume("test-server");
    const { rerender } = render(
      <ServersTab {...props} routeServerId="srv_1" />
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    mockEnabledFlags.add("server-canvas");
    rerender(<ServersTab {...props} routeServerId="srv_1" />);
    expect(screen.getByTestId("server-canvas-page")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    // The marker is spent, so going back to the list does not reopen it.
    expect(readServerDetailModalOAuthResume()).toBeNull();
  });

  it("goes back to the server list from the page", () => {
    mockEnabledFlags.add("server-canvas");
    window.history.replaceState({}, "", "/servers/srv_1");
    render(<ServersTab {...props} routeServerId="srv_1" />);
    fireEvent.click(screen.getByText("Back to servers"));
    expect(window.location.pathname).toBe("/servers");
  });
});

describe("ServersTab plugin Settings access", () => {
  const server = createServer();
  const projectServers = { [server.name]: server };
  const props = {
    projectServers,
    onConnect: vi.fn(),
    onDisconnect: vi.fn(),
    onReconnect: vi.fn().mockResolvedValue(undefined),
    onUpdate: vi.fn(),
    onRemove: vi.fn(),
    onSaveServerConfig: vi.fn().mockResolvedValue(true),
    projects: {
      "project-1": {
        ...createProject(projectServers),
        sharedProjectId: "convex-project-1",
      },
    },
    activeProjectId: "project-1",
    organizationId: "org-1",
    isBillingContextPending: false,
    isLoadingProjects: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/servers");
    mockEnabledFlags.clear();
    mockEnabledFlags.add("plugin-extensions-enabled");
    mockIsAuthenticated = true;
    mockViewProjectServers = [{ _id: "srv_1", name: "test-server" }];
    mockUseQuery.mockImplementation(() => undefined);
    mockUseProjectBillingGate.mockImplementation(() => ({
      decision: null,
      isLoading: false,
      isDenied: false,
      denialMessage: null,
    }));
    savePreviewedHostId("convex-project-1", "host_1");
  });

  afterAll(() => {
    mockEnabledFlags.clear();
    mockViewProjectServers = undefined;
    mockPluginExtensionsAccess.mockImplementation(() => ({
      enabled: false,
      status: "skipped",
    }));
  });

  it.each([
    ["the backend refuses the person (a guest)", false, "ready", "none"],
    ["the backend's answer is still loading", false, "loading", "none"],
    ["the backend admits the project", true, "ready", "settings"],
  ])(
    "gives a server's details Settings only when %s",
    (_case, enabled, status, expected) => {
      mockPluginExtensionsAccess.mockImplementation(() => ({
        enabled,
        status,
      }));
      render(<ServersTab {...props} />);
      fireEvent.click(screen.getByText("Open test-server"));
      expect(screen.getByTestId("modal-settings-scope")).toHaveTextContent(
        expected,
      );
      expect(mockPluginExtensionsAccess).toHaveBeenCalledWith({
        flag: true,
        isAuthenticated: true,
        projectId: "convex-project-1",
      });
    },
  );
});
