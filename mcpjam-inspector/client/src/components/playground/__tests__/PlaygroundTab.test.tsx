vi.mock("@/components/browser/LocalBrowserOnboarding", () => ({
  LocalBrowserOnboarding: () => null,
}));
vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: { id: "member" } }),
}));
import { useActiveChatSessionStore } from "@/stores/active-chat-session-store";
import { useBrowserWorkspaceStore } from "@/stores/browser-workspace-store";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import {
  dismissRail,
  revealRail,
  type ExtensionStore,
} from "@/components/host-workspace/ExtensionWorkspaceProvider";

// PlaygroundTab pulls in a large hook + provider graph. We only care about the
// `loadingState` branch that decides whether the branded first-run loading
// screen shows, so neutralize everything else and drive `loadingState`.

vi.mock("@/hooks/useComputersEnabled", () => ({
  useBrowserWorkspaceEnabledState: () => webClientFixture.workspace,
  useBrowserEnabledState: () => webClientFixture.browsers,
}));
const mockLoadingScreen = vi.hoisted(() => vi.fn());
const mockPlaygroundCenter = vi.hoisted(() => vi.fn());
const mockCenterStore = vi.hoisted(() => ({
  current: null as ExtensionStore | null,
}));
const mockLoadingState = vi.hoisted(() => ({
  current: { kind: "skeleton" } as { kind: string },
}));
/** The devtools handle each part of the tab read on its last render. */
const mockDevtools = vi.hoisted(() => ({
  center: undefined as unknown,
  left: undefined as unknown,
  right: undefined as unknown,
}));

vi.mock("@/components/LoadingScreen", () => ({
  default: (props: { message?: string }) => {
    mockLoadingScreen(props);
    return <div data-testid="loading-screen">{props.message ?? ""}</div>;
  },
}));

vi.mock("@/components/ui-playground/hooks/use-playground-state", () => ({
  usePlaygroundState: () => ({ loadingState: mockLoadingState.current }),
  PlaygroundStateProvider: ({ children }: { children?: ReactNode }) => children,
}));

