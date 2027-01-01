import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import {
  act,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { track } from "@/lib/analytics";
import { confirmAutoOAuthEscalation } from "@/lib/oauth/auto-oauth-escalation";
import { AutoOAuthAuthorizationDialog, PendingSignInDialog } from "@/components/connection/AutoOAuthAuthorizationDialog";
import type { ServerFormData } from "@/shared/types";
import { PlaygroundLeftRail } from "../PlaygroundLeftRail";
import { useComparePaneStore } from "@/stores/compare-pane-store";
import { createServer } from "@/test/factories";
import type { ServerWithName } from "@/state/app-types";
import type { EnsureServersReadyResult } from "@/hooks/use-app-state";
import {
  resetSignInsForTests,
  withSignIn,
} from "@/lib/oauth/sign-in-claims";
import { getFunctionName, type FunctionReference } from "convex/server";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import { PLAYGROUND_TOOL_VIEWS } from "@/components/playground-tools/tool-views";
import { withDevtools } from "@/test/devtools";

/** The rail as PlaygroundTab mounts it: inside the Playground's handle. */
const render = (ui: ReactElement) =>
  renderBare(ui, {
    wrapper: withDevtools(
      createPlaygroundTools("playground", PLAYGROUND_TOOL_VIEWS),
    ),
  });

/**
 * Zero-server Tools rail: connecting a server must happen in place. The empty
 * state's "Connect a server" button used to navigate to Servers, which dropped
 * the user out of the Playground mid-flow (BB-134).
 */

const playgroundState = vi.hoisted(() => ({
  onConnect: undefined as ((formData: ServerFormData) => void) | undefined,
  activeServerNames: [] as string[],
  onSelectMultipleServers: vi.fn(),
  paneServers: vi.fn(),
  builtinHostId: vi.fn(),
  servers: {} as Record<string, ServerWithName>,
  areServersHydrated: true,
  ensureServersReady: vi.fn(),
  eventsUnavailable: false,
  accessScope: undefined as "project" | "own" | undefined,
  triggerQueries: vi.fn(),
  triggerListError: undefined as Error | undefined,
}));

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

vi.mock("../events/PlaygroundEventsProvider", () => ({
  usePlaygroundEvents: () =>
    playgroundState.eventsUnavailable || playgroundState.accessScope
      ? {
          bindings: [],
          feed: { error: null },
          enabled: !playgroundState.eventsUnavailable,
          hosted: true,
          accessScope: playgroundState.accessScope,
          projectId: "project",
          subscriptionStatusUnavailable: playgroundState.eventsUnavailable,
        }
      : null,
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: { email: "guest@example.com" } }),
}));

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (
      args !== "skip" &&
      getFunctionName(ref) === "eventTriggers:list" &&
      playgroundState.triggerListError
    ) {
      throw playgroundState.triggerListError;
    }
  },
  useQueries: (queries: { result?: { query: FunctionReference<"query"> } }) => {
    if (!queries.result || getFunctionName(queries.result.query) !== "eventTriggers:list")
      return {};
    playgroundState.triggerQueries();
    return { result: playgroundState.triggerListError ?? [{ _id: "trigger" }] };
  },
}));

vi.mock("@/components/chat-v2/history/ChatHistoryRail", () => ({
  ChatHistoryRail: () => <div data-testid="chat-history-rail" />,
}));

vi.mock("../panes/EnvironmentToolsPane", () => ({
  EnvironmentToolsPane: () => <div data-testid="environment-tools-pane" />,
}));

vi.mock("../panes/MultiServerToolsPane", () => ({
  MultiServerToolsPaneInner: ({
    activeServerNames,
    serverConnectionControl,
  }: {
    activeServerNames: string[];
    serverConnectionControl?: ReactNode;
  }) => {
    playgroundState.paneServers(activeServerNames);
    return <div data-testid="multi-server-pane">{serverConnectionControl}</div>;
  },
}));

vi.mock("../playground-chat-history-bridge", () => ({
  usePlaygroundChatHistoryBridge: () => null,
}));

vi.mock("@/hooks/useHarnessBuiltinTools", () => ({
  useHarnessBuiltinTools: (hostId: string | null) => {
    playgroundState.builtinHostId(hostId);
    return { tools: [] };
  },
}));

