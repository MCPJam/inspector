import { PendingSignInDialog } from "../AutoOAuthAuthorizationDialog";
import { serverCheckQueue } from "@/lib/server-check-queue";
import {
  afterEach,
  describe,
  it,
  expect,
  vi,
  beforeEach,
  type Mock,
} from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import { track } from "@/lib/analytics";
import { toast } from "sonner";
import type { ServerWithName } from "@/hooks/use-app-state";
import {
  finishSignIn,
  resetSignInsForTests,
  withSignIn,
} from "@/lib/oauth/sign-in-claims";

// Mock the agent brief generator to avoid @mcpjam/sdk dependency
vi.mock("@/lib/generate-agent-brief", () => ({
  generateAgentBrief: vi.fn().mockReturnValue("mocked brief"),
}));

const mockUseFeatureFlagEnabled = vi.hoisted(() => vi.fn(() => false));

// Mock posthog
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({
    capture: vi.fn(),
  }),
  // ServerConnectionCard gates "Add to org registry" on
  // `registry-enabled`. Default off so existing tests keep the pre-flag
  // menu; org-registry cases turn it on per-suite.
  useFeatureFlagEnabled: (...args: unknown[]) =>
    mockUseFeatureFlagEnabled(...args),
}));

vi.mock("@/lib/analytics", () => ({
  track: vi.fn(),
}));

// Mock the APIs
vi.mock("@/lib/apis/mcp-tools-api", () => ({
  listTools: vi.fn().mockResolvedValue({ tools: [], toolsMetadata: {} }),
}));

vi.mock("@/lib/apis/mcp-export-api", () => ({
  exportServerApi: vi.fn().mockResolvedValue({}),
}));

vi.mock("@/lib/apis/mcp-tunnels-api", () => ({
  getServerTunnel: vi.fn().mockResolvedValue(null),
  createServerTunnel: vi.fn().mockResolvedValue({
    url: "https://tunnel.example.com",
    serverId: "test-server",
  }),
  closeServerTunnel: vi.fn().mockResolvedValue(undefined),
  rotateServerTunnel: vi.fn().mockResolvedValue({
    url: "https://rotated0001.tunnels.mcpjam.com/api/mcp/adapter-http/test-server?k=newsecret",
    serverId: "test-server",
  }),
  getTunnelRequests: vi.fn().mockResolvedValue([]),
}));

// Stable getAccessToken reference across renders — a fresh fn per render
// would make the card's tunnel-URL effects (which depend on getAccessToken)
// re-run on every re-render, masking the real polling cadence under test.
const mockGetAccessToken = vi.fn().mockResolvedValue("test-token");
vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    getAccessToken: mockGetAccessToken,
  }),
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({
    isAuthenticated: true,
  }),
}));

vi.mock("@/hooks/use-explore-cases-prefetch-on-connect", () => ({
  useExploreCasesPrefetchOnConnect: vi.fn(),
}));

// Mock sonner toast
vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn().mockReturnValue("toast-id"),
  },
}));

// Must import after mocks are set up
import { ServerConnectionCard } from "../ServerConnectionCard";
import { TUNNEL_EXPLANATION_DISMISSED_KEY } from "../TunnelExplanationModal";
import { useExploreCasesPrefetchOnConnect } from "@/hooks/use-explore-cases-prefetch-on-connect";

// Mock navigator.clipboard
const mockClipboard = {
  writeText: vi.fn().mockResolvedValue(undefined),
};
Object.assign(navigator, { clipboard: mockClipboard });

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