// Event subscriptions have their own provider tests; layout tests do not mount
// the Playground state or Convex providers that the events runtime consumes.
vi.mock("../events/PlaygroundEventsProvider", () => ({
  PlaygroundEventsProvider: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
// A signed-in person previewing a Claude web client, for the web client tests.
const webClientFixture = vi.hoisted(() => ({
  signedIn: false,
  flag: false,
  workspace: true,
  browsers: true as boolean | undefined,
  host: null as null | { config: { harness: string } },
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: webClientFixture.signedIn }),
  useQuery: () => undefined,
}));
vi.mock("@/hooks/useWebClientsEnabled", () => ({
  useWebClientsEnabled: () => webClientFixture.flag,
}));
vi.mock("@/components/playground/PlaygroundBrowserPanel", async (original) => ({
  ...(await original<
    typeof import("@/components/playground/PlaygroundBrowserPanel")
  >()),
  PlaygroundBrowserPanel: ({ webClientVendor }: { webClientVendor?: string }) => (
    <div data-testid="browser-panel" data-web-client={webClientVendor ?? ""} />
  ),
}));
vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ themeMode: "light", hostStyle: "claude" }),
}));
vi.mock("@/hooks/useClients", () => ({
  useHost: () => ({ host: webClientFixture.host }),
}));
vi.mock("@/hooks/use-previewed-client-id", () => ({
  usePreviewedHostId: () => [webClientFixture.host ? "host-web" : null, vi.fn()],
}));
vi.mock("@/hooks/useViews", () => ({
  useProjectServers: () => ({ servers: [] }),
}));
// The engine hook subscribes to environment and chat-session stores that
// re-render the tab once they settle; the loading branch under test renders
// before any of that matters.
vi.mock("@/hooks/useBrowserEngine", () => ({
  useBrowserEngine: () => ({
    engine: "cloud",
    selectedEngine: "cloud",
    setEngine: () => {},
    resolved: true,
    localAvailable: false,
    cloudAvailable: false,
    toggleVisible: false,
    environmentMode: false,
    consent: null,
  }),
}));
const mockUseAutoConnectProjectServers = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useAutoConnectProjectServers", () => ({
  useAutoConnectProjectServers: mockUseAutoConnectProjectServers,
}));
vi.mock("@/lib/host-compat/use-host-catalog", () => ({
  useHostCatalog: () => ({ catalog: null }),
}));
// The real panels spread extra props onto their element; `inert` is the one
// the phone layout relies on.
const panelFixture = vi.hoisted(() => ({ useRealPanels: false }));
// Vitest resolves the SSR build, which doesn't register panels.
vi.mock("react-resizable-panels", () => {
  const require = createRequire(import.meta.url);
  const root = dirname(require.resolve("react-resizable-panels/package.json"));
  return require(join(root, "dist/react-resizable-panels.browser.development.js"));
});
vi.mock("@/components/ui/resizable", async (original) => {
  const actual = await original<typeof import("@/components/ui/resizable")>();
  const Panel = ({
    children,
    inert,
  }: {
    children?: ReactNode;
    inert?: boolean;
  }) => <div inert={inert}>{children}</div>;
  return {
    ResizablePanelGroup: (
      props: ComponentProps<typeof actual.ResizablePanelGroup>,
    ) =>
      panelFixture.useRealPanels ? (
        <actual.ResizablePanelGroup {...props} />
      ) : (
        <Panel {...props} />
      ),
    ResizablePanel: (props: ComponentProps<typeof actual.ResizablePanel>) =>
      panelFixture.useRealPanels ? (
        <actual.ResizablePanel {...props} />
      ) : (
        <Panel {...props} />
      ),
    ResizableHandle: (props: ComponentProps<typeof actual.ResizableHandle>) =>
      panelFixture.useRealPanels ? <actual.ResizableHandle {...props} /> : null,
  };
});
vi.mock("@/components/ui/collapsed-panel-strip", () => ({
  CollapsedPanelStrip: ({
    side,
    onOpen,
    inert,
  }: {
    side: string;
    onOpen: () => void;
    inert?: boolean;
  }) => (
    <button
      type="button"
      data-testid={`collapsed-${side}-rail`}
      onClick={onOpen}
      inert={inert}
    />
  ),
}));
const mobileFixture = vi.hoisted(() => ({ isMobile: false }));
vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => mobileFixture.isMobile,
}));
// The rail's own tab strip: each tab's close, and Collapse panel.
vi.mock("@/components/playground/PlaygroundRightRail", async () => {
  const { useExtensionRail } = await import(
    "@/components/host-workspace/use-extension-rail"
  );
  const { useClientPageDevtools } = await import(
    "@/components/client-workspace/client-page-devtools"
  );
  return {
    PlaygroundRightRail: ({ onClose }: { onClose: () => void }) => {
      const rail = useExtensionRail();
      mockDevtools.right = useClientPageDevtools();
      return (
        <div>
          {rail.tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-label={`Close ${tab.title}`}
              onClick={() => rail.close(tab.id)}
            />
          ))}
          <button type="button" aria-label="Collapse panel" onClick={onClose} />
        </div>
      );
    },
  };
});
// Relative to PlaygroundTab.tsx, so "../X" from this __tests__ dir resolves to
// the same module the source imports as "./X".
vi.mock("../PlaygroundCenter", async () => {
  const style = await import("@/contexts/scenario-client-style-context");
  const caps = await import(
    "@/contexts/scenario-client-capabilities-override-context"
  );
  const profile = await import("@/contexts/active-mcp-profile-context");
  const resolver = await import(
    "@/contexts/active-host-client-capabilities-context"
  );
  const extensions = await import(
    "@/components/host-workspace/ExtensionWorkspaceProvider"
  );
  const { useClientPageDevtools } = await import(
    "@/components/client-workspace/client-page-devtools"
  );
  return {
    PlaygroundCenter: (props: unknown) => {
      mockPlaygroundCenter(props);
      mockDevtools.center = useClientPageDevtools();
      mockCenterStore.current = extensions.useExtensionStore();
      return (
        <>
          <div data-testid="playground-center">
            {JSON.stringify({
              style: style.useScenarioHostStyle(),
              theme: style.useScenarioHostTheme(),
              chatUi: style.useScenarioChatUiOverride(),
              capabilities: caps.useScenarioHostCapabilitiesOverride(),
              profile: profile.useActiveMcpProfile(),
              clientCapabilities: resolver.useActiveHostCapsResolver()(),
            })}
          </div>
          <textarea data-chat-composer-input="" aria-label="Composer" />
        </>
      );
    },
  };
});
vi.mock("../PlaygroundPreviewedClientSync", () => ({
  PlaygroundPreviewedClientSync: () => null,
}));
vi.mock("../PlaygroundLeftRail", async () => {
  const { useClientPageDevtools } = await import(
    "@/components/client-workspace/client-page-devtools"
  );
  return {
    PlaygroundLeftRail: ({ onClose }: { onClose?: () => void }) => {
      mockDevtools.left = useClientPageDevtools();
      return (
        <div data-testid="playground-left-rail">
          {onClose ? (
            <button
              type="button"
              aria-label="Collapse panel"
              onClick={onClose}
            />
          ) : null}
        </div>
      );
    },
  };
});