// The agent browser's tools. Stubbed to "no browser attached" here — the
// section's own behaviour is covered in BrowserToolsSection.test.tsx, and what
// this suite is about is the rail's zero-server connect path.
vi.mock("@/hooks/useBrowserTools", () => ({
  useBrowserTools: () => ({
    attached: false,
    engine: "hosted" as const,
    tools: [],
    page: null,
    refreshPage: vi.fn(),
    invokePage: vi.fn(),
  }),
}));

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => false,
}));

vi.mock("@/hooks/use-previewed-environment-id", () => ({
  usePreviewedEnvironmentId: () => [null, vi.fn()],
}));

vi.mock("@/components/ui-playground/hooks/use-playground-state", () => ({
  usePlaygroundStateContext: () => ({
    tools: {},
    selectedTool: null,
    fetchingTools: false,
    fetchTools: vi.fn(),
    setSelectedTool: vi.fn(),
    formFields: {},
    updateFormField: vi.fn(),
    updateFormFieldIsSet: vi.fn(),
    isExecuting: false,
    executeTool: vi.fn(),
    activeServerNames: playgroundState.activeServerNames,
    selectedServerNames: playgroundState.activeServerNames,
    onSelectMultipleServers: playgroundState.onSelectMultipleServers,
    savedRequestsHook: {
      openSaveDialog: vi.fn(),
      savedRequests: [],
      highlightedRequestId: null,
      handleLoadRequest: vi.fn(),
      handleRenameRequest: vi.fn(),
      handleDuplicateRequest: vi.fn(),
      handleDeleteRequest: vi.fn(),
    },
    onConnect: playgroundState.onConnect,
    servers: playgroundState.servers,
    areServersHydrated: playgroundState.areServersHydrated,
    ensureServersReady: playgroundState.ensureServersReady,
  }),
}));

// Stands in for the empty state's "Connect a server" button, which lives three
// components down (PlaygroundLeft → ToolList) and is covered by ToolList's own
// suite. What matters here is the handler the rail hands it.
vi.mock("@/components/ui-playground/PlaygroundLeft", () => ({
  PlaygroundLeft: ({
    onAddServerRequested,
    connectServerControl,
  }: {
    onAddServerRequested?: () => void;
    connectServerControl?: ReactNode;
  }) =>
    connectServerControl ?? (
      <button
        type="button"
        disabled={!onAddServerRequested}
        onClick={onAddServerRequested}
      >
        Connect a server
      </button>
    ),
}));

vi.mock("@/components/connection/AddServerModal", () => ({
  AddServerModal: ({
    isOpen,
    onSubmit,
  }: {
    isOpen: boolean;
    onSubmit: (formData: ServerFormData) => void;
  }) =>
    isOpen ? (
      <div role="dialog">
        <button
          type="button"
          onClick={() => onSubmit({ name: "local" } as ServerFormData)}
        >
          Save server
        </button>
      </div>
    ) : null,
}));