describe("ServerConnectionCard", () => {
  afterEach(resetSignInsForTests);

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
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-test"],
    },
    ...overrides,
  });

  const defaultProps = {
    onDisconnect: vi.fn(),
    onReconnect: vi.fn().mockResolvedValue(undefined),
    onRemove: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseFeatureFlagEnabled.mockReset();
    mockUseFeatureFlagEnabled.mockReturnValue(false);
  });

  describe("rendering", () => {
    it.each(["queued", "connecting"] as const)("reuses Finishing setup for a %s check without adding priority buttons", async (state) => {
      const promises: Promise<unknown>[] = [];
      await act(async () => {
        const busyCount = state === "queued" ? 10 : 0;
        for (let i = 0; i <= busyCount; i++) promises.push(serverCheckQueue.run({ projectId: "queue-project", serverName: i === busyCount ? "test-server" : `busy-${i}`, identity: "host" }, signal => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))).catch(() => undefined));
      });
      render(<ServerConnectionCard server={createServer()} projectId="queue-project" {...defaultProps} />);
      expect(screen.getByText("Finishing setup...")).toBeInTheDocument();
      expect(screen.queryByText(/^(Queued|Connecting|Connect next|Keep connecting)$/)).not.toBeInTheDocument();
      const toggle = screen.getByRole("switch");
      expect(toggle).toHaveAttribute("aria-checked", "true");
      fireEvent.click(toggle);
      expect(defaultProps.onDisconnect).toHaveBeenCalledWith("test-server");
      await act(async () => { serverCheckQueue.cancelAll(); await Promise.all(promises); });
    });

    it("calls explore prefetch hook with projectId and server", () => {
      const prefetch = vi.mocked(useExploreCasesPrefetchOnConnect);
      const server = createServer();
      render(
        <ServerConnectionCard
          server={server}
          projectId="ws_abc"
          {...defaultProps}
        />
      );
      expect(prefetch).toHaveBeenCalledWith("ws_abc", server, undefined);
    });

    it("calls explore prefetch hook with null project when prop omitted", () => {
      const prefetch = vi.mocked(useExploreCasesPrefetchOnConnect);
      const server = createServer();
      render(<ServerConnectionCard server={server} {...defaultProps} />);
      expect(prefetch).toHaveBeenCalledWith(null, server, undefined);
    });

    it("shows move targets in the actions menu and calls the move handler", async () => {
      const onMoveToProject = vi.fn();
      render(
        <ServerConnectionCard
          server={createServer()}
          {...defaultProps}
          moveTargets={[{ id: "project-2", name: "Target project" }]}
          onMoveToProject={onMoveToProject}
        />
      );

      fireEvent.pointerDown(
        screen.getByRole("button", {
          name: "Open actions menu for test-server",
        }),
        { button: 0, ctrlKey: false }
      );
      const moveTrigger = await screen.findByText("Move to project");
      fireEvent.keyDown(moveTrigger, { key: "ArrowRight" });

      const target = await screen.findByText("Target project");
      fireEvent.click(target);

      expect(onMoveToProject).toHaveBeenCalledWith("test-server", "project-2");
    });

    /**
     * "Add to org registry" is the promote door. Its eligibility rules are
     * the interesting part: an org entry carries an ADDRESS and an auth
     * posture and nothing else, so a stdio server has nothing to share and a
     * header-authed one has something that cannot be shared. The
     * `registry-enabled` flag is the rollout door on top of those rules.
     */
    describe("add to org registry", () => {
      const remoteServer = () =>
        createServer({
          name: "remote-server",
          config: { url: "https://mcp.example.com/mcp" },
        });

      const openMenu = async (name: string) => {
        fireEvent.pointerDown(
          screen.getByRole("button", {
            name: `Open actions menu for ${name}`,
          }),
          { button: 0, ctrlKey: false }
        );
        return await screen.findByText("Add to org registry");
      };

      beforeEach(() => {
        mockUseFeatureFlagEnabled.mockImplementation(
          (flag: unknown) => flag === "registry-enabled"
        );
      });

      it("offers a remote HTTP server to the organization", async () => {
        const onShareToOrgRegistry = vi.fn();
        const server = remoteServer();
        render(
          <ServerConnectionCard
            server={server}
            {...defaultProps}
            onShareToOrgRegistry={onShareToOrgRegistry}
          />
        );

        fireEvent.click(await openMenu("remote-server"));

        expect(onShareToOrgRegistry).toHaveBeenCalledWith(server);
      });

      it("hides the action for a stdio server — there is no address to share", async () => {
        render(
          <ServerConnectionCard
            server={createServer()}
            {...defaultProps}
            onShareToOrgRegistry={vi.fn()}
          />
        );

        fireEvent.pointerDown(
          screen.getByRole("button", {
            name: "Open actions menu for test-server",
          }),
          { button: 0, ctrlKey: false }
        );

        // The menu mounts asynchronously, so wait for an item that ALWAYS
        // renders first. A synchronous `queryByText` here returns null before
        // the menu exists at all and would pass whether or not the action
        // eventually appeared — proving nothing.
        await screen.findByText("Configure");
        expect(screen.queryByText("Add to org registry")).toBeNull();
      });

      it.each([
        ["custom headers", { hasHeaders: true }],
        ["a bearer token", { hasBearerToken: true }],
      ])(
        "refuses a server authed with %s, and says why",
        async (_label, credentialFlags) => {
          const onShareToOrgRegistry = vi.fn();
          render(
            <ServerConnectionCard
              server={createServer({
                name: "remote-server",
                config: { url: "https://mcp.example.com/mcp" },
                ...credentialFlags,
              })}
              {...defaultProps}
              onShareToOrgRegistry={onShareToOrgRegistry}
            />
          );

          fireEvent.click(await openMenu("remote-server"));

          // Shown then refused, rather than hidden: "where did the option go?"
          // is a worse answer than a sentence saying why.
          expect(onShareToOrgRegistry).not.toHaveBeenCalled();
          // The app's toast wrapper renders the message inside a copyable
          // element, so the assertion reads the element's text rather than
          // the first argument.
          const [rendered] = vi.mocked(toast.error).mock.calls[0] as [
            { props?: { text?: string } }
          ];
          expect(rendered?.props?.text).toContain("can't be shared");
        }
      );

      it("hides the action entirely when the caller cannot add", async () => {
        render(
          <ServerConnectionCard server={remoteServer()} {...defaultProps} />
        );

        fireEvent.pointerDown(
          screen.getByRole("button", {
            name: "Open actions menu for remote-server",
          }),
          { button: 0, ctrlKey: false }
        );

        await screen.findByText("Configure");
        expect(screen.queryByText("Add to org registry")).toBeNull();
      });

      it("hides the action when the registry flag is off, even if the caller can add", async () => {
        mockUseFeatureFlagEnabled.mockReturnValue(false);
        render(
          <ServerConnectionCard
            server={remoteServer()}
            {...defaultProps}
            onShareToOrgRegistry={vi.fn()}
          />
        );

        fireEvent.pointerDown(
          screen.getByRole("button", {
            name: "Open actions menu for remote-server",
          }),
          { button: 0, ctrlKey: false }
        );

        await screen.findByText("Configure");
        expect(screen.queryByText("Add to org registry")).toBeNull();
      });
    });

    it("hides the move action when there are no target projects", () => {
      render(
        <ServerConnectionCard
          server={createServer()}
          {...defaultProps}
          moveTargets={[]}
          onMoveToProject={vi.fn()}
        />
      );

      fireEvent.pointerDown(
        screen.getByRole("button", {
          name: "Open actions menu for test-server",
        }),
        { button: 0, ctrlKey: false }
      );

      expect(screen.queryByText("Move to project")).not.toBeInTheDocument();
    });

    it("renders server name", () => {
      const server = createServer({ name: "my-server" });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.getByText("my-server")).toBeInTheDocument();
    });

    it("does not show details toggle", () => {
      const server = createServer();
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.queryByText("Show details")).not.toBeInTheDocument();
    });

    it("renders command display for stdio transport", () => {
      const server = createServer({
        config: {
          command: "node",
          args: ["server.js"],
        },
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.getByText("node server.js")).toBeInTheDocument();
    });

    it("renders URL for http transport", () => {
      const server = createServer({
        config: {
          url: "http://localhost:3000/mcp",
        },
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.getByText("http://localhost:3000/mcp")).toBeInTheDocument();
    });
  });

  describe("connection status", () => {
    it("shows connected status indicator", () => {
      const server = createServer({ connectionStatus: "connected" });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.getByText("Connected")).toBeInTheDocument();
    });

    it("shows disconnected status indicator", () => {
      const server = createServer({ connectionStatus: "disconnected" });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.getByText("Disconnected")).toBeInTheDocument();
    });

    it("shows connecting status indicator", () => {
      const server = createServer({ connectionStatus: "connecting" });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.getByText("Finishing setup...")).toBeInTheDocument();
    });

    it("shows oauth browser authorization state", () => {
      const server = createServer({
        connectionStatus: "oauth-flow",
        useOAuth: true,
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.getByText("Authorizing in browser...")).toBeInTheDocument();
      expect(
        screen.queryByText(/Complete sign-in in the browser/)
      ).not.toBeInTheDocument();
    });

    it("shows failed status with retry count", () => {
      const server = createServer({
        connectionStatus: "failed",
        retryCount: 3,
        lastError: "Connection refused",
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.getByText("Failed (3)")).toBeInTheDocument();
    });
  });

  describe("toggle switch", () => {
    it("switch is checked when server is connected", () => {
      const server = createServer({ connectionStatus: "connected" });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      const toggle = screen.getByRole("switch");
      expect(toggle).toBeChecked();
    });

    it("switch is unchecked when server is disconnected", () => {
      const server = createServer({ connectionStatus: "disconnected" });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      const toggle = screen.getByRole("switch");
      expect(toggle).not.toBeChecked();
    });

    it("calls onDisconnect when toggling off", () => {
      const server = createServer({ connectionStatus: "connected" });
      const onDisconnect = vi.fn();
      render(
        <ServerConnectionCard
          server={server}
          {...defaultProps}
          onDisconnect={onDisconnect}
        />
      );

      const toggle = screen.getByRole("switch");
      fireEvent.click(toggle);

      expect(onDisconnect).toHaveBeenCalledWith("test-server");
    });

    it("reopens the pending sign-in from the switch and retries it once", async () => {
      const onReconnect = vi.fn().mockResolvedValue(undefined);
      const restart = await openSignIn("test-server");
      const other = createServer({
        name: "other-server",
        connectionStatus: "disconnected",
      });
      render(
        <>
          <ServerConnectionCard
            server={createServer({ connectionStatus: "oauth-flow" })}
            {...defaultProps}
            onReconnect={onReconnect}
          />
          <ServerConnectionCard
            server={other}
            {...defaultProps}
            onReconnect={onReconnect}
          />
        </>,
      );

      const [toggle, otherToggle] = screen.getAllByRole("switch");
      expect(otherToggle).toBeEnabled();

      render(<PendingSignInDialog />);
      expect(screen.getByRole("alertdialog")).toHaveTextContent("test-server");
      fireEvent.click(
        screen.getByRole("button", { name: "Finish in browser" }),
      );
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(
        screen.queryByRole("button", { name: /sign-in|authorizing/i }),
      ).toBeNull();
      fireEvent.click(toggle);
      expect(screen.getByRole("alertdialog")).toHaveTextContent("test-server");
      expect(toggle).not.toBeChecked();
      expect(onReconnect).not.toHaveBeenCalled();
      expect(restart).not.toHaveBeenCalled();
      const retry = screen.getByRole("button", { name: /Restart sign-in/ });
      fireEvent.click(retry);
      fireEvent.click(retry);
      expect(restart).toHaveBeenCalledTimes(1);
      expect(onReconnect).not.toHaveBeenCalled();
    });

    it("returns focus to the switch when the dialog is dismissed", async () => {
      await openSignIn("test-server");
      render(
        <ServerConnectionCard
          server={createServer({ connectionStatus: "oauth-flow" })}
          {...defaultProps}
        />,
      );
      render(<PendingSignInDialog />);
      fireEvent.click(
        screen.getByRole("button", { name: "Finish in browser" }),
      );

      const toggle = screen.getByRole("switch");
      toggle.focus();
      fireEvent.click(toggle);
      expect(screen.getByRole("alertdialog")).toContainElement(
        document.activeElement as HTMLElement,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Finish in browser" }),
      );

      await waitFor(() => expect(toggle).toHaveFocus());
    });

    it("reopens a connected server's sign-in from Reconnect", async () => {
      const onReconnect = vi.fn();
      const onDisconnect = vi.fn();
      await openSignIn("test-server");
      render(
        <>
          <ServerConnectionCard
            server={createServer({ connectionStatus: "connected" })}
            {...defaultProps}
            onReconnect={onReconnect}
            onDisconnect={onDisconnect}
          />
          <PendingSignInDialog />
        </>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Finish in browser" }),
      );

      const menu = screen.getByRole("button", {
        name: "Open actions menu for test-server",
      });
      menu.focus();
      fireEvent.keyDown(menu, { key: "Enter" });
      fireEvent.click(screen.getByRole("menuitem", { name: "Reconnect" }));

      expect(screen.getByRole("alertdialog")).toHaveTextContent("test-server");
      fireEvent.click(
        screen.getByRole("button", { name: "Finish in browser" }),
      );
      await waitFor(() => expect(menu).toHaveFocus());
      expect(onReconnect).not.toHaveBeenCalled();
      expect(onDisconnect).not.toHaveBeenCalled();
    });

    it("closes the dialog when the browser answers", async () => {
      await openSignIn("test-server");
      render(<PendingSignInDialog />);
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      act(() => { finishSignIn("state-test-server")(); });
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    it("removes retry while the next attempt starts", async () => {
      const start = () =>
        void withSignIn(
          { serverName: "test-server", restart: vi.fn() },
          () => undefined,
          () => new Promise<undefined>(() => {}),
        );
      await openSignIn("test-server", vi.fn(start));
      render(
        <ServerConnectionCard
          server={createServer({ connectionStatus: "oauth-flow" })}
          {...defaultProps}
        />,
      );

      render(<PendingSignInDialog />);
      fireEvent.click(screen.getByRole("button", { name: /Restart sign-in/ }));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.getByRole("switch")).toBeDisabled();
    });

    it("shows the other-tab modal on Connect before starting OAuth, supporting Finish in other tab and Switch to this tab", () => {
      const now = Date.now();
      localStorage.setItem(
        "mcp-active-sign-ins",
        JSON.stringify([
          {
            claimId: "tab1-claim",
            tabId: "other-tab",
            projectId: null,
            serverId: null,
            serverName: "test-server",
            phase: "browser",
            keepsConnection: false,
            state: "tab1-state",
            startedAt: now,
            expiresAt: now + 10 * 60 * 1000,
          },
        ]),
      );
      const onReconnect = vi.fn().mockResolvedValue(undefined);
      render(
        <>
          <ServerConnectionCard
            server={createServer({ connectionStatus: "disconnected" })}
            {...defaultProps}
            onReconnect={onReconnect}
          />
          <PendingSignInDialog />
        </>,
      );

      fireEvent.click(screen.getByRole("switch"));
      expect(screen.getByRole("alertdialog")).toHaveTextContent(
        "Sign-in already in progress in another tab.",
      );
      expect(onReconnect).not.toHaveBeenCalled();

      fireEvent.click(
        screen.getByRole("button", { name: "Finish in other tab" }),
      );
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(onReconnect).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("switch"));
      fireEvent.click(
        screen.getByRole("button", { name: /Switch to this tab/ }),
      );
      expect(onReconnect).toHaveBeenCalledTimes(1);
      expect(onReconnect).toHaveBeenCalledWith("test-server", {
        allowInteractiveOAuthFlow: true,
      });
    });

    it("cancels the waiting sign-in from Cancel without removing the server", async () => {
      const onCancelSignIn = vi.fn();
      const onDisconnect = vi.fn();
      const onReconnect = vi.fn();
      await openSignIn("test-server");
      render(
        <ServerConnectionCard
          server={createServer({ connectionStatus: "oauth-flow" })}
          {...defaultProps}
          onCancelSignIn={onCancelSignIn}
          onDisconnect={onDisconnect}
          onReconnect={onReconnect}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Cancel connecting to test-server" }),
      );
      expect(onCancelSignIn).toHaveBeenCalledExactlyOnceWith("test-server");
      expect(onDisconnect).not.toHaveBeenCalled();
      expect(onReconnect).not.toHaveBeenCalled();
    });

    it("calls onReconnect when toggling on", () => {
      const server = createServer({ connectionStatus: "disconnected" });
      const onReconnect = vi.fn().mockResolvedValue(undefined);
      render(
        <ServerConnectionCard
          server={server}
          {...defaultProps}
          onReconnect={onReconnect}
        />
      );

      const toggle = screen.getByRole("switch");
      fireEvent.click(toggle);

      expect(onReconnect).toHaveBeenCalledWith("test-server", {
        allowInteractiveOAuthFlow: true,
      });
    });

    it("allows interactive OAuth fallback when toggling on an OAuth server with existing tokens", () => {
      const server = createServer({
        connectionStatus: "failed",
        useOAuth: true,
        oauthTokens: {
          access_token: "stale-token",
          token_type: "Bearer",
        },
        config: { url: "https://example.com/mcp" } as any,
      });
      const onReconnect = vi.fn().mockResolvedValue(undefined);
      render(
        <ServerConnectionCard
          server={server}
          {...defaultProps}
          onReconnect={onReconnect}
        />
      );

      fireEvent.click(screen.getByRole("switch"));

      expect(onReconnect).toHaveBeenCalledWith("test-server", {
        allowInteractiveOAuthFlow: true,
      });
    });

    it("allows interactive OAuth fallback when toggling on an OAuth server without tokens", () => {
      const server = createServer({
        connectionStatus: "disconnected",
        useOAuth: true,
        config: { url: "https://example.com/mcp" } as any,
      });
      const onReconnect = vi.fn().mockResolvedValue(undefined);
      render(
        <ServerConnectionCard
          server={server}
          {...defaultProps}
          onReconnect={onReconnect}
        />
      );

      fireEvent.click(screen.getByRole("switch"));

      expect(onReconnect).toHaveBeenCalledWith("test-server", {
        allowInteractiveOAuthFlow: true,
      });
    });

    it("lets turning a mock row on start its sign-in", () => {
      // A mock saves no auth of its own; only connecting it says it needs
      // sign-in. Rows read from the backend carry the address as a URL.
      const server = createServer({
        connectionStatus: "disconnected",
        config: { url: new URL("https://mock.mcpjam.invalid/mock1") } as any,
      });
      const onReconnect = vi.fn().mockResolvedValue(undefined);
      render(
        <ServerConnectionCard
          server={server}
          {...defaultProps}
          onReconnect={onReconnect}
        />
      );

      fireEvent.click(screen.getByRole("switch"));

      expect(onReconnect).toHaveBeenCalledWith("test-server", {
        allowInteractiveOAuthFlow: true,
      });
    });

    it("catches rejected reconnect promises and clears reconnect loading state", async () => {
      const server = createServer({ connectionStatus: "disconnected" });
      const onReconnect = vi.fn().mockImplementation(
        () =>
          new Promise<void>((_resolve, reject) => {
            setTimeout(() => reject(new Error("reconnect failed")), 20);
          })
      );

      render(
        <ServerConnectionCard
          server={server}
          {...defaultProps}
          onReconnect={onReconnect}
        />
      );

      const toggle = screen.getByRole("switch");
      fireEvent.click(toggle);

      await waitFor(() => {
        expect((toast.error as Mock).mock.calls.length).toBeGreaterThan(0);
      });
      expect(toggle).not.toBeDisabled();
    });
  });

  describe("actions menu reconnect", () => {
    const clickMenuReconnect = async (server: ServerWithName) => {
      const onReconnect = vi.fn().mockResolvedValue(undefined);
      render(
        <ServerConnectionCard
          server={server}
          {...defaultProps}
          onReconnect={onReconnect}
        />
      );

      fireEvent.pointerDown(
        screen.getByRole("button", {
          name: `Open actions menu for ${server.name}`,
        }),
        { button: 0, ctrlKey: false }
      );
      fireEvent.click(await screen.findByText("Reconnect"));

      return onReconnect;
    };

    // A tokenless Auto server carries `useOAuth: true` as a derived mirror
    // once it connects, even though it never authorized. Forcing the flow
    // here redirected open servers into an OAuth they have no authorization
    // server for, and the reconnect failed on "Authorizing in browser...".
    it("does not force OAuth for a tokenless auto server", async () => {
      const onReconnect = await clickMenuReconnect(
        createServer({
          connectionStatus: "disconnected",
          authMethod: "auto",
          useOAuth: true,
          config: { url: "https://example.com/mcp" } as any,
        })
      );

      expect(onReconnect).toHaveBeenCalledWith("test-server", undefined);
    });

    it("forces OAuth for an auto server that already holds tokens", async () => {
      const onReconnect = await clickMenuReconnect(
        createServer({
          connectionStatus: "disconnected",
          authMethod: "auto",
          useOAuth: true,
          oauthTokens: { access_token: "token" } as any,
          config: { url: "https://example.com/mcp" } as any,
        })
      );

      expect(onReconnect).toHaveBeenCalledWith("test-server", {
        forceOAuthFlow: true,
      });
    });

    it("forces OAuth for an explicitly configured OAuth server", async () => {
      const onReconnect = await clickMenuReconnect(
        createServer({
          connectionStatus: "disconnected",
          authMethod: "oauth",
          useOAuth: true,
          config: { url: "https://example.com/mcp" } as any,
        })
      );

      expect(onReconnect).toHaveBeenCalledWith("test-server", {
        forceOAuthFlow: true,
      });
    });

    it("does not force OAuth for a server saved without authentication", async () => {
      const onReconnect = await clickMenuReconnect(
        createServer({
          connectionStatus: "disconnected",
          authMethod: "none",
          useOAuth: false,
          config: { url: "https://example.com/mcp" } as any,
        })
      );

      expect(onReconnect).toHaveBeenCalledWith("test-server", undefined);
    });
  });

  describe("error display", () => {
    it("shows error message when connection failed", () => {
      const server = createServer({
        connectionStatus: "failed",
        lastError: "Connection refused",
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      fireEvent.click(screen.getByTestId("error-card-details"));
      expect(screen.getByText("Connection refused")).toBeInTheDocument();
    });

    it("renders long error messages via the ErrorCard", () => {
      // The ErrorCard owns details disclosure. On the server card that
      // disclosure is the error title; Learn more lives in the panel so the
      // failed card stays one row.
      const longError = "A".repeat(150);
      const server = createServer({
        connectionStatus: "failed",
        lastError: longError,
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.queryByText("Learn more")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("error-card-details"));
      expect(screen.getByText("Learn more")).toBeInTheDocument();
    });

    it("shows troubleshooting link when a failure carries no error card", () => {
      // The generic troubleshooting index is the fallback for a failed server
      // with nothing to describe. When there IS an error card it carries its
      // own "Learn more" aimed at that specific error, and offering both put
      // two docs links under one failure with the weaker one lower down.
      const server = createServer({
        connectionStatus: "failed",
        lastError: undefined,
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.getByText("Having trouble?")).toBeInTheDocument();
      expect(screen.getByText("Check troubleshooting")).toBeInTheDocument();
    });

    it("drops the generic troubleshooting link when an error card is shown", () => {
      const server = createServer({
        connectionStatus: "failed",
        lastError: "Connection refused",
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.queryByText("Having trouble?")).not.toBeInTheDocument();
    });
  });

  describe("copy functionality", () => {
    it("copies command to clipboard when copy button is clicked", async () => {
      const server = createServer({
        config: {
          command: "node",
          args: ["server.js"],
        },
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      fireEvent.click(
        screen.getByRole("button", { name: "Copy server command" })
      );

      await waitFor(() => {
        expect(mockClipboard.writeText).toHaveBeenCalledWith("node server.js");
      });
    });

    it.each([
      ["the hosted app", "https://app.mcpjam.test"],
      ["a local Inspector", "http://127.0.0.1:6274"],
    ])(
      "shows and copies a mock's dial address on %s, not its placeholder",
      async (_name, origin) => {
        const original = window.location;
        Object.defineProperty(window, "location", {
          configurable: true,
          value: { ...original, origin },
        });
        try {
          const server = createServer({
            config: { url: "https://mock.mcpjam.invalid/mock123" },
          });
          render(<ServerConnectionCard server={server} {...defaultProps} />);

          const expected = `${origin}/api/web/mock-mcp/mock123`;
          expect(screen.getByText(expected)).toBeInTheDocument();
          expect(screen.queryByText(/mock\.mcpjam\.invalid/)).toBeNull();
          fireEvent.click(
            screen.getByRole("button", { name: "Copy server command" })
          );
          await waitFor(() => {
            expect(mockClipboard.writeText).toHaveBeenCalledWith(expected);
          });
        } finally {
          Object.defineProperty(window, "location", {
            configurable: true,
            value: original,
          });
        }
      }
    );

    it("leaves an ordinary server's address as it is", () => {
      const server = createServer({
        config: { url: "https://example.com/mcp" },
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);
      expect(screen.getByText("https://example.com/mcp")).toBeInTheDocument();
    });

    it("does not open the actions menu when right-clicking the copy button", () => {
      render(
        <ServerConnectionCard server={createServer()} {...defaultProps} />
      );

      fireEvent.contextMenu(
        screen.getByRole("button", { name: "Copy server command" })
      );

      expect(screen.queryByText("Configure")).not.toBeInTheDocument();
    });
  });

  describe("server info", () => {
    it("shows server version when available", () => {
      const server = createServer({
        initializationInfo: {
          serverVersion: {
            name: "test-server",
            version: "1.0.0",
            title: "Test Server",
          },
          protocolVersion: "2024-11-05",
        },
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.getByText("v1.0.0")).toBeInTheDocument();
    });

    it("does not show view server info pill (replaced by card click)", () => {
      const server = createServer({
        initializationInfo: {
          serverCapabilities: { tools: {} },
          protocolVersion: "2024-11-05",
        },
      });
      render(<ServerConnectionCard server={server} {...defaultProps} />);

      expect(screen.queryByText("View server info")).not.toBeInTheDocument();
    });

    it("requests the shared modal when the card is clicked", () => {
      const server = createServer({
        initializationInfo: {
          serverCapabilities: { tools: {} },
          protocolVersion: "2024-11-05",
        },
      });
      const onOpenDetailModal = vi.fn();

      const { container } = render(
        <ServerConnectionCard
          server={server}
          {...defaultProps}
          onOpenDetailModal={onOpenDetailModal}
        />
      );

      const card = container.querySelector("[data-slot='card']");
      fireEvent.click(card!);
      expect(onOpenDetailModal).toHaveBeenCalledWith(
        expect.objectContaining({ name: "test-server" }),
        "configuration"
      );
    });
  });

  describe("tunnel setup telemetry", () => {
    const events = () =>
      vi
        .mocked(track)
        .mock.calls.filter(([name]) => name === "tunnel_lifecycle")
        .map(([, props]) => props);
    const open = async () => {
      render(
        <ServerConnectionCard server={createServer()} {...defaultProps} />,
      );
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Create tunnel" }));
      });
    };

    beforeEach(() => localStorage.removeItem(TUNNEL_EXPLANATION_DISMISSED_KEY));
    afterEach(() => localStorage.removeItem(TUNNEL_EXPLANATION_DISMISSED_KEY));

    it("dismissing before confirmation is a cancellation without a start", async () => {
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(events().map((e) => e?.outcome)).toEqual(["cancelled"]);
    });

    it("retries after errors are new attempts and dismissing an error does not cancel", async () => {
      const { createServerTunnel } = await import("@/lib/apis/mcp-tunnels-api");
      vi.mocked(createServerTunnel)
        .mockRejectedValueOnce(new Error("private"))
        .mockRejectedValueOnce(new Error("private"));
      await open();
      for (let i = 0; i < 2; i++) {
        await act(async () => {
          fireEvent.click(
            screen.getByRole("button", { name: "Create tunnel" }),
          );
        });
      }
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(events().map((e) => e?.outcome)).toEqual([
        "started",
        "failed",
        "started",
        "failed",
      ]);
      expect(new Set(events().map((e) => e?.attempt_id)).size).toBe(2);
      expect(JSON.stringify(events())).not.toContain("private");
    });

    it("skipping confirmation and reusing a tunnel does not count a new creation", async () => {
      const { createServerTunnel } = await import("@/lib/apis/mcp-tunnels-api");
      vi.mocked(createServerTunnel).mockResolvedValueOnce({
        serverId: "private",
        url: "https://example.com/?k=private",
        existed: true,
      });
      localStorage.setItem(TUNNEL_EXPLANATION_DISMISSED_KEY, "true");
      await open();
      expect(events().map((e) => e?.outcome)).toEqual(["started", "reused"]);
      expect(
        vi
          .mocked(track)
          .mock.calls.some(([event]) => event === "tunnel_created"),
      ).toBe(false);
      expect(JSON.stringify(events())).not.toContain("private");
    });
  });

  describe("tunnel URL", () => {
    it("shows copy url tunnel pill when connected with tunnel", () => {
      const server = createServer({ connectionStatus: "connected" });
      render(
        <ServerConnectionCard
          server={server}
          {...defaultProps}
          serverTunnelUrl="https://tunnel.example.com"
        />
      );

      expect(screen.getByText("Copy tunnel URL")).toBeInTheDocument();
    });

    it("does not show copy url tunnel pill when disconnected", () => {
      const server = createServer({ connectionStatus: "disconnected" });
      render(
        <ServerConnectionCard
          server={server}
          {...defaultProps}
          serverTunnelUrl="https://tunnel.example.com"
        />
      );

      expect(screen.queryByText("Copy tunnel URL")).not.toBeInTheDocument();
    });
  });

  describe("tunnel rotate", () => {
    const seedUrl =
      "https://old000000001.tunnels.mcpjam.com/api/mcp/adapter-http/test-server?k=old";

    it("calls rotate and surfaces success", async () => {
      const { rotateServerTunnel, getServerTunnel } = await import(
        "@/lib/apis/mcp-tunnels-api"
      );
      // Keep the mount effect from clearing the prop-seeded URL.
      (getServerTunnel as Mock).mockResolvedValue({
        url: seedUrl,
        serverId: "test-server",
      });

      render(
        <ServerConnectionCard
          server={createServer({ connectionStatus: "connected" })}
          {...defaultProps}
          serverTunnelUrl={seedUrl}
        />
      );

      fireEvent.click(
        screen.getByRole("button", {
          name: "Rotate tunnel secret (revokes the current URL)",
        })
      );

      await waitFor(() => {
        expect(rotateServerTunnel).toHaveBeenCalledWith(
          "test-server",
          "test-token"
        );
      });
      await waitFor(() => {
        expect(toast.success as Mock).toHaveBeenCalledWith(
          "Tunnel secret rotated — the old URL no longer works"
        );
      });
    });

    it("re-syncs the URL from the server when a rotation fails", async () => {
      const { rotateServerTunnel, getServerTunnel } = await import(
        "@/lib/apis/mcp-tunnels-api"
      );
      (rotateServerTunnel as Mock).mockRejectedValueOnce(
        new Error("listener died")
      );
      // The mount hydration returns the live tunnel; the post-failure
      // re-sync then finds the listener already gone (null).
      (getServerTunnel as Mock)
        .mockResolvedValueOnce({ url: seedUrl, serverId: "test-server" })
        .mockResolvedValue(null);

      render(
        <ServerConnectionCard
          server={createServer({ connectionStatus: "connected" })}
          {...defaultProps}
          serverTunnelUrl={seedUrl}
        />
      );

      fireEvent.click(
        screen.getByRole("button", {
          name: "Rotate tunnel secret (revokes the current URL)",
        })
      );

      await waitFor(() => {
        expect(toast.error as Mock).toHaveBeenCalled();
      });
      // The stale, copyable URL is dropped — the create pill is shown instead.
      await waitFor(() => {
        expect(screen.queryByText("Copy tunnel URL")).not.toBeInTheDocument();
      });
    });

    it("disables copying the URL while a rotation is in flight (old URL is already revoked)", async () => {
      const { rotateServerTunnel, getServerTunnel } = await import(
        "@/lib/apis/mcp-tunnels-api"
      );
      (getServerTunnel as Mock).mockResolvedValue({
        url: seedUrl,
        serverId: "test-server",
      });
      const rotatedUrl =
        "https://old000000001.tunnels.mcpjam.com/api/mcp/adapter-http/test-server?k=new";
      let resolveRotate:
        | ((value: { url: string; serverId: string }) => void)
        | undefined;
      (rotateServerTunnel as Mock).mockImplementationOnce(
        () =>
          new Promise<{ url: string; serverId: string }>(
            (resolve) => (resolveRotate = resolve)
          )
      );

      render(
        <ServerConnectionCard
          server={createServer({ connectionStatus: "connected" })}
          {...defaultProps}
          serverTunnelUrl={seedUrl}
        />
      );

      const copyBtn = screen
        .getByText("Copy tunnel URL")
        .closest("button") as HTMLButtonElement;
      fireEvent.click(
        screen.getByRole("button", {
          name: "Rotate tunnel secret (revokes the current URL)",
        })
      );

      // The backend revokes the old grant as soon as rotation starts, so the
      // stale URL must not be copyable mid-rotate.
      await waitFor(() => expect(copyBtn).toBeDisabled());
      fireEvent.click(copyBtn);
      expect(mockClipboard.writeText).not.toHaveBeenCalled();

      resolveRotate?.({ url: rotatedUrl, serverId: "test-server" });
      await waitFor(() => expect(copyBtn).not.toBeDisabled());
      fireEvent.click(copyBtn);
      expect(mockClipboard.writeText).toHaveBeenCalledWith(rotatedUrl);
    });

    it("disables rotate while a close is in flight (mutually exclusive)", async () => {
      const { rotateServerTunnel, closeServerTunnel, getServerTunnel } =
        await import("@/lib/apis/mcp-tunnels-api");
      (getServerTunnel as Mock).mockResolvedValue({
        url: seedUrl,
        serverId: "test-server",
      });
      let resolveClose: (() => void) | undefined;
      (closeServerTunnel as Mock).mockImplementationOnce(
        () => new Promise<void>((resolve) => (resolveClose = resolve))
      );

      render(
        <ServerConnectionCard
          server={createServer({ connectionStatus: "connected" })}
          {...defaultProps}
          serverTunnelUrl={seedUrl}
        />
      );

      const rotateBtn = screen.getByRole("button", {
        name: "Rotate tunnel secret (revokes the current URL)",
      });
      fireEvent.click(screen.getByRole("button", { name: "Close tunnel" }));

      // Once the close is in flight the rotate control is disabled, so the
      // two lifecycle mutations can't run concurrently.
      await waitFor(() => expect(rotateBtn).toBeDisabled());
      fireEvent.click(rotateBtn);
      expect(rotateServerTunnel).not.toHaveBeenCalled();

      resolveClose?.();
      await waitFor(() => {
        expect(closeServerTunnel).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("tunnel revalidation", () => {
    const seedUrl =
      "https://r00000000001.tunnels.mcpjam.com/api/mcp/adapter-http/test-server?k=s";

    it("clears the displayed URL once the server reports the tunnel ended", async () => {
      vi.useFakeTimers();
      try {
        const { getServerTunnel } = await import("@/lib/apis/mcp-tunnels-api");
        // Mount sees a live tunnel; the relay then ends it server-side
        // (e.g. taken over by another inspector), so revalidation gets null.
        // Stateful (not call-ordered) so StrictMode's double-mount fetch
        // can't consume the "alive" answer early.
        let tunnelAlive = true;
        (getServerTunnel as Mock).mockImplementation(async () =>
          tunnelAlive ? { url: seedUrl, serverId: "test-server" } : null
        );

        render(
          <ServerConnectionCard
            server={createServer({ connectionStatus: "connected" })}
            {...defaultProps}
          />
        );

        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(screen.getByText("Copy tunnel URL")).toBeInTheDocument();

        tunnelAlive = false;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000);
        });
        // Dead URL is no longer copyable; the user is told why it vanished.
        expect(screen.queryByText("Copy tunnel URL")).not.toBeInTheDocument();
        expect(toast.warning as Mock).toHaveBeenCalledWith(
          expect.stringContaining("Tunnel for test-server ended")
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("suspends revalidation while a rotate is in flight (server briefly has no entry)", async () => {
      vi.useFakeTimers();
      try {
        const { getServerTunnel, rotateServerTunnel } = await import(
          "@/lib/apis/mcp-tunnels-api"
        );
        // Server-side view during rotation: the entry disappears between
        // close and re-create, so a poll then would read null.
        let tunnelVisible = true;
        (getServerTunnel as Mock).mockImplementation(async () =>
          tunnelVisible ? { url: seedUrl, serverId: "test-server" } : null
        );
        let finishRotate: (() => void) | undefined;
        (rotateServerTunnel as Mock).mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishRotate = () =>
                resolve({
                  url: seedUrl.replace("?k=s", "?k=s2"),
                  serverId: "test-server",
                });
            })
        );

        render(
          <ServerConnectionCard
            server={createServer({ connectionStatus: "connected" })}
            {...defaultProps}
          />
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(screen.getByText("Copy tunnel URL")).toBeInTheDocument();
        const callsAfterMount = (getServerTunnel as Mock).mock.calls.length;

        // Start a rotate that hangs; the server-side entry vanishes. The
        // awaited act flushes setIsRotatingTunnel(true) so the revalidation
        // effect re-runs and tears down the poll before timers advance.
        await act(async () => {
          fireEvent.click(
            screen.getByRole("button", {
              name: "Rotate tunnel secret (revokes the current URL)",
            })
          );
        });
        tunnelVisible = false;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(15000);
        });
        // Poll suspended: no extra getServerTunnel calls, URL kept, no toast.
        expect((getServerTunnel as Mock).mock.calls.length).toBe(
          callsAfterMount
        );
        expect(screen.getByText("Copy tunnel URL")).toBeInTheDocument();
        expect(toast.warning as Mock).not.toHaveBeenCalled();

        // Rotation completes; the URL is still shown.
        tunnelVisible = true;
        await act(async () => {
          finishRotate?.();
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(screen.getByText("Copy tunnel URL")).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("detects a tunnel that died during creation without waiting a full poll interval", async () => {
      vi.useFakeTimers();
      try {
        const { getServerTunnel, createServerTunnel } = await import(
          "@/lib/apis/mcp-tunnels-api"
        );
        // The create endpoint answers with the grant URL even when a
        // permanent relay close raced the handshake (by design — see the
        // create route); the server then holds no live entry.
        (getServerTunnel as Mock).mockResolvedValue(null);
        (createServerTunnel as Mock).mockResolvedValue({
          url: seedUrl,
          serverId: "test-server",
        });
        localStorage.setItem(TUNNEL_EXPLANATION_DISMISSED_KEY, "true");

        render(
          <ServerConnectionCard
            server={createServer({ connectionStatus: "connected" })}
            {...defaultProps}
          />
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });

        await act(async () => {
          fireEvent.click(
            screen.getByRole("button", { name: "Create tunnel" })
          );
        });
        // Far less than the 5s poll cadence: the effect's immediate
        // revalidation must catch the dead tunnel, not the first tick.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });

        expect(screen.queryByText("Copy tunnel URL")).not.toBeInTheDocument();
        expect(toast.warning as Mock).toHaveBeenCalledWith(
          expect.stringContaining("Tunnel for test-server ended")
        );
        expect(
          vi
            .mocked(track)
            .mock.calls.filter(([name]) => name === "tunnel_lifecycle")
            .map(([, props]) => props?.outcome),
        ).toEqual(["started", "ready", "disconnected"]);
      } finally {
        localStorage.removeItem(TUNNEL_EXPLANATION_DISMISSED_KEY);
        vi.useRealTimers();
      }
    });

    it("keeps the URL on transient revalidation errors", async () => {
      vi.useFakeTimers();
      try {
        const { getServerTunnel } = await import("@/lib/apis/mcp-tunnels-api");
        let failing = false;
        (getServerTunnel as Mock).mockImplementation(async () => {
          if (failing) throw new Error("network blip");
          return { url: seedUrl, serverId: "test-server" };
        });

        render(
          <ServerConnectionCard
            server={createServer({ connectionStatus: "connected" })}
            {...defaultProps}
          />
        );

        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        failing = true;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000);
        });
        expect(screen.getByText("Copy tunnel URL")).toBeInTheDocument();
        expect(toast.warning as Mock).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("tunnel recent-requests panel", () => {
    const seedUrl =
      "https://t00000000001.tunnels.mcpjam.com/api/mcp/adapter-http/test-server?k=s";

    it("polls and renders recent requests when opened", async () => {
      const { getServerTunnel, getTunnelRequests } = await import(
        "@/lib/apis/mcp-tunnels-api"
      );
      (getServerTunnel as Mock).mockResolvedValue({
        url: seedUrl,
        serverId: "test-server",
      });
      (getTunnelRequests as Mock).mockResolvedValue([
        { ts: 1_700_000_000_000, method: "tools/list", path: "/api/x" },
      ]);

      render(
        <ServerConnectionCard
          server={createServer({ connectionStatus: "connected" })}
          {...defaultProps}
          serverTunnelUrl={seedUrl}
        />
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Recent tunnel requests" })
      );

      await waitFor(() => {
        expect(getTunnelRequests).toHaveBeenCalledWith(
          "test-server",
          "test-token"
        );
      });
      expect(await screen.findByText("tools/list")).toBeInTheDocument();
    });

    it("keeps the last snapshot when a poll fails", async () => {
      const { getServerTunnel, getTunnelRequests } = await import(
        "@/lib/apis/mcp-tunnels-api"
      );
      (getServerTunnel as Mock).mockResolvedValue({
        url: seedUrl,
        serverId: "test-server",
      });
      (getTunnelRequests as Mock)
        .mockResolvedValueOnce([
          { ts: 1_700_000_000_000, method: "initialize", path: "/api/x" },
        ])
        .mockRejectedValue(new Error("boom"));

      render(
        <ServerConnectionCard
          server={createServer({ connectionStatus: "connected" })}
          {...defaultProps}
          serverTunnelUrl={seedUrl}
        />
      );

      const panelToggle = screen.getByRole("button", {
        name: "Recent tunnel requests",
      });

      // First fetch renders the snapshot.
      fireEvent.click(panelToggle);
      expect(await screen.findByText("initialize")).toBeInTheDocument();

      // Re-opening the panel re-runs the polling effect immediately, which
      // deterministically fires the rejecting second fetch (no need to wait
      // out the 4s interval).
      fireEvent.click(panelToggle);
      fireEvent.click(panelToggle);
      await waitFor(() => {
        expect(getTunnelRequests).toHaveBeenCalledTimes(2);
      });

      // The rejected poll must not clear the retained snapshot or crash.
      expect(await screen.findByText("initialize")).toBeInTheDocument();
    });
  });
});

describe("ServerConnectionCard — protocol version pin", () => {
  const failedServer = (
    slug: string,
    message = 'MCP server "acme" doesn\'t support MCP protocol version 2026-07-28, which this client is pinned to.'
  ): ServerWithName => ({
    name: "acme",
    lastConnectionTime: new Date(),
    connectionStatus: "failed",
    enabled: true,
    retryCount: 0,
    useOAuth: false,
    config: { url: new URL("https://acme.example/mcp") },
    lastError: message,
    lastNormalizedError: {
      slug,
      title: "t",
      oneLine: message,
      likelyCauses: [],
      nextSteps: [],
      docsAnchor: "/troubleshooting/error-codes#x",
      severity: "error",
      rawMessage: message,
    },
  });

  const props = {
    onDisconnect: vi.fn(),
    onReconnect: vi.fn().mockResolvedValue(undefined),
    onRemove: vi.fn(),
  };

  beforeEach(() => vi.clearAllMocks());

  it("offers the fix when the pin is what failed", () => {
    // Prathmesh's case, on the surface he actually hit first: a connect
    // failure whose entire cause is one dropdown.
    render(
      <ServerConnectionCard
        server={failedServer("sdk/protocol_version_pin_unsupported")}
        projectId="proj_1"
        {...props}
      />
    );

    expect(
      screen.getByRole("button", { name: /change protocol version/i })
    ).toBeInTheDocument();
  });

  // A sign-in that expired or was rejected is one click from fixed, like
  // missing consent; the card should not send the user to the overflow menu.
  it("offers an inline Reconnect that opens sign-in when the saved sign-in is gone", async () => {
    const onReconnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ServerConnectionCard
        server={failedServer(
          "auth/oauth_refresh_failed",
          'Your sign-in to "acme" expired, and its server doesn\'t let MCPJam renew it. Reconnect "acme" to continue.'
        )}
        projectId="proj_1"
        {...props}
        onReconnect={onReconnect}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));

    await waitFor(() =>
      expect(onReconnect).toHaveBeenCalledWith(
        "acme",
        expect.objectContaining({ allowInteractiveOAuthFlow: true })
      )
    );
  });

  it("stays out of the way for every other connect failure", () => {
    // Most failures here are the user's server being down. A button that
    // navigates somewhere vaguely related is worse than no button.
    render(
      <ServerConnectionCard
        server={failedServer(
          "transport/econnrefused",
          "connect ECONNREFUSED 127.0.0.1:8080"
        )}
        projectId="proj_1"
        {...props}
      />
    );

    expect(
      screen.queryByRole("button", { name: /change protocol version/i })
    ).not.toBeInTheDocument();
  });

  it("still offers it when only the message survives", () => {
    // The slug is the better signal but it comes from whichever copy of the
    // describer the bundle happens to hold; a client one version behind
    // resolves this to a generic transport slug. The sentence is authored by
    // MCPJam and cannot be echoed by a server, so it carries the fallback.
    render(
      <ServerConnectionCard
        server={failedServer("transport/fetch_failed")}
        projectId="proj_1"
        {...props}
      />
    );

    expect(
      screen.getByRole("button", { name: /change protocol version/i })
    ).toBeInTheDocument();
  });
});