import { PlaygroundTab } from "../PlaygroundTab";
import { PLAYGROUND_TOOLS } from "@/shared/client-surfaces";

// isWorkOsAuthLoading:true short-circuits the one-time view-tracking effect.
const baseProps: ComponentProps<typeof PlaygroundTab> = {
  isWorkOsAuthLoading: true,
};

describe("PlaygroundTab loading branch", () => {
  beforeEach(() => {
    useActiveChatSessionStore.setState({
      sessionId: null,
      restoredSession: null,
      restorationPending: false,
    });
    useBrowserWorkspaceStore.setState({ conversations: {} });
    mockLoadingScreen.mockClear();
    mockPlaygroundCenter.mockClear();
    mockLoadingState.current = { kind: "skeleton" };
    mockUseAutoConnectProjectServers.mockClear();
    mobileFixture.isMobile = false;
  });

  it("on a phone, opens the Sessions and Tools rail over the chat, closed at first", () => {
    mobileFixture.isMobile = true;
    mockLoadingState.current = { kind: "ready" };

    render(<PlaygroundTab {...baseProps} />);

    // Beside the chat it would squeeze it to a sliver, so it starts closed:
    // mounted off screen so it can slide in, and out of reach meanwhile.
    const overlay = screen.getByTestId("playground-left-rail-overlay");
    expect(overlay).toHaveAttribute("data-state", "closed");
    expect(overlay).toHaveAttribute("inert");

    fireEvent.click(screen.getByTestId("collapsed-left-rail"));

    expect(overlay).toHaveAttribute("data-state", "open");
    expect(overlay).not.toHaveAttribute("inert");
    expect(screen.getByTestId("playground-center")).toBeInTheDocument();

    // The same Collapse panel control the right rail has.
    fireEvent.click(
      within(overlay).getByRole("button", { name: "Collapse panel" }),
    );

    expect(overlay).toHaveAttribute("data-state", "closed");
  });

  it("keeps the Sessions and Tools rail beside the chat on a wider screen", () => {
    mockLoadingState.current = { kind: "ready" };

    render(<PlaygroundTab {...baseProps} />);

    expect(screen.getByTestId("playground-left-rail")).toBeInTheDocument();
    expect(screen.queryByTestId("playground-left-rail-overlay")).toBeNull();
    // Beside the chat there is a divider to drag, so no collapse button.
    expect(
      within(screen.getByTestId("playground-left-rail")).queryByRole("button", {
        name: "Collapse panel",
      }),
    ).toBeNull();
  });

  it("suspends route-level auto-connect while onboarding is open", () => {
    render(<PlaygroundTab {...baseProps} suspendAutoConnect />);

    expect(mockUseAutoConnectProjectServers).toHaveBeenCalledWith(
      expect.objectContaining({ suspendAutoConnect: true }),
    );
  });

  it("does not close a persisted panel while conversation metadata is restoring", () => {
    useActiveChatSessionStore.setState({
      sessionId: "wire",
      restorationPending: true,
    });
    useBrowserWorkspaceStore.getState().openBrowser("wire");
    render(<PlaygroundTab {...baseProps} />);
    expect(useBrowserWorkspaceStore.getState().conversations.wire.open).toBe(
      true,
    );
    act(() =>
      useActiveChatSessionStore.getState().setRestorationPending(false),
    );
    expect(useBrowserWorkspaceStore.getState().conversations.wire.open).toBe(
      false,
    );
  });
  it("shows the branded 'Setting things up...' screen during the first-run skeleton", () => {
    mockLoadingState.current = { kind: "skeleton" };

    render(<PlaygroundTab {...baseProps} />);

    expect(mockLoadingScreen).toHaveBeenCalledTimes(1);
    expect(mockLoadingScreen).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Setting things up..." }),
    );
    expect(screen.getByTestId("loading-screen")).toHaveTextContent(
      "Setting things up...",
    );
  });

  it("renders the playground instead of the loading screen once ready", () => {
    mockLoadingState.current = { kind: "ready" };

    render(<PlaygroundTab {...baseProps} />);

    expect(mockLoadingScreen).not.toHaveBeenCalled();
    expect(screen.getByTestId("playground-center")).toBeInTheDocument();
  });

  it("gives its center and both rails one handle with every Playground tool", () => {
    mockLoadingState.current = { kind: "ready" };

    render(<PlaygroundTab {...baseProps} />);

    expect(mockDevtools.center).toMatchObject({
      surface: "playground",
      tools: PLAYGROUND_TOOLS,
    });
    expect(mockDevtools.left).toBe(mockDevtools.center);
    expect(mockDevtools.right).toBe(mockDevtools.center);
  });

  it("reports readiness again when an already-ready Playground starts its first-run handoff", () => {
    mockLoadingState.current = { kind: "ready" };
    const beforeHandoff = vi.fn();
    const duringHandoff = vi.fn();
    const view = render(<PlaygroundTab {...baseProps} onReady={beforeHandoff} />);
    expect(beforeHandoff).toHaveBeenCalledOnce();

    view.rerender(<PlaygroundTab {...baseProps} onReady={duringHandoff} />);
    expect(duringHandoff).toHaveBeenCalledOnce();
  });

  it("passes the one-shot first-run prompt into the Playground center", () => {
    mockLoadingState.current = { kind: "ready" };
    const onFirstRunPromptConsumed = vi.fn();

    render(
      <PlaygroundTab
        {...baseProps}
        firstRunPrompt="What can this server do?"
        onFirstRunPromptConsumed={onFirstRunPromptConsumed}
      />,
    );

    expect(mockPlaygroundCenter).toHaveBeenCalledWith(
      expect.objectContaining({
        firstRunPrompt: "What can this server do?",
        onFirstRunPromptConsumed,
      }),
    );
  });
});