describe("PlaygroundLeftRail — zero-server Tools body", () => {
  beforeEach(() => {
    playgroundState.onConnect = undefined;
    playgroundState.activeServerNames = [];
    playgroundState.servers = {};
    playgroundState.areServersHydrated = true;
    playgroundState.ensureServersReady.mockReset();
    playgroundState.eventsUnavailable = false;
    playgroundState.accessScope = undefined;
    playgroundState.triggerQueries.mockClear();
    playgroundState.triggerListError = undefined;
    useComparePaneStore.setState({ panes: [], selectedPaneId: null });
    vi.mocked(track).mockClear();
  });
  afterEach(resetSignInsForTests);

  it("keeps the Events pane open when a member's triggers read fails", () => {
    playgroundState.eventsUnavailable = true;
    playgroundState.accessScope = "project";
    playgroundState.triggerListError = new Error("Project access denied");
    render(<PlaygroundLeftRail />);

    fireEvent.click(screen.getByRole("button", { name: "Events" }));

    expect(screen.getByRole("button", { name: "Connect event" })).toBeDisabled();
    expect(screen.getByText(/couldn't load event subscriptions/i)).toBeVisible();
    expect(playgroundState.triggerQueries).toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: /background triggers/i }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tools" }));
    expect(screen.getByRole("button", { name: "Tools" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it.each([
    ["own", false],
    ["project", true],
  ] as const)("only reads and shows background triggers with project scope (%s)", (scope, visible) => {
    playgroundState.accessScope = scope;
    render(<PlaygroundLeftRail />);
    fireEvent.click(screen.getByRole("button", { name: "Events" }));
    expect(screen.getByRole("button", { name: "Connect event" })).toBeEnabled();
    expect(!!screen.queryByRole("button", { name: /background triggers/i })).toBe(visible);
    expect(playgroundState.triggerQueries.mock.calls.length > 0).toBe(visible);
  });

  it("connects from the empty state without leaving the Playground", () => {
    const onConnect = vi.fn();
    playgroundState.onConnect = onConnect;

    render(<PlaygroundLeftRail />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /connect a server/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /save server/i }));

    expect(onConnect).toHaveBeenCalledWith({ name: "local" });
    expect(track).toHaveBeenCalledWith("connecting_server", {
      location: "playground_tools_rail",
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  // Names the handler, not the fallback: the mock button is disabled purely
  // because it received no `onAddServerRequested`. That the real button then
  // routes to /servers is ToolList's test, not this one.
  it("hands PlaygroundLeft no connect handler when the state has none", () => {
    render(<PlaygroundLeftRail />);

    expect(
      screen.getByRole("button", { name: /connect a server/i }),
    ).toBeDisabled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  const ready = (name: string): EnsureServersReadyResult => ({
    readyServerNames: [name],
    failedServerNames: [],
    missingServerNames: [],
    reauthServerNames: [],
  });
  const withSavedServer = () => {
    playgroundState.onConnect = vi.fn();
    playgroundState.servers = {
      "stateless-mcp": createServer({ name: "stateless-mcp" }),
    };
    playgroundState.ensureServersReady.mockResolvedValue(
      ready("stateless-mcp"),
    );
  };

  it("offers saved servers and Add server without asking for configuration again", async () => {
    withSavedServer();
    render(<PlaygroundLeftRail />);
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    expect(screen.getByRole("img", { name: "Disconnected" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add server" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Save server" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    );
    await waitFor(() =>
      expect(playgroundState.ensureServersReady).toHaveBeenCalledWith(
        ["stateless-mcp"],
        { allowInteractiveOAuthFlow: true },
      ),
    );
    expect(playgroundState.onConnect).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.queryByText("Connect a saved server"),
      ).not.toBeInTheDocument(),
    );
  });

  it("keeps Add server available when search matches no saved servers", () => {
    withSavedServer();
    render(<PlaygroundLeftRail />);
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "absent" },
    });
    expect(
      screen.queryByRole("button", { name: "Connect stateless-mcp" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    expect(
      screen.getByRole("button", { name: "Save server" }),
    ).toBeInTheDocument();
  });

  it("waits for server hydration before deciding there are no saved servers", () => {
    playgroundState.onConnect = vi.fn();
    playgroundState.areServersHydrated = false;
    const { rerender } = render(<PlaygroundLeftRail />);
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    expect(screen.getByText(/loading servers/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Save server" }),
    ).not.toBeInTheDocument();
    withSavedServer();
    playgroundState.areServersHydrated = true;
    rerender(<PlaygroundLeftRail />);
    expect(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Save server" }),
    ).not.toBeInTheDocument();
  });

  it("opens Add server when hydration finishes with an empty catalog", () => {
    playgroundState.onConnect = vi.fn();
    playgroundState.areServersHydrated = false;
    const { rerender } = render(<PlaygroundLeftRail />);
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    playgroundState.areServersHydrated = true;
    rerender(<PlaygroundLeftRail />);
    expect(
      screen.getByRole("button", { name: "Save server" }),
    ).toBeInTheDocument();
  });

  it("keeps connecting visible, prevents repeated attempts, and loads tools on success", async () => {
    withSavedServer();
    let finish: ((result: EnsureServersReadyResult) => void) | undefined;
    playgroundState.ensureServersReady.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(<PlaygroundLeftRail />);
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    const connect = screen.getByRole("button", {
      name: "Connect stateless-mcp",
    });
    fireEvent.click(connect);
    fireEvent.click(connect);
    expect(connect).toBeDisabled();
    expect(playgroundState.ensureServersReady).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Connecting to stateless-mcp",
    );
    playgroundState.activeServerNames = ["stateless-mcp"];
    rerender(<PlaygroundLeftRail />);
    expect(screen.queryByTestId("multi-server-pane")).not.toBeInTheDocument();
    await act(async () => {
      finish?.(ready("stateless-mcp"));
    });
    expect(screen.getByTestId("multi-server-pane")).toBeInTheDocument();
  });

  it("reopens the pending sign-in, and restarts it only from Restart sign-in", async () => {
    playgroundState.onConnect = vi.fn();
    const openBrowser = vi.fn();
    const signIn = (serverName: string) =>
      withSignIn(
        { serverName, restart: () => void signIn(serverName) },
        () => ready(serverName),
        ({ control }) => {
          control.onStart?.(vi.fn());
          control.onAuthorizationState?.(`state-${openBrowser.mock.calls.length}`);
          openBrowser(serverName);
          control.onBrowserOpened?.();
          playgroundState.servers = {
            ...playgroundState.servers,
            [serverName]: createServer({
              name: serverName,
              connectionStatus: "oauth-flow",
            }),
          };
          // The connection stays unanswered until the browser is approved.
          return new Promise<EnsureServersReadyResult>(() => {});
        },
      );
    playgroundState.servers = {
      "stateless-mcp": createServer({ name: "stateless-mcp" }),
      "other-mcp": createServer({ name: "other-mcp" }),
    };
    playgroundState.ensureServersReady.mockImplementation(
      ([name]: string[]) => signIn(name),
    );
    render(
      <>
        <PlaygroundLeftRail />
        <PendingSignInDialog />
      </>,
    );
    const trigger = () => screen.getByRole("button", { name: "Connect a server" });
    fireEvent.click(trigger());
    fireEvent.click(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    );

    const dismiss = () => {
      expect(screen.getByRole("alertdialog")).toHaveTextContent(
        "stateless-mcp",
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Finish in browser" }),
      );
      expect(screen.queryByRole("alertdialog")).toBeNull();
    };
    const tryAgain = () => {
      const connect = screen.getByRole("button", {
        name: "Connect stateless-mcp",
      });
      const row = within(connect.parentElement!).getByText(
        "stateless-mcp",
      ).closest("button")!;
      for (const control of [connect, row]) {
        fireEvent.click(control);
        dismiss();
      }
      expect(screen.queryByText(/click connect/i)).not.toBeInTheDocument();
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.queryByText(/authorizing/i)).toBeNull();
      expect(playgroundState.ensureServersReady).toHaveBeenCalledTimes(1);
      expect(openBrowser).toHaveBeenCalledTimes(1);
    };
    await waitFor(() => expect(openBrowser).toHaveBeenCalled());
    dismiss();
    tryAgain();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Connect stateless-mcp" }),
      ).not.toBeInTheDocument(),
    );
    fireEvent.click(trigger());
    tryAgain();
    expect(
      screen.getByRole("button", { name: "Connect other-mcp" }),
    ).toBeEnabled();

    fireEvent.click(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Restart sign-in/ }));
    await waitFor(() => expect(openBrowser).toHaveBeenCalledTimes(2));
    dismiss();
  });

  it("keeps the picker open while a retried sign-in connects", async () => {
    playgroundState.onConnect = vi.fn();
    const signIn = () =>
      void withSignIn(
        { serverName: "stateless-mcp", restart: signIn },
        () => undefined,
        ({ control, restarted }) => {
          if (!restarted) control.onBrowserOpened?.();
          return new Promise<undefined>(() => {});
        },
      );
    const show = (connectionStatus: ServerWithName["connectionStatus"]) => {
      playgroundState.servers = {
        "stateless-mcp": createServer({
          name: "stateless-mcp",
          connectionStatus,
        }),
      };
      playgroundState.activeServerNames =
        connectionStatus === "connecting" ? ["stateless-mcp"] : [];
    };
    signIn();
    show("oauth-flow");
    const { rerender } = render(<PlaygroundLeftRail />);
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));

    show("connecting");
    render(<PendingSignInDialog />);
    fireEvent.click(screen.getByRole("button", { name: /Restart sign-in/ }));
    rerender(<PlaygroundLeftRail />);

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Connecting to stateless-mcp…",
    );
    expect(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    ).toBeDisabled();
    expect(screen.queryByTestId("multi-server-pane")).not.toBeInTheDocument();
  });

  it("shows the other-tab modal in Playground before starting OAuth, and handles Finish in other tab and Switch to this tab", async () => {
    playgroundState.onConnect = vi.fn();
    playgroundState.servers = {
      "stateless-mcp": createServer({ name: "stateless-mcp" }),
      "other-mcp": createServer({ name: "other-mcp" }),
    };
    const now = Date.now();
    localStorage.setItem(
      "mcp-active-sign-ins",
      JSON.stringify([
        {
          claimId: "tab1-claim",
          tabId: "other-tab",
          projectId: null,
          serverId: null,
          serverName: "stateless-mcp",
          phase: "browser",
          keepsConnection: false,
          state: "tab1-state",
          startedAt: now,
          expiresAt: now + 10 * 60 * 1000,
        },
      ]),
    );
    playgroundState.ensureServersReady.mockResolvedValue(ready("other-mcp"));

    render(
      <>
        <PlaygroundLeftRail />
        <PendingSignInDialog />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));

    // Clicking the server already signing in on tab 1 opens the modal before any OAuth call.
    fireEvent.click(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    );
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Sign-in already in progress in another tab.",
    );
    expect(playgroundState.ensureServersReady).not.toHaveBeenCalled();

    // Finish in other tab closes the modal without starting OAuth or canceling tab 1.
    fireEvent.click(
      screen.getByRole("button", { name: "Finish in other tab" }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(playgroundState.ensureServersReady).not.toHaveBeenCalled();

    // Other servers still connect normally.
    fireEvent.click(screen.getByRole("button", { name: "Connect other-mcp" }));
    await waitFor(() =>
      expect(playgroundState.ensureServersReady).toHaveBeenCalledWith(
        ["other-mcp"],
        { allowInteractiveOAuthFlow: true },
      ),
    );

    // Reopen picker, click stateless-mcp again, and choose Switch to this tab.
    playgroundState.ensureServersReady.mockClear();
    playgroundState.ensureServersReady.mockResolvedValue(
      ready("stateless-mcp"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    );
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Sign-in already in progress in another tab.",
    );
    fireEvent.click(screen.getByRole("button", { name: /Switch to this tab/ }));
    await waitFor(() =>
      expect(playgroundState.ensureServersReady).toHaveBeenCalledWith(
        ["stateless-mcp"],
        { allowInteractiveOAuthFlow: true },
      ),
    );
  });

  it.each([
    ["failedServerNames", /check that the server is running and try again/i],
    ["reauthServerNames", /click connect to sign in/i],
    ["missingServerNames", /choose another server or add one/i],
  ] as const)(
    "shows an actionable %s outcome and permits retry",
    async (key, message) => {
      withSavedServer();
      playgroundState.ensureServersReady.mockResolvedValueOnce({
        ...ready(""),
        readyServerNames: [],
        [key]: ["stateless-mcp"],
      });
      render(<PlaygroundLeftRail />);
      fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
      fireEvent.click(
        screen.getByRole("button", { name: "Connect stateless-mcp" }),
      );
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
      fireEvent.click(
        screen.getByRole("button", { name: "Connect stateless-mcp" }),
      );
      await waitFor(() =>
        expect(playgroundState.ensureServersReady).toHaveBeenCalledTimes(2),
      );
      expect(playgroundState.onConnect).not.toHaveBeenCalled();
    },
  );

  it("handles a rejected reconnect without losing the picker", async () => {
    withSavedServer();
    playgroundState.ensureServersReady.mockRejectedValueOnce(
      new Error("offline"),
    );
    render(<PlaygroundLeftRail />);
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /check that the server is running and try again/i,
    );
    expect(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    ).toBeEnabled();
  });

  it("keeps the server search, focus, and connection result when OAuth is declined", async () => {
    const user = userEvent.setup();
    withSavedServer();
    playgroundState.ensureServersReady.mockImplementationOnce(async () => {
      await confirmAutoOAuthEscalation("stateless-mcp");
      return {
        readyServerNames: [],
        failedServerNames: ["stateless-mcp"],
        missingServerNames: [],
        reauthServerNames: [],
      };
    });
    render(
      <>
        <PlaygroundLeftRail />
        <AutoOAuthAuthorizationDialog />
      </>,
    );

    await user.click(screen.getByRole("button", { name: "Connect a server" }));
    await user.type(screen.getByRole("searchbox"), "stateless");
    await user.click(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    );
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      'Authorize "stateless-mcp"?',
    );
    await user.click(screen.getByRole("button", { name: "Not now" }));

    const search = screen.getByRole("searchbox");
    expect(search).toHaveValue("stateless");
    await waitFor(() => expect(search).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not connect to stateless-mcp.",
    );
    expect(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    ).toBeEnabled();
  });

  it("shows details for each comparison pane without expanding the trigger", async () => {
    const user = userEvent.setup();
    useComparePaneStore.getState().publishPanes([
      {
        paneId: "a",
        label: "Claude",
        logoSrc: "/claude_logo.png",
        modelName: "Sonnet",
        serverSummary: "No servers",
        hostId: "claude",
        environmentId: null,
        serverNames: [],
      },
      {
        paneId: "b",
        label: "Claude",
        logoSrc: "/claude_logo.png",
        modelName: "Haiku",
        serverSummary: "1 server",
        hostId: "claude",
        environmentId: null,
        serverNames: ["stateless-mcp"],
      },
    ]);
    render(<PlaygroundLeftRail />);

    const trigger = screen.getByRole("combobox", { name: "Pane" });
    expect(trigger).toHaveTextContent("Claude (1)");
    expect(trigger.querySelector("img")).toHaveAttribute(
      "src",
      "/claude_logo.png",
    );
    expect(trigger).not.toHaveTextContent("Sonnet");

    await user.click(trigger);
    const first = screen.getByRole("option", { name: /Claude \(1\)/ });
    const second = screen.getByRole("option", { name: /Claude \(2\)/ });
    expect(within(first).getByText("Sonnet")).toBeVisible();
    expect(within(first).getByText("No servers")).toBeVisible();
    expect(within(second).getByText("Haiku")).toBeVisible();
    expect(within(second).getByText("1 server")).toBeVisible();
    expect(second.querySelector("img")).toHaveAttribute(
      "src",
      "/claude_logo.png",
    );

    await user.keyboard("{ArrowDown}{Enter}");
    expect(trigger).toHaveTextContent("Claude (2)");
    expect(trigger).not.toHaveTextContent("Haiku");
    expect(useComparePaneStore.getState().selectedPaneId).toBe("b");
  });

  it("shares the selected pane between Tools and Events", async () => {
    const user = userEvent.setup();
    playgroundState.accessScope = "own";
    useComparePaneStore.getState().publishPanes(["a", "b"].map((paneId) => ({
      paneId, label: "ChatGPT", hostId: "chatgpt", environmentId: null, serverNames: [],
    })));
    render(<PlaygroundLeftRail />);
    await user.click(screen.getByRole("button", {name: "Events"}));
    const picker = screen.getByRole("combobox", {name: "Pane"});
    expect(picker).toHaveTextContent("ChatGPT (1)");
    await user.click(picker);
    await user.keyboard("{ArrowDown}{Enter}");
    await user.click(screen.getByRole("button", {name: "Tools"}));
    expect(screen.getByRole("combobox", {name: "Pane"})).toHaveTextContent("ChatGPT (2)");
  });

  it("adds the reconnected server only to the selected comparison pane", async () => {
    withSavedServer();
    const first = vi.fn();
    const second = vi.fn();
    let finish!: (result: EnsureServersReadyResult) => void;
    playgroundState.ensureServersReady.mockReturnValueOnce(
      new Promise<EnsureServersReadyResult>((resolve) => {
        finish = resolve;
      }),
    );
    useComparePaneStore.getState().publishPanes([
      {
        paneId: "a",
        label: "Claude",
        hostId: "claude",
        environmentId: null,
        serverNames: [],
        onServerChosen: first,
      },
      {
        paneId: "b",
        label: "Codex",
        hostId: "codex",
        environmentId: null,
        serverNames: [],
        onServerChosen: second,
      },
    ]);
    useComparePaneStore.getState().selectPane("b");
    render(<PlaygroundLeftRail />);
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    );
    expect(second).toHaveBeenCalledWith("stateless-mcp");
    const edited = vi.fn();
    playgroundState.activeServerNames = ["another-server"];
    act(() => {
      const store = useComparePaneStore.getState();
      store.publishPanes(
        store.panes.map((pane) =>
          pane.paneId === "b" ? { ...pane, onServerChosen: edited } : pane,
        ),
      );
    });
    await act(async () => finish(ready("stateless-mcp")));
    expect(playgroundState.onSelectMultipleServers).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(edited).not.toHaveBeenCalled();
    expect(first).not.toHaveBeenCalled();
  });

  it.each([
    ["failedServerNames", true],
    ["missingServerNames", true],
    ["reauthServerNames", false],
    ["readyServerNames", false],
  ] as const)(
    "undoes the pane pick after a %s outcome: %s",
    async (key, undone) => {
      withSavedServer();
      const undo = vi.fn();
      playgroundState.ensureServersReady.mockResolvedValueOnce({
        ...ready(""),
        readyServerNames: [],
        [key]: ["stateless-mcp"],
      });
      useComparePaneStore.getState().publishPanes([
        {
          paneId: "a",
          label: "Claude",
          hostId: "claude",
          environmentId: null,
          serverNames: [],
          onServerChosen: () => undo,
        },
      ]);
      render(<PlaygroundLeftRail />);
      fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
      fireEvent.click(
        screen.getByRole("button", { name: "Connect stateless-mcp" }),
      );
      await waitFor(() =>
        expect(playgroundState.ensureServersReady).toHaveBeenCalledTimes(1),
      );
      await act(async () => {});
      expect(undo).toHaveBeenCalledTimes(undone ? 1 : 0);
    },
  );

  it("undoes the pane pick when the reconnect throws", async () => {
    withSavedServer();
    const undo = vi.fn();
    playgroundState.ensureServersReady.mockRejectedValueOnce(
      new Error("offline"),
    );
    useComparePaneStore.getState().publishPanes([
      {
        paneId: "a",
        label: "Claude",
        hostId: "claude",
        environmentId: null,
        serverNames: [],
        onServerChosen: () => undo,
      },
    ]);
    render(<PlaygroundLeftRail />);
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    );
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it("keeps a retry pending when an earlier attempt finishes after returning to the project", async () => {
    withSavedServer();
    const attempts: Array<(result: EnsureServersReadyResult) => void> = [];
    playgroundState.ensureServersReady.mockImplementation(
      () =>
        new Promise<EnsureServersReadyResult>((resolve) => {
          attempts.push(resolve);
        }),
    );
    const startReconnect = () => {
      fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
      fireEvent.click(
        screen.getByRole("button", { name: "Connect stateless-mcp" }),
      );
    };
    const { rerender } = render(<PlaygroundLeftRail projectId="first" />);
    startReconnect();
    rerender(<PlaygroundLeftRail projectId="second" />);
    rerender(<PlaygroundLeftRail projectId="first" />);
    startReconnect();
    playgroundState.activeServerNames = ["stateless-mcp"];
    rerender(<PlaygroundLeftRail projectId="first" />);

    await act(async () => attempts[0](ready("stateless-mcp")));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Connecting to stateless-mcp",
    );
    await act(async () => attempts[1](ready("stateless-mcp")));
    expect(screen.getByTestId("multi-server-pane")).toBeInTheDocument();
  });

  it("discards the previous project's open picker and pending feedback after switching projects", async () => {
    withSavedServer();
    let finish: ((result: EnsureServersReadyResult) => void) | undefined;
    playgroundState.ensureServersReady.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(<PlaygroundLeftRail projectId="first" />);
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Connect stateless-mcp" }),
    );
    playgroundState.servers = {};
    rerender(<PlaygroundLeftRail projectId="second" />);
    await act(async () => {
      finish?.(ready("stateless-mcp"));
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText("stateless-mcp")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Connect a server" }));
    expect(
      screen.getByRole("button", { name: "Save server" }),
    ).toBeInTheDocument();
  });
});