describe("PlaygroundTab web clients", () => {
  beforeEach(() => {
    webClientFixture.signedIn = true;
    webClientFixture.flag = true;
    webClientFixture.host = { config: { harness: "claude-web" } };
    useActiveChatSessionStore.setState({
      sessionId: "chat-web",
      restoredSession: null,
      restorationPending: false,
    });
    useBrowserWorkspaceStore.setState({ conversations: {}, autoOpened: {} });
    mockLoadingState.current = { kind: "ready" };
  });
  afterEach(() => {
    panelFixture.useRealPanels = false;
    useBrowserWorkspaceStore.setState(useBrowserWorkspaceStore.getInitialState());
    webClientFixture.signedIn = false;
    webClientFixture.flag = false;
    webClientFixture.workspace = true;
    webClientFixture.browsers = true;
    webClientFixture.host = null;
  });

  it("opens only the pane, not the side panel, with the browser workspace flag off", () => {
    webClientFixture.workspace = false;
    render(<PlaygroundTab {...baseProps} />);
    expect(screen.getByTestId("browser-panel")).toHaveAttribute(
      "data-web-client",
      "claude",
    );
    expect(screen.getByTestId("collapsed-right-rail")).toBeInTheDocument();
  });

  it("does not reveal the fallback rail while another web client loads", () => {
    webClientFixture.workspace = false;
    const { rerender } = render(<PlaygroundTab {...baseProps} />);
    webClientFixture.host = null;
    rerender(<PlaygroundTab {...baseProps} />);
    expect(screen.getByTestId("collapsed-right-rail")).toBeInTheDocument();
  });

  it("opens the browser pane by itself for Claude web", () => {
    render(<PlaygroundTab {...baseProps} />);
    expect(
      useBrowserWorkspaceStore.getState().conversations["chat-web"]?.open,
    ).toBe(true);
    expect(screen.getByTestId("browser-panel")).toHaveAttribute(
      "data-web-client",
      "claude",
    );
  });

  it("keeps chat mounted when changing web clients removes and reopens the browser pane", () => {
    panelFixture.useRealPanels = true;
    // The user has already reopened the left rail and widened the browser.
    useBrowserWorkspaceStore.setState({
      collapsedRailForBrowser: true,
      size: 63,
    });
    const { rerender } = render(<PlaygroundTab {...baseProps} />);
    const chat = screen.getByTestId("playground-center");
    expect(screen.getByTestId("playground-left-rail")).toBeInTheDocument();
    expect(screen.getByTestId("browser-panel")).toHaveAttribute(
      "data-web-client",
      "claude",
    );

    act(() => {
      webClientFixture.host = { config: { harness: "chatgpt-web" } };
      useActiveChatSessionStore.setState({ sessionId: "chat-gpt" });
      rerender(<PlaygroundTab {...baseProps} />);
    });

    expect(screen.getByTestId("playground-center")).toBe(chat);
    expect(screen.getByTestId("browser-panel")).toHaveAttribute(
      "data-web-client",
      "chatgpt",
    );
    expect(screen.getByTestId("playground-left-rail")).toBeInTheDocument();
  });

  it("leaves the pane alone while the flag is off", () => {
    webClientFixture.flag = false;
    render(<PlaygroundTab {...baseProps} />);
    expect(
      useBrowserWorkspaceStore.getState().conversations["chat-web"],
    ).toBeUndefined();
    expect(screen.queryByTestId("browser-panel")).toBeNull();
  });

  it("keeps a closed pane closed when the chat mounts again", () => {
    // A reload, a chat switch or a return to the Playground mounts afresh.
    const { unmount } = render(<PlaygroundTab {...baseProps} />);
    act(() => useBrowserWorkspaceStore.getState().closeBrowser("chat-web"));
    unmount();
    render(<PlaygroundTab {...baseProps} />);
    expect(
      useBrowserWorkspaceStore.getState().conversations["chat-web"]?.open,
    ).toBe(false);
    expect(screen.queryByTestId("browser-panel")).toBeNull();
  });

  it("shows no pane while hosted browsers are unavailable", () => {
    webClientFixture.browsers = false;
    render(<PlaygroundTab {...baseProps} />);
    expect(screen.queryByTestId("browser-panel")).toBeNull();
  });
});