describe("PlaygroundLeftRail — Compare panes", () => {
  beforeEach(() => {
    playgroundState.activeServerNames = ["GitHub", "Docs"];
    playgroundState.servers = {
      Docs: createServer({ name: "Docs", connectionStatus: "connected" }),
    };
    playgroundState.paneServers.mockClear();
    playgroundState.builtinHostId.mockClear();
    useComparePaneStore.setState({ panes: [], selectedPaneId: null });
  });

  it("shows single chat's tools when no Compare panes are published", () => {
    render(<PlaygroundLeftRail previewedHostId="lead" />);
    expect(screen.queryByLabelText("Pane")).toBeNull();
    expect(playgroundState.builtinHostId).toHaveBeenLastCalledWith("lead");
    expect(playgroundState.paneServers).toHaveBeenLastCalledWith([
      "GitHub",
      "Docs",
    ]);
  });

  it("shows the selected pane's client and only the servers it uses", () => {
    useComparePaneStore.getState().publishPanes([
      { paneId: "a", label: "Claude", hostId: "claude", serverNames: null },
      { paneId: "b", label: "Codex", hostId: "codex", serverNames: ["Docs"] },
    ]);
    useComparePaneStore.getState().selectPane("b");

    render(<PlaygroundLeftRail previewedHostId="claude" />);

    expect(screen.getByLabelText("Pane")).toHaveTextContent("Codex");
    expect(playgroundState.builtinHostId).toHaveBeenLastCalledWith("codex");
    expect(playgroundState.paneServers).toHaveBeenLastCalledWith(["Docs"]);
  });

  it("offers reconnect after an assigned server disconnects, preserving the pane selection", async () => {
    const onServerChosen = vi.fn();
    playgroundState.ensureServersReady.mockReset();
    playgroundState.ensureServersReady.mockResolvedValue({
      readyServerNames: ["GitHub"],
      missingServerNames: [],
      reauthServerNames: [],
      failedServerNames: [],
    });
    playgroundState.servers = {
      ...playgroundState.servers,
      GitHub: createServer({ name: "GitHub", connectionStatus: "connecting" }),
    };
    useComparePaneStore.getState().publishPanes([
      {
        paneId: "a",
        label: "Claude",
        hostId: "claude",
        environmentId: null,
        serverNames: ["GitHub", "Docs"],
        onServerChosen,
      },
    ]);

    const { rerender } = render(<PlaygroundLeftRail />);
    expect(screen.getByText(/GitHub.*Finishing setup/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reconnect a server" }),
    ).toBeNull();

    playgroundState.servers.GitHub = createServer({
      name: "GitHub",
      connectionStatus: "disconnected",
    });
    rerender(<PlaygroundLeftRail />);
    expect(playgroundState.paneServers).toHaveBeenLastCalledWith(["Docs"]);
    expect(screen.getByText(/GitHub.*Disconnected/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect a server" }));
    expect(screen.queryByRole("button", { name: /Connect Docs/ })).toBeNull();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Connect GitHub" })),
    );
    expect(playgroundState.ensureServersReady).toHaveBeenCalledWith(["GitHub"], {
      allowInteractiveOAuthFlow: true,
    });
    expect(onServerChosen).not.toHaveBeenCalled();

    playgroundState.servers.GitHub = createServer({
      name: "GitHub",
      connectionStatus: "connected",
    });
    rerender(<PlaygroundLeftRail />);
    expect(playgroundState.paneServers).toHaveBeenLastCalledWith([
      "GitHub",
      "Docs",
    ]);
    expect(
      screen.queryByRole("button", { name: "Reconnect a server" }),
    ).toBeNull();
  });

  it("offers no reconnect while an assigned server is authorizing in the browser", () => {
    playgroundState.servers = {
      ...playgroundState.servers,
      GitHub: createServer({ name: "GitHub", connectionStatus: "oauth-flow" }),
    };
    useComparePaneStore.getState().publishPanes([
      {
        paneId: "a",
        label: "Claude",
        hostId: "claude",
        environmentId: null,
        serverNames: ["GitHub", "Docs"],
        onServerChosen: vi.fn(),
      },
    ]);

    render(<PlaygroundLeftRail />);
    expect(
      screen.getByText(/GitHub.*Authorizing in browser/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reconnect a server" }),
    ).toBeNull();
  });
});