it("keeps the project host's style, overrides, profile, and saved capabilities", () => {
  mockLoadingState.current = { kind: "ready" };
  const host = {
    hostStyle: "codex",
    chatUiOverride: { label: "Custom" },
    hostCapabilitiesOverride: { tools: {} },
    mcpProfile: { version: 1 },
    clientCapabilities: { extensions: { "test/saved": {} } },
  } as any;
  render(<PlaygroundTab {...baseProps} activeHost={host} />);
  expect(
    JSON.parse(screen.getByTestId("playground-center").textContent!),
  ).toMatchObject({
    style: "codex",
    theme: "light",
    chatUi: host.chatUiOverride,
    capabilities: host.hostCapabilitiesOverride,
    profile: host.mcpProfile,
    clientCapabilities: host.clientCapabilities,
  });
});

describe("PlaygroundTab — leaving a model App's fullscreen in the side panel", () => {
  beforeEach(() => {
    useActiveChatSessionStore.setState({
      sessionId: null,
      restoredSession: null,
      restorationPending: false,
    });
    useBrowserWorkspaceStore.setState({ conversations: {} });
    mockLoadingState.current = { kind: "ready" };
    mockCenterStore.current = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    mobileFixture.isMobile = false;
  });

  /** The Playground's width (the chat/side-panel group is measured). */
  function renderAt(width: number) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width,
      height: 800,
      top: 0,
      left: 0,
      right: width,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    return render(<PlaygroundTab {...baseProps} />);
  }
  /**
   * A model App goes fullscreen: it becomes the rail's selected tab and the
   * rail opens. Its exit returns it inline, which ends the tab.
   */
  function enterFullscreen() {
    const store = mockCenterStore.current!;
    const exit = vi.fn(() => store.setState({ modelFullscreen: null }));
    act(() => {
      store.setState({
        enabled: true,
        modelFullscreen: { label: "Bits & Bolts", exit },
      });
      revealRail(store);
    });
    return { store, exit };
  }
  const overlay = () => document.querySelector("[data-right-rail-overlay]");
  const railCollapsed = () => screen.queryByTestId("collapsed-right-rail");
  const composer = () => screen.getByRole("textbox", { name: "Composer" });
  const chatInert = () =>
    screen.getByTestId("playground-center").closest("[inert]") !== null;

  it("on a phone: the drawer takes focus over an unreachable chat, and Escape hands it back", () => {
    mobileFixture.isMobile = true;
    renderAt(375);
    const opener = screen.getByTestId("collapsed-left-rail");
    opener.focus();
    fireEvent.click(opener);

    const drawer = screen.getByTestId("playground-left-rail-overlay");
    expect(
      within(drawer).getByRole("button", { name: "Collapse panel" }),
    ).toHaveFocus();
    expect(chatInert()).toBe(true);

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });

    expect(drawer).toHaveAttribute("data-state", "closed");
    expect(opener).toHaveFocus();
    expect(chatInert()).toBe(false);
  });

  it("on a phone: Collapse panel hands focus back to what opened the drawer", () => {
    mobileFixture.isMobile = true;
    renderAt(375);
    const opener = screen.getByTestId("collapsed-left-rail");
    opener.focus();
    fireEvent.click(opener);
    const drawer = screen.getByTestId("playground-left-rail-overlay");

    fireEvent.click(
      within(drawer).getByRole("button", { name: "Collapse panel" }),
    );

    expect(drawer).toHaveAttribute("data-state", "closed");
    expect(opener).toHaveFocus();
  });

  it("on a phone: the side panel keeps the chat out of reach, and Escape closes it back to the composer", () => {
    mobileFixture.isMobile = true;
    renderAt(375);
    fireEvent.click(screen.getByTestId("collapsed-right-rail"));
    const rail = overlay()!;
    expect(rail).not.toHaveAttribute("inert");
    expect(chatInert()).toBe(true);
    // The drawer's edge strip sits under the panel too.
    expect(screen.getByTestId("collapsed-left-rail")).toHaveAttribute("inert");

    within(rail as HTMLElement)
      .getByRole("button", { name: "Collapse panel" })
      .focus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });

    expect(overlay()).toBeNull();
    expect(rail).toHaveAttribute("inert");
    expect(chatInert()).toBe(false);
    expect(screen.getByTestId("collapsed-left-rail")).not.toHaveAttribute(
      "inert",
    );
    expect(composer()).toHaveFocus();
  });

  it("narrowing a window into the phone layout closes both rails", () => {
    const { rerender } = renderAt(1280);
    expect(screen.getByTestId("playground-left-rail")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("collapsed-right-rail"));
    expect(railCollapsed()).toBeNull();

    mobileFixture.isMobile = true;
    rerender(<PlaygroundTab {...baseProps} />);

    expect(screen.getByTestId("playground-left-rail-overlay")).toHaveAttribute(
      "data-state",
      "closed",
    );
    expect(railCollapsed()).not.toBeNull();
    expect(overlay()).toBeNull();
  });

  it("on a phone: opening an App from the left drawer closes the drawer over it", () => {
    mobileFixture.isMobile = true;
    renderAt(375);
    fireEvent.click(screen.getByTestId("collapsed-left-rail"));
    const leftDrawer = screen.getByTestId("playground-left-rail-overlay");
    expect(leftDrawer).toHaveAttribute("data-state", "open");

    // An App or its Settings in the drawer's Apps section reveals the rail.
    const store = mockCenterStore.current!;
    act(() => {
      store.setState({ enabled: true });
      revealRail(store);
    });

    expect(overlay()).not.toBeNull();
    expect(leftDrawer).toHaveAttribute("data-state", "closed");
  });

  it("on a phone: the side panel covers the chat even without an App", () => {
    mobileFixture.isMobile = true;
    renderAt(375);

    fireEvent.click(screen.getByTestId("collapsed-right-rail"));

    expect(overlay()).not.toBeNull();
  });

  it("narrow desktop window: the side panel without an App stays beside the chat", () => {
    renderAt(531);

    fireEvent.click(screen.getByTestId("collapsed-right-rail"));

    expect(overlay()).toBeNull();
  });

  it("narrow: the rail covers the chat while fullscreen; Exit full screen gives the chat and composer back", () => {
    renderAt(531);
    const { store } = enterFullscreen();
    expect(overlay()).not.toBeNull();
    expect(railCollapsed()).toBeNull();

    // The App's own Exit: it returns inline and dismisses the rail.
    act(() => {
      store.setState({ modelFullscreen: null });
      dismissRail(store);
    });
    expect(overlay()).toBeNull();
    expect(railCollapsed()).not.toBeNull();
    expect(composer()).toHaveFocus();
  });

  it("wide: the chat stays beside the rail, and Exit full screen leaves the rail open", () => {
    renderAt(1280);
    const { store } = enterFullscreen();
    expect(overlay()).toBeNull();
    expect(railCollapsed()).toBeNull();
    act(() => {
      store.setState({ modelFullscreen: null });
      dismissRail(store);
    });
    expect(overlay()).toBeNull();
    expect(railCollapsed()).toBeNull();
    expect(composer()).not.toHaveFocus();
  });

  it.each([
    ["narrow", 531],
    ["wide", 1280],
  ])(
    "%s: closing the fullscreen tab returns the App inline and never leaves an empty panel over the chat",
    (name, width) => {
      renderAt(width);
      const { exit } = enterFullscreen();
      fireEvent.click(
        screen.getByRole("button", { name: "Close Bits & Bolts" }),
      );
      expect(exit).toHaveBeenCalled();
      expect(
        screen.queryByRole("button", { name: "Close Bits & Bolts" }),
      ).toBeNull();
      expect(overlay()).toBeNull();
      // Only a narrow window gives up the rail to show the chat.
      expect(railCollapsed() !== null).toBe(name === "narrow");
      if (name === "narrow") expect(composer()).toHaveFocus();
    },
  );

  it.each([
    ["narrow", 531],
    ["wide", 1280],
  ])(
    "%s: collapsing the panel ends the fullscreen instead of leaving the App over the window",
    (_name, width) => {
      renderAt(width);
      const { exit } = enterFullscreen();
      fireEvent.click(screen.getByRole("button", { name: "Collapse panel" }));
      expect(exit).toHaveBeenCalledTimes(1);
      expect(overlay()).toBeNull();
      expect(railCollapsed()).not.toBeNull();
      expect(
        screen.queryByRole("button", { name: "Close Bits & Bolts" }),
      ).toBeNull();
    },
  );

  it("narrow: Escape dismisses the covering rail and returns focus to the composer", () => {
    renderAt(531);
    const { exit } = enterFullscreen();
    screen.getByRole("button", { name: "Collapse panel" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(exit).toHaveBeenCalledTimes(1);
    expect(overlay()).toBeNull();
    expect(railCollapsed()).not.toBeNull();
    expect(composer()).toHaveFocus();
  });
});
